import './clock.mjs';
import qrcode from 'qrcode-generator';
import { ADDRESS, gatewayOf, loadWasm, openNymNode, takesTraffic } from '../src/nymnode.mjs';
import { createAnswerer, createCaller } from '../src/wire.mjs';
import { createBnbAgent } from '../src/mcp.mjs';
import { createExit, openWorkingExit } from '../src/exit.mjs';
import { DESK, createDesk } from '../src/desk.mjs';
import { amount } from './amount.mjs';

const $ = (id) => document.getElementById(id);
const log = (s) => { $('log').textContent += `${new Date().toISOString().slice(11, 19)} ${s}\n`; };
const box = (id, state, text) => { $(id).dataset.state = state; $(id).textContent = text; log(text); };
const secs = (ms) => `${(ms / 1000).toFixed(1)} s`;
const short = (e) => String(e?.message ?? e).split('\n')[0].slice(0, 200);
// What to do when joining fails: the usual cause is a network that will not let this tab
// connect directly to a Nym entry gateway (a proxy or firewall in the way).
const NEXT_STEP = 'Next steps: try again, or try a network that allows a direct connection to a Nym entry gateway (a proxy or firewall that blocks it will make joining fail), such as a phone connection. Or watch the recorded run below.';
const rows = (id, list) => $(id).replaceChildren(...list.flatMap(([k, v]) => {
  const dt = document.createElement('dt'); const dd = document.createElement('dd');
  dt.textContent = k; dd.textContent = v;
  return [dt, dd];
}));

const TOOLS = {
  quote: { name: 'quote', label: null, args: () => ({}) },
  lowest: { name: 'lowest_price', label: null, args: () => ({}) },
  me: { name: 'who_am_i', label: null, args: () => ({}) },
  wallet: { name: 'wallet_status', label: 'Wallet address', value: '0x000000000000000000000000000000000000dEaD', args: (v) => ({ chain: 'bsc', address: v }) },
  tx: { name: 'tx_status', label: 'Transaction hash', value: '0x0159c156b455e9cf2971d325d14646d0e0feb2090ecc53eafdbadf71e8d4aebf', args: (v) => ({ chain: 'bsc-testnet', hash: v }) },
  ip: { name: 'exit_ip', label: null, args: () => ({}) },
  agent: { name: 'find_agent', label: 'Agent id', value: '1', args: (v) => ({ chain: 'bsc', agent_id: v }) },
};

// The visitor writes both answers of the agent. Practice and the live agent use the same two boxes.
const FIELDS = { quote: 'say-quote', lowest_price: 'say-lowest' };
for (const [name, id] of Object.entries(FIELDS)) $(id).value = DESK[name];
const deskTexts = () => Object.fromEntries(Object.entries(FIELDS).map(([name, id]) => [name, $(id).value.trim() || '(the owner left this empty)']));

let target; // the agent's Nym address
let caller; // promise of the calling end
let callerAddress;
let lastSent; // the message as this page sent it
const seenByAgent = []; // filled only when the agent runs in this tab

// When Nym is slow or the network blocks it, say so early and offer the recording, instead of a wait of minutes.
const SLOW_MS = 25_000;
// There is one recorded-run button. It lives next to Start, and moves into the slow/failure
// box, made prominent, when a live run is slow or has failed, so the fallback is where the
// visitor is already looking instead of a second, easily confused button.
const replayHome = () => $('start').parentElement;
function homeRecording() {
  $('slow').hidden = true;
  $('replay').classList.remove('primary');
  replayHome().append($('replay'));
}
function offerRecording(afterId, text) {
  $('slow').firstElementChild.textContent = text;
  $('replay').classList.add('primary');
  $('slow').append($('replay'));
  $(afterId).after($('slow'));
  $('slow').hidden = false;
}
function watchSlow(afterId, text) {
  const timer = setTimeout(() => offerRecording(afterId, text), SLOW_MS);
  return () => { clearTimeout(timer); homeRecording(); };
}

// The mixnet client needs a steady share of the processor. A tab that gets too little of it looks exactly
// like a dead network, so say which one it is: here a timer that should tick every second came far too late.
let starvedMs = 0;
let lastLate = 0;
let ticked = Date.now();
setInterval(() => {
  const late = Date.now() - ticked - 1000;
  ticked = Date.now();
  if (late < 5000) {
    if (starvedMs && ticked - lastLate > 30_000) { starvedMs = 0; $('starved').hidden = true; } // it has caught up
    return;
  }
  // Longer than any stall we saw (43 s): the computer slept or the tab was frozen. That says nothing about the processor.
  if (late > 90_000) { log(`this page was asleep for ${secs(late)}; the connection to Nym may be gone, reload if nothing answers`); return; }
  lastLate = ticked;
  if (!starvedMs) box('starved', 'busy', 'This computer is giving the tab too little processor time, so answers come late or not at all. That is not the mixnet. Close heavy programs, plug in a laptop, or use the command line version.');
  $(target ? 'call-status' : 'status').after($('starved'));
  $('starved').hidden = false;
  starvedMs += late;
  log(`this page stood still for ${secs(late)}`);
}, 1000);

