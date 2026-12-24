// Signs and sends the one transaction that publishes a card, with every read and the relay going
// through the RPC it is given. BSC testnet only.
import { decodeEventLog, formatEther, keccak256 } from 'viem';
import { CHAINS, broadcast, waitForReceipt } from './bnb.mjs';
import { REGISTRY, registryAbi } from './registry.mjs';

const MAX_FEE = 2_000_000_000_000_000n; // 0.002 tBNB
export async function publishCard({ rpc, account, call, log = () => {}, wait }) {
  const { id } = CHAINS['bsc-testnet'];
  if (call.to !== REGISTRY['bsc-testnet']) throw new Error('only the BSC testnet registry is used here');
  const from = account.address;
  const ask = (method, params = []) => rpc.request({ method, params });
  const [chainId, nonce, gasPrice, balance, estimate] = (await Promise.all([
    ask('eth_chainId'), ask('eth_getTransactionCount', [from, 'pending']), ask('eth_gasPrice'), ask('eth_getBalance', [from, 'latest']), ask('eth_estimateGas', [{ from, ...call }]),
  ])).map(BigInt);
  if (chainId !== BigInt(id)) throw new Error(`the node is on chain ${chainId}, expected ${id}; nothing was signed`);
  const gas = estimate * 12n / 10n;
  if (gas * gasPrice > MAX_FEE) throw new Error(`the fee could reach ${formatEther(gas * gasPrice)} tBNB, above the limit; nothing was signed`);
  if (gas * gasPrice > balance) throw new Error(`the wallet holds ${formatEther(balance)} tBNB, too little; nothing was signed`);
  const raw = await account.signTransaction({ type: 'legacy', chainId: id, nonce: Number(nonce), gasPrice, gas, to: call.to, data: call.data, value: 0n });
  const hash = keccak256(raw);
  log(`signed ${hash}`);
  try { await broadcast(rpc, raw); } catch (e) {
    if (e.name !== 'MixRouteError') throw e; // refused by the node
    log('the reply was lost; the transaction may be out, so looking for its receipt');
  }
  const receipt = await waitForReceipt(rpc, hash, wait);
  if (!receipt.success) throw new Error(`the transaction failed: ${hash}`);
  const { logs } = await ask('eth_getTransactionReceipt', [hash]);
  for (const l of logs) {
    if (l.address.toLowerCase() !== call.to.toLowerCase()) continue;
    try { const e = decodeEventLog({ abi: registryAbi, ...l }); if (e.eventName === 'Registered') return { ...receipt, agentId: String(e.args.agentId) }; } catch { /* another event */ }
  }
  return receipt; // setAgentURI: the id was known before
}
