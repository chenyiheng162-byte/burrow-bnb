import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { decodeFunctionData, encodeFunctionResult } from 'viem';
import { TOOLS, createBnbAgent } from '../src/mcp.mjs';
import { REGISTRY, addressFromUri, agentCard, cardUri, lookupAgent, registerCall, registryAbi } from '../src/registry.mjs';
import { createForwarder } from '../src/forward.mjs';

const ADDR = '76r43QPKGKFyATw9TxoXm63EsVCVUG6JsAMA2zfyNxft.GLBFhBE4YiwPKiQU1GQa2iq5wha3cp2Jn8tyaDbb66Cm@8vkjdDbRADnYWswoxSKcf2asf7ZJKzUfhFJJDex9xLJr';
const rpcOf = (fn) => async (url, init) => {
  const { id, method, params } = JSON.parse(init.body);
  return new Response(JSON.stringify({ jsonrpc: '2.0', id, result: await fn(method, params, url) }));
};
const tool = (h, name, args) => h({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name, arguments: args } });

test('a card round-trips and carries only the Nym address', () => {
  const uri = cardUri(agentCard({ name: 'Déjà vu', description: 'x', address: ADDR }));
  assert.deepEqual(addressFromUri(uri), { name: 'Déjà vu', description: 'x', address: ADDR, otherEndpoints: 0 });
  assert.doesNotMatch(Buffer.from(uri.split(',')[1], 'base64').toString(), /https?:\/\/(?!eips)/);
  assert.throws(() => agentCard({ name: 'x', address: 'http://1.2.3.4' }), /not a Nym address/);
});

test('a card hosted elsewhere is not fetched', () => {
  assert.throws(() => addressFromUri('https://example.com/card.json'), /not stored on chain/);
  assert.throws(() => addressFromUri('ipfs://abc'), /not stored on chain/);
});

test('a card with a web endpoint and no nym: endpoint gives no address', () => {
  const uri = cardUri({ name: 'web only', services: [{ name: 'MCP', endpoint: 'https://a.example/mcp' }] });
  assert.equal(addressFromUri(uri).address, null);
});

test('lookup reads owner and card from the registry of that chain', async () => {
  const uri = cardUri(agentCard({ name: 'n', description: '', address: ADDR }));
  const owner = '0x000000000000000000000000000000000000dEaD';
  const rpc = { request: async ({ params: [{ to, data }] }) => {
    assert.equal(to, REGISTRY['bsc-testnet']);
    const { functionName, args } = decodeFunctionData({ abi: registryAbi, data });
    assert.deepEqual(args, [42n]);
    return encodeFunctionResult({ abi: registryAbi, functionName, result: functionName === 'ownerOf' ? owner : uri });
  } };
  const a = await lookupAgent(rpc, 'bsc-testnet', '42');
  assert.equal(a.address, ADDR);
  assert.equal(a.owner, owner);
  await assert.rejects(lookupAgent(rpc, 'opbnb', '1'), /no ERC-8004 registry/);
});

test('publishing uses register, or setAgentURI for an existing agent', () => {
  assert.equal(decodeFunctionData({ abi: registryAbi, data: registerCall('bsc-testnet', 'u').data }).functionName, 'register');
  assert.deepEqual(decodeFunctionData({ abi: registryAbi, data: registerCall('bsc', 'u', '5').data }), { functionName: 'setAgentURI', args: [5n, 'u'] });
});

test('the built-in agent speaks MCP and only calls out through the fetch it was given', async () => {
  const urls = [];
  const h = createBnbAgent({ fetch: rpcOf((method, params, url) => { urls.push(url); return { blockNumber: '0x10', status: '0x1' }; }) });
  assert.equal((await h({ jsonrpc: '2.0', id: 1, method: 'initialize' })).result.serverInfo.name, 'burrow-bnb');
  assert.equal(await h({ jsonrpc: '2.0', method: 'notifications/initialized' }), null);
  assert.equal((await h({ jsonrpc: '2.0', id: 2, method: 'tools/list' })).result.tools.length, TOOLS.length);
  const r = await tool(h, 'tx_status', { chain: 'bsc-testnet', hash: `0x${'ab'.repeat(32)}` });
  assert.deepEqual(r.result.structuredContent, { found: true, block: 16, success: true });
  assert.deepEqual(urls, ['https://bsc-testnet-dataseed.bnbchain.org']);
  assert.throws(() => createBnbAgent({}), /mixnet fetch/);
});

