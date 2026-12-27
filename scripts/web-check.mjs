// Opens the page in two separate headless Chrome profiles (muted): one becomes the agent, the
// other opens its caller link and asks for its quote, its lowest price (which has to be refused), what it knows about the caller, then a BSC wallet. Records times and what each side saw.
//   node scripts/web-check.mjs [visits] [out.json]      DEMO=<url> tests a published copy
// SHOTS=<dir> also saves screenshots; LOCAL_ONLY=1 checks only what needs no mixnet.
// CHROME=/path/to/chrome chooses the browser; without it, common Chrome/Chromium locations
// (including a Playwright Chromium) are tried, and root gets --no-sandbox automatically.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { loadavg, tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { chromeArgs, chromeStartError, findChrome } from './chrome.mjs';

const CHROME = findChrome();
if (!CHROME) throw chromeStartError(null);
const visits = Number(process.argv[2] ?? 1);
const out = process.argv[3];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let server;
let demo = process.env.DEMO;
if (!demo) {
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.wasm': 'application/wasm', '.txt': 'text/plain', '.mp4': 'video/mp4' };
  const files = new Set(readdirSync(new URL('../dist/', import.meta.url)));
  server = createServer((req, res) => {
    const name = new URL(req.url, 'http://x').pathname.slice(1) || 'index.html';
    if (!files.has(name)) { res.statusCode = 404; return res.end(); }
    res.setHeader('content-type', types[extname(name)]);
    res.end(readFileSync(new URL(`../dist/${name}`, import.meta.url)));
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  demo = `http://127.0.0.1:${server.address().port}/`;
}

const tmp = mkdtempSync(join(tmpdir(), 'burrow-web-'));
const chrome = spawn(CHROME, [...chromeArgs(), '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${tmp}`, '--mute-audio', '--disable-gpu', '--no-first-run', '--disable-background-networking', '--disable-component-update', '--disable-sync', '--no-default-browser-check', '--disable-features=OptimizationGuideModelDownloading,OptimizationHints,OptimizationTargetPrediction', '--no-proxy-server', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
let chromeStderr = '';
chrome.stderr.on('data', (d) => { chromeStderr = (chromeStderr + d).slice(-4000); });
chrome.on('error', (e) => { chromeStderr += `\n${e.message}`; });
const gone = once(chrome, 'exit').catch(() => {});
let wsUrl;
for (let i = 0; i < 480 && !wsUrl; i++) {
  await sleep(250);
  try { const [port, path] = readFileSync(join(tmp, 'DevToolsActivePort'), 'utf8').split('\n'); wsUrl = `ws://127.0.0.1:${port}${path}`; } catch { /* not yet */ }
}
if (!wsUrl) { chrome.kill(); throw chromeStartError(CHROME, chromeStderr); }
const ws = new WebSocket(wsUrl);
await once(ws, 'open');
let id = 0;
const pending = new Map();
ws.onmessage = ({ data }) => { const m = JSON.parse(data); pending.get(m.id)?.(m.error ? { error: m.error } : m.result); pending.delete(m.id); };
const send = (method, params = {}, sessionId) => new Promise((r) => { pending.set(++id, r); ws.send(JSON.stringify({ id, method, params, sessionId })); });

// A browser context is a separate profile: nothing is shared between agent and caller.
async function open(url, width = 1280, height = 800) {
  const { browserContextId } = await send('Target.createBrowserContext');
  const { targetId } = await send('Target.createTarget', { url: 'about:blank', browserContextId });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false }, sessionId);
  await send('Page.navigate', { url }, sessionId);
  const js = async (expression) => (await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId))?.result?.value;
  return {
    js,
    async until(expression, ms) { const end = Date.now() + ms; while (Date.now() < end) { const v = await js(expression); if (v) return v; await sleep(300); } return null; },
    block: async (urls) => { await send('Network.enable', {}, sessionId); await send('Network.setBlockedURLs', { urls }, sessionId); },
    async shot(name) { if (!process.env.SHOTS) return; const { data } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }, sessionId); writeFileSync(join(process.env.SHOTS, `${name}.png`), Buffer.from(data, 'base64')); },
    close: () => send('Target.disposeBrowserContext', { browserContextId }),
  };
}
const ended = (elId) => `(() => { const e = document.getElementById('${elId}'); return ['ok','fail','refused'].includes(e?.dataset.state) ? { state: e.dataset.state, text: e.textContent } : null; })()`;
const click = (elId) => `document.getElementById('${elId}').click(), true`;
const LIMIT = 8 * 60_000;

