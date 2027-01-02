import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMixRpc } from '../src/transport.mjs';
import { createExit, openWorkingExit, needsFreshProcess } from '../src/exit.mjs';

const silent = () => new Promise(() => {});
const works = (name) => async () => new Response(name);

test('a silent exit is replaced after the allowed misses, and the next request uses the new one', async () => {
  const opened = [];
  const f = createExit({ timeoutMs: 10, limit: 2, open: async (n) => { opened.push(n); return n ? works('new') : silent; } });
  assert.equal(f.ready(), false);
  await assert.rejects(f('x'), /no reply/);
  assert.equal(f.ready(), true);
  assert.deepEqual(opened, [0]);
  await assert.rejects(f('x'), /no reply/);
  assert.equal(await (await f('x')).text(), 'new');
  assert.deepEqual(opened, [0, 1]);
});

test('a slow exit is asked again while its replacement opens, and is closed only when that works', async () => {
  let asked = 0;
  let closed = 0;
  let ready;
  const slow = Object.assign(async () => { if (++asked === 1) await silent(); return new Response('old'); }, { close: () => { closed++; } });
  const f = createExit({ timeoutMs: 10, limit: 1, open: (n) => (n ? new Promise((r) => { ready = r; }) : Promise.resolve(slow)) });
  await assert.rejects(f('x'), /no reply/);
  assert.equal(await (await f('x')).text(), 'old'); // before the change this waited for the new exit
  assert.equal(closed, 0);
  ready(works('new'));
  await new Promise((r) => setTimeout(r, 1));
  assert.equal(await (await f('x')).text(), 'new');
  assert.equal(closed, 1);
});

test('a question that waits on a silent exit goes to the replacement as soon as that opens', async () => {
  const f = createExit({ timeoutMs: 60, limit: 1, open: (n) => (n ? new Promise((r) => setTimeout(r, 20, works('new'))) : Promise.resolve(silent)) });
  await assert.rejects(f('x'), /no reply/);
  const at = Date.now();
  assert.equal(await (await f('x')).text(), 'new');
  assert.ok(Date.now() - at < 55, 'it did not wait for its own limit');
});

test('an exit that fails at once does not use up the attempts of a question while its replacement opens', async () => {
  const broken = async () => { throw new Error('closed'); };
  const f = createExit({ timeoutMs: 40, limit: 1, open: (n) => (n ? new Promise((r) => setTimeout(r, 60, works('{"jsonrpc":"2.0","id":1,"result":"0x38"}'))) : Promise.resolve(broken)) });
  const rpc = createMixRpc({ endpoints: ['https://a.example'], fetch: f, attempts: 4, timeoutMs: 1000, totalMs: 1000 });
  assert.equal(await rpc.request({ method: 'eth_chainId' }), '0x38');
});

test('one success clears the count, and requests side by side replace an exit once', async () => {
  let mode = silent;
  let opened = 0;
  const f = createExit({ timeoutMs: 10, limit: 2, open: async () => { opened++; return (...a) => mode(...a); } });
  await assert.rejects(f('x'));
  mode = works('ok');
  await f('x');
  mode = silent;
  await assert.rejects(f('x'));
  assert.equal(opened, 1);
  await Promise.allSettled([f('x'), f('x'), f('x')]);
  assert.equal(opened, 2);
});

test('an exit that never opens is given up, and trying again stops after a few failures', async () => {
  let opened = 0;
  const f = createExit({ openMs: 5, tries: 3, open: () => { opened++; return opened < 4 ? new Promise(() => {}) : works('ok'); } });
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(opened, 3);
  assert.equal(await (await f('x')).text(), 'ok');
});

test('a reply that stops half way counts as a miss, and a tunnel that does not open is tried again', async () => {
  const half = async () => new Response(new ReadableStream({ start(c) { c.enqueue(new Uint8Array(1)); } }));
  const f = createExit({ timeoutMs: 10, limit: 1, open: async (n) => { if (n === 1) throw new Error('did not open'); return n ? works('ok') : half; } });
  await assert.rejects(f('x'), /no reply/);
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(await (await f('x')).text(), 'ok');
});

// Scripted copies of the tunnel client, by order of opening.
function copies(...kinds) {
  const seen = { ids: [], closed: [], loaded: 0 };
  const load = async () => {
    const me = seen.loaded++;
    const kind = kinds[me];
    return {
      setup: async (o) => { seen.ids.push(o.clientId); if (kind === 'down') throw new Error('gateway down'); },
      send: async () => {
        if (kind === 'silent') return silent();
        if (kind === 'slow') await new Promise((r) => setTimeout(r, 200));
        return new Response(JSON.stringify({ result: kind === 'wrong' ? '0x1' : '0x38' }));
      },
      close: async () => { seen.closed.push(me); },
    };
  };
  return { load, seen };
}

