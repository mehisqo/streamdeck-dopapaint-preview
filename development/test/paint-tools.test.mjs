import { test } from 'node:test';
import assert from 'node:assert/strict';
import { executeAction } from '../src/commands.mjs';
import { readPaintCategory, nextPaintCategory } from '../src/paint-tools.mjs';

test('next brush status uses the same return policy without extra reads when it is known', async () => {
  for (const [category,policy,expected] of [
    ['brush','last','eraser'], ['eraser','selected','brush'],
    ['other','brush','brush'], ['other','eraser','eraser'],
  ]) {
    assert.equal(await nextPaintCategory(async () => { throw new Error('unexpected query'); },category,policy),expected);
  }
  for (const [policy,expected,first] of [['selected','eraser','ui.settings'],['last','brush','tool.history']]) {
    const calls=[];
    const next=await nextPaintCategory(async (command,input)=>{
      calls.push([command,input]);
      if (command==='ui.settings') return {name:'消しゴムA'};
      if (command==='tool.history') return {items:['@selection:lasso','ブラシA']};
      if (command==='brush.get') return {params:{erase:input.name==='消しゴムA'}};
      throw new Error('unexpected query');
    },'other',policy);
    assert.equal(next,expected);
    assert.deepEqual(calls.map(([command])=>command),[first,'brush.get']);
  }
});

test('brush status distinguishes saved erasers, temporary erase and other tools', async () => {
  for (const [tool,history,saved,expected] of [
    ['brush',[],{params:{erase:false}},'brush'],
    ['brush',['自作A'],{params:{erase:true}},'eraser'],
    ['brush',['@item:custom'],{snapshot:{species:'eraser'}},'eraser'],
    ['selection',[],null,'other'],
  ]) {
    const calls=[];
    const category=await readPaintCategory(async (command,input)=>{
      calls.push([command,input]);
      if (command==='ui.state') return {tool};
      if (command==='ui.settings') return {name:'自作A',erase:true};
      if (command==='tool.history') return {items:history};
      if (command==='brush.get' || command==='itempreset.get') return saved;
      throw new Error('Unexpected action: '+command);
    });
    assert.equal(category,expected);
    if (tool==='selection') assert.deepEqual(calls,[['ui.state',{}]]);
  }
});

test('brush toggle follows the saved preset instead of the live erase flag', async () => {
  for (const [item,preset,category] of [
    ['消し', {params:{erase:false}}, 'eraser'],
    ['自作A', {params:{erase:true}}, 'brush'],
    ['@item:a', {snapshot:{species:'eraser',body:{brush:{erase:true}}}}, 'brush'],
    [{key:'@item:b'}, {snapshot:{species:'brush',body:{brush:{erase:false}}}}, 'eraser'],
  ]) {
    const calls=[];
    await executeAction('paint-brush-toggle',{otherPaintTool:'brush'},async (command,input)=>{
      calls.push([command,input]);
      if (command==='ui.state') return {tool:'brush'};
      if (command==='ui.settings') return {name:'自作A',erase:true};
      if (command==='tool.history') return {items:[item]};
      if (command==='brush.get' || command==='itempreset.get') return preset;
    });
    assert.deepEqual(calls.at(-1),['tool.recall',{category}]);
    assert.equal(calls.length,5);
  }
});

test('brush toggle returns from other tools using the selected policy or newest paint history', async () => {
  const cases = [
    {setting:'brush',category:'brush'}, {setting:'eraser',category:'eraser'},
    {setting:'last',history:{items:['@selection:lasso','Bucket','自作A'],tools:['Bucket']},category:'eraser'},
    {setting:'last',history:{items:['@item:vector','@item:pen','自作A']},category:'brush'},
    {setting:'last',history:{items:['@fill','@selection:rect']},category:'brush'},
    {setting:'last',history:{items:[]},category:'brush'},
  ];
  for (const {setting,history,category} of cases) {
    const calls=[];
    await executeAction('paint-brush-toggle',{otherPaintTool:setting},async (command,input)=>{
      calls.push([command,input]);
      if (command==='ui.state') return {tool:'selection'};
      if (command==='tool.history') return history;
      if (command==='brush.get') return {params:{erase:true}};
      if (command==='itempreset.get') return {snapshot:{species:input.id==='vector'?'vector':'brush',body:{}}};
    });
    assert.deepEqual(calls.at(-1),['tool.recall',{category}]);
    if (!history) assert.equal(calls.length,2);
  }
});

test('last selected mode uses the retained brush instead of stale drawing history', async () => {
  for (const [setting, name, erase, liveErase, expected] of [
    [undefined,'自作A',true,false,'eraser'],
    ['selected','自作A',true,true,'eraser'],
    ['selected','消しという名前のペン',false,true,'brush'],
  ]) {
    const calls=[];
    await executeAction('paint-brush-toggle',{otherPaintTool:setting},async (command,input)=>{
      calls.push([command,input]);
      if (command==='ui.state') return {tool:'selection'};
      if (command==='ui.settings') return {name,erase:liveErase};
      if (command==='brush.get') return {params:{erase}};
      if (command==='tool.recall') return {};
      throw new Error('Unexpected command: '+command);
    });
    assert.deepEqual(calls,[['ui.state',{}],['ui.settings',{path:'/current/brush'}],
      ['brush.get',{name}],['tool.recall',{category:expected}]]);
  }
});

