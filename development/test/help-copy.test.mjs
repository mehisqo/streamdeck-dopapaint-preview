import { test } from 'node:test';
import assert from 'node:assert/strict';
import { collectHelp, identifyTarget } from '../src/help-copy.mjs';
import { pointer, panels, draw } from './help-fixture.mjs';

test('help identifies a control candidate, inactive panel tab and panel while respecting DPI', () => {
  assert.equal(identifyTarget(pointer,panels,draw).name,'size');
  assert.equal(identifyTarget(pointer,panels,draw).panel,'Brush');
  assert.equal(identifyTarget({...pointer,point:[160,120]},panels,draw).name,'カラー');
  assert.equal(identifyTarget({...pointer,point:[1200,600]},panels,draw).name,'2D');
  const scaled = structuredClone(draw);
  for (const row of scaled.button_rects) for(let i=1;i<5;i++) row[i]*=1.5;
  scaled.targets['brush.size'][0]=scaled.targets['brush.size'][0].map(v=>v*1.5);
  assert.equal(identifyTarget(pointer,panels,scaled).name,'size');
});

test('help refuses missing/outside/floating/modal and inconsistent coordinate snapshots', () => {
  for (const p of [{valid:false,reason:'outside app'},{...pointer,point:null},{...pointer,point:[-1,10]}]) {
    assert.equal(identifyTarget(p,panels,draw).kind,'unknown');
  }
  assert.equal(identifyTarget(pointer,panels,draw,{modal_dialog:{open:true}}).kind,'unknown');
  assert.equal(identifyTarget(pointer,{windows:[{...panels.windows[0],floating:true}]},draw).kind,'unknown');
  assert.equal(identifyTarget(pointer,panels,{button_rects:draw.button_rects.slice(0,1)}).kind,'unknown');
  const bad=structuredClone(draw);bad.button_rects[1][1]+=20;
  assert.equal(identifyTarget(pointer,panels,bad).kind,'unknown');
});

test('actual DopaPaint closed modal.active=false does not block the target, while active overlays do', () => {
  const closed = {modal:{active:false},modal_dialog:false,context_menu:null,palette:false,pie:false};
  assert.equal(identifyTarget(pointer,panels,draw,closed).name,'size');
  assert.equal(identifyTarget(pointer,panels,draw,{...closed,modal:{active:true}}).kind,'unknown');
  assert.equal(identifyTarget(pointer,panels,draw,{...closed,palette:{open:true}}).kind,'unknown');
  assert.equal(identifyTarget(pointer,panels,draw,{...closed,pie:{open:false}}).name,'size');
});

test('help text includes grounded candidates and separates selected tools without copying input text', async () => {
  const calls=[];
  const client = async (id,input) => {
    calls.push([id,input]);
    if(id==='ui.state')return {tool:'eraser',mode:'paint'};
    if(id==='panel.list')return panels;
    if(id==='debug.panel')return draw;
    if(id==='find.search')return {places:[{id:'setting:size',shown:'サイズ',about:'Brush diameter.',route:{command:'brush.set'}}]};
    if(id==='cmd.search')return {fast:[{id:'brush.set',match:'word',panels:['Brush']}]};
    if(id==='cmd.skill')return input.group ? {group:input.group,copied:false,text:'Brush Skill complete END_SKILL'} : {groups:[{group:'brush'}]};
    throw new Error(id);
  };

  const result=await collectHelp(client,pointer);
  assert.equal(result.identified,true);
  assert.match(result.text,/Brush diameter/);
  assert.match(result.text,/eraser/);
  assert.match(result.text,/選択中のツールをカーソル下の対象と取り違えない/);
  assert.match(result.text,/Brush Skill complete END_SKILL/);
  assert.ok(calls.filter(([id])=>id==='cmd.skill').every(([,input])=>input.copy===false));
  assert.doesNotMatch(result.text,/PRIVATE_/);
  assert.deepEqual(calls.find(([id])=>id==='find.search')[1],{q:'size',limit:4,similar:false,record:false});
});

test('unknown pointer still yields an honest pasteable request and never searches the selected tool', async () => {
  const calls=[];
  const client=async id=>{calls.push(id);if(id==='ui.state')return{tool:'brush'};if(id==='panel.list')return panels;if(id==='debug.panel')return draw;throw Error(id);};
  const result=await collectHelp(client,{valid:false,reason:'not over app'});
  assert.equal(result.identified,false);
  assert.match(result.text,/対象不明/);
  assert.match(result.text,/not over app/);
  assert.ok(!calls.includes('find.search'));
  assert.ok(!calls.includes('cmd.skill'));
});

test('Puppet warp follows a documented reference from fav to xform, preserving complete native text', async () => {
  const calls=[];
  const puppet=structuredClone(draw);
  puppet.button_rects.find(row=>row[0]==='size')[0]='Puppet warp';
  const client=async(id,input)=>{
    calls.push([id,input]);
    if(id==='ui.state')return {tool:'brush'};
    if(id==='panel.list')return panels;
    if(id==='debug.panel')return puppet;
    if(id==='find.search')return {places:[]};
    if(id==='cmd.get')return {id:'xform.mode'};
    if(id==='cmd.search'){
      assert.deepEqual(input,{q:'Puppet warp',scope:'Brush',limit:24});
      return {fast:[{id:'fav.pick',match:'word',panels:['Brush'],summary:'Starts a transform (`xform.mode`).'},{id:'fake.run',match:'word',panels:['Other']}],similar:[{id:'brush.set'}]};
    }
    if(id==='cmd.skill')return input.group ? {group:input.group,copied:false,text:`ORIGINAL ${input.group}\n${'X'.repeat(5000)}\nEND ${input.group}`} : {groups:[{group:'xform'},{group:'fav'}],skill_groups:[{id:'layers'}]};
    throw Error(id);
  };
  const result=await collectHelp(client,pointer);
  assert.deepEqual(calls.filter(([id,input])=>id==='cmd.skill' && input.group).map(([,input])=>input),[{group:'fav',copy:false},{group:'xform',copy:false}]);
  assert.ok(result.text.indexOf('ORIGINAL fav')<result.text.indexOf('ORIGINAL xform'));
  assert.ok(result.text.includes(`ORIGINAL xform\n${'X'.repeat(5000)}\nEND xform`));
  assert.doesNotMatch(result.text,/fake.run|brush.set/);
  assert.match(result.text,/一致は未確定/);
});

test('unavailable or malformed Skills are reported rather than substituted with the selected tool', async()=>{
  for(const broken of [false,true]) {
    const client=async(id,input)=>{
      if(id==='ui.state')return {tool:'eraser'};
      if(id==='panel.list')return panels;
      if(id==='debug.panel')return draw;
      if(id==='find.search')return {};
      if(id==='cmd.search')return {fast:[{id:'brush.set',match:'word',panels:['Brush']}]};
      if(id==='cmd.skill')return input.group ? {group:'wrong',text:'MALFORMED',copied:false} : {groups:broken?[{group:'brush'}]:[]};
      throw Error(id);
    };

    const result=await collectHelp(client,pointer);
    assert.match(result.text,broken ? /関連Skill本文を取得できませんでした/ : /対応するSkillを絞り込めませんでした/);
    assert.doesNotMatch(result.text,/MALFORMED|## 関連Skill候補/);
  }
});
