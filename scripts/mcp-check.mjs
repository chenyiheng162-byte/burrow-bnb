// An ordinary MCP server and an ordinary MCP client (both from the official SDK) that know nothing
// about Nym, joined by `burrow serve --mcp` and `burrow connect` over the live mixnet. Half way, the
// agent process is killed and started again, to see that the address stays reachable.
//   node scripts/mcp-check.mjs [out.json]
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';

const bin = fileURLToPath(new URL('../bin/burrow.mjs', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'burrow-mcp-'));
const result = { at: new Date().toISOString(), node: process.version, steps: [] };
const step = (name, value) => { result.steps.push({ s: Math.round((Date.now() - Date.parse(result.at)) / 1000), name, value }); console.log(`${result.steps.at(-1).s} s  ${name}: ${JSON.stringify(value)}`); };

// The server keeps state per MCP session and refuses requests without one, as the SDK does by default.
const sessions = new Map();
const http = createServer(async (req, res) => {
  const known = sessions.get(req.headers['mcp-session-id']);
  if (known) { known.seen = req; return known.transport.handleRequest(req, res); }
  const session = { seen: req, calls: 0 };
  const server = new McpServer({ name: 'plain-server', version: '1.0.0' });
  server.registerTool('whoami', { description: 'What this server can see of its caller.' }, async () => ({
    content: [{ type: 'text', text: JSON.stringify({ connectionFrom: session.seen.socket.remoteAddress, headers: Object.keys(session.seen.headers).sort(), callsInThisSession: ++session.calls }) }],
  }));
  server.registerTool('repeat', { description: 'Repeats a text.', inputSchema: { text: z.string(), times: z.number() } }, async ({ text, times }) => ({ content: [{ type: 'text', text: text.repeat(times) }] }));
  server.registerTool('owner_only', { description: 'Not opened with --tools.' }, async () => ({ content: [{ type: 'text', text: 'reached' }] }));
  session.transport = new StreamableHTTPServerTransport({ sessionIdGenerator: randomUUID, onsessioninitialized: (id) => { sessions.set(id, session); } });
  await server.connect(session.transport);
  await session.transport.handleRequest(req, res);
}).listen(0, '127.0.0.1');
await once(http, 'listening');

const children = new Set();
async function agent() {
  const c = spawn(process.execPath, [bin, 'serve', '--child', '--mcp', `http://127.0.0.1:${http.address().port}/mcp`, '--tools', 'whoami,repeat', '--state', join(dir, 'agent.state')], { stdio: ['ignore', 'pipe', 'inherit'] });
  children.add(c);
  let out = '';
  for await (const d of c.stdout) { out += d; const m = /nym:\S+/.exec(out); if (m) return { child: c, address: m[0] }; }
  throw new Error('the agent did not start');
}
const again = async (f, n = 4) => { for (let i = 1; ; i++) try { return await f(); } catch (e) { if (i === n) throw e; } };
let code = 1;
try {
  let a = await again(agent);
  step('agent address', a.address);
  const client = new Client({ name: 'plain-client', version: '1.0.0' });
  const wait = { timeout: 300_000 }; // the SDK gives up after 60 s by default
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [bin, 'connect', a.address], stderr: 'inherit' }), wait);
  step('client connected to', client.getServerVersion());
  step('tools', (await client.listTools({}, wait)).tools.map((t) => t.name));
  step('whoami', JSON.parse((await client.callTool({ name: 'whoami', arguments: {} }, undefined, wait)).content[0].text));
  step('a tool that was not opened', await client.callTool({ name: 'owner_only', arguments: {} }, undefined, wait).then(() => 'reached', (e) => `refused: ${e.message}`));
  const text = 'x'.repeat(50_000);
  const t = Date.now();
  const big = (await client.callTool({ name: 'repeat', arguments: { text, times: 4 } }, undefined, wait)).content[0].text;
  step('50 KB sent, 200 KB back', { complete: big === text.repeat(4), seconds: Math.round((Date.now() - t) / 1000) });
  a.child.kill('SIGKILL');
  step('agent killed', true);
  const before = a.address;
  a = await again(agent);
  step('restarted with the same address', a.address === before);
  const last = JSON.parse((await client.callTool({ name: 'whoami', arguments: {} }, undefined, wait)).content[0].text);
  step('same MCP session, calls counted by the server', last.callsInThisSession);
  await client.close();
  code = a.address === before && last.callsInThisSession === 2 && big.length === 200_000 ? 0 : 1;
} catch (e) { step('failed', String(e.message).slice(0, 300)); }
for (const c of children) c.kill('SIGKILL');
http.close();
rmSync(dir, { recursive: true, force: true });
if (process.argv[2]) writeFileSync(process.argv[2], `${JSON.stringify(result, null, 1)}\n`);
process.exit(code);
