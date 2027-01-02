import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { serialize } from 'node:v8';
import { loadState, saveState } from '../src/state.mjs';
import { armGuard } from '../src/guard.mjs';
import { gatewayList, joinWith } from '../src/node.mjs';
import { takesTraffic } from '../src/nymnode.mjs';
import { dropProxyVariables } from '../src/noproxy.mjs';

const done = (r) => new Promise((yes, no) => { r.onsuccess = () => yes(r.result); r.onerror = () => no(r.error); });

test('the identity file restores keys and is private', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'burrow-'));
  t.after(() => rmSync(dir, { recursive: true }));
  const file = join(dir, 'sub', 'a.state');
  const open = indexedDB.open('wasm-client-storage-burrow-x', 3);
  open.onupgradeneeded = () => open.result.createObjectStore('keys');
  const db = await done(open);
  await done(db.transaction('keys', 'readwrite').objectStore('keys').put(new Uint8Array([1, 2, 3]), 'identity'));
  db.close();
  await saveState(file, 'burrow-x', 'a.b@gw');
  assert.equal(statSync(file).mode & 0o777, 0o600);
  await done(indexedDB.deleteDatabase('wasm-client-storage-burrow-x'));
  const warnings = [];
  assert.deepEqual(await loadState(file, { log: (s) => warnings.push(s) }), { clientId: 'burrow-x', address: 'a.b@gw' });
  assert.match(warnings[0], /not encrypted.*readable only by you/s);
  const again = await done(indexedDB.open('wasm-client-storage-burrow-x'));
  assert.equal(again.version, 3);
  assert.deepEqual(await done(again.transaction('keys').objectStore('keys').get('identity')), new Uint8Array([1, 2, 3]));
  again.close();
  await assert.rejects(saveState(file, 'nobody'), /no Nym keys/);
  assert.equal(await loadState(join(dir, 'none')), null);
});

test('with the guard armed nothing can listen or connect out, except the one loopback port', async (t) => {
  const s = createServer((c) => { c.on('error', () => {}); c.end('hi'); }).listen(0, '127.0.0.1');
  await new Promise((r) => s.once('listening', r));
  const port = s.address().port;
  const other = createServer().listen(0, '127.0.0.1');
  await new Promise((r) => other.once('listening', r));
  const otherPort = other.address().port;
  const guard = armGuard({ allowLoopbackPort: port });
  guard.allow([['gw.example', 9001], ['127.0.0.1', otherPort + 1]]);
  t.after(() => { guard.disarm(); s.close(); other.close(); });
  const net = await import('node:net');
  const attempt = (o) => new Promise((r) => { const c = net.connect(o); c.once('error', (e) => r(e.code)); c.once('connect', () => { c.destroy(); r('open'); }); });
  assert.equal(await attempt({ port, host: '127.0.0.1' }), 'open');
  assert.equal(await attempt({ port: otherPort, host: '127.0.0.1' }), 'EBURROW');
  assert.equal(await attempt({ port: 443, host: '192.0.2.1' }), 'EBURROW');
  assert.equal(await attempt({ port: 443, host: 'gw.example' }), 'EBURROW'); // a gateway, but not its port
  assert.equal(await attempt({ path: '/tmp/none.sock' }), 'EBURROW');
  assert.throws(() => net.createServer().listen(0), /listening port/);
  await assert.rejects(fetch('https://bsc-dataseed.bnbchain.org'));
  assert.throws(() => process.getBuiltinModule('node:child_process').execFileSync('curl', ['http://192.0.2.1']), /child process/);
  assert.equal(guard.blocked.length >= 6, true);
});

test('proxy variables are dropped', () => {
  const env = { HTTPS_PROXY: 'http://127.0.0.1:1', PATH: 'x' };
  assert.deepEqual(dropProxyVariables(env), ['HTTPS_PROXY']);
  assert.deepEqual(env, { PATH: 'x' });
});

test('the card command prints a call and sends nothing', async () => {
  const run = promisify(execFile);
  const addr = '76r43QPKGKFyATw9TxoXm63EsVCVUG6JsAMA2zfyNxft.GLBFhBE4YiwPKiQU1GQa2iq5wha3cp2Jn8tyaDbb66Cm@8vkjdDbRADnYWswoxSKcf2asf7ZJKzUfhFJJDex9xLJr';
  const bin = new URL('../bin/burrow.mjs', import.meta.url).pathname;
  const { stdout } = await run(process.execPath, [bin, 'card', `nym:${addr}`, '--name', 'Test']);
  const out = JSON.parse(stdout);
  assert.equal(out.card.services[0].endpoint, `nym:${addr}`);
  assert.equal(out.call.to, '0x8004A818BFB912233c491871b3d84c89A494BD9e');
  await assert.rejects(run(process.execPath, [bin, 'call', 'https://example.com', 'x']), /the agent must be/);
});

