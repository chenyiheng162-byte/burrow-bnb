// Starts a real agent (`burrow serve`) in its own process, calls it from this process through
// the live mixnet, and compares with the same work done directly. Reads only.
//   node scripts/measure.mjs [rounds] [out.json]
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { loadavg, tmpdir } from 'node:os';
import { join } from 'node:path';
import { endWithParent, withoutProxy } from '../src/noproxy.mjs';
import { contacts, guardProcess, startNode } from '../src/node.mjs';
import { createBnbAgent } from '../src/mcp.mjs';
import { createCaller } from '../src/wire.mjs';

const rounds = Number(process.argv[2] ?? 5);
const out = process.argv[3];
if (!Number.isInteger(rounds) || rounds < 1) { console.error('usage: measure.mjs [rounds] [out.json]'); process.exit(2); }
await withoutProxy();
endWithParent(() => process.exit(1));
const print = console.log.bind(console);
for (const k of ['log', 'info', 'debug', 'warn']) console[k] = () => {}; // the WASM client is talkative

const BURN = '0x000000000000000000000000000000000000dEaD';
const TX = '0x0159c156b455e9cf2971d325d14646d0e0feb2090ecc53eafdbadf71e8d4aebf';
const FLOWS = [
  ['agent ping (never leaves the mixnet)', { method: 'ping' }],
  ['wallet_status on BSC', { method: 'tools/call', params: { name: 'wallet_status', arguments: { chain: 'bsc', address: BURN } } }],
  ['tx_status on BSC testnet', { method: 'tools/call', params: { name: 'tx_status', arguments: { chain: 'bsc-testnet', hash: TX } } }],
  ['find_agent on BSC (ERC-8004)', { method: 'tools/call', params: { name: 'find_agent', arguments: { chain: 'bsc', agent_id: '1' } } }],
  ['exit_ip (api.ipify.org)', { method: 'tools/call', params: { name: 'exit_ip', arguments: {} } }],
];
const good = (m) => m?.result && !(m.result.isError && !/not stored on chain/.test(m.result.content[0].text)); // agent 1 may keep its card elsewhere: still a full round trip
const result = { at: new Date().toISOString(), node: process.version, platform: process.platform, rounds, load: loadavg().map((x) => +x.toFixed(1)), samples: [] };

contacts.phase = 'direct baseline';
const direct = createBnbAgent({ fetch: globalThis.fetch });
let directIp;
for (let r = 0; r < rounds; r++) for (const [flow, body] of FLOWS.slice(1)) {
  const t = performance.now();
  let ok = false;
  try { const m = await direct({ jsonrpc: '2.0', id: 1, ...body }); ok = good(m); if (body.params.name === 'exit_ip') directIp = m.result.structuredContent?.ip; } catch { /* counted as failed */ }
  result.samples.push({ route: 'direct', flow, ok, ms: Math.round(performance.now() - t) });
}

const dir = mkdtempSync(join(tmpdir(), 'burrow-measure-'));
const agentStarted = Date.now();
const child = spawn(process.execPath, [new URL('../bin/burrow.mjs', import.meta.url).pathname, 'serve', '--state', join(dir, 'agent.state'), '--connections', join(dir, 'tcp.json')], { stdio: ['ignore', 'pipe', 'pipe'] });
const stop = () => { child.kill('SIGTERM'); };
process.on('exit', stop);
const agentLog = [];
child.stderr.on('data', (d) => { agentLog.push(String(d)); process.stderr.write(`  agent ${d}`); });
const address = await new Promise((yes, no) => {
  child.stdout.on('data', (d) => { const m = /nym:(\S+)/.exec(String(d)); if (m) yes(m[1]); });
  child.on('exit', (c) => no(new Error(`the agent ended with ${c}`)));
  setTimeout(() => no(new Error('the agent was not up after 10 minutes')), 600_000).unref();
});
result.agentJoinMs = Date.now() - agentStarted;

