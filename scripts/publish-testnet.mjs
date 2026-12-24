// Publishes a card on the BSC testnet ERC-8004 registry. Everything it sends goes through the mixnet.
//   BURROW_KEY_FILE=<file with a throwaway testnet key> node scripts/publish-testnet.mjs nym:<address> --name NAME [--about TEXT] [--agent-id N]
// The key is read, used to sign on this machine, and never printed. The wallet needs a little tBNB.
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { privateKeyToAccount } from 'viem/accounts';
import { CHAINS } from '../src/bnb.mjs';
import { guardProcess, openExitTunnel } from '../src/node.mjs';
import { endWithParent, withoutProxy } from '../src/noproxy.mjs';
import { publishCard } from '../src/publish.mjs';
import { agentCard, cardUri, registerCall } from '../src/registry.mjs';
import { createMixRpc } from '../src/transport.mjs';

await withoutProxy();
endWithParent(() => process.exit(1));
const print = console.log.bind(console);
const say = (s) => process.stderr.write(`${new Date().toISOString().slice(11, 19)} ${s}\n`);
for (const k of ['log', 'info', 'debug', 'warn']) console[k] = () => {};
try {
  const { values: o, positionals: [agent = ''] } = parseArgs({ allowPositionals: true, options: { name: { type: 'string' }, about: { type: 'string', default: '' }, 'agent-id': { type: 'string' } } });
  if (!o.name || !process.env.BURROW_KEY_FILE) throw new Error('--name and BURROW_KEY_FILE are required');
  const call = registerCall('bsc-testnet', cardUri(agentCard({ name: o.name, description: o.about, address: agent.replace(/^nym:/, '') })), o['agent-id']);
  const key = /(?:0x)?([0-9a-fA-F]{64})\b/.exec(readFileSync(process.env.BURROW_KEY_FILE, 'utf8'))?.[1];
  if (!key) throw new Error('no private key found in that file');
  const account = privateKeyToAccount(`0x${key}`);
  await guardProcess();
  say('opening an exit tunnel');
  const { send: fetch } = await openExitTunnel({ log: say });
  print(JSON.stringify(await publishCard({ rpc: createMixRpc({ endpoints: CHAINS['bsc-testnet'].endpoints, fetch }), account, call, log: say }), null, 2));
  process.exit(0);
} catch (e) { say(String(e?.message ?? e).split('\n')[0]); process.exit(1); }
