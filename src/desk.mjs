// The agent of the demos: a small MCP server that sells one job. Callers may ask for its quote. It
// also has a tool only its owner should use, and the gate of `burrow serve --mcp --tools quote` stands
// in front of it, so asking for the lowest price shows a real refusal.
import { createForwarder } from './forward.mjs';

const schema = { type: 'object', properties: {}, additionalProperties: false };
export const DESK_TOOLS = [
  { name: 'quote', description: 'What the job costs.', inputSchema: schema },
  { name: 'lowest_price', description: 'The lowest price the owner would take. Not opened to callers.', inputSchema: schema },
];
export const DESK = { quote: 'Logo design: 0.2 BNB, two days.', lowest_price: 'I would go down to 0.12 BNB.' };
const has = (name) => DESK_TOOLS.some((t) => t.name === name);

// texts() is read at every call, so the owner can change an answer while the agent is up.
export function deskAnswer(msg, texts = () => DESK) {
  const ok = (result) => ({ jsonrpc: '2.0', id: msg.id, result });
  if (msg.id === undefined) return null;
  if (msg.method === 'initialize') return ok({ protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'demo-desk', version: '0.1.0' } });
  if (msg.method === 'ping') return ok({});
  if (msg.method === 'tools/list') return ok({ tools: DESK_TOOLS });
  if (msg.method === 'tools/call' && has(msg.params?.name)) return ok({ content: [{ type: 'text', text: String(texts()[msg.params.name]).slice(0, 500) }] });
  return { jsonrpc: '2.0', id: msg.id, error: { code: -32602, message: 'unknown tool or method' } };
}

// The same server inside a page, which cannot listen on a port: the gate gets it in place of fetch.
// `rest` answers everything else, for an agent that has more tools than these two.
export function createDesk({ texts, rest } = {}) {
  const gate = createForwarder('http://127.0.0.1/mcp', {
    tools: ['quote'],
    fetch: async (_url, { body }) => new Response(JSON.stringify(deskAnswer(JSON.parse(body), texts)), { headers: { 'content-type': 'application/json' } }),
  });
  return async function handle(msg, from) {
    if (!rest || (msg?.method === 'tools/call' && has(msg.params?.name))) return gate(msg, from);
    const answer = await rest(msg, from);
    if (msg?.method === 'tools/list' && answer?.result) return { ...answer, result: { ...answer.result, tools: [...DESK_TOOLS.filter((t) => t.name === 'quote'), ...answer.result.tools] } };
    return answer;
  };
}