async function local() {
  const small = await open(demo, 320, 568);
  const firstButton = await small.until(`document.readyState === 'complete' && document.getElementById('ask-quote')?.getBoundingClientRect().bottom`, 20_000);
  await small.close();
  const p = await open(demo, 390, 844);
  const r = { smallScreen: firstButton > 0 && firstButton <= 568, firstButton };
  r.ready = Boolean(await p.until(`document.getElementById('start').disabled === false`, 120_000));
  await p.shot('phone-first');
  const press = async (id) => { await p.js(click(id)); await sleep(300); return p.js(`({ state: document.getElementById('practice-status').dataset.state, text: document.getElementById('practice-status').textContent })`); };
  await p.js(`document.getElementById('say-quote').value = 'My own words.', true`);
  r.practiceQuote = await press('ask-quote');
  r.practiceRefused = await press('ask-lowest');
  await p.shot('phone-practice');
  await p.js(click('bypass'));
  r.bypass = await p.until(ended('check-status'), 20_000);
  await p.js(click('replay'));
  r.replay = await p.until(ended('replay-status'), 20_000);
  r.overflow = await p.js('document.documentElement.scrollWidth > innerWidth');
  await sleep(700);
  await p.shot('phone-replay');
  await p.close();
  const d = await open(demo);
  await d.until(`document.getElementById('start').disabled === false`, 120_000);
  await d.shot('desktop-first');
  await d.close();
  // On a network that blocks Nym the page has to say so soon and offer the recording, not leave the visitor waiting.
  const b = await open(demo, 375, 812);
  await b.block(['*nymtech.net*', 'wss://*']);
  await b.until(`document.getElementById('start').disabled === false`, 120_000);
  await b.js(click('start'));
  r.blockedOffer = await b.until(`document.getElementById('slow').hidden ? null : document.getElementById('slow').textContent`, 60_000);
  await b.shot('phone-blocked');
  await b.js(click('replay')); // the one recorded-run button, moved into the slow box
  r.blockedReplay = (await b.until(ended('replay-status'), 20_000))?.state;
  await b.close();
  return r;
}

async function visit() {
  const r = { at: new Date().toISOString(), load: +loadavg()[0].toFixed(1) };
  const agent = await open(demo);
  let caller;
  try {
    if (!await agent.until(`document.getElementById('start').disabled === false`, 120_000)) return { ...r, outcome: 'page did not get ready' };
    let t = Date.now();
    await agent.js(click('start'));
    const up = await agent.until(ended('status'), LIMIT);
    r.agentUpMs = Date.now() - t;
    if (up?.state !== 'ok') return { ...r, outcome: 'agent did not start', text: up?.text };
    await agent.shot('desktop-agent');
    caller = await open(await agent.js(`document.getElementById('link').href`));
    await caller.until(`document.getElementById('status').dataset.state === 'idle' && document.getElementById('status').textContent.startsWith('Ready') && !document.getElementById('caller-side').hidden`, 120_000);
    const ask = (what) => caller.js(`(() => { const s = document.getElementById('tool'); s.value = '${what}'; s.onchange(); document.getElementById('send').click(); return true; })()`);
    t = Date.now();
    await ask('quote');
    const first = await caller.until(ended('call-status'), LIMIT);
    r.answerMs = Date.now() - t; // includes the caller joining the mixnet
    r.first = first?.state === 'ok' ? 'answered' : 'no answer';
    r.firstText = first?.text;
    await caller.shot('desktop-caller-first');
    for (const what of ['lowest', 'me']) {
      t = Date.now();
      await ask(what);
      const e = await caller.until(ended('call-status'), LIMIT);
      r[what] = { state: e?.state, ms: Date.now() - t, text: e?.text };
      await caller.shot(`desktop-caller-${what}`);
    }
    await ask('wallet');
    t = Date.now();
    const got = await caller.until(ended('call-status'), LIMIT);
    r.chainMs = Date.now() - t;
    await sleep(700);
    await caller.shot('desktop-caller');
    r.outcome = got?.state === 'ok' ? 'answered' : 'no answer';
    r.text = got?.text;
    const callerAddress = await caller.js('burrow.state().callerAddress');
    const seen = await agent.js('JSON.stringify(burrow.state().seenByAgent)');
    r.agentSaw = JSON.parse(seen ?? '[]');
    r.callerAddressReachedAgent = Boolean(callerAddress && seen.includes(callerAddress));
    if (r.outcome !== 'answered' || r.answerMs > 30_000 || r.chainMs > 60_000) r.agentLog = await agent.js(`document.getElementById('log').textContent`);
    return r;
  } finally { await agent.close(); await caller?.close(); }
}

const results = { demo: process.env.DEMO ?? 'dist/ of this commit', local: await local(), visits: [] };
console.log(JSON.stringify(results.local));
if (!process.env.LOCAL_ONLY) for (let i = 0; i < visits; i++) {
  results.visits.push(await visit());
  console.log(JSON.stringify(results.visits.at(-1)));
  if (out) writeFileSync(out, `${JSON.stringify(results, null, 1)}\n`);
}
ws.close();
chrome.kill();
await gone;
server?.close();
// Chrome's helper processes can still be writing to the profile after the browser has exited.
// A temporary directory left behind is not a failed check.
try { rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch (e) { console.error(`left ${tmp} behind: ${e.code}`); }
const l = results.local;
process.exit(l.smallScreen && l.ready && l.bypass?.state === 'ok' && l.replay?.state === 'ok' && l.blockedOffer && l.blockedReplay === 'ok' && !l.overflow && l.practiceQuote?.text.includes('My own words.') && l.practiceRefused?.state === 'refused' ? 0 : 1);
