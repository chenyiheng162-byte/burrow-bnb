// Puts an MCP server you already run on this machine behind the Nym address
// (streamable HTTP). Loopback only: anything else would leave the machine in clear.
export function createForwarder(target, { fetch = globalThis.fetch, maxSessions = 200 } = {}) {
  const url = new URL(target);
  if (url.protocol !== 'http:' || !['127.0.0.1', '[::1]'].includes(url.hostname) || url.username || url.password) {
    throw new Error('--mcp must be http://127.0.0.1:<port>/... : another host would be reached in clear');
  }
  const sessions = new Map(); // caller tag -> MCP session id, so callers never share one
  return async function handle(msg, { caller }) {
    const headers = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
    if (sessions.has(caller) && msg?.method !== 'initialize') headers['mcp-session-id'] = sessions.get(caller);
    const res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(msg), redirect: 'error', signal: AbortSignal.timeout(120_000) });
    const sid = res.headers.get('mcp-session-id');
    if (sid) {
      sessions.delete(caller);
      sessions.set(caller, sid);
      if (sessions.size > maxSessions) sessions.delete(sessions.keys().next().value);
    }
    const text = await res.text();
    if (msg?.id === undefined) return null;
    if ((res.headers.get('content-type') ?? '').includes('text/event-stream')) {
      for (const event of text.split(/\r?\n\r?\n/)) {
        const data = event.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trimStart()).join('\n');
        if (!data) continue;
        const m = JSON.parse(data);
        if (m.id === msg.id && ('result' in m || 'error' in m)) return m;
      }
      throw new Error('the local MCP server sent no answer');
    }
    try { return JSON.parse(text); } catch { throw new Error(`the local MCP server answered HTTP ${res.status}`); }
  };
}
