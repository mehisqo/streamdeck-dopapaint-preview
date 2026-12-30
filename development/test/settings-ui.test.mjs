import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { builtinNames } from '../src/catalog.mjs';

// Exercise the actual shipped scripts with a minimal DOM adapter.
function inspector(kind, settings = {}) {
  class Element {
    children=[];listeners={};value='';hidden=false;
    append(child){this.children.push(child);} replaceChildren(){this.children=[];}
    setAttribute(){} addEventListener(event,handler){this.listeners[event]=handler;} focus(){}
    fire(event){this.listeners[event]?.({target:this});}
  }
  const elements=new Map();
  const element=id=>{if(!elements.has(id))elements.set(id,new Element());return elements.get(id);};
  const sockets=[];
  class Socket {
    static OPEN=1;readyState=1;sent=[];
    constructor(){sockets.push(this);}send(data){this.sent.push(JSON.parse(data));}
  }
  const context=vm.createContext({window:{},WebSocket:Socket,setTimeout:()=>1,clearTimeout:()=>{},document:{
    getElementById:element,createElement:()=>new Element(),
    querySelector:()=>element('layoutRows').children.at(-1)?.children[1],
  }});
  for(const script of ['layout-catalog.js','settings.js']) vm.runInContext(readFileSync(new URL('../local.dopamemo.dopapaint.sdPlugin/ui/'+script,import.meta.url),'utf8'),context);
  context.window.connectElgatoStreamDeckSocket(1234,'test','registerPropertyInspector','{}',JSON.stringify({
    action:`local.dopamemo.dopapaint.${kind}`,payload:{settings},
  }));
  sockets[0].onopen();
  return {element,socket:sockets[0]};
}
function lastSettings(socket){return socket.sent.filter(m=>m.event==='setSettings').at(-1).payload;}

test('both erase toggles save the optional brush size setting', () => {
  for (const kind of ['brush-erase-toggle-cli','brush-erase-toggle-server']) {
    const {element,socket}=inspector(kind,{pid:'123'});
    assert.equal(element('brushEraseOptions').hidden,false);
    const field=element('keepBrushSize');
    assert.equal(field.checked,false);
    field.checked=true;
    field.fire('change');
    assert.deepEqual(lastSettings(socket),{pid:'123',keepBrushSize:true});
    assert.equal(inspector(kind,lastSettings(socket)).element('keepBrushSize').checked,true);
    field.checked=false;
    field.fire('change');
    assert.equal(lastSettings(socket).keepBrushSize,false);
    const block = element('blockEraser');
    assert.equal(block.checked,false);
    block.checked=true;
    block.fire('change');
    assert.equal(lastSettings(socket).blockEraser,true);
    assert.equal(inspector(kind,lastSettings(socket)).element('blockEraser').checked,true);
  }
  assert.equal(inspector('paint-eraser').element('brushEraseOptions').hidden,true);
});

test('both brush toggles default to selection and save each return policy', () => {
  for (const kind of ['paint-brush-toggle', 'paint-brush-toggle-server']) {
    const {element,socket}=inspector(kind,{pid:'123'});
    assert.equal(element('paintBrushToggleOptions').hidden,false);
    assert.equal(element('otherPaintTool').value,'selected');
    for (const value of ['brush','eraser','last','selected']) {
      element('otherPaintTool').value=value;
      element('otherPaintTool').fire('change');
      assert.equal(lastSettings(socket).otherPaintTool,value);
      assert.equal(inspector(kind,lastSettings(socket)).element('otherPaintTool').value,value);
    }
  }
  assert.equal(inspector('paint-brush').element('paintBrushToggleOptions').hidden,true);
});

test('both color swap inspectors save checked intervals and keep the spare paint color', () => {
  for (const kind of ['color-swap','color-swap-server']) {
    const spareColor=[0,0.25,1];
    const {element,socket}=inspector(kind,{spareColor});
    const toggle=element('colorAutoRefresh');
    const seconds=element('colorRefreshSeconds');
    assert.equal(element('colorSwapHelp').hidden,false);
    assert.equal(toggle.checked,true);
    assert.equal(Number(seconds.value),3);
    assert.equal(element('exeField').hidden,kind.endsWith('-server'));
    seconds.value='8';
    seconds.fire('change');
    toggle.checked=false;
    toggle.fire('change');
    assert.equal(element('colorRefreshField').hidden,true);
    assert.deepEqual(lastSettings(socket),{spareColor,colorRefreshSeconds:8,colorAutoRefresh:false});
    toggle.checked=true;
    toggle.fire('change');
    seconds.value='0';
    seconds.fire('change');
    assert.equal(Number(seconds.value),8);
    assert.equal(lastSettings(socket).colorRefreshSeconds,8);
  }
});

test('selection tool defaults to the last variant and saves each of the ten explicit shapes', () => {
  const {element, socket} = inspector('selection-tool', {pid:'456'});
  const field = element('selectionMode');
  assert.equal(element('selectionToolFields').hidden, false);
  assert.equal(inspector('paint-eraser').element('selectionToolFields').hidden, true);
  assert.equal(field.value, 'all');
  assert.deepEqual(field.children.map(item => item.value),
    ['all','lasso','rect','oval','wand','range','brush','part','face','weight','vector']);
  for (const {value} of field.children) {
    field.value = value;
    field.fire('change');
    assert.deepEqual(lastSettings(socket), {pid:'456',selectionMode:value});
  }
  assert.equal(inspector('selection-tool', {selectionMode:'lasso'}).element('selectionMode').value, 'lasso');
});