test('who_am_i gives back the tag and nothing else about the caller, without going outside', async () => {
  const fetch = Object.assign(async () => { throw new Error('must not be called'); }, { ready: () => false });
  const { result } = await createBnbAgent({ fetch })({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'who_am_i' } }, { caller: 'tag1' });
  assert.deepEqual(result.structuredContent, { you_are: 'tag1', your_ip: 'not in the message', your_nym_address: 'not in the message', bnb_chain_exit: 'still opening' });
});

test('bad tool input is refused before anything is sent', async () => {
  const h = createBnbAgent({ fetch: async () => { throw new Error('must not be called'); } });
  assert.equal((await tool(h, 'nope', {})).error.code, -32602);
  assert.equal((await tool(h, 'toString', {})).error.code, -32602);
  assert.equal((await tool(h, 'wallet_status', { chain: 'bsc' })).error.code, -32602);
  assert.equal((await tool(h, 'wallet_status', { chain: 'bsc', address: 'x', extra: 'y' })).error.code, -32602);
  for (const [name, args] of [
    ['wallet_status', { chain: '__proto__', address: ADDR }], ['wallet_status', { chain: 'bsc', address: '0x12' }],
    ['tx_status', { chain: 'bsc', hash: '0x1' }], ['find_agent', { chain: 'bsc', agent_id: '-1' }],
    ['relay_testnet_tx', { raw_tx: `0x${'11'.repeat(32)}` }],
  ]) {
    const { result } = await tool(h, name, args);
    assert.equal(result.isError, true, name);
    assert.doesNotMatch(result.content[0].text, /must not be called/, name);
  }
});

test('forwarding accepts loopback targets only', () => {
  for (const bad of ['http://example.com/mcp', 'https://127.0.0.1/mcp', 'http://127.0.0.1.example.com/', 'http://localhost:3000/', 'http://u:p@127.0.0.1/', 'file:///etc/passwd']) {
    assert.throws(() => createForwarder(bad), undefined, bad);
  }
  createForwarder('http://127.0.0.1:3000/mcp');
});

test('forwarding keeps one MCP session per caller and reads event streams', async (t) => {
  const got = [];
  let n = 0;
  const s = createServer(async (req, res) => {
    let b = '';
    for await (const c of req) b += c;
    const m = JSON.parse(b);
    got.push([m.method, req.headers['mcp-session-id']]);
    if (m.method === 'initialize') res.setHeader('mcp-session-id', `s${++n}`);
    if (m.id === undefined) { res.statusCode = 202; return res.end(); }
    res.setHeader('content-type', 'text/event-stream');
    res.end(`event: message\ndata: {"jsonrpc":"2.0","method":"notifications/progress"}\n\nevent: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: m.id, result: {} })}\n\n`);
  }).listen(0, '127.0.0.1');
  t.after(() => s.close());
  await new Promise((r) => s.once('listening', r));
  const h = createForwarder(`http://127.0.0.1:${s.address().port}/mcp`);
  assert.deepEqual(await h({ jsonrpc: '2.0', id: 1, method: 'initialize' }, { caller: 'a' }), { jsonrpc: '2.0', id: 1, result: {} });
  await h({ jsonrpc: '2.0', id: 1, method: 'initialize' }, { caller: 'b' });
  assert.equal(await h({ jsonrpc: '2.0', method: 'notifications/initialized' }, { caller: 'a' }), null);
  await h({ jsonrpc: '2.0', id: 2, method: 'ping' }, { caller: 'b' });
  assert.deepEqual(got.slice(2), [['notifications/initialized', 's1'], ['ping', 's2']]);
});
