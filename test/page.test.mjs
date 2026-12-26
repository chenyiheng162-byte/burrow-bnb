import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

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
