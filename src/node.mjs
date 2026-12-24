// Node glue: arm the guard, load the WASM, keep the identity, open exit tunnels for outside calls.
import './state.mjs';
import diagnostics from 'node:diagnostics_channel';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { openWorkingExit } from './exit.mjs';
import { armGuard } from './guard.mjs';
import { NYM_API, gatewayOf, loadWasm, openNymNode } from './nymnode.mjs';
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

// Arms the guard first, then asks the Nym API which entry gateways exist and allows those.
export async function guardProcess(opt) {
  const guard = armGuard(opt);
  let list;
  for (let i = 1; !list; i++) {
    try {
      const r = await fetch(`${NYM_API}/v1/unstable/nym-nodes/skimmed/entry-gateways/all`, { signal: AbortSignal.timeout(20_000), redirect: 'error' });
      list = gatewayList(await r.json());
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

export async function startNode({ stateFile, onMessage, attempts = 4, log = () => {} }) {
  await loadWasm(readFileSync(createRequire(import.meta.url).resolve('@nymproject/nym-client-wasm/nym_client_wasm_bg.wasm')));
  const kept = stateFile ? await loadState(stateFile) : null;
  for (let i = 1; ; i++) {
    // A kept address includes its gateway; a new one picks another gateway each try.
    const clientId = kept?.clientId ?? `burrow-${crypto.randomUUID()}`;
    try {
      const node = await openNymNode({ clientId, gateway: kept && gatewayOf(kept.address), onMessage });
      if (kept && node.address !== kept.address) throw new Error(`came back as another address, ${node.address}`);
      if (stateFile && !kept) await saveState(stateFile, clientId, node.address);
      return { ...node, restored: Boolean(kept) };
    } catch (e) {
      log(`could not join the mixnet (try ${i} of ${attempts}): ${String(e?.message ?? e).split('\n')[0]}`);
      if (i >= attempts) {
        if (kept) log(`the entry gateway in this address may be gone. If that lasts, move ${stateFile} away to start with a new address, then publish the new card`);
        throw e;
      }
    }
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
