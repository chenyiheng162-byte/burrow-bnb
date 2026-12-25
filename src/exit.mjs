const MOVED = new Error('moved to another Nym exit');

// The agent's way out to BNB Chain. A Nym exit can go silent while its tunnel still looks
// open, and one copy of the client can open only one tunnel. So every request gets a time
// limit, and after `limit` misses in a row another exit is opened through open(n), which
// loads a fresh copy of the client. The old one is asked again until the new one works: it may
// only have been slow, and on a bad day a new one can take minutes. The agent keeps its address
// and stays reachable meanwhile.
// After `keepMs` without a request an open exit is tried out, so that one that died while nobody
// asked is replaced before the next question.
// open(n) gives send(url, init), which can carry a close().
export function createExit({ open, timeoutMs = 25_000, limit = 2, openMs = 180_000, tries = 2, keepMs = 90_000, probe = prove, onReplace = () => {} }) {
  let n = 0;
  let misses = 0;
  let current; // the exit in use, or the promise of the first one
  let coming; // the promise of its replacement
  let working = false;
  // Opening can hang without failing, so it has a limit too.
  const opened = () => {
    let timer;
    return Promise.race([open(n), new Promise((_, no) => { timer = setTimeout(() => no(new Error('the Nym exit did not open')), openMs); })])
      .finally(() => clearTimeout(timer));
  };
  // After `tries` failures in a row it stops until somebody asks for something.
  const start = (left = tries) => {
    const mine = opened();
    current = mine;
    mine.then(() => { working = true; }, () => {
      n++;
      current = undefined;
      if (left > 1) start(left - 1);
    });
  };
  const replace = (left = tries) => {
    n++;
    const mine = opened();
    coming = mine;
    mine.then(() => {
      current.then((old) => old.close?.()).catch(() => {});
      current = mine;
      coming = undefined;
      misses = 0;
      working = true;
    }, () => { coming = undefined; if (left > 1 && !working) replace(left - 1); }); // the old one may have come back
  };
  start();
  let last = Date.now();
  const keep = setInterval(() => { if (working && Date.now() - last >= keepMs) probe(exitFetch).catch(() => {}); }, keepMs / 3);
  keep.unref?.();
  const exitFetch = async (url, init) => {
    last = Date.now();
    if (!current) start();
    const used = current;
    const send = await used;
    const until = Date.now() + timeoutMs;
    let timer;
    try {
      const res = await Promise.race([
        // The body is read here so that the limit covers a reply that stops half way.
        (async () => { const r = await send(url, init); return new Response(await r.arrayBuffer(), { status: r.status }); })(),
        new Promise((_, no) => { timer = setTimeout(() => no(new Error('no reply from the Nym exit')), timeoutMs); }),
        // While this waits, a replacement may open. Then the question goes there.
        ...(coming ? [coming.then(() => { throw MOVED; }, () => new Promise(() => {}))] : []),
      ]);
      if (used === current) { misses = 0; working = true; }
      return res;
    } catch (e) {
      if (e === MOVED) return exitFetch(url, init);
      if (used === current && ++misses >= limit) {
        working = false;
        if (!coming) { replace(); onReplace(n); }
        // One that fails at once would otherwise use up all the attempts of a question before the replacement is there.
        else await Promise.race([coming, new Promise((r) => { setTimeout(r, until - Date.now()); })]).catch(() => {});
      }
      throw e;
    } finally { clearTimeout(timer); }
  };
  return Object.assign(exitFetch, { ready: () => working, stop: () => clearInterval(keep) });
}

// All copies of the client share one thread of a Node process, and a process in which several failed can
// stay without an exit while a new one finds it at once (docs/ROUTING_REPORT.md, live-local-5). So after
// one full round of failures the agent starts again with the same address, but only while somebody is
// asking and the old exit does not answer either, and not in the first two minutes: when Nym itself is down, new processes would not help.
export const needsFreshProcess = ({ copies, failed, working, upMs, askedMsAgo }) =>
  copies > 30 || (failed >= 5 && !working && upMs > 120_000 && askedMsAgo < 180_000);

// Without its own id every tab and every copy would share one Nym identity, and the
// gateway turns the second one away. The client tries up to three exits by itself.
const options = () => ({ clientId: `burrow-exit-${crypto.randomUUID()}`, connectTimeoutMs: 40_000, iprAttemptTimeoutMs: 13_000, iprMaxAttempts: 3, dnsTimeoutMs: 20_000 });

// An exit that opened is not yet one that works, so it first has to bring back an answer from BNB Chain.
async function prove(send) {
  const res = await send('https://bsc-dataseed.bnbchain.org', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"jsonrpc":"2.0","id":1,"method":"eth_chainId","params":[]}' });
  if ((await res.json()).result !== '0x38') throw new Error('wrong answer');
}

// Opens two exits side by side, then one more every `every` ms while none has worked, and keeps
// the first that does. After a failure the next one waits a little longer each time: when Nym's API is busy
// it refuses within a second or two, and all attempts would be gone in a few seconds. Slow ones are not cut off early: an exit can need 40 s for its first answer.
// load() gives a fresh copy of Nym's tunnel client: { setup(options), send(url, init), close() }.
export function openWorkingExit(load, { first = 2, most = 5, every = 20_000, ms = 75_000, pause = 3000, log = () => {} } = {}) {
  return new Promise((yes, no) => {
    let started = 0;
    let failed = 0;
    let over = false;
    let next;
    const one = async () => {
      started++;
      let copy;
      let timer;
      const work = (async () => {
        copy = await load();
        await copy.setup(options());
        await prove(copy.send);
      })();
      try {
        await Promise.race([work, new Promise((_, late) => { timer = setTimeout(() => late(new Error('no answer in time')), ms); })]);
        if (over) throw new Error('not needed');
        over = true;
        clearInterval(next);
        yes(copy);
      } catch (e) {
        work.catch(() => {}).then(() => copy?.close()).catch(() => {});
        if (over) return;
        log(`a Nym exit did not work: ${String(e?.message ?? e).split('\n')[0].slice(0, 120)}`);
        if (++failed === most) { over = true; no(new Error('no working Nym exit found')); } else setTimeout(() => { if (!over && started < most) one(); }, pause * failed);
      } finally { clearTimeout(timer); }
    };
    for (let i = 0; i < first; i++) one();
    next = setInterval(() => { if (started < most) one(); else clearInterval(next); }, every);
  });
}
