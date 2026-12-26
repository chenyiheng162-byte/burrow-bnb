import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { demoFailureHint } from '../src/demo.mjs';

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');

test('a failed demo says what to try next', () => {
  const hint = demoFailureHint(new Error('nothing came back in 180 s. gateway unreachable'));
  assert.match(hint, /direct connection to a Nym entry gateway/);
  assert.match(hint, /proxy/);
  assert.match(hint, /Try again/);
  assert.match(hint, /recorded run/);
});

test('the page live failure and the README demo note give the same next steps', () => {
  const app = read('web/app.mjs');
  assert.match(app, /NEXT_STEP = 'Next steps:/);
  assert.match(app, /direct connection to a Nym entry gateway/);
  assert.match(app, /watch the recorded run below/);
  const readme = read('README.md');
  assert.match(readme, /needs a direct connection to a Nym entry gateway/);
  assert.match(readme, /proxy-only network will fail/);
});

test('the key file warning names the missing encryption and loose permissions', async () => {
  const { keyFileWarning } = await import('../src/state.mjs');
  assert.match(keyFileWarning('/home/x/.burrow/agent.state', 0o100600), /not encrypted.*readable only by you/s);
  assert.match(keyFileWarning('/home/x/.burrow/agent.state', 0o100644), /readable by others \(mode 644\).*chmod 600/s);
});