test('cycle inspector preserves existing custom names and supports editing, ordering and deleting',()=>{
  const {element,socket}=inspector('cycle',{layouts:['A','B'],exe:'custom.exe'});
  assert.equal(element('cycleFields').hidden,false);
  element('addLayout').fire('click');
  let rows=element('layoutRows').children;
  assert.equal(rows.length,3);
  rows[2].children[0].children[0].value='custom';rows[2].children[0].children[0].fire('change');
  rows=element('layoutRows').children;
  rows[2].children[1].value='C';rows[2].children[1].fire('input');
  rows[2].children[0].children[1].fire('click');
  assert.deepEqual(lastSettings(socket).layouts,['A','C','B']);
  rows=element('layoutRows').children;rows[0].children[0].children[3].fire('click');
  assert.deepEqual(lastSettings(socket).layouts,['C','B']);
  assert.equal(lastSettings(socket).exe,'custom.exe');
  rows=element('layoutRows').children;
  rows[1].children[1].value='C';rows[1].children[1].fire('input');
  assert.match(element('validation').textContent,/重複/);
});

test('all nine built-ins are selectable with exact CLI values and live candidates can add new ones',()=>{
  const {element,socket}=inspector('cycle',{layouts:['2D paint','自分用_2D']});
  const first=()=>element('layoutRows').children[0];
  assert.equal(first().children[0].children[0].value,'builtin');
  assert.equal(element('layoutRows').children[1].children[0].children[0].value,'custom');
  assert.deepEqual(first().children[1].children.map(row=>row.value),builtinNames);
  for(const name of builtinNames){first().children[1].value=name;first().children[1].fire('change');assert.equal(lastSettings(socket).layouts[0],name);}
  const request=socket.sent.find(m=>m.event==='sendToPlugin').payload;
  const catalog=[...builtinNames,'future layout'].map(name=>({name,label:name}));
  socket.onmessage({data:JSON.stringify({event:'sendToPropertyInspector',payload:{event:'layoutCatalog',requestId:'old',layouts:[]}})});
  assert.equal(first().children[1].children.length,9);
  socket.onmessage({data:JSON.stringify({event:'sendToPropertyInspector',payload:{event:'layoutCatalog',requestId:request.requestId,layouts:catalog}})});
  assert.equal(first().children[1].children.length,10);
  assert.equal(first().children[1].value,'Vector timeline');
  assert.match(element('catalogStatus').textContent,/10件/);
  element('reloadLayouts').fire('click');
  const latest=socket.sent.at(-1).payload;
  socket.onmessage({data:JSON.stringify({event:'sendToPropertyInspector',payload:{event:'layoutCatalog',requestId:latest.requestId,error:'offline'}})});
  assert.equal(first().children[1].children.length,10);
  assert.match(element('catalogStatus').textContent,/取得できません/);
});

test('only relevant controls show and old settings restore without losing the saved layout',()=>{
  const toggle=inspector('toggle');
  assert.equal(toggle.element('toggleHelp').hidden,false);
  assert.equal(toggle.element('layoutFields').hidden,true);
  const tabs=inspector('tabs');
  assert.equal(tabs.element('tabsHelp').hidden,false);
  assert.equal(tabs.element('layoutFields').hidden,true);
  assert.ok(!tabs.socket.sent.some(m=>m.event==='sendToPlugin'));
  const help=inspector('help');
  assert.equal(help.element('helpHelp').hidden,false);
  assert.equal(help.element('layoutFields').hidden,true);
  const layout=inspector('layout',{layout:'自分用_2D',restore:'saved'});
  assert.equal(layout.element('layout').value,'自分用_2D');
  assert.equal(layout.element('restore').value,'saved');
  layout.socket.onmessage({data:JSON.stringify({event:'didReceiveSettings',payload:{settings:{layout:'変更後'}}})});
  assert.equal(layout.element('layout').value,'変更後');
});

test('layer deletion focus adjustment defaults on and saves an explicit off setting', () => {
  const { element, socket } = inspector('delete-active-layer', { exe:'custom.exe' });
  assert.equal(element('deleteLayerHelp').hidden, false);
  assert.equal(element('adjustFocus').checked, true);
  element('adjustFocus').checked = false;
  element('adjustFocus').fire('change');
  assert.deepEqual(lastSettings(socket), { exe:'custom.exe', adjustFocus:false });
  const restored = inspector('delete-active-layer', lastSettings(socket));
  assert.equal(restored.element('adjustFocus').checked, false);
  restored.element('adjustFocus').checked = true;
  restored.element('adjustFocus').fire('change');
  assert.equal(lastSettings(restored.socket).adjustFocus, true);
  assert.equal(inspector('erase').element('deleteLayerHelp').hidden, true);
});

test('server inspectors reuse their settings and request the catalog or key bindings', () => {
  const cycle = inspector('cycle-server');
  assert.equal(cycle.element('exeField').hidden,true);
  assert.equal(cycle.element('cycleFields').hidden,false);
  assert.equal(cycle.socket.sent.find(message=>message.event==='sendToPlugin').payload.event,'getLayouts');
  const shortcut = inspector('brush-size-shortcut-server');
  assert.equal(shortcut.element('brushShortcutHelp').hidden,false);
  assert.equal(shortcut.socket.sent.find(message=>message.event==='sendToPlugin').payload.event,'getBrushKeys');
  assert.equal(inspector('delete-active-layer-server').element('deleteLayerHelp').hidden,false);
  assert.equal(inspector('selection-tool-server').element('selectionToolFields').hidden,false);
});
