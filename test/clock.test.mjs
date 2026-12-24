import assert from 'node:assert/strict';
import { test } from 'node:test';
import { workerTimers } from '../web/clock.mjs';

test('timers that wait in a worker run once, repeat, pass arguments and can be cleared', () => {
  const sent = [];
  const nativeCleared = [];
  const worker = { postMessage: (m) => sent.push(m) };
  const scope = { clearTimeout: (id) => nativeCleared.push(id), clearInterval() {} };
  workerTimers(scope, worker);
  const got = [];
  const a = scope.setTimeout((x) => got.push(x), 5, 'a');
  const b = scope.setInterval(() => got.push('b'), 7);
  const c = scope.setTimeout(() => got.push('c'));
  assert.deepEqual(sent, [[a, 5, false], [b, 7, true], [c, 0, false]]);
  scope.clearTimeout(c);
  assert.deepEqual(sent.at(-1), [c, null]);
  for (const id of [a, a, b, b, c]) worker.onmessage({ data: id });
  assert.deepEqual(got, ['a', 'b', 'b']);
  scope.clearInterval(b);
  worker.onmessage({ data: b });
  assert.equal(got.length, 3);
  scope.clearTimeout(3);
  assert.deepEqual(nativeCleared, [3]);
});
