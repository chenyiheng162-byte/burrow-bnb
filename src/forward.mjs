// Puts an MCP server you already run on this machine behind the Nym address
// (streamable HTTP). Loopback only: anything else would leave the machine in clear.
// Whoever has the address can call it, so the owner says which tools are open: a list of names, or 'all'
// for everything the server offers, its resources and prompts included.
const ALWAYS = new Set(['initialize', 'ping', 'tools/list', 'notifications/initialized', 'notifications/cancelled']);
export function createForwarder(target, { tools, fetch = globalThis.fetch } = {}) {
  const url = new URL(target);
  if (url.protocol !== 'http:' || !['127.0.0.1', '[::1]'].includes(url.hostname) || url.username || url.password) {
    throw new Error('--mcp must be http://127.0.0.1:<port>/... : another host would be reached in clear');
  }
  if (tools !== 'all' && !(Array.isArray(tools) && tools.length && tools.every((t) => typeof t === 'string' && t))) {
    throw new Error('say which tools strangers may call: --tools name,name (or --tools all)');
  }
  const open = tools === 'all' ? null : new Set(tools);
  return async function handle(msg, from) {
    if (!msg || typeof msg !== 'object' || Array.isArray(msg) || typeof msg.method !== 'string') return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'not a JSON-RPC request' } };
    if (open && !ALWAYS.has(msg.method) && !(msg.method === 'tools/call' && open.has(msg.params?.name))) {
      return msg.id === undefined ? null : { jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'not open to callers of this agent' } };
    }
    const headers = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
    if (from.session && msg.method !== 'initialize') headers['mcp-session-id'] = from.session;
    let res;
    let text;
    try {
      res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(msg), redirect: 'error', signal: AbortSignal.timeout(120_000) });
      from.session = res.headers.get('mcp-session-id') ?? from.session; // the caller keeps it, not this process
      text = await res.text();
    } catch (e) { // fetch alone only says "fetch failed", which the caller would read as the mixnet failing
      throw new Error(e.name === 'TimeoutError' ? 'the local MCP server did not answer in 120 s' : 'the local MCP server could not be reached');
    }
    if (msg.id === undefined) return null;
    const answer = pick(text, res, msg.id);
    if (open && msg.method === 'tools/list' && Array.isArray(answer.result?.tools)) answer.result.tools = answer.result.tools.filter((t) => open.has(t?.name));
    return answer;
  };
}

function pick(text, res, id) {
  if ((res.headers.get('content-type') ?? '').includes('text/event-stream')) {
    for (const event of text.split(/\r?\n\r?\n/)) {
      const data = event.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trimStart()).join('\n');
      if (!data) continue;
      let m;
      try { m = JSON.parse(data); } catch { continue; } // a keep-alive or other text that is not JSON-RPC
      if (m.id === id && ('result' in m || 'error' in m)) return m;
    }
    throw new Error('the local MCP server sent no answer');
  }
  let m;
  try { m = JSON.parse(text); } catch { throw new Error(`the local MCP server answered HTTP ${res.status}`); }
  // A server that refuses a request as a whole (a session it no longer knows, say) answers with id null.
  // Passed on like that, the caller's MCP client would never match it and would wait for its own timeout.
  if (m?.error && m.id === null) return { ...m, id };
  if (m?.id === id && ('result' in m || 'error' in m)) return m;
  throw new Error(`the local MCP server answered HTTP ${res.status} without an answer to this request`);
}
