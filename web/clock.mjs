// A browser slows the timers of a tab in the background, after five minutes to about one a minute, and
// Nym's client paces its packets with timers: an agent left alone then needed 109 s for an answer. Timers
// inside a worker are not slowed, so this page's timers wait there. Import it before anything else.
const code = `const t = new Map();
onmessage = ({ data: [id, ms, again] }) => {
  if (ms === null) { clearTimeout(t.get(id)); clearInterval(t.get(id)); t.delete(id); return; }
  t.set(id, again ? setInterval(() => postMessage(id), ms) : setTimeout(() => { t.delete(id); postMessage(id); }, ms));
};`;
export function workerTimers(scope, worker) {
  const jobs = new Map();
  let next = 1e9; // far from the browser's own ids, which still have to be cleared the usual way
  worker.onmessage = ({ data: id }) => {
    const job = jobs.get(id);
    if (!job) return; // cleared while the message was on its way
    if (!job.again) jobs.delete(id);
    job.run();
  };
  const set = (again) => (fn, ms = 0, ...args) => {
    const id = next++;
    jobs.set(id, { again, run: () => fn(...args) });
    worker.postMessage([id, Math.max(0, Number(ms) || 0), again]);
    return id;
  };
  const clear = (native) => (id) => { if (jobs.delete(id)) worker.postMessage([id, null]); else native.call(scope, id); };
  const { clearTimeout, clearInterval } = scope;
  Object.assign(scope, { setTimeout: set(false), setInterval: set(true), clearTimeout: clear(clearTimeout), clearInterval: clear(clearInterval) });
}
if (globalThis.document) workerTimers(globalThis, new Worker(URL.createObjectURL(new Blob([code], { type: 'text/javascript' }))));
