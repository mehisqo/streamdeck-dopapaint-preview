import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deleteSelectedLayers } from '../src/layer-deletion.mjs';

const paint = (id, name, parent = null) => ({ id, name, kind:'paint', parent });
const group = (id, parent = null) => ({ id, name:`Group ${id}`, kind:'group', parent });

function mock(...snapshots) {
  const calls = [];
  const client = async (command, input) => {
    calls.push([command, input]);
    return command === 'layer.list' ? snapshots.shift() : {};
  };
  client.workflow = async ops => { calls.push(['workflow',ops]); };
  return { client, calls };
}

test('subtrees containing either spelling of Background are protected before deletion', async () => {
  for (const name of ['Background', '背景']) {
    const outside = paint(5, 'Outside');
    // Leave a layer outside the selection so the background check is independently necessary.
    const snapshot = { layers:[group(1), group(2,1), paint(3,name,2), outside, paint(6,'Keep')], picked:[1,5] };
    const fixture = mock(snapshot);
    await assert.rejects(deleteSelectedLayers(fixture.client), /背景/);
    assert.deepEqual(fixture.calls,[['layer.list',{}]]);
  }
});

test('missing selection, unknown parents and an empty result never send delete', async () => {
  for (const [snapshot, reason] of [
    [{layers:[paint(1,'One'),paint(2,'Two')]}, /選択/],
    [{layers:[paint(1,'One',12),paint(2,'Two')],picked:[1]}, /グループ構造/],
    [{layers:[group(1),paint(2,'One',1)],picked:[1]}, /残りません/],
  ]) {
    const {client,calls} = mock(snapshot);
    await assert.rejects(deleteSelectedLayers(client),reason);
    assert.deepEqual(calls,[['layer.list',{}]]);
  }
});

test('changed selection stops before the batch and a wrong read-back reports failure', async () => {
  const layers = [paint(1,'One'),paint(2,'Two'),paint(3,'Three')];
  const first = mock({layers,picked:[1,2]},{layers,picked:[2,3]});
  await assert.rejects(deleteSelectedLayers(first.client), /変わりました/);
  assert.deepEqual(first.calls,[['layer.list',{}],['layer.list',{}]]);
  const second = mock({layers:layers.map(row => ({...row,picked:false})),active:1},{layers});
  await assert.rejects(deleteSelectedLayers(second.client), /削除結果/);
  assert.deepEqual(second.calls,[['layer.list',{}],['workflow',[
    {action:'layer.delete',input:{id:1}}, {action:'expect.layers',input:{count:2}},
    {action:'layer.select',input:{id:2}},
  ]],['layer.list',{}]]);
});

test('successful deletion focuses the old row or clamps it to the bottom', async () => {
  const layers = [11,12,13,14,15].map(id => paint(id, `Layer ${id}`));
  for (const [picked, expected] of [
    [[13], 14],
    [[15], 14],
    [[15,12], 13],
    [[15,14], 13],
  ]) {
    const before = { layers, picked };
    const after = { layers:layers.filter(row => !picked.includes(row.id)), active:expected };
    const snapshots = picked.length > 1 ? [before,before,after] : [before,after];
    const {client,calls} = mock(...snapshots);
    await deleteSelectedLayers(client);
    const workflow = calls.filter(([command]) => command === 'workflow');
    assert.deepEqual(workflow,[['workflow',[
      {action:'layer.delete',input:picked.length === 1 ? {id:picked[0]} : {selected:true}},
      {action:'expect.layers',input:{count:after.layers.length}},
      {action:'layer.select',input:{id:expected}},
    ]]]);
    assert.deepEqual(calls.at(-1),['layer.list',{}]);
  }
});
