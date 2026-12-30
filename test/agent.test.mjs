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

test('who_am_i gives back the tag and the message as it arrived, without going outside', async () => {
  const fetch = Object.assign(async () => { throw new Error('must not be called'); }, { ready: () => false });
  const { result } = await createBnbAgent({ fetch })({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'who_am_i' } }, { caller: 'tag1', received: '{"v":1}' });
  assert.deepEqual(result.structuredContent, { you_are: 'tag1', all_i_received: '{"v":1}', bnb_chain_exit: 'still opening' });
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
    assert.throws(() => createForwarder(bad, { tools: 'all' }), /--mcp must be|Invalid URL/, bad);
  }
  createForwarder('http://127.0.0.1:3000/mcp', { tools: 'all' });
  for (const tools of [undefined, [], ['']]) assert.throws(() => createForwarder('http://127.0.0.1:3000/mcp', { tools }), /which tools strangers may call/);
});

test('the MCP session travels with the caller, so a restarted agent goes on with it', async (t) => {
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
  const url = `http://127.0.0.1:${s.address().port}/mcp`;
  const a = {}; const b = {};
  assert.deepEqual(await createForwarder(url, { tools: 'all' })({ jsonrpc: '2.0', id: 1, method: 'initialize' }, a), { jsonrpc: '2.0', id: 1, result: {} });
  const restarted = createForwarder(url, { tools: 'all' });
  await restarted({ jsonrpc: '2.0', id: 1, method: 'initialize' }, b);
  assert.equal(await restarted({ jsonrpc: '2.0', method: 'notifications/initialized' }, a), null);
  await restarted({ jsonrpc: '2.0', id: 2, method: 'ping' }, b);
  assert.deepEqual(got.slice(2), [['notifications/initialized', 's1'], ['ping', 's2']]);
});

test('only the named tools of a forwarded server can be seen or called', async () => {
  const sent = [];
  const fetch = async (_u, { body }) => {
    const m = JSON.parse(body);
    sent.push(m.method);
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { tools: [{ name: 'quote' }, { name: 'withdraw' }] } }), { headers: { 'content-type': 'application/json' } });
  };
  const h = createForwarder('http://127.0.0.1:3000/mcp', { tools: ['quote'], fetch });
  const ask = (method, params) => h({ jsonrpc: '2.0', id: 1, method, params }, {});
  assert.deepEqual((await ask('tools/list')).result.tools, [{ name: 'quote' }]);
  assert.ok((await ask('tools/call', { name: 'quote' })).result);
  for (const [method, params] of [['tools/call', { name: 'withdraw' }], ['tools/call', { name: ['quote'] }], ['tools/call'], ['resources/list'], ['prompts/list']]) {
    assert.equal((await ask(method, params)).error.code, -32601, method);
  }
  assert.equal((await h([{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'withdraw' } }], {})).error.code, -32600);
  assert.deepEqual(sent, ['tools/list', 'tools/call']);
});

test('a local MCP server that is down or slow is named, not left as "fetch failed"', async () => {
  for (const [thrown, message] of [
    [new TypeError('fetch failed'), 'the local MCP server could not be reached'],
    [new DOMException('aborted', 'TimeoutError'), 'the local MCP server did not answer in 120 s'],
  ]) {
    const h = createForwarder('http://127.0.0.1:3000/mcp', { tools: 'all', fetch: async () => { throw thrown; } });
    await assert.rejects(h({ jsonrpc: '2.0', id: 1, method: 'ping' }, {}), { message });
  }
});

test('an event stream may carry lines that are not JSON before the answer', async () => {
  const body = 'data: keep-alive\n\ndata: {"jsonrpc":"2.0","id":1,"result":{}}\n\n';
  const fetch = async () => new Response(body, { headers: { 'content-type': 'text/event-stream' } });
  const h = createForwarder('http://127.0.0.1:3000/mcp', { tools: 'all', fetch });
  assert.deepEqual(await h({ jsonrpc: '2.0', id: 1, method: 'ping' }, {}), { jsonrpc: '2.0', id: 1, result: {} });
});

test('a refusal of the whole request still reaches the call that was made', async () => {
  const answer = (body, status) => createForwarder('http://127.0.0.1:3000/mcp', { tools: 'all',
    fetch: async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }) })({ jsonrpc: '2.0', id: 7, method: 'ping' }, {});
  const lost = { jsonrpc: '2.0', id: null, error: { code: -32001, message: 'Session not found' } };
  assert.deepEqual(await answer(lost, 404), { ...lost, id: 7 });
  for (const body of [null, { message: 'no such route' }, { jsonrpc: '2.0', id: 8, result: {} }]) {
    await assert.rejects(answer(body, 404), { message: 'the local MCP server answered HTTP 404 without an answer to this request' });
  }
});

test('an argument without "=" is refused before anything is joined', async () => {
  const { execFile } = await import('node:child_process');
  const bin = new URL('../bin/burrow.mjs', import.meta.url).pathname;
  const { code, stderr } = await new Promise((r) => execFile(process.execPath, [bin, 'call', 'nym:x', 'wallet_status', 'bsc'], { timeout: 20_000 }, (e, _out, stderr) => r({ code: e?.code, stderr })));
  assert.equal(code, 1);
  assert.match(stderr, /"bsc" is not name=value/);
});

test('a mistyped checksummed wallet address is refused before anything is asked', async () => {
  const seen = [];
  const h = createBnbAgent({ fetch: async () => { seen.push(1); return new Response('{}', { status: 500 }); } });
  // A valid EIP-55 example with one capital lowered.
  const r = await tool(h, 'wallet_status', { chain: 'bsc', address: '0x5aaeb6053F3E94C9b9A09f33669435E7Ef1BeAed' });
  assert.equal(r.result.isError, true);
  assert.match(r.result.content[0].text, /fails its checksum/);
  assert.equal(seen.length, 0);
});

test('a right checksum, all lower case and all capitals are asked about', async () => {
  const { walletStatus } = await import('../src/bnb.mjs');
  const good = '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed';
  for (const address of [good, good.toLowerCase(), '0x' + good.slice(2).toUpperCase(), '0x000000000000000000000000000000000000dEaD']) {
    await assert.rejects(walletStatus({ request: async () => { throw new Error('asked the node'); } }, 'bsc', address), /asked the node/);
  }
});

test('a small balance is not shown as none', async () => {
  const { amount } = await import('../web/amount.mjs');
  assert.equal(amount('0'), '0');
  assert.equal(amount('0.00004'), 'less than 0.0001');
  assert.equal(amount('0.000000000000000001'), 'less than 0.0001');
  assert.equal(amount('0.0001'), '0.0001');
  assert.equal(amount('1234.56789'), '1,234.5679');
});

test('exit_ip reports an error instead of passing a reply without an address off as one', async () => {
  for (const [body, status] of [['{}', 200], ['{"ip":""}', 200], ['{"ip":"1.2.3.4"}', 429], ['null', 200]]) {
    const h = createBnbAgent({ fetch: async () => new Response(body, { status }) });
    const m = await tool(h, 'exit_ip', {});
    assert.equal(m.result.isError, true, `${status} ${body}`);
    assert.match(m.result.content[0].text, /gave no IP address/);
  }
  const good = createBnbAgent({ fetch: async () => new Response('{"ip":"1.2.3.4"}') });
  assert.deepEqual((await tool(good, 'exit_ip', {})).result.structuredContent, { ip: '1.2.3.4' });
});
