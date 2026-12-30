import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
const root = new URL('../local.dopamemo.dopapaint.sdPlugin/', import.meta.url);
const manifest = JSON.parse(readFileSync(new URL('manifest.json', root), 'utf8'));

test('named category includes its icon and both PNG resolutions', () => {
  assert.ok(manifest.Category);
  assert.ok(manifest.CategoryIcon, 'Stream Deck rejects a category without CategoryIcon');
  for (const suffix of ['.png', '@2x.png']) {
    assert.ok(existsSync(new URL(manifest.CategoryIcon + suffix, root)));
  }
});

test('all action pairs retain unique IDs, sorted names and both image resolutions', () => {
  assert.equal(manifest.Actions.length, 42);
  const ids = manifest.Actions.map(action => action.UUID.split('.').at(-1));
  const original = ['layout','on','off','toggle','settings','cycle','tabs','help','fill','roulette','erase','brush-size','brush-size-opacity','brush-size-shortcut','delete-active-layer','paint-brush','paint-eraser','selection-tool','brush-erase-toggle-cli','paint-brush-toggle','color-swap'];
  assert.deepEqual(new Set(ids), new Set([...original,...original.map(id=>id.replace(/-cli$/,'')+'-server')]));
  const names = Object.fromEntries(manifest.Actions.map(action => [action.UUID.split('.').at(-1),action.Name]));
  assert.equal(names['paint-brush-server'],'ブラシ:svr');
  assert.equal(names['brush-erase-toggle-cli'],'消去する:cli');
  assert.equal(names['brush-erase-toggle-server'],'消去する:svr');
  for (const suffix of ['', '-server']) {
    const action = manifest.Actions.find(item=>item.UUID.endsWith('.paint-brush-toggle'+suffix));
    const brush = manifest.Actions.find(item=>item.UUID.endsWith('.paint-brush'+suffix));
    assert.equal(action.DisableAutomaticStates,true);
    assert.equal(action.Icon,'imgs/prototype/brush-tool-list');
    assert.deepEqual(action.States.map(state=>state.Image),['imgs/prototype/paint-switch-brush','imgs/prototype/paint-switch-eraser']);
    assert.equal(brush.Icon,'imgs/prototype/brush-tool-list');
    assert.equal(brush.States[0].Image,'imgs/prototype/brush-tool');
    for (const id of ['brush-size','brush-size-shortcut','brush-size-opacity']) {
      const size = manifest.Actions.find(item=>item.UUID.endsWith('.'+id+suffix));
      const image = id==='brush-size-opacity' ? 'brush-size-opacity' : 'brush-size';
      assert.equal(size.Icon,`imgs/prototype/${image}-list`);
      assert.equal(size.States[0].Image,`imgs/prototype/${image}`);
    }
  }
  for (const name of ['paint-switch-other-brush','paint-switch-other-eraser']) {
    for (const suffix of ['.png','@2x.png']) assert.ok(existsSync(new URL('imgs/prototype/'+name+suffix,root)));
  }
  const ordered = manifest.Actions.map(action=>action.Name);
  assert.deepEqual(ordered, [...ordered].sort((a,b)=>a.localeCompare(b,'ja')));
  for (const [id, name] of Object.entries(names)) {
    const suffix = id === 'brush-size-shortcut-server' ? ':sk'
      : id.endsWith('-server') ? ':svr' : id === 'brush-size-shortcut' ? ':key' : ':cli';
    assert.ok(name.endsWith(suffix), `${id}: expected suffix ${suffix}`);
  }
  for (const action of manifest.Actions) {
    for (const suffix of ['.png', '@2x.png']) assert.ok(existsSync(new URL(action.Icon + suffix, root)));
    for (const state of action.States) {
      for (const suffix of ['.png', '@2x.png']) assert.ok(existsSync(new URL(state.Image + suffix, root)));
    }
  }
  assert.equal(manifest.Actions.find(action => action.UUID.endsWith('.help')).Name,'[開発中] ここを説明:cli');
  const toggle = manifest.Actions.find(action => action.UUID.endsWith('.toggle'));
  assert.equal(toggle.States.length, 2);
  assert.equal(toggle.DisableAutomaticStates, true);
  assert.deepEqual(toggle.States.map(state => state.Image), ['imgs/prototype/dopa-gray', 'imgs/prototype/dopa-color']);
  for (const id of ['brush-erase-toggle-cli','brush-erase-toggle-server']) {
    const action = manifest.Actions.find(item => item.UUID.endsWith('.'+id));
    assert.equal(action.DisableAutomaticStates,true);
    assert.deepEqual(action.States.map(state=>state.Image),['imgs/prototype/erase-gray','imgs/prototype/erase']);
  }
});
