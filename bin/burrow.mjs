#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { childEnv, endWithParent, withoutProxy } from '../src/noproxy.mjs';

const USAGE = `burrow: a public identity and no public address for BNB Chain agents

  burrow demo
      See it work: an agent and a caller, two processes on this machine, over the live mixnet. No key, no wallet.
  burrow serve [--mcp http://127.0.0.1:3000/mcp --tools NAME,NAME|all] [--state FILE] [--connections FILE]
      Put an agent behind a Nym address. Without --mcp it serves the built-in BNB Chain tools.
      Anybody who has the address can call it. --tools says which tools of your server they may use.
  burrow call <agent> <tool> [name=value ...]
      Ask an agent once and print the answer.
  burrow connect <agent>
      Act as a local stdio MCP server that passes everything to the agent.
  burrow card <nym address> --name NAME [--about TEXT] [--chain bsc|bsc-testnet] [--agent-id N]
      Print the ERC-8004 card and the call that publishes it. Signs and sends nothing.

  <agent> is nym:<address>, or bsc:<id> / bsc-testnet:<id> to look it up in the ERC-8004 registry.`;

let parsed;
try { parsed = parseArgs({
  allowPositionals: true,
  options: {
    mcp: { type: 'string' }, tools: { type: 'string' }, state: { type: 'string', default: join(homedir(), '.burrow', 'agent.state') },
    name: { type: 'string' }, about: { type: 'string', default: '' }, chain: { type: 'string', default: 'bsc-testnet' }, 'agent-id': { type: 'string' },
    child: { type: 'boolean' }, connections: { type: 'string' }, help: { type: 'boolean', short: 'h' },
  },
}); } catch (e) { console.error(`${e.message.split(/\.\s/)[0]}. burrow --help lists the options.`); process.exit(2); }
const { values: opt, positionals: [command, ...rest] } = parsed;
// Text from the other side must not be able to drive the terminal.
const plain = (s) => String(s).replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '?');
const say = (...a) => console.error(new Date().toISOString().slice(11, 19), ...a.map(plain));
const quietWasm = () => { for (const k of ['log', 'info', 'debug', 'warn']) console[k] = () => {}; };
const fail = (e) => { say(String(e?.message ?? e).split('\n')[0]); process.exit(1); };

if (opt.help || !command) { console.log(USAGE); process.exit(command || opt.help ? 0 : 2); }
// Without --mcp every built-in tool is open, so neither a --tools that would do nothing nor an empty --mcp
// (an unset variable in --mcp "$URL") may get that far.
if (command === 'serve' && !opt.mcp && (opt.tools !== undefined || opt.mcp !== undefined)) {
  console.error('--tools only limits the tools of your own server, given with --mcp, and --mcp must not be empty. Without --mcp all built-in tools are open, so nothing was started.');
  process.exit(2);
}
if (['demo', 'serve', 'call', 'connect'].includes(command)) await withoutProxy();
let bye = () => process.exit(0); // serve makes this say goodbye to the gateway first
endWithParent(() => bye());
try {
  if (command === 'demo') process.exit(await (await import('../src/demo.mjs')).demo(fileURLToPath(import.meta.url), { print: (s) => console.log(plain(s)) }) ? 0 : 1);
  else if (command === 'serve') await (opt.child ? serve() : supervise());
  else if (command === 'call') await call();
  else if (command === 'connect') await connect();
  else if (command === 'card') await card();
  else { console.error(USAGE); process.exit(2); }
} catch (e) { fail(e); }

// A dead gateway link is repaired by a fresh process with the same saved keys, so the address stays.
async function supervise() {
  let child;
  let stopping = false;
  for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => { stopping = true; child?.kill('SIGTERM'); });
  for (let quick = 0; !stopping;) {
    const started = Date.now();
    child = spawn(process.execPath, [fileURLToPath(import.meta.url), ...process.argv.slice(2), '--child'], { stdio: 'inherit', env: childEnv() });
    const code = await new Promise((r) => child.once('exit', (c) => r(c)));
    if (stopping) break;
    if (code === 2) process.exit(2);
    quick = Date.now() - started < 120_000 ? quick + 1 : 0;
    const wait = Math.min(60, 2 ** quick);
    say(`agent process ended (${code}); starting again in ${wait} s with the same address`);
    await new Promise((r) => setTimeout(r, wait * 1000));
  }
}

