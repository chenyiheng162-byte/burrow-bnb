// The small request/answer protocol between a caller and an agent. Mixnet messages
// can be slow, lost or arrive twice, so a caller repeats the same request id and
// the agent runs each id once and repeats the stored answer. `session` is text the agent asked
// the caller to bring back; the caller keeps it, so it survives a restart of the agent.
const enc = new TextEncoder();
const dec = new TextDecoder();
export const LIMITS = { request: 64 * 1024, answer: 256 * 1024 };

export const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
export const pack = (msg) => enc.encode(JSON.stringify({ v: 1, ...msg }));
export function unpack(bytes, limit) {
  if (bytes.length > limit) return null;
  try {
    const m = JSON.parse(dec.decode(bytes));
    return m && m.v === 1 && typeof m.id === 'string' && /^[0-9a-f]{32}$/.test(m.id) ? m : null;
  } catch { return null; }
}

const sessionText = (s) => (typeof s === 'string' && /^[\x21-\x7e]{1,256}$/.test(s) ? s : undefined);

// Agent side. handle(body, from) answers one request. `from` is { caller, received, session }: the
// sender tag, the message exactly as it arrived, and the session, which handle may set.
export function createAnswerer({ handle, reply, log = () => {}, concurrency = 4, queue = 32, perCaller = 8, remember = 500 }) {
  const answers = new Map(); // caller + id -> { bytes } once done, {} while running
  const active = new Map(); // caller -> running or queued
  const waiting = [];
  let running = 0;
  const send = async (bytes, caller) => {
    try { await reply(bytes, caller); } catch (e) { log({ event: 'reply-failed', caller, error: String(e?.message ?? e) }); }
  };
  const pump = () => {
    while (running < concurrency && waiting.length) {
      running++;
      waiting.shift()().finally(() => { running--; pump(); });
    }
  };
  return function onMessage(bytes, caller) {
    if (!caller) return; // no reply blocks: nobody to answer (our own health pings land here too)
    const m = unpack(bytes, LIMITS.request);
    if (!m) { log({ event: 'ignored', caller, bytes: bytes.length }); return; }
    const key = `${caller}:${m.id}`;
    const known = answers.get(key);
    if (known) { if (known.bytes) { log({ event: 'repeated', caller, id: m.id }); send(known.bytes, caller); } return; }
    if (waiting.length >= queue || (active.get(caller) ?? 0) >= perCaller) {
      log({ event: 'busy', caller, id: m.id });
      send(pack({ id: m.id, error: 'agent is busy, try again later' }), caller);
      return;
    }
    const slot = {};
    answers.set(key, slot);
    // Only finished answers are dropped, so a running request can never be started twice.
    for (const [k, v] of answers) { if (answers.size <= remember) break; if (v.bytes) answers.delete(k); }
    active.set(caller, (active.get(caller) ?? 0) + 1);
    waiting.push(async () => {
      const started = Date.now();
      const from = { caller, received: dec.decode(bytes), session: sessionText(m.session) };
      let out;
      try { const body = await handle(m.body, from) ?? null; out = pack({ id: m.id, body, session: from.session }); } catch (e) { out = pack({ id: m.id, error: String(e?.message ?? e).slice(0, 500) }); }
      if (out.length > LIMITS.answer) out = pack({ id: m.id, error: 'the answer is too large for the mixnet' });
      slot.bytes = out;
      const left = active.get(caller) - 1;
      if (left) active.set(caller, left); else active.delete(caller);
      log({ event: 'answered', caller, id: m.id, bytes: out.length, ms: Date.now() - started });
      await send(out, caller);
    });
    pump();
  };
}

// Caller side. ask(bytes) sends to the agent with reply blocks attached.
export function createCaller({ ask, resendMs = 25_000, timeoutMs = 180_000, onSend = () => {} }) {
  const open = new Map();
  let session;
  return {
    onMessage(bytes) {
      const m = unpack(bytes, LIMITS.answer);
      const p = m && open.get(m.id); // the id is random and went only to the agent, so a stranger cannot guess it
      if (!p) return;
      session = sessionText(m.session) ?? session;
      if (typeof m.error === 'string') p.no(new Error(`agent: ${m.error}`)); else p.yes(m.body);
    },
    async call(body) {
      const id = newId();
      const bytes = pack({ id, body, session });
      if (bytes.length > LIMITS.request) throw new Error('the request is too large for the mixnet');
      let again; let end;
      try {
        return await new Promise((yes, no) => {
          open.set(id, { yes, no });
          let n = 0;
          const go = () => { onSend(++n, bytes); Promise.resolve(ask(bytes)).catch(() => {}); }; // a failed send is retried by the timer
          again = setInterval(go, resendMs);
          end = setTimeout(() => no(new Error(`no answer through the mixnet in ${Math.round(timeoutMs / 1000)} s (${n} sends)`)), timeoutMs);
          go();
        });
      } finally { clearInterval(again); clearTimeout(end); open.delete(id); }
    },
  };
}
