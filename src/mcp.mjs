// The built-in agent: a small MCP server with BNB Chain tools. Every outside request it
// makes uses the `fetch` it is given, which is the mixnet one.
import { CHAINS, broadcast, checkTestnetTx, walletStatus } from './bnb.mjs';
import { lookupAgent } from './registry.mjs';
import { createMixRpc } from './transport.mjs';

// A caller waits 180 s. The exit has its own limit per request, so a wait for a new exit does not use up an attempt.
const ANSWER_MS = 165_000;

const chain = { type: 'string', enum: Object.keys(CHAINS), description: 'BNB Chain network' };
const schema = (properties) => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
export const TOOLS = [
  { name: 'who_am_i', description: 'Everything this agent received from you: a random tag and your message, word for word. Answered inside the mixnet, so it is the quickest question.', inputSchema: schema({}) },
  { name: 'wallet_status', description: 'Latest block, BNB balance and (on BSC) USDT and USDC balances of an address.', inputSchema: schema({ chain, address: { type: 'string' } }) },
  { name: 'tx_status', description: 'Whether a transaction is in a block, and whether it succeeded.', inputSchema: schema({ chain, hash: { type: 'string' } }) },
  { name: 'find_agent', description: 'Read an ERC-8004 agent card from the BNB Chain registry.', inputSchema: schema({ chain: { type: 'string', enum: ['bsc', 'bsc-testnet'] }, agent_id: { type: 'string', pattern: '^[0-9]+$' } }) },
  { name: 'relay_testnet_tx', description: 'Relay a transaction you already signed for BSC testnet (chain 97). Never send a key.', inputSchema: schema({ raw_tx: { type: 'string' } }) },
  { name: 'exit_ip', description: 'The IP address an outside web service sees when this agent calls it.', inputSchema: schema({}) },
];

export function createBnbAgent({ fetch, onAttempt }) {
  if (typeof fetch !== 'function') throw new TypeError('createBnbAgent: pass the mixnet fetch explicitly');
  const rpcs = {};
  const rpc = (name) => {
    if (!Object.hasOwn(CHAINS, name)) throw new Error('unknown chain');
    return rpcs[name] ??= createMixRpc({ endpoints: CHAINS[name].endpoints, fetch, timeoutMs: ANSWER_MS, totalMs: ANSWER_MS, attempts: 6, onAttempt });
  };
  const run = {
    // `caller` is all that the mixnet hands over: a random tag that stays the same while the caller keeps its identity.
    // `received` is the message itself, so that the answer shows what arrived instead of claiming it.
    who_am_i: async (_a, { caller, received }) => ({ you_are: caller ?? 'unknown', all_i_received: received ?? 'unknown', bnb_chain_exit: fetch.ready && !fetch.ready() ? 'still opening' : 'open' }),
    wallet_status: (a) => walletStatus(rpc(a.chain), a.chain, a.address),
    async tx_status(a) {
      if (!/^0x[0-9a-fA-F]{64}$/.test(a.hash)) throw new Error('not a transaction hash');
      const r = await rpc(a.chain).request({ method: 'eth_getTransactionReceipt', params: [a.hash] });
      return r ? { found: true, block: Number(r.blockNumber), success: r.status === '0x1' } : { found: false };
    },
    find_agent(a) {
      if (!/^[0-9]{1,30}$/.test(a.agent_id)) throw new Error('not an agent id');
      return lookupAgent(rpc(a.chain), a.chain, a.agent_id);
    },
    async relay_testnet_tx(a) { return { hash: await broadcast(rpc('bsc-testnet'), checkTestnetTx(a.raw_tx).raw), relayed: true }; },
    async exit_ip() {
      for (let i = 1; ; i++) {
        try {
          const r = await fetch('https://api.ipify.org?format=json');
          const ip = r.ok ? (await r.json())?.ip : undefined;
          // A missing address must not pass as one: "undefined" differs from every IP and would read as a Nym exit.
          if (typeof ip !== 'string' || !ip) throw new Error(`api.ipify.org gave no IP address (HTTP ${r.status})`);
          return { ip };
        } catch (e) { if (i === 3) throw e; }
      }
    },
  };
  // One JSON-RPC message in, one out (null for a notification).
  return async function handle(msg, from = {}) {
    const ok = (result) => ({ jsonrpc: '2.0', id: msg.id, result });
    const bad = (code, message) => ({ jsonrpc: '2.0', id: msg?.id ?? null, error: { code, message } });
    if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return bad(-32600, 'not a JSON-RPC request');
    if (msg.id === undefined) return null;
    switch (msg.method) {
      case 'initialize': return ok({ protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'burrow-bnb', version: '0.1.0' } });
      case 'ping': return ok({});
      case 'tools/list': return ok({ tools: TOOLS });
      case 'tools/call': {
        const { name, arguments: args = {} } = msg.params ?? {};
        const tool = TOOLS.find((t) => t.name === name);
        if (!tool) return bad(-32602, 'unknown tool');
        const want = tool.inputSchema.required;
        if (!args || typeof args !== 'object' || Object.keys(args).some((k) => !want.includes(k)) || want.some((k) => typeof args[k] !== 'string')) return bad(-32602, `arguments must be strings: ${want.join(', ') || 'none'}`);
        try {
          const out = await run[name](args, from);
          return ok({ content: [{ type: 'text', text: JSON.stringify(out) }], structuredContent: out });
        } catch (e) {
          return ok({ content: [{ type: 'text', text: String(e.message).split('\n')[0].slice(0, 300) }], isError: true });
        }
      }
      default: return bad(-32601, 'method not found');
    }
  };
}