async function serve() {
  const { contacts, guardProcess, leave, openExitTunnel, startNode, tunnelCopies } = await import('../src/node.mjs');
  bye = () => { leave().finally(() => process.exit(0)); };
  for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => bye());
  const { createAnswerer } = await import('../src/wire.mjs');
  const print = console.log.bind(console);
  quietWasm();
  const { checkState } = await import('../src/state.mjs');
  try { checkState(opt.state); } catch (e) { say(e.message); process.exit(2); } // 2: the supervisor stops instead of starting again
  let handle;
  if (opt.mcp) {
    const { createForwarder } = await import('../src/forward.mjs');
    try { handle = createForwarder(opt.mcp, { tools: opt.tools === 'all' ? 'all' : opt.tools?.split(',').map((t) => t.trim()).filter(Boolean) }); } catch (e) { say(e.message); process.exit(2); }
  }
  const target = opt.mcp && new URL(opt.mcp);
  const guard = await guardProcess({ allowLoopbackPort: target ? Number(target.port || 80) : undefined });
  say(`guard on: only the Nym API and its ${guard.gateways} entry gateways can be reached`);
  if (!opt.mcp) {
    const { createBnbAgent } = await import('../src/mcp.mjs');
    const { createExit, needsFreshProcess } = await import('../src/exit.mjs');
    let asked = 0;
    let sinceWorking = 0; // copies of the tunnel client opened before the last exit that worked
    let viaExit;
    viaExit = createExit({
      limit: 1,
      onReplace: () => { say('that Nym exit did not answer in time, looking for another'); },
      async open() {
        if (needsFreshProcess({ copies: tunnelCopies(), failed: tunnelCopies() - sinceWorking, working: viaExit?.ready(), upMs: process.uptime() * 1000, askedMsAgo: Date.now() - asked })) {
          say('no exit works in this process, starting a fresh one');
          await leave(); // so that the gateway lets the same address in again at once
          process.exit(75);
        }
        const exit = await openExitTunnel({ log: say });
        sinceWorking = tunnelCopies();
        say('a working Nym exit is open');
        return Object.assign((...a) => exit.send(...a), { close: () => exit.close() });
      },
    });
    handle = createBnbAgent({ fetch: (...a) => { asked = Date.now(); return viaExit(...a); } });
  }
  let heard = Date.now();
  let node;
  const answer = createAnswerer({
    handle,
    reply: (bytes, caller) => node.reply(bytes, caller),
    log: (e) => say(e.event, `caller ${e.caller.slice(0, 8)}`, e.bytes ? `${e.bytes} bytes` : '', e.ms !== undefined ? `${e.ms} ms` : '', e.error ?? ''),
  });
  say('joining the mixnet');
  node = await startNode({ stateFile: opt.state, log: say, onMessage: (bytes, caller) => { heard = Date.now(); if (node) answer(bytes, caller); } }); // a caller repeats what came too early
  contacts.phase = 'serving';
  say(node.restored ? 'same address as last time' : 'new address');
  print(`nym:${node.address}`);
  say('listening on no port. Ctrl-C stops.');
  if (opt.connections) { // evidence for docs/ROUTING_REPORT.md: every TCP connection this process opened
    const { writeFileSync } = await import('node:fs');
    const write = () => writeFileSync(opt.connections, JSON.stringify({
      openedTcp: contacts.list, refused: guard.blocked, listeningSockets: process.getActiveResourcesInfo().filter((r) => r === 'TCPServerWrap').length,
    }, null, 2));
    write();
    setInterval(write, 5000);
  }
  // Our own message through the whole mixnet and back is the only sign that callers can reach us.
  setInterval(() => {
    if (Date.now() - heard > 6 * 60_000) { say('no word from the mixnet for 6 minutes'); process.exit(75); }
    node.tell(new Uint8Array([0]), node.address).catch(() => {});
    if (guard.blocked.length) say(`refused so far: ${guard.blocked.length} clearnet attempts, last ${guard.blocked.at(-1).kind} ${guard.blocked.at(-1).target}`);
  }, 90_000);
}