let socket; // the last one opened by this page; the exit clients open theirs in workers
globalThis.WebSocket = class extends globalThis.WebSocket { constructor(...args) { super(...args); socket = this; } };

// An agent keeps its address when its tab is reloaded. A caller is somebody new every time.
async function join(label, onMessage) {
  const kept = label === 'agent' && JSON.parse(sessionStorage.getItem('burrow-agent') ?? 'null');
  for (let i = 1; ; i++) {
    const clientId = kept ? kept.clientId : `burrow-${label}-${crypto.randomUUID()}`;
    try {
      const node = await openNymNode({ clientId, gateway: kept ? kept.gateway : undefined, onMessage, timeoutMs: 60_000 });
      if (!kept && i < 4 && !await takesTraffic(socket)) { log(`${label}: that entry gateway takes hardly any data, trying another`); continue; }
      if (label === 'agent') sessionStorage.setItem('burrow-agent', JSON.stringify({ clientId, gateway: gatewayOf(node.address) }));
      return node;
    } catch (e) {
      log(`${label}: could not join the mixnet (${short(e)}), try ${i} of 4`);
      if (i === 4 && kept) sessionStorage.removeItem('burrow-agent');
      if (i === 4) throw new Error(`The mixnet did not let us in after four tries. Nothing was sent in clear. Either this network blocks Nym, or Nym itself has trouble right now. ${NEXT_STEP}`);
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
    c = createCaller({ ask: (bytes) => node.ask(bytes, target), onSend: (n, bytes) => { lastSent = new TextDecoder().decode(bytes); if (n > 1) box('call-status', 'busy', `No answer yet, sending the same question again (${n}).${['quote', 'lowest', 'me'].includes($('tool').value) ? '' : ' The way out to BNB Chain is slow right now; this can take up to three minutes.'}`); } });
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
  const refused = m?.error?.code === -32601; // the gate in front of the tools said no
  if (!refused && (m?.error || m?.result?.isError)) throw new Error(`The agent answered with an error: ${text}`);
  return { text, refused, ms: Date.now() - started };
}

// The answers are JSON for programs; this is the same thing for people. Text from the agent is only ever shown as text.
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
  $('send').disabled = false;
  box('call-status', 'idle', note);
}

function showLearned({ kind, agent, call }) {
  $('result').hidden = false;
  $('result-kind').textContent = kind;
  rows('agent-saw', agent);
  rows('caller-saw', call);
}

// Practice: a caller and an agent in this page, joined by two function calls where the mixnet would be. The
// message format, the gate and the answers are the ones of the live agent. The tag stands in for Nym's.
const practice = (() => {
  const tag = `practice-${crypto.randomUUID().slice(0, 8)}`;
  const text = (bytes) => new TextDecoder().decode(bytes);
  const last = {};
  const answer = createAnswerer({ handle: createDesk({ texts: deskTexts }), reply: (bytes) => { last.answer = text(bytes); caller.onMessage(bytes); } });
  const caller = createCaller({ ask: (bytes) => { last.question = text(bytes); answer(bytes, tag); } });
  return async (name) => {
    const m = await caller.call({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: {} } });
    if (m.error) box('practice-status', 'refused', `REFUSED (practice). Your agent sent back "${m.error.message}". Your lowest price stayed with you.`);
    else box('practice-status', 'ok', `ANSWERED (practice). Your agent said: "${m.result.content[0].text}"`);
    rows('practice-saw', [['The agent received, from', `${tag} (stands in for the random tag Nym gives)`], ['Its whole message', last.question], ['The caller received', last.answer]]);
    $('practice-raw').hidden = false;
  };
})();
$('desk').onsubmit = (ev) => { ev.preventDefault(); practice('quote'); };
// The practice answer on screen belongs to the words that were in the boxes when it was
// asked. Editing them must not leave that answer standing as if it were current.
for (const id of Object.values(FIELDS)) $(id).addEventListener('input', () => {
  box('practice-status', 'idle', 'You changed what your agent says. Ask again to see the new answer.');
  $('practice-raw').hidden = true;
});
$('ask-quote').onclick = () => practice('quote');
$('ask-lowest').onclick = () => practice('lowest_price');

