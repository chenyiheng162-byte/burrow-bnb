// Node glue: arm the guard, load the WASM, keep the identity, open exit tunnels for outside calls.
import './state.mjs';
import diagnostics from 'node:diagnostics_channel';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { openWorkingExit } from './exit.mjs';
import { armGuard } from './guard.mjs';
import { NYM_API, gatewayOf, loadWasm, openNymNode, takesTraffic } from './nymnode.mjs';
import { loadState, saveState } from './state.mjs';

// Every host this process asks for by name, with the phase it happened in.
export const contacts = { phase: 'setup', list: [] };
diagnostics.channel('net.client.socket').subscribe(({ socket }) => {
  const phase = contacts.phase;
  const entry = { phase, target: 'unknown' };
  contacts.list.push(entry);
  socket.once('lookup', (_e, address, _f, host) => { entry.target = host; entry.address = address; });
  socket.once('connect', () => { entry.target = `${entry.target === 'unknown' ? socket.remoteAddress : entry.target}:${socket.remotePort}`; });
});

const hostOf = new Map(); // a gateway's key, which addresses contain, to its host name
// Arms the guard first, then asks the Nym API which entry gateways exist and allows those.
export async function guardProcess(opt) {
  const guard = armGuard(opt);
  let list;
  for (let i = 1; !list; i++) {
    try {
      const r = await fetch(`${NYM_API}/v1/unstable/nym-nodes/skimmed/entry-gateways/all`, { signal: AbortSignal.timeout(20_000), redirect: 'error' });
      const reply = await r.json();
      list = gatewayList(reply);
      for (const n of reply.nodes.data) hostOf.set(n?.ed25519_identity_pubkey, n?.entry?.hostname);
    } catch (e) { if (i === 4) throw new Error(`could not read the gateway list from the Nym API: ${e.cause?.message ?? e.message}`); }
  }
  guard.allow(list);
  return Object.assign(guard, { gateways: list.length });
}
export function gatewayList(reply) {
  const list = (reply?.nodes?.data ?? []).map((n) => [n?.entry?.hostname, n?.entry?.wss_port])
    .filter(([host, port]) => typeof host === 'string' && /^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z][a-z0-9-]*$/i.test(host) && Number.isInteger(port));
  if (!list.length) throw new Error('the list is empty');
  return list;
}

// The Nym client has no way to say goodbye, so its WebSockets are remembered and closed here.
const sockets = new Set();
globalThis.WebSocket = class extends globalThis.WebSocket {
  constructor(...args) { super(...args); sockets.add(this); this.addEventListener('close', () => sockets.delete(this)); }
};
export async function leave(ms = 2000) {
  await Promise.race([
    Promise.all([...sockets].map((s) => new Promise((r) => { s.addEventListener('close', r); s.close(); }))),
    new Promise((r) => setTimeout(r, ms)),
  ]);
}

// After a crash the gateway can go on believing that the old connection is alive, and it lets an
// address in only once. That passes by itself, so it is waited for and is no reason to give up the address.
const STILL_THERE = /already an open connection/i;
export async function joinWith(open, { kept = false, attempts = 4, log = () => {}, everyMs = 10_000, patienceMs = 20 * 60_000 } = {}) {
  const until = Date.now() + patienceMs;
  let told = false;
  for (let i = 1; ; ) {
    try { return await open(); } catch (e) {
      const why = String(e?.message ?? e).split('\n')[0];
      if (kept && STILL_THERE.test(why) && Date.now() < until) {
        if (!told) log('the entry gateway still has a connection for this address. Either another copy is running with the same state file, or the last one ended suddenly; waiting');
        told = true;
        await new Promise((r) => setTimeout(r, everyMs));
        continue;
      }
      log(`could not join the mixnet (try ${i} of ${attempts}): ${why}`);
      if (i++ >= attempts) throw e;
    }
  }
}

export async function startNode({ stateFile, onMessage, log = () => {} }) {
  await loadWasm(readFileSync(createRequire(import.meta.url).resolve('@nymproject/nym-client-wasm/nym_client_wasm_bg.wasm')));
  const kept = stateFile ? await loadState(stateFile, { log }) : null;
  let clientId = kept?.clientId;
  try {
    const node = await joinWith(async () => {
      // A kept address includes its gateway; a new one picks another gateway each try.
      clientId = kept?.clientId ?? `burrow-${crypto.randomUUID()}`;
      const n = await openNymNode({ clientId, gateway: kept && gatewayOf(kept.address), onMessage });
      if (kept && n.address !== kept.address) throw new Error(`came back as another address, ${n.address}`);
      if (!kept) {
        const host = hostOf.get(gatewayOf(n.address));
        const mine = [...sockets].filter((w) => host && new URL(w.url).hostname === host).at(-1);
        if (!await takesTraffic(mine)) throw new Error('that entry gateway takes hardly any data, trying another');
      }
      return n;
    }, { kept: Boolean(kept), log });
    if (stateFile && !kept) await saveState(stateFile, clientId, node.address);
    return { ...node, restored: Boolean(kept) };
  } catch (e) {
    if (kept) log(`the entry gateway in this address may be gone. If that lasts, move ${stateFile} away to start with a new address, then publish the new card`);
    throw e;
  }
}

// Loading the tunnel client under another address gives a separate copy of it. This is the client
// that @nymproject/mix-fetch wraps; its own mixFetch() always uses the first copy.
let copies = 0;
export const tunnelCopies = () => copies;
async function freshClient() {
  const m = await import(`${import.meta.resolve('@nymproject/mix-tunnel')}?copy=${copies++}`);
  return {
    setup: m.setupMixTunnel,
    close: m.disconnectMixTunnel,
    async send(url, { method = 'GET', headers = {}, body } = {}) {
      const r = await (await m.getMixTunnel()).mixFetch(String(url), { method, headers, body });
      return new Response(r.body, { status: r.status, headers: r.headers });
    },
  };
}
export const openExitTunnel = (opt) => openWorkingExit(freshClient, opt);
