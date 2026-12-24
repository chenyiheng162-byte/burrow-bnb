import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LIMITS, createAnswerer, createCaller, newId, pack, unpack } from '../src/wire.mjs';
import { base58, tagText } from '../src/nymnode.mjs';

const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));
// A mixnet stand-in: every message is delivered later, and `lose` decides which ones vanish.
function pair({ handle, lose = () => false, copies = 1, caller = {}, agent = {} }) {
  const seen = [];
  let n = 0;
  const post = (fn, ...a) => { if (lose(n++)) return; for (let i = 0; i < copies; i++) setTimeout(() => fn(...a), 1); };
  let c;
  const onMessage = createAnswerer({ handle, reply: async (b, tag) => { seen.push(tag); post(c.onMessage, b); }, ...agent });
  c = createCaller({ ask: async (b) => post(onMessage, b, 'tag1'), resendMs: 20, timeoutMs: 400, ...caller });
  return { c, onMessage, seen };
}

test('a request is answered', async () => {
  const { c, seen } = pair({ handle: async (b, { caller }) => ({ echo: b, caller }) });
  assert.deepEqual(await c.call('hi'), { echo: 'hi', caller: 'tag1' });
  assert.deepEqual(seen, ['tag1']);
});

test('the agent sees the message as it was sent, and the caller brings its session back', async () => {
  const froms = [];
  const { c } = pair({ handle: async (_b, from) => { froms.push({ ...from }); from.session ??= 's1'; return 1; } });
  await c.call('a');
  await c.call('b');
  assert.deepEqual(froms.map((f) => f.session), [undefined, 's1']);
  assert.deepEqual(Object.keys(JSON.parse(froms[0].received)).sort(), ['body', 'id', 'v']);
});

test('a lost request and a lost answer are repaired, and the work is done once', async () => {
  let runs = 0;
  // message 0 is the first request, 2 is the first answer
  const { c } = pair({ handle: async () => ++runs, lose: (n) => n === 0 || n === 2 });
  assert.equal(await c.call('x'), 1);
  assert.equal(runs, 1);
});

test('duplicated delivery runs the work once', async () => {
  let runs = 0;
  const { c } = pair({ handle: async () => { await tick(15); return ++runs; }, copies: 3 });
  assert.equal(await c.call('x'), 1);
  await tick(20);
  assert.equal(runs, 1);
});

test('no answer ends with an error that says how many sends were made', async () => {
  const { c } = pair({ handle: async () => 1, lose: () => true, caller: { timeoutMs: 70 } });
  await assert.rejects(c.call('x'), /no answer through the mixnet.*\([2-4] sends\)/);
});

test('an agent error reaches the caller', async () => {
  const { c } = pair({ handle: async () => { throw new Error('nope'); } });
  await assert.rejects(c.call('x'), /agent: nope/);
});

test('a message without reply blocks is never answered', async () => {
  let runs = 0;
  const { onMessage, seen } = pair({ handle: async () => ++runs });
  onMessage(pack({ id: newId(), body: 1 }), undefined);
  await tick();
  assert.equal(runs + seen.length, 0);
});

test('a forged answer with another id is ignored', async () => {
  const { c } = pair({ handle: async () => { await tick(20); return 'real'; } });
  const p = c.call('x');
  c.onMessage(pack({ id: newId(), body: 'fake' }));
  assert.equal(await p, 'real');
});

test('one caller cannot take every place, and the queue is bounded', async () => {
  let free;
  const gate = new Promise((r) => { free = r; });
  const said = [];
  const on = createAnswerer({ handle: () => gate, reply: async (b, tag) => said.push([tag, unpack(b, 1e6)]), concurrency: 1, queue: 3, perCaller: 2 });
  for (let i = 0; i < 3; i++) on(pack({ id: newId() }), 'a');
  await tick();
  assert.deepEqual(said.map(([t, m]) => [t, m.error]), [['a', 'agent is busy, try again later']]);
  for (const t of ['b', 'c', 'd']) on(pack({ id: newId() }), t);
  await tick();
  assert.deepEqual(said.map(([t]) => t), ['a', 'd']);
  free('ok');
  await tick();
  assert.equal(said.length, 6);
});

test('oversized, malformed and wrong-version messages are dropped', () => {
  assert.equal(unpack(new Uint8Array(LIMITS.request + 1), LIMITS.request), null);
  assert.equal(unpack(new TextEncoder().encode('{'), 99), null);
  assert.equal(unpack(new TextEncoder().encode('null'), 99), null);
  assert.equal(unpack(new TextEncoder().encode(JSON.stringify({ v: 2, id: newId() })), 99), null);
  assert.equal(unpack(new TextEncoder().encode(JSON.stringify({ v: 1, id: 'x' })), 99), null);
});

test('an answer too large for the mixnet becomes an error', async () => {
  const { c } = pair({ handle: async () => 'x'.repeat(LIMITS.answer) });
  await assert.rejects(c.call('x'), /too large/);
});

test('sender tag bytes are read from the WASM cell and encoded in base58', () => {
  // bytes and text recorded from a live message on 2026-12-24
  const memory = { buffer: new ArrayBuffer(64) };
  new Uint8Array(memory.buffer).set(Buffer.from('255638bc84e76039b949ccec310a99d4', 'hex'), 20);
  assert.equal(tagText({ __wbg_ptr: 16 }, memory), '5cQkNF8uB4WjHXuN9WDzbm');
  new DataView(memory.buffer).setUint32(16, 1, true);
  assert.throws(() => tagText({ __wbg_ptr: 16 }, memory), /layout/);
  assert.equal(base58(new Uint8Array([0, 0, 1])), '112');
});
