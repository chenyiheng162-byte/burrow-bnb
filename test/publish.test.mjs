import assert from 'node:assert/strict';
import { test } from 'node:test';
import { encodeAbiParameters, encodeEventTopics, keccak256, parseTransaction } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { SPONSOR, publishCard } from '../src/publish.mjs';
import { REGISTRY, registerCall, registryAbi } from '../src/registry.mjs';
import { createMixRpc } from '../src/transport.mjs';

const account = privateKeyToAccount(generatePrivateKey());
const call = registerCall('bsc-testnet', 'data:x');
const lost = () => Object.assign(new Error('4 mixnet attempts failed'), { name: 'MixRouteError' });
// A scripted node. It keeps what was sent and answers with a receipt for exactly that.
function node({ chainId = '0x61', balance = '0xde0b6b3a7640000', gasPrice = '0x5f5e100', send } = {}) {
  const sent = [];
  return { sent, async request({ method, params }) {
    switch (method) {
      case 'eth_chainId': return chainId;
      case 'eth_getTransactionCount': return '0x5';
      case 'eth_gasPrice': return gasPrice;
      case 'eth_getBalance': return balance;
      case 'eth_estimateGas': return '0x8af87';
      case 'eth_sendRawTransaction': sent.push(params[0]); if (send) throw send(); return keccak256(params[0]);
      case 'eth_getTransactionReceipt': {
        if (!sent.length || params[0] !== keccak256(sent[0])) return null;
        return { blockNumber: '0x10', status: '0x1', gasUsed: '0x8af87', logs: [{ address: REGISTRY['bsc-testnet'].toLowerCase(),
          topics: encodeEventTopics({ abi: registryAbi, eventName: 'Registered', args: { agentId: 77n, owner: account.address } }),
          data: encodeAbiParameters([{ type: 'string' }], ['data:x']) }] };
      }
      default: throw new Error(method);
    }
  } };
}
const wait = { timeoutMs: 50, pollMs: 5 };

test('publishing signs one testnet transaction and returns the new agent id', async () => {
  const rpc = node();
  assert.equal((await publishCard({ rpc, account, call, wait })).agentId, '77');
  const tx = parseTransaction(rpc.sent[0]);
  assert.deepEqual([tx.chainId, tx.nonce, tx.to, tx.data, tx.value ?? 0n], [97, 5, REGISTRY['bsc-testnet'].toLowerCase(), call.data, 0n]);
});

test('a lost reply is followed by looking for the receipt, not by a second transaction', async () => {
  const rpc = node({ send: lost });
  assert.equal((await publishCard({ rpc, account, call, wait })).agentId, '77');
  assert.equal(rpc.sent.length, 1);
});

test('nothing is signed on the wrong chain, for a high fee, with too little balance or for another contract', async () => {
  const rpcs = [node({ chainId: '0x38' }), node({ gasPrice: '0x174876e800' }), node({ balance: '0x1' })];
  for (const rpc of rpcs) { await assert.rejects(publishCard({ rpc, account, call }), /nothing was signed/); assert.equal(rpc.sent.length, 0); }
  await assert.rejects(publishCard({ rpc: node(), account, call: registerCall('bsc', 'u') }), /only the BSC testnet/);
});

test('with a sponsor the empty wallet signs at gas price 0 and the sponsor gets the transaction', async () => {
  const rpc = node({ balance: '0x0' });
  const sent = [];
  // The real client, so a method it does not let through fails here too.
  const sponsor = (sponsorable) => createMixRpc({ endpoints: [SPONSOR], fetch: async (url, { body }) => {
    const { method, params } = JSON.parse(body);
    assert.equal(url, SPONSOR);
    if (method === 'pm_isSponsorable') return Response.json({ result: { sponsorable } });
    assert.equal(method, 'eth_sendRawTransaction');
    sent.push(params[0]); rpc.sent.push(params[0]); // the chain sees what the sponsor accepted
    return Response.json({ result: keccak256(params[0]) });
  } });
  await assert.rejects(publishCard({ rpc, sponsor: sponsor(false), account, call, wait }), /nothing was signed/);
  assert.equal(sent.length, 0);
  assert.equal((await publishCard({ rpc, sponsor: sponsor(true), account, call, wait })).agentId, '77');
  assert.equal(sent.length, 1);
  assert.equal(parseTransaction(sent[0]).gasPrice ?? 0n, 0n);
});

test('a rate-limit reply or a node that lags behind does not lose the receipt or the agent id', async () => {
  const inner = node();
  let asked = 0;
  const rpc = { sent: inner.sent, async request(q) {
    if (q.method !== 'eth_getTransactionReceipt') return inner.request(q);
    asked++;
    if (asked === 1) throw Object.assign(new Error('limit exceeded'), { code: -32005 });
    return asked === 2 ? inner.request(q) : null; // the next node has not seen the block yet
  } };
  const got = await publishCard({ rpc, account, call, wait });
  assert.equal(got.agentId, '77');
  assert.equal('logs' in got, false);
});
