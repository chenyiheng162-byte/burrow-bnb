// One end of an end-to-end Nym conversation, on top of Nym's own WASM client.
// Same file in Node and in the browser. A message sent with `ask` carries single
// use reply blocks (SURBs), so the other side can answer without an address.
import init, { NymClient } from '@nymproject/nym-client-wasm';

export const NYM_API = 'https://validator.nymtech.net/api';
export const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}\.[1-9A-HJ-NP-Za-km-z]{32,44}@[1-9A-HJ-NP-Za-km-z]{32,44}$/;

let wasm;
export async function loadWasm(source) {
  wasm ??= await init({ module_or_path: source });
  return wasm;
}

const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
export function base58(bytes) {
  let n = 0n;
  let out = '';
  for (const b of bytes) n = n * 256n + BigInt(b);
  for (; n; n /= 58n) out = ALPHABET[Number(n % 58n)] + out;
  for (const b of bytes) { if (b) break; out = '1' + out; }
  return out;
}

// @nymproject/nym-client-wasm 1.4.1 hands the sender tag over as an object with no
// text form, while send_reply() wants it in base58. The object points at a
// wasm-bindgen cell: four bytes of borrow flag, then the 16 byte tag. The package
// version is pinned for this reason, and a flag that is not zero stops us.
export function tagText(tag, memory) {
  const at = tag.__wbg_ptr;
  const view = new DataView(memory.buffer, at, 20);
  if (!at || view.getUint32(0, true) !== 0) throw new Error('unexpected sender tag layout; is nym-client-wasm still 1.4.1?');
  return base58(new Uint8Array(memory.buffer.slice(at + 4, at + 20)));
}

const withTimeout = (p, ms, what) => {
  let t;
  return Promise.race([p, new Promise((_, no) => { t = setTimeout(() => no(new Error(`${what}: no answer in ${ms / 1000} s`)), ms); })])
    .finally(() => clearTimeout(t));
};

// Nym's client sends about 120 KB a second, cover traffic included, and picks its entry gateway at random. Some
// gateways accept the connection and then hardly take anything: megabytes pile up in the WebSocket and every
// question waits behind them. So a new client is watched for a moment, and dropped if that queue only grows.
export async function takesTraffic(socket, { ms = 3000, limit = 100_000 } = {}) {
  if (!socket) return true;
  await new Promise((r) => { setTimeout(r, ms); });
  if (socket.bufferedAmount < limit) return true;
  socket.close();
  return false;
}

// onMessage(bytes, tag): tag is base58 text when the sender allows a reply, else undefined.
// The entry gateway is part of the address, and the client picks a new one on every start
// unless told otherwise, so keeping an address means passing the same clientId and gateway.
export const gatewayOf = (address) => address.split('@')[1];
export async function openNymNode({ clientId, gateway, onMessage, timeoutMs = 90_000 }) {
  if (!wasm) throw new Error('call loadWasm() first');
  const client = await withTimeout(new NymClient((bytes, tag) => {
    let text;
    if (tag) { text = tagText(tag, wasm.memory); tag.free(); }
    onMessage(bytes.slice(), text);
  }, { clientId, nymApiUrl: NYM_API, forceTls: true, ...(gateway && { preferredGateway: gateway }) }), timeoutMs, 'joining the mixnet');
  return {
    address: client.selfAddress(),
    ask: (bytes, recipient, surbs = 10) => client.send_anonymous_message(bytes, recipient, surbs),
    reply: (bytes, tag) => client.send_reply(bytes, tag),
    tell: (bytes, recipient) => client.send_regular_message(bytes, recipient),
  };
}