test('exits that fail are followed by others, each with its own identity, and the first that answers is kept', async () => {
  const { load, seen } = copies('silent', 'down', 'wrong', 'works');
  const said = [];
  const exit = await openWorkingExit(load, { every: 1000, ms: 1000, pause: 1, log: (s) => said.push(s) });
  assert.equal((await (await exit.send()).json()).result, '0x38');
  assert.equal(new Set(seen.ids).size, 4);
  assert.match(said.join(), /gateway down.*wrong answer/);
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(seen.closed.sort(), [1, 2]); // the silent one is still waiting for its answer
});

test('a slow exit is not cut off when more are opened, and a later winner is closed', async () => {
  const { load, seen } = copies('slow', 'silent', 'silent', 'slow', 'slow');
  await openWorkingExit(load, { every: 75, ms: 1000 });
  assert.equal(seen.loaded, 4);
  await new Promise((r) => setTimeout(r, 300));
  assert.deepEqual(seen.closed, [3]);
  assert.equal(seen.loaded, 4);
});

test('it gives up after the last exit', async () => {
  const { load, seen } = copies(...Array(9).fill('down'));
  await assert.rejects(openWorkingExit(load, { every: 1000, ms: 10, pause: 1 }), /no working Nym exit/);
  assert.equal(seen.loaded, 5);
});

test('waiting for a new exit does not use up the attempts of a question, and the question has one limit in all', async () => {
  let tries = 0;
  const fetch = async () => { if (++tries === 1) await new Promise((r) => setTimeout(r, 60)); if (tries < 3) throw new Error('gone'); return Response.json({ jsonrpc: '2.0', id: 1, result: '0x1' }); };
  const rpc = (totalMs) => createMixRpc({ endpoints: ['https://a.example', 'https://b.example'], fetch, attempts: 6, timeoutMs: 1000, totalMs });
  assert.equal(await rpc(1000).request({ method: 'eth_chainId' }), '0x1');
  tries = -100;
  const slow = createMixRpc({ endpoints: ['https://a.example'], fetch: () => new Promise(() => {}), attempts: 6, timeoutMs: 1000, totalMs: 40 });
  await assert.rejects(slow.request({ method: 'eth_chainId' }), /1 mixnet attempts failed/);
});

test('a question out of time is not sent again when the timer fires before the clock gets there', async (t) => {
  t.mock.method(Date, 'now', () => 1000);
  let sent = 0;
  const rpc = createMixRpc({ endpoints: ['https://a.example'], fetch: () => { sent++; return new Promise(() => {}); }, attempts: 6, timeoutMs: 1000, totalMs: 10 });
  await assert.rejects(rpc.request({ method: 'eth_chainId' }), /1 mixnet attempts failed/);
  assert.equal(sent, 1);
});

test('an exit that died while nobody asked is replaced before the next question', async () => {
  let opened = 0;
  const f = createExit({ limit: 1, timeoutMs: 20, keepMs: 15, open: async (n) => { opened++; return n === 0 ? () => new Promise(() => {}) : async () => Response.json({ result: '0x38' }); } });
  await new Promise((r) => setTimeout(r, 200));
  f.stop();
  assert.equal(opened, 2);
  assert.equal((await f('https://x.example')).status, 200);
});

test('a process in which no exit works is replaced only after a full round, and only while somebody asks', () => {
  const stuck = { copies: 5, failed: 5, working: false, upMs: 140_000, askedMsAgo: 60_000 };
  assert.equal(needsFreshProcess(stuck), true);
  assert.equal(needsFreshProcess({ ...stuck, failed: 4 }), false);
  assert.equal(needsFreshProcess({ ...stuck, working: true }), false); // the old exit came back meanwhile
  assert.equal(needsFreshProcess({ ...stuck, upMs: 20_000 }), false); // five quick refusals: Nym is down
  assert.equal(needsFreshProcess({ ...stuck, askedMsAgo: 600_000 }), false);
  assert.equal(needsFreshProcess({ copies: 31, failed: 0, upMs: 1e9, askedMsAgo: 1e9 }), true); // each copy keeps some memory
});

test('when the slow exit has come back, no second replacement is tried after the first one failed', async () => {
  let opened = 0;
  let asked = 0;
  const slow = async () => (++asked === 1 ? silent() : new Response('old'));
  const f = createExit({ timeoutMs: 10, limit: 1, open: async (n) => { opened++; if (!n) return slow; await new Promise((r) => setTimeout(r, 20)); throw new Error('down'); } });
  await assert.rejects(f('x'), /no reply/);
  assert.equal(await (await f('x')).text(), 'old');
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(opened, 2);
  assert.equal(await (await f('x')).text(), 'old');
});

test('when every exit is refused at once, the attempts are spread out instead of used up', async () => {
  const { load, seen } = copies('down', 'down', 'down', 'works');
  const at = Date.now();
  await openWorkingExit(load, { every: 5000, ms: 1000, pause: 40 });
  assert.ok(Date.now() - at >= 75, `took ${Date.now() - at} ms`); // refused twice at 0, then after 40 and after 80 ms
  assert.equal(seen.loaded, 4);
});