test('the gateway list keeps host names with a TLS port and refuses an empty list', () => {
  const entry = (hostname, wss_port) => ({ entry: { hostname, ws_port: 9000, wss_port } });
  const reply = (...data) => ({ nodes: { data } });
  assert.deepEqual(gatewayList(reply(entry('gw.example', 9001), entry(null, 9001), entry('192.0.2.1', 9001), entry('plain.example', null), { entry: null })), [['gw.example', 9001]]);
  assert.throws(() => gatewayList(reply()), /empty/);
  assert.throws(() => gatewayList({}), /empty/);
});

test('a kept address waits for the gateway to drop the old connection, and other failures still end', async () => {
  let n = 0;
  const held = async () => { if (++n < 9) throw new Error('gateway returned an error response: There is already an open connection to this client'); return 'up'; };
  assert.equal(await joinWith(held, { kept: true, everyMs: 1 }), 'up');
  n = 0;
  await assert.rejects(joinWith(held, { kept: true, everyMs: 5, patienceMs: 0 }), /already an open/);
  n = 0;
  await assert.rejects(joinWith(async () => { n++; throw new Error('gone'); }, { kept: true, everyMs: 1 }), /gone/);
  assert.equal(n, 4);
});

test('when the outer process is killed hard, the inner one ends too', async (t) => {
  const { spawn } = await import('node:child_process');
  const lib = new URL('../src/noproxy.mjs', import.meta.url).href;
  // the outer copy sees a proxy variable and starts itself again; the inner one prints its process id
  const code = `import { endWithParent, withoutProxy } from '${lib}'; await withoutProxy(); endWithParent(() => process.exit(0), 20); setInterval(() => {}, 1000); console.log(process.pid);`;
  const dir = mkdtempSync(join(tmpdir(), 'burrow-'));
  t.after(() => rmSync(dir, { recursive: true }));
  writeFileSync(join(dir, 'x.mjs'), code);
  const outer = spawn(process.execPath, [join(dir, 'x.mjs')], { env: { ...process.env, HTTP_PROXY: 'http://127.0.0.1:1' }, stdio: ['ignore', 'pipe', 'ignore'] });
  const inner = Number(await new Promise((r) => outer.stdout.once('data', r)));
  assert.notEqual(inner, outer.pid);
  outer.kill('SIGKILL');
  const alive = () => { try { process.kill(inner, 0); return true; } catch { return false; } };
  for (let i = 0; i < 200 && alive(); i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal(alive(), false);
});

test('a gateway that lets the queue grow is dropped, one that takes the data is kept', async () => {
  const socket = (bufferedAmount) => ({ bufferedAmount, closed: false, close() { this.closed = true; } });
  const good = socket(2_000);
  const bad = socket(370_000);
  assert.equal(await takesTraffic(good, { ms: 1 }), true);
  assert.equal(await takesTraffic(bad, { ms: 1 }), false);
  assert.deepEqual([good.closed, bad.closed], [false, true]);
  assert.equal(await takesTraffic(undefined, { ms: 1 }), true);
});

test('a damaged key file is named, with a way out', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'burrow-damaged-'));
  t.after(() => rmSync(dir, { recursive: true }));
  const incomplete = { clientId: 'x', address: 'a.b@gw', dbs: [] };
  const samples = ['not a key file', '', serialize({ some: 'thing' }), serialize(incomplete), serialize({ ...incomplete, dbs: [null] })];
  for (const [i, content] of samples.entries()) {
    const file = join(dir, `agent-${i}.state`);
    writeFileSync(file, content);
    await assert.rejects(loadState(file, { log: () => {} }), (e) => e.message.includes(file) && /damaged/.test(e.message) && /move it away/.test(e.message));
  }
});

