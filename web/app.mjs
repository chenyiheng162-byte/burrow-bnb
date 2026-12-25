import './clock.mjs';
import qrcode from 'qrcode-generator';
import { ADDRESS, gatewayOf, loadWasm, openNymNode } from '../src/nymnode.mjs';
import { createAnswerer, createCaller } from '../src/wire.mjs';
import { createBnbAgent } from '../src/mcp.mjs';
import { createExit, openWorkingExit } from '../src/exit.mjs';

const $ = (id) => document.getElementById(id);
const log = (s) => { $('log').textContent += `${new Date().toISOString().slice(11, 19)} ${s}\n`; };
const box = (id, state, text) => { $(id).dataset.state = state; $(id).textContent = text; log(text); };
const secs = (ms) => `${(ms / 1000).toFixed(1)} s`;
const short = (e) => String(e?.message ?? e).split('\n')[0].slice(0, 200);
const rows = (id, list) => $(id).replaceChildren(...list.flatMap(([k, v]) => {
  const dt = document.createElement('dt'); const dd = document.createElement('dd');
  dt.textContent = k; dd.textContent = v;
  return [dt, dd];
}));

const TOOLS = {
  me: { name: 'who_am_i', label: null, args: () => ({}) },
  wallet: { name: 'wallet_status', label: 'Wallet address', value: '0x000000000000000000000000000000000000dEaD', args: (v) => ({ chain: 'bsc', address: v }) },
  tx: { name: 'tx_status', label: 'Transaction hash', value: '0x0159c156b455e9cf2971d325d14646d0e0feb2090ecc53eafdbadf71e8d4aebf', args: (v) => ({ chain: 'bsc-testnet', hash: v }) },
  ip: { name: 'exit_ip', label: null, args: () => ({}) },
  agent: { name: 'find_agent', label: 'Agent id', value: '1', args: (v) => ({ chain: 'bsc', agent_id: v }) },
};

let target; // the agent's Nym address
let caller; // promise of the calling end
let callerAddress;
let lastSent; // the message as this page sent it
const seenByAgent = []; // filled only when the agent runs in this tab

// When Nym is slow or the network blocks it, say so early and offer the recording, instead of a wait of minutes.
const SLOW_MS = 25_000;
function offerRecording(afterId, text) {
  $('slow').firstElementChild.textContent = text;
  $(afterId).after($('slow'));
  $('slow').hidden = false;
}
function watchSlow(afterId, text) {
  const timer = setTimeout(() => offerRecording(afterId, text), SLOW_MS);
  return () => { clearTimeout(timer); $('slow').hidden = true; };
}

// An agent keeps its address when its tab is reloaded. A caller is somebody new every time.
async function join(label, onMessage) {
  const kept = label === 'agent' && JSON.parse(sessionStorage.getItem('burrow-agent') ?? 'null');
  for (let i = 1; ; i++) {
    const clientId = kept ? kept.clientId : `burrow-${label}-${crypto.randomUUID()}`;
    try {
      const node = await openNymNode({ clientId, gateway: kept ? kept.gateway : undefined, onMessage, timeoutMs: 60_000 });
      if (label === 'agent') sessionStorage.setItem('burrow-agent', JSON.stringify({ clientId, gateway: gatewayOf(node.address) }));
      return node;
    } catch (e) {
      log(`${label}: could not join the mixnet (${short(e)}), try ${i} of 4`);
      if (i === 4 && kept) sessionStorage.removeItem('burrow-agent');
      if (i === 4) throw new Error('The mixnet did not let us in after four tries. Nothing was sent in clear. Either this network blocks Nym, or Nym itself has trouble right now. Try a phone connection, or come back later.');
      await new Promise((r) => setTimeout(r, 2000 * i)); // a busy Nym API needs a moment
    }
  }
}

// Downloaded once; each blob address loads as a separate copy of the client.
let exitFile;
async function freshClient() {
  exitFile ??= fetch('exit.js').then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.blob(); });
  let file;
  try { file = await exitFile; } catch (e) { exitFile = undefined; throw e; }
  const url = URL.createObjectURL(new Blob([file], { type: 'text/javascript' }));
  try { return (await import(url)).copy; } finally { URL.revokeObjectURL(url); }
}

function openCaller() {
  caller ??= (async () => {
    let c;
    const node = await join('caller', (bytes) => c.onMessage(bytes));
    callerAddress = node.address;
    c = createCaller({ ask: (bytes) => node.ask(bytes, target), onSend: (n, bytes) => { lastSent = new TextDecoder().decode(bytes); if (n > 1) box('call-status', 'busy', `No answer yet, sending the same question again (${n}).${$('tool').value === 'me' ? '' : ' The way out to BNB Chain is slow right now; this can take up to three minutes.'}`); } });
    return c;
  })();
  caller.catch(() => { caller = undefined; }); // let the next press try again
  return caller;
}

