// Asks a public BSC testnet node to simulate publishing a card on the real ERC-8004
// registry and reading it back (eth_simulateV1). Nothing is signed, sent or stored.
import { decodeEventLog, decodeFunctionResult, encodeFunctionData } from 'viem';
import { CHAINS } from '../src/bnb.mjs';
import { REGISTRY, addressFromUri, agentCard, cardUri, registerCall, registryAbi } from '../src/registry.mjs';

const address = (process.argv[2] ?? '76r43QPKGKFyATw9TxoXm63EsVCVUG6JsAMA2zfyNxft.GLBFhBE4YiwPKiQU1GQa2iq5wha3cp2Jn8tyaDbb66Cm@8vkjdDbRADnYWswoxSKcf2asf7ZJKzUfhFJJDex9xLJr').replace(/^nym:/, '');
const from = '0x00000000000000000000000000000000b0770770';
const chain = 'bsc-testnet';
const call = registerCall(chain, cardUri(agentCard({ name: 'Burrow demo agent', description: 'BNB Chain lookups, reachable only through the Nym mixnet.', address })));
const url = CHAINS[chain].endpoints[0]; // a direct request: this is a developer check, not a private flow
const rpc = async (method, params) => {
  const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) }).then((x) => x.json());
  if (r.error) throw new Error(r.error.message);
  return r.result;
};
const simulate = (calls) => rpc('eth_simulateV1', [{ blockStateCalls: [{ calls }] }, 'latest']).then(([b]) => b);
const one = await simulate([{ from, ...call }]);
if (one.calls[0].status !== '0x1') throw new Error(`register would fail: ${one.calls[0].error?.message}`);
const id = decodeFunctionResult({ abi: registryAbi, functionName: 'register', data: one.calls[0].returnData });
const read = { from, to: REGISTRY[chain], data: encodeFunctionData({ abi: registryAbi, functionName: 'tokenURI', args: [id] }) };
const two = await simulate([{ from, ...call }, read]);
const card = addressFromUri(decodeFunctionResult({ abi: registryAbi, functionName: 'tokenURI', data: two.calls[1].returnData }));
if (card.address !== address) throw new Error('the card read back is different');
const names = two.calls[0].logs.flatMap((l) => { try { return [decodeEventLog({ abi: registryAbi, ...l }).eventName]; } catch { return []; } });
console.log(JSON.stringify({ simulated: true, block: Number(two.number), registry: REGISTRY[chain], wouldBeAgentId: String(id), gasUsed: Number(two.calls[0].gasUsed), events: names, readBack: card }, null, 2));
