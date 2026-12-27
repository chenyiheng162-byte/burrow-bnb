import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import '../web/clock.mjs'; // keep native timers in Node

const html = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
const { agentAddress } = JSON.parse(readFileSync(new URL('../web/recording.json', import.meta.url)));
const invite = `#call=${agentAddress}`;

// Run the real page handlers without opening a connection or waiting for a gateway.
async function open(t, hash, load = false) {
  const controls = {};
  for (const [tag, id] of html.matchAll(/<[^>]+ id="([^"]+)"[^>]*>/g)) {
    controls[id] = { dataset: {}, hidden: /\bhidden\b/.test(tag), disabled: /\bdisabled\b/.test(tag), addEventListener() {} };
  }
  controls.tool.value = 'quote';
  const events = new EventTarget();
  const location = { hash, reload: t.mock.fn() };
  const original = globalThis.WebSocket;
  globalThis.document = { getElementById: (id) => controls[id] };
  globalThis.window = {};
  globalThis.location = location;
  globalThis.addEventListener = events.addEventListener.bind(events);
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (!load) throw new Error('offline');
    assert.equal(url, 'nym_client_wasm_bg.wasm');
    const file = import.meta.resolve('@nymproject/nym-client-wasm/nym_client_wasm_bg.wasm');
    return new Response(readFileSync(new URL(file)), { headers: { 'Content-Type': 'application/wasm' } });
  });
  t.mock.method(globalThis, 'setInterval', () => 0);
  t.after(() => {
    globalThis.WebSocket = original;
    for (const key of ['document', 'window', 'location', 'addEventListener']) delete globalThis[key];
  });
  await import(`../web/app.mjs?hash=${encodeURIComponent(hash)}&load=${load}`);
  return { controls, location, change(to) { location.hash = to; events.dispatchEvent(new Event('hashchange')); } };
}

test('jumping to the privacy note keeps the page alive, but a new invite reloads it', async (t) => {
  const { location, change } = await open(t, '');
  change('#does-not-hide');
  change('');
  assert.equal(location.reload.mock.callCount(), 0);
  change(invite);
  assert.equal(location.reload.mock.callCount(), 1);
});

test('an invite cannot hide a failed client load or offer to send a question', async (t) => {
  const { controls } = await open(t, invite);
  assert.equal(controls['agent-side'].hidden, false);
  assert.equal(controls.status.dataset.state, 'fail');
  assert.match(controls.status.textContent, /offline.*recorded run/i);
  assert.equal(controls.replay.disabled, false);
  assert.equal(controls['practice-side'].hidden, false);
  assert.equal(controls['caller-side'].hidden, true);
  assert.equal(controls.send.disabled, true);
});

test('a working invite enters caller mode and keeps its target while reading the note', async (t) => {
  const { controls, location, change } = await open(t, invite, true);
  assert.equal(controls['caller-side'].hidden, false);
  assert.equal(controls.send.disabled, false);
  assert.equal(controls.target.textContent, `nym:${agentAddress}`);
  const note = controls['does-not-hide'];
  note.focus = t.mock.fn();
  const click = new Event('click', { cancelable: true });
  controls['privacy-link'].onclick(click);
  assert.equal(click.defaultPrevented, true);
  assert.equal(note.focus.mock.callCount(), 1);
  assert.equal(location.hash, invite);
  change('#does-not-hide');
  change(invite);
  assert.equal(location.reload.mock.callCount(), 0);
  change('');
  assert.equal(location.reload.mock.callCount(), 1);
});
