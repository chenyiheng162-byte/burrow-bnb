// An ordinary MCP server and an ordinary MCP client (both from the official SDK) that know nothing
// about Nym, joined by `burrow serve --mcp` and `burrow connect` over the live mixnet. Half way, the
// agent process is killed and started again, to see that the address stays reachable.
//   node scripts/mcp-check.mjs [out.json]
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';

const bin = fileURLToPath(new URL('../bin/burrow.mjs', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'burrow-mcp-'));
const result = { at: new Date().toISOString(), node: process.version, steps: [] };
const step = (name, value) => { result.steps.push({ s: Math.round((Date.now() - Date.parse(result.at)) / 1000), name, value }); console.log(`${result.steps.at(-1).s} s  ${name}: ${JSON.stringify(value)}`); };

const http = createServer(async (req, res) => {
  const server = new McpServer({ name: 'plain-server', version: '1.0.0' });
  server.registerTool('whoami', { description: 'What this server can see of its caller.' }, async () => ({
    content: [{ type: 'text', text: JSON.stringify({ connectionFrom: req.socket.remoteAddress, headers: Object.keys(req.headers).sort() }) }],
  }));
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  res.on('close', () => { transport.close(); server.close(); });
  await server.connect(transport);
  await transport.handleRequest(req, res);
}).listen(0, '127.0.0.1');
await once(http, 'listening');

const children = new Set();
async function agent() {
  const c = spawn(process.execPath, [bin, 'serve', '--child', '--mcp', `http://127.0.0.1:${http.address().port}/mcp`, '--state', join(dir, 'agent.state')], { stdio: ['ignore', 'pipe', 'inherit'] });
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
  a.child.kill('SIGKILL');
  step('agent killed', true);
  const before = a.address;
  a = await again(agent);
  step('restarted with the same address', a.address === before);
  await client.callTool({ name: 'whoami', arguments: {} }, undefined, wait);
  step('same client session still answered', true);
  await client.close();
  code = a.address === before ? 0 : 1;
} catch (e) { step('failed', String(e.message).slice(0, 300)); }
for (const c of children) c.kill('SIGKILL');
http.close();
rmSync(dir, { recursive: true, force: true });
if (process.argv[2]) writeFileSync(process.argv[2], `${JSON.stringify(result, null, 1)}\n`);
process.exit(code);
