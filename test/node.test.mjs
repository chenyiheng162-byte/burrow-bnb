import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { loadState, saveState } from '../src/state.mjs';
import { armGuard } from '../src/guard.mjs';
import { gatewayList } from '../src/node.mjs';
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
  assert.deepEqual(await loadState(file), { clientId: 'burrow-x', address: 'a.b@gw' });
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
