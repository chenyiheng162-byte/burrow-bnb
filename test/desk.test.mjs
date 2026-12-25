import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDesk, deskAnswer } from '../src/desk.mjs';
import { createAnswerer, createCaller } from '../src/wire.mjs';

const call = (name) => ({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: {} } });
const texts = () => ({ quote: 'my quote', lowest_price: 'my secret' });

test('the practice pair answers the open tool, refuses the closed one and leaks nothing about it', async () => {
  const seen = [];
  const answer = createAnswerer({ handle: createDesk({ texts }), reply: (b) => { seen.push(new TextDecoder().decode(b)); caller.onMessage(b); } });
  const caller = createCaller({ ask: (b) => answer(b, 'tag') });
  assert.equal((await caller.call(call('quote'))).result.content[0].text, 'my quote');
  assert.equal((await caller.call(call('lowest_price'))).error.code, -32601);
  assert.deepEqual((await caller.call({ jsonrpc: '2.0', id: 1, method: 'tools/list' })).result.tools.map((t) => t.name), ['quote']);
  assert.doesNotMatch(seen.join(), /my secret/);
});

test('with other tools behind it, only the two of the desk go through its gate', async () => {
  const rest = async (msg, from) => (msg.method === 'tools/list' ? { jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'who_am_i' }] } } : { jsonrpc: '2.0', id: msg.id, result: from.caller });
  const h = createDesk({ texts, rest });
  assert.equal((await h(call('who_am_i'), { caller: 'tag' })).result, 'tag');
  assert.equal((await h(call('lowest_price'), {})).error.code, -32601);
  assert.deepEqual((await h({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, {})).result.tools.map((t) => t.name), ['quote', 'who_am_i']);
});

test('without a gate the closed tool would answer, so the refusal is the work of the gate', () => {
  assert.equal(deskAnswer(call('lowest_price'), texts).result.content[0].text, 'my secret');
  assert.equal(deskAnswer(call('other'), texts).error.code, -32602);
});
