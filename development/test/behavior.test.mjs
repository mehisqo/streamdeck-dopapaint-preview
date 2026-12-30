import { test } from 'node:test';
import assert from 'node:assert/strict';
import { executeAction, layoutNames, parseReply } from '../src/commands.mjs';

function app(initial = {}) {
  const state = { on: false, layout: 'A', ...initial };
  const calls = [];
  const client = async (command, input) => {
    calls.push([command, input]);
    if (command === 'ui.settings') return { on: state.on };
    if (command === 'ui.state') return { layout: state.layout };
    if (command === 'dopa.set') state.on = input.on;
    if (command.startsWith('layout.')) {
      if (input.name === '不存在') throw new Error('not found');
      state.layout = input.name;
    }
    return {};
  };
  return { state, calls, client };
}

test('toggle uses actual application state including a manual change and verifies the result', async () => {
  const a = app();
  await executeAction('toggle', {}, a.client);
  assert.equal(a.state.on, true);
  a.state.on = false;
  await executeAction('toggle', {}, a.client);
  assert.equal(a.state.on, true);
  assert.equal(a.calls.filter(([id]) => id === 'ui.settings').length, 4);
  await executeAction('toggle', {}, a.client, 0);
  assert.equal(a.state.on, false);
});

test('two and three layouts wrap, follow manual changes and start at the first when outside the list', async () => {
  const a = app();
  const settings = { layouts: ['A', 'B', 'C'] };
  for (const next of ['B', 'C', 'A', 'B']) {
    await executeAction('cycle', settings, a.client);
    assert.equal(a.state.layout, next);
  }
  a.state.layout = 'C';
  await executeAction('cycle', settings, a.client);
  assert.equal(a.state.layout, 'A');
  a.state.layout = 'outside';
  await executeAction('cycle', settings, a.client);
  assert.equal(a.state.layout, 'A');
  for (const next of ['B', 'A']) {
    await executeAction('cycle', { layouts:['A', 'B'], restore:'saved' }, a.client);
    assert.equal(a.state.layout, next);
  }
  assert.ok(a.calls.some(([id]) => id === 'layout.apply'));
});

test('invalid lists, missing layouts and read-back mismatches stop without pretending success', async () => {
  for (const settings of [{}, { layouts: ['A'] }, { layouts:['A', ' A '] }]) {
    assert.throws(() => layoutNames(settings));
  }
  assert.equal(layoutNames({ layouts: Array.from({ length: 30 }, (_, i) => `L${i}`) }).length, 30);
  const a = app();
  await assert.rejects(executeAction('cycle', { layouts:['A', '不存在'] }, a.client), /not found/);
  assert.equal(a.state.layout, 'A');
  await assert.rejects(executeAction('toggle', {}, async id => id === 'ui.settings' ? {on:false} : {}), /確認/);
  assert.throws(() => parseReply('{"ok":false,"error":"missing"}'), /missing/);
  assert.throws(() => parseReply('not json'), /JSON/);
});

test('settings opens the settings UI, while legacy actions preserve their commands', async () => {
  const a = app();
  await executeAction('settings', {}, a.client);
  assert.deepEqual(a.calls, [['ui.settings_page', { name: 'general' }]]);
  await executeAction('layout', { layout: '日本語 "&"' }, a.client);
  assert.equal(a.state.layout, '日本語 "&"');
  await executeAction('on', {}, a.client);
  assert.equal(a.state.on, true);
  await executeAction('off', {}, a.client);
  assert.equal(a.state.on, false);
});
