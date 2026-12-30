import { test } from 'node:test';
import assert from 'node:assert/strict';
import { virtualKeys } from '../src/brush-shortcut.mjs';

test('shortcut conversion supports modifier-only keys and rejects unrecognized combinations', () => {
  assert.deepEqual(virtualKeys('ctrl+Alt'), [0xA2, 0xA4]);
  assert.deepEqual(virtualKeys('Shift+F24'), [0xA0, 0x87]);
  assert.deepEqual(virtualKeys('f'), [0x46]);
  assert.deepEqual(virtualKeys('ctrl+alt+Left'), [0xA2, 0xA4, 0x25]);
  for (const invalid of ['', 'ctrl+ctrl', 'MouseBack', 'F25', 'Win+f', 'a+ctrl', 'ctrl++']) {
    assert.deepEqual(virtualKeys(invalid), []);
  }
});