contacts.phase = 'caller setup';
const guard = await guardProcess();
let caller;
let sends = 0;
let lastSent;
const t0 = Date.now();
const node = await startNode({ log: (s) => console.error(s), onMessage: (b) => caller.onMessage(b) });
result.callerJoinMs = Date.now() - t0;
caller = createCaller({ ask: (b) => node.ask(b, address), onSend: (_n, bytes) => { sends++; lastSent = new TextDecoder().decode(bytes); } });
contacts.phase = 'calling';
let first;
let mixIp;
const mask = (ip) => ip?.split('.').slice(0, 2).join('.').concat('.x.x');
const med = (a) => a.sort((x, y) => x - y)[Math.ceil(a.length / 2) - 1];
function save() { // after every round, so that a run that is stopped keeps what it measured
  result.sourceIp = { direct: process.env.SHOW_IP ? directIp : 'withheld', viaAgent: process.env.SHOW_IP ? mixIp : mask(mixIp), differ: Boolean(directIp && mixIp && directIp !== mixIp) };
  result.agent = JSON.parse(readFileSync(join(dir, 'tcp.json')));
  result.callerTcp = contacts.list.map(({ address, ...c }) => c);
  for (const c of result.agent.openedTcp) delete c.address;
  result.callerRefused = guard.blocked;
  result.exitsReplaced = agentLog.join('').split('looking for another').length - 1;
  result.summary = FLOWS.map(([flow]) => {
    const pick = (route) => { const s = result.samples.filter((x) => x.route === route && x.flow === flow); const ok = s.filter((x) => x.ok).map((x) => x.ms); return s.length ? { ok: ok.length, of: s.length, medianMs: ok.length ? med(ok) : null, worstMs: ok.length ? Math.max(...ok) : null } : null; };
    return { flow, direct: pick('direct'), burrow: pick('burrow') };
  });
  if (out) writeFileSync(out, `${JSON.stringify(result, null, 1)}\n`);
}
for (let r = 0; r < rounds; r++) {
  for (const [flow, body] of FLOWS) {
    const t = performance.now();
    const before = sends;
    let ok = false; let error;
    try {
      const m = await caller.call({ jsonrpc: '2.0', id: 1, ...body });
      ok = good(m);
      if (!ok) error = m?.result?.content?.[0]?.text ?? m?.error?.message;
      if (ok && body.params?.name === 'exit_ip') mixIp = m.result.structuredContent.ip;
      if (ok && !first && body.params?.name === 'wallet_status') first = { ms: performance.now() - t, answer: m.result.content[0].text, received: lastSent };
    } catch (e) { error = e.message; }
    result.samples.push({ route: 'burrow', flow, ok, ms: Math.round(performance.now() - t), sends: sends - before, ...(error && { error }) });
    console.error(`${flow}: ${ok ? 'ok' : error} ${(result.samples.at(-1).ms / 1000).toFixed(1)} s`);
  }
  await new Promise((x) => setTimeout(x, 6000)); // let the agent write its connection list
  save();
}
print(JSON.stringify({ sourceIp: result.sourceIp, agentJoinMs: result.agentJoinMs, callerJoinMs: result.callerJoinMs, summary: result.summary }, null, 2));
if (first && process.env.RECORD) {
  const tag = /caller (\S{8})/.exec(agentLog.join(''))?.[1];
  writeFileSync(process.env.RECORD, `${JSON.stringify({ at: `${result.at.slice(0, 16).replace('T', ' ')} UTC`, how: 'scripts/measure.mjs, two separate processes on one machine', agentJoinMs: result.agentJoinMs, agentAddress: address, tag: `${tag}... (a random tag)`, received: first.received, answer: first.answer, roundTripMs: Math.round(first.ms) }, null, 1)}\n`);
}
stop();
rmSync(dir, { recursive: true, force: true });
process.exit(result.samples.every((s) => s.route === 'direct') ? 1 : 0);
