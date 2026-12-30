import { test } from 'node:test';
import assert from 'node:assert/strict';
import { builtinNames, builtinOptions } from '../src/catalog.mjs';
import { executeAction } from '../src/commands.mjs';

test('all nine current built-ins retain their exact CLI values while displaying friendly labels', () => {
  assert.equal(builtinNames.length, 9);
  assert.deepEqual(builtinOptions().map(row => row.name), builtinNames);
  assert.equal(builtinOptions().find(row => row.name === '2D paint').label, '2Dペイント（2D paint）');
  const rows = builtinNames.map(name => ({name,builtin:true}));
  assert.equal(builtinOptions([...rows,{name:'future layout',builtin:true},{name:'custom',builtin:false}]).length, 10);
  assert.ok(!builtinOptions([{name:'custom',builtin:false}]).length);
});

test('tab cycling follows current open tabs and new order rather than saved layouts', async () => {
  let tabs = ['A','B','C'], current = 'A';
  const opens = [];
  const client = async (id, input) => {
    if (id === 'layout.list') return {tabs:[...tabs],current,layouts:[{name:'closed'}]};
    if (id === 'ui.state') return {layout:current};
    assert.equal(id,'layout.open'); opens.push(input.name); current=input.name;
  };
  for (const next of ['B','C','A']) {
    await executeAction('tabs', {}, client); assert.equal(current,next);
  }
  tabs = ['C','A','B'];
  await executeAction('tabs', {}, client); assert.equal(current,'B');
  tabs = ['A','B'];
  await executeAction('tabs', {}, client); assert.equal(current,'A');
  tabs = ['A','new','B'];
  await executeAction('tabs', {}, client); assert.equal(current,'new');
  assert.ok(!opens.includes('closed'));
  const count=opens.length;
  tabs=['new']; await executeAction('tabs',{},client); assert.equal(opens.length,count);
  tabs=[]; current=null; await executeAction('tabs',{},client); assert.equal(opens.length,count);
  tabs=['A','B']; current='missing';
  await assert.rejects(executeAction('tabs',{},client),/タブ一覧/);
  assert.equal(opens.length,count);
});
