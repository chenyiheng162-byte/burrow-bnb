// `burrow demo`: an agent and a caller in two processes of their own, joined by the live mixnet. No
// exit, no key and no wallet are needed. Everything it starts ends with it, and the agent's keys are deleted.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { DESK, deskAnswer } from './desk.mjs';
import { childEnv } from './noproxy.mjs';

// A failed demo used to end with a raw gateway error and no way forward. The usual cause is
// the network: joining needs a direct connection to a Nym entry gateway, which a proxy,
// VPN or firewall can block (proxy variables are ignored, not used, so they cannot help).
export function demoFailureHint(error) {
  const why = String(error?.message ?? error).split('\n')[0];
  return [
    `The demo did not finish: ${why}`,
    'Next steps: joining the mixnet needs a direct connection to a Nym entry gateway.',
    'A proxy, VPN or firewall that blocks direct gateway connections will make this fail;',
    'proxy variables are ignored, not used. Try again, or try a network that allows direct',
    'connections, such as a phone hotspot. To see a run that worked, watch the recorded run',
    'or the 87-second video at https://chenyiheng162-byte.github.io/burrow-bnb/',
  ].join('\n       ');
}

export async function demo(bin, { print = console.log, limitMs = 180_000 } = {}) {
  const started = Date.now();
  const say = (text) => print(`${String(Math.round((Date.now() - started) / 1000)).padStart(3)} s  ${text}`);
  const dir = mkdtempSync(join(tmpdir(), 'burrow-demo-'));
  const children = [];
  const calls = []; // what reached the program behind the agent
  const http = createServer(async (req, res) => {
    let body = '';
    for await (const d of req) body += d;
    const msg = JSON.parse(body);
    if (msg.method === 'tools/call') calls.push({ tool: msg.params?.name, from: req.socket.remoteAddress });
    const answer = deskAnswer(msg);
    res.writeHead(answer ? 200 : 202, { 'content-type': 'application/json' }).end(answer ? JSON.stringify(answer) : undefined);
  }).listen(0, '127.0.0.1');
  await once(http, 'listening');
  const run = (...args) => {
    const c = spawn(process.execPath, [bin, ...args], { stdio: ['pipe', 'pipe', 'pipe'], env: childEnv() });
    children.push(c);
    c.errors = '';
    c.stderr.on('data', (d) => { c.errors = (c.errors + d).slice(-2000); });
    c.lines = createInterface({ input: c.stdout });
    return c;
  };
  // The next line of a child that `want` accepts. If the child ends first, its last words say why.
  const line = (c, want) => new Promise((yes, no) => {
    if (c.exitCode !== null) return no(new Error(`that process ended. ${c.errors.trim().split('\n').at(-1)}`));
    const failed = (why) => no(new Error(`${why}. ${c.errors.trim().split('\n').slice(-2).join(' / ')}`));
    const timer = setTimeout(() => failed(`nothing came back in ${limitMs / 1000} s`), limitMs);
    const on = (l) => { const v = want(l); if (v) { clearTimeout(timer); c.lines.off('line', on); yes(v); } };
    c.lines.on('line', on);
    c.once('exit', () => { clearTimeout(timer); failed('that process ended'); });
  });
  try {
    say(`An ordinary MCP server is up on 127.0.0.1. Its tools: quote, lowest_price.`);
    say('Process 1, the agent: joining the Nym mixnet and opening only "quote" ...');
    const agent = run('serve', '--child', '--mcp', `http://127.0.0.1:${http.address().port}/mcp`, '--tools', 'quote', '--state', join(dir, 'agent.state'));
    const address = await line(agent, (l) => /^nym:\S+$/.exec(l)?.[0]);
    say(`It has no URL and no open port, only this address:\n       ${address}`);
    say('Process 2, the caller: joining with an identity of its own ...');
    const caller = run('connect', address);
    let id = 0;
    const ask = async (name) => {
      const mine = ++id;
      const t = Date.now();
      const got = line(caller, (l) => { try { const m = JSON.parse(l); return m.id === mine && m; } catch { return null; } });
      caller.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: mine, method: 'tools/call', params: { name, arguments: {} } })}\n`);
      const m = await got;
      return { text: m.error?.message ?? m.result?.content?.[0]?.text, refused: m.error?.code === -32601, s: ((Date.now() - t) / 1000).toFixed(1) };
    };
    const quote = await ask('quote');
    say(`ANSWERED  quote         "${quote.text}" (${quote.s} s, with joining)`);
    const closed = await ask('lowest_price');
    say(`${closed.refused ? 'REFUSED ' : 'NOT REFUSED'}  lowest_price  "${closed.text}" (${closed.s} s)`);
    const reached = calls.map((c) => `${c.tool} from ${c.from}`).join(', ');
    say(`What the server behind the agent saw: ${reached}. No caller IP, and the refused question never got there.`);
    const good = quote.text === DESK.quote && closed.refused && calls.length === 1 && calls[0].tool === 'quote';
    say(good ? 'Both questions and both answers went through the live Nym mixnet, without an exit.' : 'This is not what should have happened.');
    return good;
  } catch (e) {
    say(demoFailureHint(e));
    return false;
  } finally {
    for (const c of children) c.kill('SIGTERM');
    await Promise.all(children.map((c) => (c.exitCode !== null || c.signalCode ? null : Promise.race([once(c, 'exit'), new Promise((r) => setTimeout(r, 4000))]))));
    for (const c of children) if (c.exitCode === null && !c.signalCode) c.kill('SIGKILL');
    http.close();
    http.closeAllConnections();
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}
