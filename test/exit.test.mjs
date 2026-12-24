import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createExit, openWorkingExit } from '../src/exit.mjs';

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
        if (kind === 'slow') await new Promise((r) => setTimeout(r, 40));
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
  const exit = await openWorkingExit(load, { every: 1000, ms: 1000, log: (s) => said.push(s) });
  assert.equal((await (await exit.send()).json()).result, '0x38');
  assert.equal(new Set(seen.ids).size, 4);
  assert.match(said.join(), /gateway down.*wrong answer/);
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(seen.closed.sort(), [1, 2]); // the silent one is still waiting for its answer
});

test('a slow exit is not cut off when more are opened, and a later winner is closed', async () => {
  const { load, seen } = copies('slow', 'silent', 'silent', 'slow', 'slow');
  await openWorkingExit(load, { every: 15, ms: 1000 });
  assert.equal(seen.loaded, 4);
  await new Promise((r) => setTimeout(r, 60));
  assert.deepEqual(seen.closed, [3]);
  assert.equal(seen.loaded, 4);
});

test('it gives up after the last exit', async () => {
  const { load, seen } = copies(...Array(9).fill('down'));
  await assert.rejects(openWorkingExit(load, { every: 5, ms: 10 }), /no working Nym exit/);
  assert.equal(seen.loaded, 5);
});