async function callTool(name, args) {
  const c = await openCaller();
  const started = Date.now();
  const m = await c.call({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
  const text = m?.error?.message ?? m?.result?.content?.[0]?.text ?? '';
  if (m?.error || m?.result?.isError) throw new Error(`The agent answered with an error: ${text}`);
  return { text, ms: Date.now() - started };
}

// The answers are JSON for programs; this is the same thing for people. Text from the agent is only ever shown as text.
const amount = (s) => Number(s).toLocaleString('en-US', { maximumFractionDigits: 4 });
function readable(name, text) {
  try {
    const a = JSON.parse(text);
    if (name === 'who_am_i') return `You are ${a.you_are}. That is a random tag, and with your message it is all I received.`;
    if (name === 'wallet_status') return `${a.address} on ${a.chain === 'bsc' ? 'BSC' : a.chain}, block ${a.block}: ${[['BNB', a.native], ...Object.entries(a.tokens)].map(([k, v]) => `${amount(v)} ${k}`).join(', ')}.`;
    if (name === 'tx_status') return a.found ? `In block ${a.block}, ${a.success ? 'succeeded' : 'failed'}.` : 'Not found on that chain.';
    if (name === 'exit_ip') return `The outside world sees ${a.ip} when I ask. That is a Nym exit.`;
    if (name === 'find_agent') return `Agent ${a.agentId}, "${a.name}", owner ${a.owner}. ${a.address ? `Nym address ${a.address}.` : 'It has no Nym address.'}`;
  } catch { /* shown as it came */ }
  return text;
}

function showCaller(address, note) {
  target = address;
  $('target').textContent = `nym:${address}`;
  $('caller-side').hidden = false;
  box('call-status', 'idle', note);
}

function showLearned({ kind, agent, call }) {
  $('result').hidden = false;
  $('result-kind').textContent = kind;
  rows('agent-saw', agent);
  rows('caller-saw', call);
  $('result').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

$('start').onclick = async () => {
  $('start').disabled = true;
  const settled = watchSlow('status', 'Still joining. Some networks block Nym. You can watch a recorded run while this goes on.');
  try {
    box('status', 'busy', 'Joining the Nym mixnet. This usually takes 5 to 60 seconds.');
    const started = Date.now();
    let answer;
    const viaExit = createExit({
      limit: 1,
      onReplace: () => { log('agent: that exit did not answer in time; opening another and asking it again meanwhile'); },
      open: async () => {
        const exit = await openWorkingExit(freshClient, { log: (s) => log(`agent: ${s}`) });
        log('agent: a working exit tunnel is open');
        return Object.assign((...a) => exit.send(...a), { close: () => exit.close() });
      },
    });
    const mcp = createBnbAgent({ fetch: viaExit, onAttempt: (a) => log(`agent: ${a.method} to ${new URL(a.url).host} through a Nym exit: ${a.ok ? 'ok' : a.error} (${secs(a.ms)})`) });
    const node = await join('agent', (bytes, tag) => answer(bytes, tag));
    answer = createAnswerer({
      reply: (bytes, tag) => node.reply(bytes, tag),
      log: (e) => log(`agent: ${e.event} caller ${e.caller}${e.ms === undefined ? '' : ` in ${secs(e.ms)}`}`),
      handle: (body, from) => {
        const tag = from.caller;
        seenByAgent.push({ tag, received: from.received });
        box('status', 'ok', `Agent is up. Questions received: ${seenByAgent.length}. Last caller: ${tag} (a random tag, not an address).`);
        return mcp(body, from);
      },
    });
    box('status', 'ok', `Agent is up after ${secs(Date.now() - started)}. It has a Nym address and no URL. Keep this tab open.`);
    const url = `${location.origin}${location.pathname}#call=${node.address}`;
    const qr = qrcode(0, 'L');
    qr.addData(url);
    qr.make();
    const img = new Image();
    img.src = qr.createDataURL(4, 8);
    img.alt = 'QR code of the caller link';
    $('qr').replaceChildren(img);
    $('link').href = url;
    $('invite').hidden = false;
    settled();
    $('ip').disabled = false;
    showCaller(node.address, 'You can also call it from this tab, as a second Nym client.');
  } catch (e) {
    box('status', 'fail', short(e));
    settled();
    offerRecording('status', 'Here is what a run looks like when Nym lets you in.');
    $('start').disabled = false;
  }
};

$('copy').onclick = async () => {
  try { await navigator.clipboard.writeText($('link').href); $('copy').textContent = 'Copied'; } catch { $('copy').textContent = 'Copy failed'; }
};

$('tool').onchange = () => {
  const t = TOOLS[$('tool').value];
  $('arg').hidden = $('arg-label').hidden = !t.label;
  $('arg-label').textContent = t.label ?? '';
  $('arg').value = t.value ?? '';
};

$('ask').onsubmit = async (ev) => {
  ev.preventDefault();
  const t = TOOLS[$('tool').value];
  $('send').disabled = true;
  const settled = watchSlow('call-status', 'This is taking long. You can watch a recorded run while it goes on.');
  try {
    box('call-status', 'busy', caller ? 'Sent. Waiting for the answer.' : 'Joining the mixnet as a caller, then sending.');
    const before = seenByAgent.length;
    const { text, ms } = await callTool(t.name, t.args($('arg').value.trim()));
    const next = t.name !== 'who_am_i' ? '' : /still opening/.test(text) ? ' Its way out to BNB Chain is still opening; ask for a wallet in a minute.' : ' Now ask it to read a BNB Chain wallet.';
    box('call-status', 'ok', `Answer after ${secs(ms)}: ${readable(t.name, text)}${next}`);
    settled();
    const seen = seenByAgent[before];
    showLearned({
      kind: seen ? 'Live, from this tab. Both ends run here, so they share one device.' : 'Live. The agent runs somewhere else, so the left side shows the message this page sent it.',
      agent: [['Who called', seen ? seen.tag : t.name === 'who_am_i' ? JSON.parse(text).you_are : 'the same random tag'], ['The whole message', seen ? seen.received : lastSent]],
      call: [['Agent address', `nym:${target}`], ['The whole answer', text], ['Round trip', secs(ms)]],
    });
  } catch (e) {
    settled();
    const noExit = /mixnet attempts failed|no working Nym exit|no reply from the Nym exit|exit did not open/i.test(String(e?.message));
    box('call-status', 'fail', noExit ? `The agent answered, but found no working Nym exit to BNB Chain within three minutes. It sent nothing directly instead. It keeps looking; ask again in a minute, or ask what it knows about you, which needs no exit. (${short(e)})` : short(e));
    offerRecording('call-status', 'Here is the same question on a day when an exit worked.');
  } finally { $('send').disabled = false; }
};

$('replay').onclick = () => replay($('status'));
$('replay-slow').onclick = () => replay($('slow').previousElementSibling);
async function replay(after) {
  $('slow').hidden = true;
  after.after($('replay-status'));
  $('replay-status').hidden = false;
  const r = await fetch('recording.json').then((x) => x.json());
  box('replay-status', 'busy', `Recording of ${r.at}. The agent joined the mixnet in ${secs(r.agentJoinMs)}.`);
  await new Promise((x) => setTimeout(x, 1200));
  box('replay-status', 'busy', 'Recording. A caller asked for the balances of a BSC wallet.');
  await new Promise((x) => setTimeout(x, 1500));
  box('replay-status', 'ok', `Recording. Answer after ${secs(r.roundTripMs)}: ${readable('wallet_status', r.answer)}`);
  showLearned({
    kind: `Recorded ${r.at} on the live Nym mixnet with ${r.how}. Nothing is being sent now.`,
    agent: [['Who called', r.tag], ['The whole message', r.received]],
    call: [['Agent address', `nym:${r.agentAddress}`], ['The whole answer', r.answer], ['Round trip', secs(r.roundTripMs)]],
  });
}

$('bypass').onclick = async () => {
  const url = 'https://bsc-dataseed.bnbchain.org';
  let blocked = false;
  const seen = (e) => { if (e.blockedURI.startsWith(url)) blocked = true; };
  document.addEventListener('securitypolicyviolation', seen);
  let reached = false;
  try { await fetch(url, { method: 'POST', body: '{}' }); reached = true; } catch { /* expected */ }
  await new Promise((r) => setTimeout(r, 200));
  document.removeEventListener('securitypolicyviolation', seen);
  if (reached) box('check-status', 'fail', 'The direct request got out. The protection of this page is not working.');
  else if (blocked) box('check-status', 'ok', `Refused. The browser blocked a direct request to ${new URL(url).host} because this page's security policy does not allow it.`);
  else box('check-status', 'fail', 'The direct request failed, but not because of the security policy. This proves nothing; are you offline?');
};

$('ip').onclick = async () => {
  $('ip').disabled = true;
  try {
    box('check-status', 'busy', 'Asking api.ipify.org twice: directly from this browser, and by way of the agent.');
    const [direct, agent] = await Promise.all([fetch('https://api.ipify.org?format=json').then((r) => r.json()), callTool('exit_ip', {})]);
    const via = JSON.parse(agent.text).ip;
    box('check-status', direct.ip === via ? 'fail' : 'ok', `api.ipify.org sees ${direct.ip} when this browser asks, and ${via} when the agent asks. ${direct.ip === via ? 'They are the same: the mixnet is not in use.' : 'The second is a Nym exit.'}`);
  } catch (e) {
    box('check-status', 'fail', `${short(e)} No comparison was made.`);
  } finally { $('ip').disabled = false; }
};

$('tool').onchange();
const wanted = new URLSearchParams(location.hash.slice(1)).get('call');
try {
  await loadWasm('nym_client_wasm_bg.wasm');
  box('status', 'idle', 'Ready. Nothing has been sent yet.');
  $('start').disabled = false;
} catch (e) { box('status', 'fail', `The Nym client did not load: ${short(e)}`); }
if (wanted && ADDRESS.test(wanted)) {
  $('agent-side').hidden = true;
  showCaller(wanted, 'You opened a link to a live agent. Send it a question; the first one takes longer because this browser has to join the mixnet.');
} else if (wanted) box('status', 'fail', 'The agent address in this link is not valid.');
addEventListener('hashchange', () => location.reload());
window.burrow = { state: () => ({ target, callerAddress, seenByAgent }) }; // used by scripts/web-check.mjs
