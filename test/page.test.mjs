import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { followUp } from '../web/next.mjs';

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');

test('the numbers on the page are the ones in the routing report', () => {
  const page = /<p id="measured">(.*?)<\/p>/s.exec(read('web/index.html'))[1];
  const row = (name) => read('docs/ROUTING_REPORT.md').split('\n').find((l) => l.startsWith(`| ${name}`)).split('|').map((s) => s.trim());
  const [, , direct, burrow, , wallet] = row('wallet_status on BSC');
  const [, , , ping, , inside] = row('agent ping');
  assert.ok(page.includes(`a median of ${burrow} through Burrow and ${direct} without it, and ${wallet} were answered`));
  assert.ok(page.includes(`took ${ping}, ${inside} answered`));
});

test('the build output is publishable as-is and CI publishes it', () => {
  assert.ok(read('scripts/build.mjs').includes("writeFileSync('dist/.nojekyll'"));
  const workflow = read('.github/workflows/pages.yml');
  assert.ok(workflow.includes('branches: [main]'));
  assert.ok(workflow.includes('npm run build'));
  assert.ok(workflow.includes('gh-pages'));
});

test('there is one recorded-run entry, and it moves to the slow or failure box', () => {
  const page = read('web/index.html');
  assert.equal(page.match(/recorded run/g).length, 1);
  assert.ok(!page.includes('replay-slow'));
  const app = read('web/app.mjs');
  assert.ok(app.includes("$('slow').append($('replay'))"));
  assert.ok(app.includes('homeRecording'));
});

test('the Compare IP button says what unlocks it', () => {
  const page = read('web/index.html');
  assert.ok(page.includes('aria-describedby="ip-hint"'));
  assert.ok(page.includes('Unlocks after you start an agent in this tab'));
  assert.ok(read('web/app.mjs').includes("$('ip-hint').textContent"));
});

test('the first screen states the gateway boundary', () => {
  const page = read('web/index.html');
  const firstScreen = page.slice(0, page.indexOf('id="practice-side"'));
  assert.ok(firstScreen.includes("the agent's entry gateway sees the agent's IP"));
  assert.ok(firstScreen.includes("each caller's entry gateway sees that caller's IP"));
  assert.ok(firstScreen.includes('is not complete anonymity'));
});

test('the page links the demonstration card and its registry, and the video length is right', () => {
  const page = read('web/index.html');
  assert.ok(page.includes('agent 3451'));
  assert.ok(page.includes('https://testnet.bscscan.com/tx/0x677575e6def3890257b74a4542fc4d4edeafa4e3bf48e342ad7bdd42e1cdaec1'));
  assert.ok(page.includes('https://testnet.bscscan.com/address/0x8004A818BFB912233c491871b3d84c89A494BD9e'));
  assert.ok(page.includes('87-second video'));
  assert.ok(read('README.md').includes('[87-second video]'));
  assert.ok(!page.includes('90-second') && !read('README.md').includes('90-second'));
});

test('stale results do not survive a new question, a replay, or edited practice answers', () => {
  const app = read('web/app.mjs');
  assert.ok(app.includes("box('practice-status', 'idle', 'You changed what your agent says."));
  assert.ok(app.match(/\$\('result'\)\.hidden = true;/g).length >= 3);
  assert.ok(app.includes('let replaying = false;'));
  assert.ok(app.includes("if (!replaying) replay("));
});

test('Compare IP and Send cannot use the caller at the same time, and a caller link says why IP stays off', () => {
  const app = read('web/app.mjs');
  assert.ok(app.includes("$('send').disabled = true;\n  try {\n    box('check-status'"));
  assert.ok(app.includes('this link is for calling an agent that runs elsewhere, so it stays off here'));
});

test('a recording that does not load leaves the replay button usable', () => {
  const replay = read('web/app.mjs').split('async function replay(')[1].split("$('bypass')")[0];
  assert.match(replay, /catch[\s\S]*did not load[\s\S]*replaying = false;\s*\$\('replay'\)\.disabled = false;/);
});

test('on a caller link a failed recording keeps the retry button and its result on screen', () => {
  const app = read('web/app.mjs');
  const replay = app.split('async function replay(')[1].split("$('bypass')")[0];
  assert.ok(replay.includes("if ($('agent-side').hidden) $('replay-status').after($('replay'));"));
  assert.ok(app.includes("$($('agent-side').hidden ? 'call-status' : 'status')"));
  const send = app.split("$('ask').onsubmit")[1].split('let replaying')[0];
  assert.ok(send.includes("if (!replaying) $('replay-status').hidden = true;")); // sending takes the button away again
});

test('practice is wallet-free and the results distinguish caller metadata from the exit IP', () => {
  const page = read('web/index.html');
  const practice = page.split('id="practice-side"')[1].split('</section>')[0];
  const result = page.split('id="result"')[1].split('</section>')[0];
  assert.ok(/no wallet/i.test(practice));
  assert.match(practice.split('<form')[0], /no wallet/i, 'say that the first step needs no wallet before the fields');
  assert.ok(/caller.s IP/i.test(result) && /exit IP/i.test(result));
  assert.ok(!result.includes('there is none'));
  assert.ok(!read('README.md').includes('25 seconds of waiting for anything'));
  assert.ok(!read('README.md').includes('cannot locate'));
});

test('after an answer the next question is put into the boxes only if the visitor left them alone', () => {
  const asked = ['quote', ''];
  const after = (over) => followUp({ name: 'quote', refused: false, text: 'a price', asked, now: asked, ...over });
  assert.deepEqual(after(), { note: ' Next, already selected: its lowest price, which the owner did not open.', then: 'lowest' });
  assert.deepEqual(after({ now: ['wallet', '0x1'] }), { note: '', then: undefined });
  assert.deepEqual(after({ now: ['quote', 'typed'] }), { note: '', then: undefined });

  const gate = ' The question went through the mixnet and stopped at the gate.';
  assert.deepEqual(after({ name: 'lowest_price', refused: true }), { note: `${gate} Next, already selected: what it knows about you.`, then: 'me' });
  assert.deepEqual(after({ name: 'lowest_price', refused: true, now: ['tx', ''] }), { note: gate, then: undefined });

  assert.equal(after({ name: 'who_am_i' }).then, 'wallet');
  assert.equal(after({ name: 'who_am_i' }).note, ' Next, already selected: a BNB Chain wallet.');
  assert.match(after({ name: 'who_am_i', text: 'still opening' }).note, /takes longer\.$/);
  assert.deepEqual(after({ name: 'wallet_status' }), { note: '', then: undefined });
});
