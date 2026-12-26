import test from 'node:test';
import assert from 'node:assert/strict';
import { chromeArgs, chromeStartError, findChrome } from '../scripts/chrome.mjs';

test('CHROME wins, and macOS keeps its default', () => {
  assert.equal(findChrome({ env: { CHROME: '/opt/chrome' }, platform: 'linux' }), '/opt/chrome');
  assert.match(findChrome({ env: {}, platform: 'darwin' }), /Google Chrome\.app/);
});

test('Linux Chrome is found on PATH, in /usr/bin, or in the Playwright cache', () => {
  const onPath = findChrome({ env: { PATH: '/opt/bin:/usr/local/bin' }, platform: 'linux', exists: (p) => p === '/usr/local/bin/chromium' });
  assert.equal(onPath, '/usr/local/bin/chromium');
  const inUsr = findChrome({ env: { PATH: '' }, platform: 'linux', exists: (p) => p === '/usr/bin/google-chrome' });
  assert.equal(inUsr, '/usr/bin/google-chrome');
  const playwright = findChrome({
    env: { PATH: '' }, platform: 'linux', home: '/home/x',
    exists: (p) => p === '/home/x/.cache/ms-playwright/chromium-1200/chrome-linux64/chrome',
    listDir: () => ['chromium-1200', 'firefox-1'],
  });
  assert.equal(playwright, '/home/x/.cache/ms-playwright/chromium-1200/chrome-linux64/chrome');
  assert.equal(findChrome({ env: { PATH: '' }, platform: 'linux', exists: () => false, listDir: () => { throw new Error('none'); } }), null);
});

test('root gets --no-sandbox and start failures carry Chrome stderr and the CHROME hint', () => {
  assert.deepEqual(chromeArgs(0), ['--no-sandbox', '--disable-dev-shm-usage']);
  assert.deepEqual(chromeArgs(1000), []);
  const err = chromeStartError('/usr/bin/chromium', 'line one\nRunning as root without --no-sandbox is not supported');
  assert.match(err.message, /CHROME=\/path\/to\/chrome/);
  assert.match(err.message, /Running as root/);
});
