// What the agent process really asked the operating system to reach, native code included. The other
// connection lists come from Node itself; this one comes from strace. Linux only, needs strace.
//   node scripts/syscall-check.mjs out.json
// Every address is compared with the Nym API's host and with the entry gateways that API lists.
import { spawn } from 'node:child_process';
import { lookup } from 'node:dns/promises';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Connections and addressed datagrams in strace's output: [{ call, to }], `to` as ip:port or unix:path.
export function parseTrace(text) {
  const out = [];
  for (const line of text.split('\n')) {
    const call = /\b(connect|listen|sendto|sendmsg|sendmmsg)\(/.exec(line)?.[1];
    if (!call) continue;
    if (call === 'listen') { out.push({ call, to: 'a listening socket' }); continue; }
    const port = /sin6?_port=htons\((\d+)\)/.exec(line)?.[1];
    const ip = /inet_addr\("([^"]+)"\)|inet_pton\(AF_INET6, "([^"]+)"/.exec(line);
    if (ip && port) out.push({ call, to: `${(ip[1] ?? ip[2]).replace(/^::ffff:(?=\d+\.)/, '')}:${port}` });
    else if (/sa_family=AF_UNIX/.test(line)) out.push({ call, to: `unix:${/sun_path=@?"([^"]*)"/.exec(line)?.[1] ?? '?'}` });
    else if (/sa_family=/.test(line) && !/sa_family=AF_(UNSPEC|NETLINK)/.test(line)) out.push({ call, to: `not understood: ${line.slice(0, 120)}` });
  }
  return out;
}

// api: IPs of the Nym API. gateways: ip -> Set of ports.
export function sortTrace(list, { api, gateways }) {
  const seen = { 'Nym API': 0, 'Nym entry gateway': 0, 'name lookup': 0, 'port 0 (choosing an address, sends nothing)': 0 };
  const other = [];
  for (const { call, to } of list) {
    const [, ip, port] = /^(.*):(\d+)$/.exec(to) ?? [];
    if (call === 'connect' && port === '443' && api.has(ip)) seen['Nym API']++;
    else if (call === 'connect' && gateways.get(ip)?.has(Number(port))) seen['Nym entry gateway']++;
    else if (port === '53' || /^unix:.*(nscd|systemd\/resolve)/.test(to)) seen['name lookup']++;
    else if (call === 'connect' && port === '0') seen['port 0 (choosing an address, sends nothing)']++;
    else other.push(`${call} ${to}`);
  }
  return { seen, other };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.platform !== 'linux') { console.error('this check needs Linux and strace'); process.exit(2); }
  const API = 'validator.nymtech.net';
  const addresses = async (host) => (await lookup(host, { all: true }).catch(() => [])).map((a) => a.address);
  const dir = mkdtempSync(join(tmpdir(), 'burrow-trace-'));
  const bin = fileURLToPath(new URL('../bin/burrow.mjs', import.meta.url));
  const api = new Set(await addresses(API));
  const agent = spawn('strace', ['-D', '-f', '-qq', '-s', '0', '-e', 'trace=connect,listen,sendto,sendmsg,sendmmsg', '-o', join(dir, 'trace'), process.execPath, bin, 'serve', '--child', '--state', join(dir, 'agent.state')], { stdio: ['ignore', 'pipe', 'inherit'] });
  const address = await new Promise((yes, no) => {
    agent.once('error', no);
    agent.once('exit', (c) => no(new Error(`the agent ended with ${c}`)));
    setTimeout(() => no(new Error('the agent was not up after 5 minutes')), 300_000).unref();
    let text = '';
    agent.stdout.on('data', (d) => { text += d; const m = /nym:\S+/.exec(text); if (m) yes(m[0]); });
  });
  const calls = [];
  for (const args of [['who_am_i'], ['wallet_status', 'chain=bsc', 'address=0x000000000000000000000000000000000000dEaD'], ['exit_ip']]) {
    const code = await new Promise((r) => spawn(process.execPath, [bin, 'call', address, ...args], { stdio: 'inherit' }).once('exit', r));
    calls.push({ tool: args[0], answered: code === 0 });
  }
  const ended = new Promise((r) => agent.once('exit', r));
  agent.kill('SIGTERM'); // with -D this is the agent itself, not strace
  await ended;
  await new Promise((r) => setTimeout(r, 2000)); // strace writes the rest
  for (const a of await addresses(API)) api.add(a);
  const { nodes } = await (await fetch(`https://${API}/api/v1/unstable/nym-nodes/skimmed/entry-gateways/all`)).json();
  const gateways = new Map();
  const add = (ip, port) => { if (!gateways.has(ip)) gateways.set(ip, new Set()); gateways.get(ip).add(port); };
  await Promise.all(nodes.data.filter((n) => n.entry?.wss_port).map(async (n) => {
    for (const ip of [...n.ip_addresses, ...(n.entry.hostname ? await addresses(n.entry.hostname) : [])]) add(ip, n.entry.wss_port);
  }));
  const result = { at: new Date().toISOString(), node: process.version, calls, ...sortTrace(parseTrace(readFileSync(join(dir, 'trace'), 'utf8')), { api, gateways }) };
  rmSync(dir, { recursive: true, force: true });
  console.log(JSON.stringify(result, null, 2));
  if (process.argv[2]) writeFileSync(process.argv[2], `${JSON.stringify(result, null, 1)}\n`);
  process.exit(result.other.length || !result.seen['Nym entry gateway'] ? 1 : 0);
}
