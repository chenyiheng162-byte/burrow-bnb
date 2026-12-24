// ERC-8004 identity on BNB Chain: the agent's public card names a Nym address
// instead of a URL. The card itself is a data: URI, so there is no web host either.
import { decodeFunctionResult, encodeFunctionData, parseAbi } from 'viem';
import { ADDRESS } from './nymnode.mjs';

export const REGISTRY = {
  bsc: '0x8004A169FB4a3325136EB29fA0ceB6D2e539a432',
  'bsc-testnet': '0x8004A818BFB912233c491871b3d84c89A494BD9e',
};
export const registryAbi = parseAbi([
  'function register(string agentURI) returns (uint256 agentId)',
  'function setAgentURI(uint256 agentId, string newURI)',
  'function tokenURI(uint256 tokenId) view returns (string)',
  'function ownerOf(uint256 tokenId) view returns (address)',
  'event Registered(uint256 indexed agentId, string agentURI, address indexed owner)',
]);

const b64 = (s) => btoa(String.fromCharCode(...new TextEncoder().encode(s)));
const unb64 = (s) => new TextDecoder().decode(Uint8Array.from(atob(s), (c) => c.charCodeAt(0)));

export function agentCard({ name, description, address }) {
  if (!ADDRESS.test(address)) throw new Error('not a Nym address');
  return {
    type: 'https://eips.ethereum.org/EIPS/eip-8004#registration-v1',
    name,
    description,
    image: '',
    services: [{ name: 'MCP', endpoint: `nym:${address}`, version: '2025-06-18' }],
    x402Support: false,
    active: true,
  };
}
export const cardUri = (card) => `data:application/json;base64,${b64(JSON.stringify(card))}`;

// Only cards that are on chain are read. Following an https or ipfs link from a card
// would tell its host that somebody is looking at this agent.
export function addressFromUri(uri) {
  const m = /^data:application\/json;base64,([A-Za-z0-9+/=]+)$/.exec(uri);
  if (!m) throw new Error('the card is not stored on chain, so it was not fetched');
  let card;
  try { card = JSON.parse(unb64(m[1])); } catch { throw new Error('the card is not valid JSON'); }
  if (card?.active === false) throw new Error('the card says this agent is not active');
  const services = Array.isArray(card?.services) ? card.services : [];
  const hit = services.map((s) => String(s?.endpoint ?? '')).find((e) => e.startsWith('nym:') && ADDRESS.test(e.slice(4)));
  return { name: String(card?.name ?? ''), description: String(card?.description ?? ''), address: hit?.slice(4) ?? null, otherEndpoints: services.length - (hit ? 1 : 0) };
}

export async function lookupAgent(rpc, chain, agentId) {
  const to = REGISTRY[chain];
  if (!to) throw new Error(`no ERC-8004 registry known on ${chain}`);
  const args = [BigInt(agentId)];
  const read = async (functionName) => decodeFunctionResult({ abi: registryAbi, functionName,
    data: await rpc.request({ method: 'eth_call', params: [{ to, data: encodeFunctionData({ abi: registryAbi, functionName, args }) }, 'latest'] }) });
  const [owner, uri] = await Promise.all([read('ownerOf'), read('tokenURI')]);
  return { chain, agentId: String(agentId), owner, ...addressFromUri(uri) };
}

export const registerCall = (chain, uri, agentId) => ({
  to: REGISTRY[chain],
  data: agentId === undefined
    ? encodeFunctionData({ abi: registryAbi, functionName: 'register', args: [uri] })
    : encodeFunctionData({ abi: registryAbi, functionName: 'setAgentURI', args: [BigInt(agentId), uri] }),
});