test('last selected mode does not change tools when the retained brush cannot be identified', async () => {
  const calls=[];
  await assert.rejects(executeAction('paint-brush-toggle',{},async (command,input)=>{
    calls.push([command,input]);
    if (command==='ui.state') return {tool:'selection'};
    if (command==='ui.settings') return {erase:true};
  }),/現在のブラシ名/);
  assert.deepEqual(calls,[['ui.state',{}],['ui.settings',{path:'/current/brush'}]]);
});

test('eraser protection uses the stored preset attributes, including item snapshots', async () => {
  const cases = [
    {name:'自作A', current:true, item:'自作A', preset:{params:{erase:true}}, blocked:true},
    {name:'消し', current:true, item:'消し', preset:{params:{erase:false}}, blocked:false},
    {name:'同じペン', current:true, item:{key:'@item:p1'}, preset:{snapshot:{species:'eraser',body:{brush:{erase:true}}}}, blocked:true},
    {name:'同じペン', current:true, item:'@item:p2', preset:{snapshot:{species:'brush',body:{brush:{erase:false}}}}, blocked:false},
    {name:'描画へ', current:false, item:'描画へ', preset:{brush:{erase:false}}, blocked:false},
  ];
  for (const {name,current,item,preset,blocked} of cases) {
    const calls = [];
    const client = async (command,input) => {
      calls.push([command,input]);
      if (command === 'ui.settings') return {id:'test',name,erase:current,size:20};
      if (command === 'tool.history') return {items:[item]};
      if (command === 'brush.get' || command === 'itempreset.get') return preset;
    };
    await executeAction('brush-erase-toggle-cli',{blockEraser:true},client);
    const key = typeof item === 'string' ? item : item.key;
    assert.deepEqual(calls, [
      ['ui.settings',{path:'/current/brush'}],['tool.history',{}],
      key.startsWith('@item:') ? ['itempreset.get',{id:key.slice(6)}] : ['brush.get',{name}],
      ...(blocked ? [] : [['brush.set',{erase:!current}]]),
    ]);
  }
});

test('unknown preset classification warns before changing the brush', async () => {
  const calls = [];
  const client = async (command,input) => {
    calls.push(command);
    if (command === 'ui.settings') return {id:1,name:'Custom',erase:true};
    if (command === 'tool.history') return {items:['Custom']};
    return {};
  };
  await assert.rejects(executeAction('brush-erase-toggle-cli',{blockEraser:true},client), /登録済みプリセット/);
  assert.deepEqual(calls,['ui.settings','tool.history','brush.get']);
});

test('a brush change during the erase toggle stops the size write', async () => {
  const writes = [];
  let id = 1;
  const client = async (action, input) => {
    if (action === 'ui.settings') return {id, name: 'Brush', size: id === 1 ? 20 : 10, erase: id !== 1};
    writes.push(input);
    id = 2;
  };
  await assert.rejects(executeAction('brush-erase-toggle-cli', {keepBrushSize:true}, client), /サイズを引き継げませんでした/);
  assert.deepEqual(writes, [{erase:true}]);
});

test('selection button covers all shapes from the DopaPaint 2.8.0 reference', async () => {
  const cases = [
    ['all', 'tool.set', {tool:'selection'}],
    ...['lasso','rect','oval','brush'].map(shape => [shape,'tool.set',{tool:'selection',shape}]),
    ...Object.entries({wand:'wand',range:'range',part:'island',face:'polygon',vector:'vecsel'})
      .map(([mode,tool]) => [mode,'fav.pick',{tool}]),
    ['weight','tool.set',{tool:'selection'},['sel.set',{shape:'weight'}]],
  ];
  for (const [selectionMode, command, input, extra] of cases) {
    const calls = [];
    await executeAction('selection-tool', {selectionMode}, async (id, data) => {
      calls.push([id,data]);
      if (id === 'ui.state') return {tool:'fill'};
    });
    assert.deepEqual(calls, [['ui.state',{}],[command,input],...(extra ? [extra] : [])], selectionMode);
  }
});

test('selection toggle aborts when dismissal could affect an auxiliary tool', async () => {
  const calls = [];
  const client = async (id, input) => {
    calls.push([id,input]);
    if (id === 'ui.state') return {tool:'selection'};
    return {available:true,target:'eyedropper',targets:['eyedropper','selection']};
  };
  await assert.rejects(executeAction('selection-tool', {}, client), /選択ツールを終了/);
  assert.deepEqual(calls, [['ui.state',{}],['tool.dismiss',{}]]);
});