// `serve` restarts its agent process when it ends; a bad key file must end it for good, not start a loop.
test('serve stops at once on a damaged key file, before it reaches the network', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'burrow-serve-'));
  t.after(() => rmSync(dir, { recursive: true }));
  const file = join(dir, 'agent.state');
  writeFileSync(file, 'not a key file');
  const bin = new URL('../bin/burrow.mjs', import.meta.url).pathname;
  // Stop even a regressed CLI at its first attempted fetch. This test must stay offline.
  const stop = "globalThis.fetch = () => { console.error('unexpected gateway request'); process.exit(2); }";
  const env = { ...process.env, NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(stop)}` };
  dropProxyVariables(env);
  const e = await promisify(execFile)(process.execPath, [bin, 'serve', '--state', file], { env, timeout: 15_000 }).then(() => assert.fail('serve ran'), (x) => x);
  assert.equal(e.code, 2, e.stderr);
  assert.match(e.stderr, /damaged/);
  assert.doesNotMatch(e.stderr, /starting again|gateway/);
});

test('a mistyped option or a --tools that would limit nothing stops the command', async () => {
  const bin = new URL('../bin/burrow.mjs', import.meta.url).pathname;
  // Stop even a regressed CLI at its first attempted fetch. This test must stay offline.
  const stop = "globalThis.fetch = () => { console.error('unexpected gateway request'); process.exit(3); }";
  const env = { ...process.env, NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(stop)}` };
  dropProxyVariables(env);
  const stopped = (...args) => promisify(execFile)(process.execPath, [bin, ...args], { env, timeout: 15_000 }).then(() => assert.fail('it ran'), (x) => x);
  const limit = await stopped('serve', '--tools', 'who_am_i');
  assert.equal(limit.code, 2, limit.stderr);
  assert.match(limit.stderr, /--mcp.*nothing was started/s);
  for (const args of [['--mcp', '', '--tools', 'who_am_i'], ['--mcp', '']]) {
    const empty = await stopped('serve', ...args);
    assert.equal(empty.code, 2, empty.stderr);
    assert.match(empty.stderr, /nothing was started/);
  }
  const typo = await stopped('serve', '--tool', 'quote');
  assert.equal(typo.code, 2, typo.stderr);
  assert.match(typo.stderr, /Unknown option '--tool'/);
  assert.doesNotMatch(typo.stderr, /\n\s+at /);
});

// Runs `connect` with src/node.mjs swapped for one that answers each request itself, so nothing touches the network.
function connectOffline(drive) {
  const bin = new URL('../bin/burrow.mjs', import.meta.url).pathname;
  const wire = new URL('../src/wire.mjs', import.meta.url).href;
  const fake = `import { pack } from '${wire}';
    export const guardProcess = async () => {};
    export const openExitTunnel = async () => {};
    export const startNode = async ({ onMessage }) => ({ ask: async (bytes) => {
      const m = JSON.parse(new TextDecoder().decode(bytes));
      onMessage(pack({ id: m.id, body: { jsonrpc: '2.0', id: m.body.id, result: {} } }));
    } });`;
  const hooks = `export async function load(url, context, next) {
    return url.endsWith('/src/node.mjs') ? { format: 'module', source: ${JSON.stringify(fake)}, shortCircuit: true } : next(url, context);
  }`;
  const data = (s) => `data:text/javascript,${encodeURIComponent(s)}`;
  const env = { ...process.env, NODE_OPTIONS: `--import=${data(`import { register } from 'node:module'; register(${JSON.stringify(data(hooks))});`)}` };
  dropProxyVariables(env);
  const address = '76r43QPKGKFyATw9TxoXm63EsVCVUG6JsAMA2zfyNxft.GLBFhBE4YiwPKiQU1GQa2iq5wha3cp2Jn8tyaDbb66Cm@8vkjdDbRADnYWswoxSKcf2asf7ZJKzUfhFJJDex9xLJr';
  return new Promise((r) => {
    const child = execFile(process.execPath, [bin, 'connect', `nym:${address}`], { env, timeout: 20_000 }, (e, stdout, stderr) => r({ code: e?.code ?? 0, stdout, stderr }));
    drive(child);
  });
}

test('connect skips a line that is JSON but not a request, and keeps going', async () => {
  const out = await connectOffline((child) => {
    child.stdout.once('data', () => child.stdin.end());
    child.stdin.write('null\n{"jsonrpc":"2.0","id":7,"method":"ping"}\n');
  });
  assert.equal(out.code, 0, out.stderr);
  assert.deepEqual(JSON.parse(out.stdout), { jsonrpc: '2.0', id: 7, result: {} });
});

test('connect still answers requests whose input ended while it was joining', async () => {
  const out = await connectOffline((child) => child.stdin.end('{"jsonrpc":"2.0","id":8,"method":"ping"}\n'));
  assert.equal(out.code, 0, out.stderr);
  assert.deepEqual(JSON.parse(out.stdout || 'null'), { jsonrpc: '2.0', id: 8, result: {} });
});

test('connect ends when its input ends with nothing to answer', async () => {
  const out = await connectOffline((child) => child.stdin.end());
  assert.equal(out.code, 0, out.stderr);
  assert.equal(out.stdout, '');
});
