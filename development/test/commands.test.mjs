import { test } from 'node:test';
import assert from 'node:assert/strict';
import { commandFor, argumentsFor } from '../src/commands.mjs';

test('layout names are passed as one JSON argument, including shell characters', () => {
  const name = '自分用 "2D" & $(example)';
  const [command, input] = commandFor('layout', { layout: name });
  assert.deepEqual(argumentsFor(command, input, '123'), ['ctl', 'layout.open', '--input', JSON.stringify({ name }), '--pid', '123']);
});
test('saved arrangement is an explicit option', () => {
  assert.equal(commandFor('layout', { layout:'作画', restore:'saved' })[0], 'layout.apply');
  assert.throws(() => commandFor('layout', { layout:'  ' }));
});
test('ON and OFF do not depend on a cached toggle state', () => {
  assert.deepEqual(commandFor('on', {}), ['dopa.set', { on:true }]);
  assert.deepEqual(commandFor('off', {}), ['dopa.set', { on:false }]);
  assert.throws(() => argumentsFor('dopa.set', {}, '123 --other'));
});