async function openCaller() {
  const { guardProcess, startNode, openExitTunnel } = await import('../src/node.mjs');
  const { createCaller } = await import('../src/wire.mjs');
  const { ADDRESS } = await import('../src/nymnode.mjs');
  const { lookupAgent, REGISTRY } = await import('../src/registry.mjs');
  let address;
  const [kind, id] = String(rest[0] ?? '').split(/:(.*)/s);
  if (kind === 'nym' && ADDRESS.test(id)) address = id;
  else if (Object.hasOwn(REGISTRY, kind) && /^\d{1,30}$/.test(id)) {
    const { createMixRpc } = await import('../src/transport.mjs');
    const { CHAINS } = await import('../src/bnb.mjs');
    await guardProcess();
    say(`looking up agent ${id} on ${kind} through the mixnet`);
    const found = await lookupAgent(createMixRpc({ endpoints: CHAINS[kind].endpoints, fetch: (await openExitTunnel({ log: say })).send }), kind, id);
    if (!found.address) throw new Error(`agent ${id} "${found.name}" has no nym: endpoint`);
    say(`found "${found.name}"`);
    address = found.address;
  } else throw new Error('the agent must be nym:<address>, bsc:<id> or bsc-testnet:<id>');
  if (kind === 'nym') await guardProcess();
  let caller;
  const node = await startNode({ log: say, onMessage: (bytes) => caller.onMessage(bytes) }); // no state file: a new identity every run
  caller = createCaller({ ask: (bytes) => node.ask(bytes, address), onSend: (n) => n > 1 && say(`no answer yet, sending again (${n})`) });
  return caller;
}

async function call() {
  const print = console.log.bind(console);
  quietWasm();
  const [, name, ...pairs] = rest;
  if (!name) throw new Error('usage: burrow call <agent> <tool> [name=value ...]');
  const stray = pairs.find((p) => !p.includes('=')); // said now, not after joining the mixnet
  if (stray !== undefined) throw new Error(`"${stray}" is not name=value`);
  const args = Object.fromEntries(pairs.map((p) => p.split(/=(.*)/s).slice(0, 2)));
  const caller = await openCaller();
  const started = Date.now();
  const m = await caller.call({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
  say(`answered in ${((Date.now() - started) / 1000).toFixed(1)} s`);
  if (m?.error) throw new Error(m.error.message);
  print(plain((m?.result?.content ?? []).map((c) => c.text ?? `[${c.type}]`).join('\n')));
  process.exit(m?.result?.isError ? 1 : 0);
}

async function connect() {
  quietWasm(); // stdout belongs to MCP
  const lines = createInterface({ input: process.stdin });
  const early = [];
  let take = (l) => early.push(l);
  let busy = 0;
  let ended = false;
  lines.on('line', (l) => take(l));
  lines.on('close', () => { ended = true; if (!busy && !early.length) process.exit(0); }); // piped input can end before we have joined
  const caller = await openCaller();
  let turn = Promise.resolve(); // initialize and notifications keep their order, tool calls run side by side
  take = (line) => {
    if (!line.trim()) return;
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    if (msg?.method === undefined) return; // null, or an answer to a server request; servers cannot ask callers here
    busy++;
    const job = turn.then(() => caller.call(msg)).then(
      (m) => { if (msg.id !== undefined && m) process.stdout.write(`${JSON.stringify(m)}\n`); },
      (e) => { say(e.message); if (msg.id !== undefined) process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: e.message } })}\n`); },
    ).finally(() => { if (!--busy && ended) process.exit(0); });
    if (msg.method === 'initialize' || msg.id === undefined) turn = job;
  };
  for (const l of early.splice(0)) take(l);
  say('connected');
  if (ended && !busy) process.exit(0);
}

async function card() {
  const { agentCard, cardUri, registerCall, REGISTRY } = await import('../src/registry.mjs');
  if (!Object.hasOwn(REGISTRY, opt.chain)) throw new Error('--chain must be bsc or bsc-testnet');
  if (!opt.name) throw new Error('--name is required');
  if (opt['agent-id'] !== undefined && !/^\d+$/.test(opt['agent-id'])) throw new Error('--agent-id must be a number');
  const c = agentCard({ name: opt.name, description: opt.about, address: String(rest[0] ?? '').replace(/^nym:/, '') });
  console.log(JSON.stringify({ card: c, call: registerCall(opt.chain, cardUri(c), opt['agent-id']) }, null, 2));
}
