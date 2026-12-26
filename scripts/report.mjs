// Recomputes the measured tables in docs/ROUTING_REPORT.md from every raw file in docs/evidence/.
//   node scripts/report.mjs          prints them
//   node scripts/report.mjs --write  puts them between the markers
//   node scripts/report.mjs --check  fails when the report does not match the raw files
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';

const dir = new URL('../docs/evidence/', import.meta.url);
const doc = new URL('../docs/ROUTING_REPORT.md', import.meta.url);
const load = (prefix) => readdirSync(dir).filter((f) => f.startsWith(prefix) && f.endsWith('.json')).sort().map((f) => ({ f, ...JSON.parse(readFileSync(new URL(f, dir))) }));
const secs = (ms) => (ms === null || ms === undefined ? '-' : `${(ms / 1000).toFixed(1)} s`);
const rank = (a, q) => (a.length ? [...a].sort((x, y) => x - y)[Math.ceil(a.length * q) - 1] : null);
const allRuns = load('live-');
const allWeb = load('web-').flatMap((w) => w.visits.map((v) => ({ f: w.f, ...v })));
const count = (list) => Object.entries(Object.groupBy(list, (x) => x)).map(([k, v]) => `${k.replace(/:\d+$/, (p) => p)} (${v.length})`).join(', ') || 'none';
const kind = (t) => (t === 'unknown' ? 'never connected' : t.startsWith('validator.nymtech.net') ? 'Nym API' : /^(bsc|opbnb|api\.ipify)/.test(t) ? t : 'Nym entry gateway');
const tables = (runs, web, asked) => {
  const samples = runs.flatMap((r) => r.samples);
  const flows = [...new Set(samples.map((s) => s.flow))];
  return [
  `Runs: ${runs.length}. Calls through Burrow: ${samples.filter((s) => s.route === 'burrow' && s.ok).length} answered of ${samples.filter((s) => s.route === 'burrow').length}.`,
  '',
  '| What the agent was asked | Direct, median | Burrow, median | Burrow, slowest answer | Burrow, answered |',
  '|---|---|---|---|---|',
  ...flows.map((flow) => {
    const of = (route) => samples.filter((s) => s.route === route && s.flow === flow);
    const ms = (route) => of(route).filter((s) => s.ok).map((s) => s.ms);
    return `| ${flow} | ${secs(rank(ms('direct'), 0.5))} | ${secs(rank(ms('burrow'), 0.5))} | ${secs(rank(ms('burrow'), 1))} | ${ms('burrow').length} of ${of('burrow').length} |`;
  }),
  '',
  '| Raw file | Agent up after | Caller joined after | Agent process: TCP connections opened | Agent: clearnet attempts refused | Agent: listening sockets | Caller process, after the direct baseline |',
  '|---|---|---|---|---|---|---|',
  ...runs.map((r) => `| ${r.f} | ${secs(r.agentJoinMs)} | ${secs(r.callerJoinMs)} | ${count(r.agent.openedTcp.map((c) => kind(c.target)))} | ${r.agent.refused.length} | ${r.agent.listeningSockets} | ${count(r.callerTcp.filter((c) => c.phase !== 'direct baseline').map((c) => kind(c.target)))} |`),
  '',
  ...(web.length ? [
    `Web page, two separate browser profiles, one after the other. The first question, which stays inside the mixnet: ${web.filter((v) => v.first === 'answered').length} answered of ${web.length} visits. A BSC wallet read through an exit: ${web.filter((v) => v.outcome === 'answered').length} of ${web.length}. ${asked} also ask for the tool that is not open: refused by the agent in ${web.filter((v) => v.lowest?.state === 'refused').length} of ${web.filter((v) => v.lowest).length}.`,
    '',
    '| Raw file | Agent tab up after | First answer after, with joining the mixnet | Wallet answer after | Wallet read | Caller\'s Nym address found in what the agent received |',
    '|---|---|---|---|---|---|',
    ...web.map((v) => `| ${v.f} | ${secs(v.agentUpMs)} | ${secs(v.answerMs)} | ${secs(v.chainMs)} | ${v.outcome} | ${v.callerAddressReachedAgent === undefined ? '-' : v.callerAddressReachedAgent ? 'yes' : 'no'} |`),
  ] : ['Web page: not measured yet.']),
  ].join('\n');
};
const ci = (x) => x.f.includes('-ci-');
const out = [
  '### One busy laptop behind a VPN',
  '',
  tables(allRuns.filter((r) => !ci(r)), allWeb.filter((v) => !ci(v)), 'Runs 13 and later'),
  '',
  '### Four GitHub-hosted runners (the `live` workflow)',
  '',
  tables(allRuns.filter(ci), allWeb.filter(ci), 'All of these visits'),
].join('\n');
const marked = /(<!-- measured:start -->\n)[\s\S]*?(\n<!-- measured:end -->)/;
if (process.argv[2] === '--write') writeFileSync(doc, readFileSync(doc, 'utf8').replace(marked, (_, a, b) => a + out + b));
else if (process.argv[2] === '--check') { if (marked.exec(readFileSync(doc, 'utf8'))?.[0].includes(out)) console.log('the report matches the raw files'); else { console.error('docs/ROUTING_REPORT.md does not match docs/evidence/; run scripts/report.mjs --write'); process.exit(1); } }
else console.log(out);