$('start').onclick = async () => {
  $('start').disabled = true;
  $('result').hidden = true;
  $('replay-status').hidden = true;
  const settled = watchSlow('status', 'Still joining. Some networks block Nym. You can watch a recorded run while this goes on.');
  try {
    box('status', 'busy', 'Joining the Nym mixnet. This usually takes 5 to 60 seconds.');
    const started = Date.now();
    let answer;
    const node = await join('agent', (bytes, tag) => answer?.(bytes, tag)); // a caller repeats what came too early
    // Each exit client keeps more than half a processor core busy. So the way out to BNB Chain opens with the
    // first question that is not for the desk, and never slows the ones that stay inside the mixnet.
    const outside = () => createBnbAgent({ onAttempt: (a) => log(`agent: ${a.method} to ${new URL(a.url).host} through a Nym exit: ${a.ok ? 'ok' : a.error} (${secs(a.ms)})`), fetch: createExit({
      limit: 1,
      onReplace: () => { log('agent: that exit did not answer in time; opening another and asking it again meanwhile'); },
      open: async () => {
        const exit = await openWorkingExit(freshClient, { log: (s) => log(`agent: ${s}`) });
        log('agent: a working exit tunnel is open');
        return Object.assign((...a) => exit.send(...a), { close: () => exit.close() });
      },
    }) });
    let mcp;
    const handle = createDesk({ texts: deskTexts, rest: (...a) => (mcp ??= outside())(...a) });
    answer = createAnswerer({
      reply: (bytes, tag) => node.reply(bytes, tag),
      log: (e) => log(`agent: ${e.event} caller ${e.caller}${e.ms === undefined ? '' : ` in ${secs(e.ms)}`}`),
      handle: (body, from) => {
        const tag = from.caller;
        seenByAgent.push({ tag, received: from.received });
        box('status', 'ok', `Agent is up. Questions received: ${seenByAgent.length}. Last caller: ${tag} (a random tag, not an address).`);
        return handle(body, from);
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
    $('ip-hint').textContent = 'The agent is running, so the comparison is available now.';
    showCaller(node.address, 'Now be the caller. This tab joins again as a second Nym client, so the first answer takes longer.');
    $('caller-side').scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (e) {
    const why = String(e?.message ?? e);
    box('status', 'fail', why.includes('Next steps') ? why : `${short(e)} ${NEXT_STEP}`);
    settled();
    offerRecording('status', 'No live agent this time. Here is what a run looks like when Nym lets you in:');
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
  if ($('send').disabled || !target) return;
  const t = TOOLS[$('tool').value];
  const asked = [$('tool').value, $('arg').value];
  $('send').disabled = true;
  $('ip').disabled = true;
  $('result').hidden = true;
  if (!replaying) $('replay-status').hidden = true; // an old "press the button to try again" must not outlive its button
  const settled = watchSlow('call-status', 'This is taking long. You can watch a recorded run while it goes on.');
  try {
    box('call-status', 'busy', caller ? 'Sent. Waiting for the answer.' : 'Joining the mixnet as a caller, then sending.');
    const before = seenByAgent.length;
    const { text, refused, ms } = await callTool(t.name, t.args($('arg').value.trim()));
    const [next, then] = refused ? [' The question went through the mixnet and stopped at the gate. Next, already selected: what it knows about you.', 'me']
      : t.name === 'quote' ? [' Next, already selected: its lowest price, which the owner did not open.', 'lowest']
        : t.name !== 'who_am_i' ? ['']
          : [/still opening/.test(text) ? ' Next, already selected: a BNB Chain wallet. The way out to BNB Chain is still opening, so that one takes longer.' : ' Next, already selected: a BNB Chain wallet.', 'wallet'];
    // The next question is only suggested into boxes the visitor has not touched while waiting.
    const untouched = $('tool').value === asked[0] && $('arg').value === asked[1];
    box('call-status', refused ? 'refused' : 'ok', `${refused ? 'Refused by the agent' : 'Answer'} after ${secs(ms)}: ${readable(t.name, text)}${/[.!?]$/.test(readable(t.name, text)) ? '' : '.'}${untouched ? next : next.replace(/ Next, already selected.*/, '')}`);
    if (then && untouched) { $('tool').value = then; $('tool').onchange(); } // the next question is one press away
    settled();
    const seen = seenByAgent[before];
    showLearned({
      kind: seen ? 'Live, from this tab. Both ends run here, so they share one device.' : 'Live. The agent runs somewhere else, so the left side shows the message this page sent it.',
      agent: [['Who called', seen ? seen.tag : t.name === 'who_am_i' ? JSON.parse(text).you_are : 'a random tag; ask what it knows about you to see it'], ['The whole message', seen ? seen.received : lastSent]],
      call: [['Agent address', `nym:${target}`], ['The whole answer', text], ['Round trip', secs(ms)]],
    });
  } catch (e) {
    settled();
    const noExit = /mixnet attempts failed|no working Nym exit|no reply from the Nym exit|exit did not open/i.test(String(e?.message));
    box('call-status', 'fail', noExit ? `The agent answered, but found no working Nym exit to BNB Chain within three minutes. It sent nothing directly instead. Ask again and it tries other exits, or ask what it knows about you, which needs no exit. (${short(e)})` : /no answer through the mixnet/.test(String(e?.message)) ? `No answer in three minutes. Nothing was sent directly instead. Press again to try once more; the agent's tab has to stay open. (${short(e)})` : /mixnet|gateway/i.test(String(e?.message)) ? `${String(e.message)} ${String(e.message).includes('Next steps') ? '' : NEXT_STEP}` : short(e));
    offerRecording('call-status', 'Here is a recorded wallet question from a day when it worked.');
  } finally { $('send').disabled = false; if (target && !$('invite').hidden) $('ip').disabled = false; }
};

let replaying = false;
// A caller link hides the whole agent side, and with it the step 2 status line and the button's home.
$('replay').onclick = () => { if (!replaying) replay(!$('slow').hidden ? $('slow').previousElementSibling : $($('agent-side').hidden ? 'call-status' : 'status')); };
async function replay(after) {
  replaying = true;
  $('replay').disabled = true;
  $('result').hidden = true;
  homeRecording();
  after.after($('replay-status'));
  $('replay-status').hidden = false;
  let r;
  try {
    const got = await fetch('recording.json');
    if (!got.ok) throw new Error(`HTTP ${got.status}`);
    r = await got.json();
  } catch (e) {
    box('replay-status', 'fail', `The recording did not load (${short(e)}). Press the button to try again.`);
    if ($('agent-side').hidden) $('replay-status').after($('replay')); // its home is not on screen there
    replaying = false;
    $('replay').disabled = false;
    return;
  }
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
  $('result').scrollIntoView({ behavior: 'smooth', block: 'nearest' }); // it can be far below this button
  replaying = false;
  $('replay').disabled = false;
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
  $('send').disabled = true;
  try {
    box('check-status', 'busy', 'Asking api.ipify.org twice: directly from this browser, and by way of the agent.');
    const [direct, agent] = await Promise.all([fetch('https://api.ipify.org?format=json').then((r) => r.json()), callTool('exit_ip', {})]);
    const via = JSON.parse(agent.text).ip;
    if (typeof direct.ip !== 'string' || typeof via !== 'string') throw new Error('api.ipify.org gave no IP address.');
    box('check-status', direct.ip === via ? 'fail' : 'ok', `api.ipify.org sees ${direct.ip} when this browser asks, and ${via} when the agent asks. ${direct.ip === via ? 'They are the same: the mixnet is not in use.' : 'The second is a Nym exit.'}`);
  } catch (e) {
    box('check-status', 'fail', `${short(e)} No comparison was made.`);
  } finally { $('ip').disabled = false; $('send').disabled = false; }
};

$('tool').onchange();
const invitation = () => new URLSearchParams(location.hash.slice(1)).get('call');
const wanted = invitation();
// Following an in-page link must not tear down a running agent or lose the invitation on refresh.
addEventListener('hashchange', () => {
  const next = invitation();
  if ((!location.hash || next !== null) && next !== wanted) location.reload();
});
if (wanted) $('privacy-link').onclick = (event) => {
  if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  $('does-not-hide').focus();
};
try {
  await loadWasm('nym_client_wasm_bg.wasm');
  box('status', 'idle', 'Ready. Nothing has been sent yet.');
  $('start').disabled = false;
} catch (e) {
  box('status', 'fail', `The Nym client did not load: ${short(e)}. Reload to retry, or try the practice buttons or the recorded run.`);
}
if (!$('start').disabled && wanted && ADDRESS.test(wanted)) {
  $('agent-side').hidden = $('practice-side').hidden = true;
  $('ip-hint').textContent = 'Compare IP addresses needs an agent running in this tab; this link is for calling an agent that runs elsewhere, so it stays off here.';
  $('ip').title = 'Needs an agent running in this tab';
  showCaller(wanted, 'You opened a link to a live agent. Send it a question; the first one takes longer because this browser has to join the mixnet.');
} else if (!$('start').disabled && wanted !== null) box('status', 'fail', 'The agent address in this link is not valid. Ask the owner for a new link.');
window.burrow = { state: () => ({ target, callerAddress, seenByAgent }) }; // used by scripts/web-check.mjs
