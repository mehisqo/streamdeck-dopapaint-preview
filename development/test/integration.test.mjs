import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once, EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';
import { existsSync, mkdirSync, mkdtempSync, cpSync, copyFileSync, writeFileSync, appendFileSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { WebSocketServer } from 'ws';
import { invoke } from './mock-cli.mjs';

test('host runtime executes the CLI and direct-server actions without touching the real app or clipboard', { timeout: 180000 }, async t => {
  const cwd = mkdtempSync(join(tmpdir(), 'dopamemo-plugin-test-'));
  const root = fileURLToPath(new URL('../local.dopamemo.dopapaint.sdPlugin/', import.meta.url));
  for (const file of ['manifest.json', 'package.json', 'bin','helpers']) cpSync(join(root, file), join(cwd, file), { recursive:true });
  for (const file of ['ctl','workflow']) copyFileSync(fileURLToPath(new URL('./mock-cli.mjs', import.meta.url)), join(cwd, file));
  copyFileSync(fileURLToPath(new URL('./help-fixture.mjs', import.meta.url)), join(cwd, 'help-fixture.mjs'));
  copyFileSync(fileURLToPath(new URL('./mock-context.ps1', import.meta.url)), join(cwd, 'helpers','context.ps1'));
  const readState = () => JSON.parse(readFileSync(join(cwd, 'mock-state.json'), 'utf8'));
  const setState = state => writeFileSync(join(cwd, 'mock-state.json'), JSON.stringify(state));
  setState({ on:false, layout:'A' });
  const directCalls = [];
  let token = 'synthetic-token';
  const directServer = createServer(async (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.headers['x-dopagaki-token'] !== token) {
      res.writeHead(403).end(JSON.stringify({ok:false,error:'Unauthorized'}));
      return;
    }
    let body = '';
    for await (const chunk of req) body += chunk;
    const input = JSON.parse(body);
    directCalls.push([req.method, req.url, input]);
    res.end(JSON.stringify(invoke(decodeURIComponent(req.url.slice('/actions/'.length)), input, cwd)));
  });
  directServer.listen(0, '127.0.0.1');
  await once(directServer, 'listening');
  const controlHome = join(cwd, 'control');
  const windows = join(controlHome, 'windows');
  mkdirSync(windows,{recursive:true});
  function registerWindow() {
    writeFileSync(join(windows,`${process.pid}.json`), JSON.stringify({
      pid:process.pid, port:directServer.address().port, token,
    }));
  }
  registerWindow();
  const server = new WebSocketServer({ host:'127.0.0.1', port:0 });
  await once(server, 'listening');
  const connection = once(server, 'connection');
  const node = process.env.STREAMDECK_NODE || process.execPath;
  const child = spawn(node, ['bin/plugin.js', '-port', String(server.address().port),
    '-pluginUUID', 'local.dopamemo.dopapaint', '-registerEvent', 'registerPlugin', '-info', JSON.stringify({
      application:{ version:'7.6.1', platform:'windows', language:'ja' },
      plugin:{ uuid:'local.dopamemo.dopapaint', version:'0.18.8.0' },
      devices:[{ id:'test', name:'Test', type:0, size:{columns:5,rows:3} }],
    })], { cwd, windowsHide:true, env:{...process.env,DOPAPAINT_HOME:controlHome} });
  t.after(async () => {
    const exited = child.exitCode !== null ? Promise.resolve() : once(child, 'exit');
    child.kill(); await exited;
    for (const client of server.clients) client.terminate();
    await new Promise(resolve => server.close(resolve));
    directServer.closeAllConnections();
    await new Promise(resolve => directServer.close(resolve));
    rmSync(cwd, {recursive:true,force:true,maxRetries:5,retryDelay:100});
  });
  let stderr = '';
  child.stderr.on('data', chunk => { stderr += chunk; });
  const failed = new Promise((_, reject) => {
    child.once('exit', code => reject(new Error(`Plugin exit ${code}: ${stderr}`)));
    child.once('error', reject);
  });
  const [socket] = await Promise.race([connection, failed]);
  const messages = [];
  const incoming = new EventEmitter();
  socket.on('message', raw => { messages.push(JSON.parse(raw)); incoming.emit('message'); });
  async function waitFor(predicate, after = 0) {
    const deadline = Date.now() + 6500;
    while (true) {
      const found = messages.slice(after).find(predicate);
      if (found) return found;
      assert.ok(Date.now() < deadline, `Timed out: ${JSON.stringify(messages.slice(after))}`);
      await Promise.race([once(incoming, 'message', {signal:AbortSignal.timeout(6500)}), failed])
        .catch(error => { throw new Error(`Waiting for Deck reply: ${JSON.stringify(messages.slice(after))}`, {cause:error}); });
    }
  }
  const settings = new Map();
  function send(kind, event, extra = {}) {
    const payload = { settings:settings.get(kind), controller:'Keypad', coordinates:{column:0,row:0}, state:0, isInMultiAction:false, ...extra };
    socket.send(JSON.stringify({ action:`local.dopamemo.dopapaint.${kind}`, context:kind, device:'test', event, payload }));
  }
  let barrierId = 0;
  async function waitForQuietCompletion(kind, after) {
    // A read-only catalog request uses the same queue as ordinary key presses.
    // Its reply establishes that the previous operation has finished.
    const barrier = kind.endsWith('-server') ? 'paint-brush-server' : 'cycle';
    const requestId = 'completion-'+ ++barrierId;
    const start = messages.length;
    send(barrier,'propertyInspectorDidAppear');
    send(barrier,'sendToPlugin',{event:'getLayouts',requestId,settings:{exe:node}});
    await waitFor(m=>m.event==='sendToPropertyInspector' && m.payload.requestId===requestId,start);
    send(barrier,'propertyInspectorDidDisappear');
    assert.ok(!messages.slice(after).some(m=>m.context===kind && ['showOk','showAlert'].includes(m.event)),kind);
  }
  for (const kind of ['toggle','cycle','settings','layout','on','off','tabs','help','fill','roulette','erase','brush-size','brush-size-opacity','brush-size-shortcut','delete-active-layer','paint-brush','paint-eraser','selection-tool','paint-brush-server']) {
    settings.set(kind, { exe:node, layout:'A', layouts:['A','B','C'] });
    send(kind, 'willAppear');
  }
  await waitFor(m => m.event === 'setState' && m.context === 'toggle' && m.payload.state === 0);
  await waitFor(m => m.event === 'setTitle' && m.context === 'cycle' && m.payload.title === 'A');
  send('cycle','propertyInspectorDidAppear');
  let cursor = messages.length;
  send('cycle','sendToPlugin',{event:'getLayouts',requestId:'catalog-test',settings:{exe:node}});
  const reply = await waitFor(m=>m.event==='sendToPropertyInspector' && m.payload.requestId==='catalog-test',cursor);
  assert.deepEqual(reply.payload.layouts.map(row=>row.name),['2D paint','3D paint']);
  assert.equal(reply.payload.layouts[0].label,'2Dペイント（2D paint）');
  cursor=messages.length;send('help','keyDown');
  await waitFor(m=>m.event==='showOk' && m.context==='help',cursor);
  const helpText=()=>readFileSync(join(cwd,'copied-help.txt'),'utf8');
  assert.match(helpText(),/Brush diameter/);
  assert.match(helpText(),/Brush Skill full text END_SKILL/);
  assert.match(helpText(),/DopaPaintの操作について、日本語/);
  assert.doesNotMatch(helpText(),/PRIVATE_/);
  assert.ok(messages.some(m=>m.event==='setTitle' && m.context==='help' && m.payload.title==='説明文\nコピー済み'));
  setState({...readState(),helpPointer:{valid:false,reason:'not over app'}});
  cursor=messages.length;send('help','keyDown');
  await waitFor(m=>m.event==='showOk' && m.context==='help',cursor);
  assert.match(helpText(),/対象不明/);
  assert.match(helpText(),/not over app/);
  const beforeError=helpText();
  setState({...readState(),copyError:true});
  cursor=messages.length;send('help','keyDown');
  await waitFor(m=>m.event==='showAlert' && m.context==='help',cursor);
  assert.equal(helpText(),beforeError);
  setState({...readState(),copyError:false,selection:{active:true,texels:20}});
  cursor=messages.length;send('fill','keyDown');
  await waitForQuietCompletion('fill',cursor);
  assert.deepEqual(readState().selection,{active:true,texels:20});
  assert.equal(readState().filledTexels,20);
  setState({...readState(),selection:{active:false,texels:0}});
  cursor=messages.length;send('fill','keyDown');
  await waitForQuietCompletion('fill',cursor);
  assert.deepEqual(readState().selection,{active:false,texels:0});
  assert.equal(readState().filledTexels,100);
  setState({...readState(),reject:'sel.fill'});
  cursor=messages.length;send('fill','keyDown');
  await waitFor(m=>m.event==='showAlert' && m.context==='fill',cursor);
  assert.deepEqual(readState().selection,{active:false,texels:0});
  setState({...readState(),reject:undefined,selection:{unexpected:false},filledTexels:undefined});
  cursor=messages.length;send('fill','keyDown');
  await waitFor(m=>m.event==='showAlert' && m.context==='fill',cursor);
  assert.deepEqual(readState().selection,{unexpected:false});
  assert.equal(readState().filledTexels,undefined);
  for (const selection of [{active:true,texels:20},{active:false,texels:0}]) {
    setState({...readState(),selection});
    cursor=messages.length;send('erase','keyDown');
    await waitForQuietCompletion('erase',cursor);
    assert.deepEqual(readState().selection,selection);
    assert.equal(readState().erasedTexels,selection.active ? 20 : 100);
    assert.equal(readState().filledTexels,undefined);
  }
  setState({...readState(),selection:{unexpected:false},erasedTexels:undefined});
  cursor=messages.length;send('erase','keyDown');
  await waitFor(m=>m.event==='showAlert' && m.context==='erase',cursor);
  assert.deepEqual(readState().selection,{unexpected:false});
  assert.equal(readState().erasedTexels,undefined);
  function point(x, y) {
    appendFileSync(join(cwd,'mock-pointer.jsonl'), JSON.stringify({ valid:true, point:[x,y], client:[2000,1600] }) + '\n');
  }
  function callsSince(index) {
    return readFileSync(join(cwd,'mock-calls.jsonl'),'utf8').trim().split('\n').slice(index)
      .map(line => JSON.parse(line)).filter(args => args[0] !== '--windows')
      .map(args => [args[0], args[0] === 'workflow' ? args.at(-1) : JSON.parse(args[2])]);
  }
  const markCalls = () => readFileSync(join(cwd,'mock-calls.jsonl'),'utf8').trim().split('\n').length;
  async function deleteLayer(expectedEvent, expectedCalls) {
    const first = markCalls();
    const since = messages.length;
    send('delete-active-layer','keyDown');
    if (expectedEvent === 'showAlert') await waitFor(m => m.event === expectedEvent && m.context === 'delete-active-layer', since);
    else await waitForQuietCompletion('delete-active-layer', since);
    const calls = callsSince(first);
    assert.deepEqual(calls.filter(([cmd]) => cmd.startsWith('layer.') || cmd === 'workflow'), expectedCalls);
    assert.ok(calls.every(([cmd]) => !cmd.startsWith('input.')));
  }
  function workflow(deleteInput, count, nextId) {
    return ['workflow',{ ops:[
      {action:'layer.delete',input:deleteInput},
      {action:'expect.layers',input:{count}},
      ...(nextId === undefined ? [] : [{action:'layer.select',input:{id:nextId}}]),
    ] }];
  }
  const sampleLayers = [
    {id:41,kind:'paint',name:'線画'},
    {id:42,kind:'group',name:'グループ'},
    {id:43,kind:'group',name:'内側',parent:42},
    {id:44,kind:'paint',name:'色',parent:43},
    {id:45,kind:'paint',name:'背景'},
    {id:46,kind:'paint',name:'予備'},
  ];
  setState({...readState(),activeLayer:42,pickedLayers:[42],layers:sampleLayers});
  await deleteLayer('quiet',[['layer.list',{}],workflow({id:42},3,45),['layer.list',{}]]);
  assert.deepEqual(readState().layers.map(row => row.id),[41,45,46]);
  assert.equal(readState().activeLayer,45);
  setState({...readState(),activeLayer:41,pickedLayers:[41,42],layers:sampleLayers});
  await deleteLayer('quiet',[['layer.list',{}],['layer.list',{}],workflow({selected:true},2,45),['layer.list',{}]]);
  assert.deepEqual(readState().layers.map(row => row.id),[45,46]);
  setState({...readState(),activeLayer:41,pickedLayers:[41,45],layers:sampleLayers});
  await deleteLayer('showAlert',[['layer.list',{}]]);
  assert.deepEqual(readState().layers,sampleLayers);
  const noBackground = sampleLayers.filter(row => row.id !== 45);
  setState({...readState(),activeLayer:41,pickedLayers:[41,42,46],layers:noBackground});
  await deleteLayer('showAlert',[['layer.list',{}]]);
  assert.deepEqual(readState().layers,noBackground);
  setState({...readState(),activeLayer:41,pickedLayers:[41],layers:sampleLayers,reject:'layer.delete'});
  await deleteLayer('showAlert',[['layer.list',{}],workflow({id:41},5,42)]);
  assert.deepEqual(readState().layers,sampleLayers);
  setState({...readState(),reject:undefined,keepLayers:true});
  await deleteLayer('showAlert',[['layer.list',{}],workflow({id:41},5,42)]);
  assert.deepEqual(readState().layers,sampleLayers);
  assert.equal(readState().activeLayer,41);
  setState({...readState(),keepLayers:false});
  settings.set('delete-active-layer', {...settings.get('delete-active-layer'),adjustFocus:false});
  setState({...readState(),activeLayer:42,pickedLayers:[42],layers:sampleLayers});
  await deleteLayer('quiet',[['layer.list',{}],workflow({id:42},3),['layer.list',{}]]);
  assert.deepEqual(readState().layers.map(row => row.id),[41,45,46]);
  assert.equal(readState().activeLayer,41);
  setState({...readState(),activeLayer:45,pickedLayers:[41,45],layers:sampleLayers});
  await deleteLayer('showAlert',[['layer.list',{}]]);
  assert.deepEqual(readState().layers,sampleLayers);
  setState({...readState(),activeLayer:41,pickedLayers:[41,42,46],layers:noBackground});
  await deleteLayer('showAlert',[['layer.list',{}]]);
  assert.deepEqual(readState().layers,noBackground);

  async function waitCall(index, predicate) {
    const deadline = Date.now() + 4500;
    while (!callsSince(index).some(predicate)) {
      assert.ok(Date.now() < deadline, JSON.stringify(callsSince(index)));
      await new Promise(resolve => setTimeout(resolve, 25));
    }
  }
  point(800, 400);
  let start = markCalls();
  cursor = messages.length;
  send('brush-size','keyDown');
  await waitCall(start, ([cmd, args]) => cmd === 'brush.adjust' && args.begin === true);
  point(800, 340);
  await new Promise(resolve => setTimeout(resolve, 150));
  assert.ok(callsSince(start).every(([cmd, args]) => cmd !== 'brush.adjust' || args.dx === undefined));
  point(1040, 320);
  await waitCall(start, ([cmd, args]) => cmd === 'brush.adjust' && args.dx === 120);
  send('brush-size','keyUp');
  await waitCall(start, ([cmd,args])=>cmd==='brush.adjust' && args.confirm===true);
  await new Promise(resolve=>setTimeout(resolve,150));
  assert.deepEqual(callsSince(start).filter(([cmd, args]) => cmd === 'brush.adjust' && Object.keys(args).length),
    [['brush.adjust',{begin:true,at:[800,400]}],['brush.adjust',{dx:120}],['brush.adjust',{confirm:true}]]);

  point(800, 400);
  start = markCalls();
  cursor = messages.length;
  send('brush-size-opacity','keyDown');
  await waitCall(start, ([cmd, args]) => cmd === 'ui.settings' && args.path === '/profile/ui/drag_adjust');
  await new Promise(resolve => setTimeout(resolve, 150));
  point(800, 320);
  await waitCall(start, ([cmd, args]) => cmd === 'view.drag' && args.hold === true && args.to[1] === 320);
  point(900, 300);
  await waitCall(start, ([cmd, args]) => cmd === 'input.pointer' && args.events[0].at[1] === 300);
  send('brush-size-opacity','keyUp');
  await waitCall(start, ([cmd,args])=>cmd==='view.drag' && args.release===true);
  await new Promise(resolve=>setTimeout(resolve,150));
  assert.ok(callsSince(start).some(([cmd, args]) => cmd === 'view.drag' && args.release === true));

  point(800, 400);
  start = markCalls();
  send('brush-size','keyDown');
  await waitCall(start, ([cmd, args]) => cmd === 'brush.adjust' && args.begin === true);
  point(960, 400);
  await waitCall(start, ([cmd, args]) => cmd === 'brush.adjust' && args.dx === 80);
  send('brush-size','willDisappear');
  await waitCall(start, ([cmd, args]) => cmd === 'brush.adjust' && args.cancel === true);
  assert.ok(callsSince(start).every(([cmd, args]) => cmd !== 'brush.adjust' || !args.confirm));
  await new Promise(resolve => setTimeout(resolve, 150));

  point(800, 400);
  start = markCalls();
  send('brush-size-opacity','keyDown');
  await waitCall(start, ([cmd, args]) => cmd === 'ui.settings' && args.path === '/profile/ui/drag_adjust');
  await new Promise(resolve => setTimeout(resolve, 150));
  point(900, 320);
  await waitCall(start, ([cmd, args]) => cmd === 'view.drag' && args.hold === true);
  send('brush-size-opacity','willDisappear');
  await waitCall(start, ([cmd, args]) => cmd === 'view.drag' && args.release === true);
  assert.ok(callsSince(start).some(([cmd, args]) => cmd === 'input.pointer' &&
    args.events[0].at[0] === 800 && args.events[0].at[1] === 400));
  await new Promise(resolve => setTimeout(resolve, 150));
  send('brush-size-shortcut','propertyInspectorDidAppear');
  cursor = messages.length;
  send('brush-size-shortcut','sendToPlugin',{event:'getBrushKeys',requestId:'brush-keys-test',settings:{exe:node}});
  const keys = await waitFor(m=>m.event==='sendToPropertyInspector' && m.payload.requestId==='brush-keys-test',cursor);
  assert.deepEqual(keys.payload.bindings,[
    {scope:'2d',key:'ctrl+alt',supported:true},{scope:'3d',key:'shift+F5',supported:true},
  ]);
  for (const event of ['keyUp', 'willDisappear']) {
    point(800, 400);
    start = markCalls();
    cursor = messages.length;
    send('brush-size-shortcut','keyDown');
    await waitCall(start, ([cmd]) => cmd === 'brush.adjust' &&
      readFileSync(join(cwd,'mock-key-adjusting.txt'),'utf8').trim() === 'active');
    send('brush-size-shortcut',event);
    const finish = event === 'keyUp' ? 'confirm' : 'cancel';
    await waitCall(start, ([cmd,args]) => cmd === 'brush.adjust' && args[finish] === true);
    await new Promise(resolve=>setTimeout(resolve,150));
    assert.ok(callsSince(start).every(([cmd,args]) => cmd !== 'keys.list' &&
      (cmd !== 'brush.adjust' || (!args.begin && args.dx === undefined))));
  }
  assert.deepEqual(readFileSync(join(cwd,'mock-key-taps.txt'),'utf8').trim().split(/\r?\n/), ['162,164','162,164']);
  assert.equal(readFileSync(join(cwd,'mock-watch-starts.txt'),'utf8').trim().split(/\r?\n/).length, 1);
  setState({...readState(),reject:undefined});
  setState({...readState(),recallPolicy:{brush:{last:'直接接続ブラシ'}}});
  const firstDirect = markCalls();
  cursor=messages.length; send('paint-brush-server','keyDown');
  await waitForQuietCompletion('paint-brush-server',cursor);
  assert.equal(readState().brushPreset, '直接接続ブラシ');
  assert.deepEqual(directCalls.splice(0).filter(([,url])=>url!=='/actions/layout.list'),
    [['POST','/actions/tool.recall',{category:'brush'}]]);
  assert.ok(!callsSince(firstDirect).some(([id])=>id==='tool.recall'));

  const eraseToggles = ['brush-erase-toggle-cli','brush-erase-toggle-server'];
  const eraseState = (context, state, after) => waitFor(
    m=>m.event==='setState' && m.context===context && m.payload.state===state, after);
  cursor=messages.length;
  for (const kind of eraseToggles) {
    settings.set(kind,{exe:node});
    send(kind,'willAppear');
  }
  await Promise.all(eraseToggles.map(kind=>eraseState(kind,0,cursor)));
  for (const [erase,state] of [[true,1],[false,0]]) {
    cursor=messages.length;
    setState({...readState(),brushErase:erase});
    await Promise.all(eraseToggles.map(kind=>eraseState(kind,state,cursor)));
  }
  for (const [kind, before] of [
    ['brush-erase-toggle-cli', false], ['brush-erase-toggle-cli', true],
    ['brush-erase-toggle-server', false], ['brush-erase-toggle-server', true],
  ]) {
    setState({...readState(),brushErase:before,brushSizes:{draw:20,erase:10}});
    const first = markCalls();
    cursor=messages.length; send(kind,'keyDown');
    await waitForQuietCompletion(kind,cursor);
    assert.equal(readState().brushErase, !before);
    assert.deepEqual(readState().brushSizes,{draw:20,erase:10});
    const writes = callsSince(first).filter(([id])=>id==='brush.set');
    if (kind.endsWith('-cli')) {
      assert.deepEqual(writes, [['brush.set',{erase:!before}]]);
    } else {
      assert.deepEqual(writes, []);
      assert.deepEqual(directCalls.splice(0).filter(([,url])=>url==='/actions/brush.set'),
        [['POST','/actions/brush.set',{erase:!before}]]);
    }
  }
  for (const kind of ['brush-erase-toggle-cli','brush-erase-toggle-server']) {
    settings.set(kind,{...settings.get(kind),keepBrushSize:true});
    setState({...readState(),brushErase:false,brushSizes:{draw:20,erase:10}});
    cursor=messages.length; send(kind,'keyDown');
    await waitForQuietCompletion(kind,cursor);
    assert.equal(readState().brushErase,true);
    assert.deepEqual(readState().brushSizes,{draw:20,erase:20});
    setState({...readState(),brushSizes:{draw:20,erase:50}});
    cursor=messages.length; send(kind,'keyDown');
    await waitForQuietCompletion(kind,cursor);
    assert.equal(readState().brushErase,false);
    assert.deepEqual(readState().brushSizes,{draw:50,erase:50});
  }
  for (const kind of eraseToggles) {
    settings.set(kind,{...settings.get(kind),blockEraser:true});
    for (const [itemHistory,savedBrushErase,savedItemErase,blocked] of [
      [['自作A'],true,false,true],
      [['自作A'],false,false,false],
      [['@item:sample'],false,true,true],
      [['@item:sample'],true,false,false],
    ]) {
      setState({...readState(),brushPreset:'自作A',brushErase:true,
        brushSizes:{draw:20,erase:50},itemHistory,savedBrushErase,savedItemErase});
      cursor=messages.length; send(kind,'keyDown');
      await waitForQuietCompletion(kind,cursor);
      assert.equal(readState().brushErase,blocked);
      assert.equal(readState().brushSizes.draw,blocked?20:50);
    }
  }
  directCalls.length=0;
  token = 'new-synthetic-token';
  cursor=messages.length; send('brush-erase-toggle-server','keyDown');
  await waitFor(m=>m.event==='showAlert' && m.context==='brush-erase-toggle-server',cursor);
  assert.deepEqual(directCalls, []);
  registerWindow();
  cursor=messages.length; send('paint-brush-server','keyDown');
  await waitForQuietCompletion('paint-brush-server',cursor);
  assert.deepEqual(directCalls.splice(0).filter(([,url])=>url==='/actions/tool.recall'),
    [['POST','/actions/tool.recall',{category:'brush'}]]);
  for (const kind of eraseToggles) send(kind,'willDisappear');
  for (const kind of ['paint-brush-toggle','paint-brush-toggle-server']) {
    settings.set(kind,{exe:node});
    send(kind,'willAppear');
    for (const [tool,itemHistory,savedBrushErase,otherPaintTool,expected] of [
      ['brush',['自作A'],false,'last','eraser'],
      ['brush',['自作A'],true,'last','brush'],
      ['selection',['@selection:lasso','自作A'],true,'last','eraser'],
      ['selection',['@selection:lasso','自作A'],true,'brush','brush'],
      ['fill',['@fill','自作A'],false,'eraser','eraser'],
    ]) {
      settings.set(kind,{exe:node,otherPaintTool});
      setState({...readState(),tool,brushPreset:'自作A',itemHistory,savedBrushErase,brushErase:true});
      cursor=messages.length; send(kind,'keyDown');
      await waitForQuietCompletion(kind,cursor);
      assert.equal(readState().brushErase,expected==='eraser');
      assert.equal(readState().tool,'brush');
    }
    // Last selection and last drawing may be different. The new default
    // returns to an undrawn eraser; an explicitly saved history setting still
    // returns to the brush that appears in the old drawing history.
    for (const [otherPaintTool,expected] of [[undefined,'eraser'],['selected','eraser'],['last','brush']]) {
      settings.set(kind,{exe:node,otherPaintTool});
      setState({...readState(),tool:'selection',brushPreset:'自作消し',brushErase:true,
        itemHistory:['@selection:lasso','下描きペン'],savedBrushPresets:{'自作消し':true,'下描きペン':false}});
      const first=markCalls();
      const directFirst=directCalls.length;
      cursor=messages.length; send(kind,'keyDown');
      await waitForQuietCompletion(kind,cursor);
      assert.equal(readState().brushErase,expected==='eraser');
      assert.equal(readState().tool,'brush');
      const expectedName=otherPaintTool==='last'?'下描きペン':'自作消し';
      if (kind.endsWith('-server')) {
        const calls=directCalls.slice(directFirst);
        const recall=calls.findIndex(([,url])=>url==='/actions/tool.recall');
        assert.ok(recall>=0);
        const before=calls.slice(0,recall);
        const start=before.findLastIndex(([,url])=>url==='/actions/ui.state');
        assert.ok(start>=0);
        assert.deepEqual(before.slice(start).filter(([,url])=>url==='/actions/brush.get'),
          [['POST','/actions/brush.get',{name:expectedName}]]);
      } else {
        const calls=callsSince(first);
        const recall=calls.findIndex(([id])=>id==='tool.recall');
        assert.ok(recall>=0);
        const before=calls.slice(0,recall);
        const start=before.findLastIndex(([id])=>id==='ui.state');
        assert.ok(start>=0);
        assert.deepEqual(before.slice(start).filter(([id])=>id==='brush.get'),[['brush.get',{name:expectedName}]]);
      }
    }
    setState({...readState(),savedBrushPresets:undefined});
    send(kind,'willDisappear');
  }
  const paintToggles=['paint-brush-toggle','paint-brush-toggle-server'];
  setState({...readState(),tool:'selection',brushPreset:'未描画の消しゴム',brushErase:true,
    itemHistory:['@selection:lasso','下描きペン'],savedBrushPresets:{'未描画の消しゴム':true,'下描きペン':false}});
  cursor=messages.length;
  const waitOtherImage=(kind,next,after)=>waitFor(m=>m.context===kind && m.event==='setImage' &&
    m.payload.image===`imgs/prototype/paint-switch-other-${next}@2x.png`,after);
  settings.set(paintToggles[0],{exe:node,otherPaintTool:'last'});
  settings.set(paintToggles[1],{exe:node,otherPaintTool:'selected'});
  for (const kind of paintToggles) send(kind,'willAppear');
  await Promise.all([waitOtherImage(paintToggles[0],'brush',cursor),waitOtherImage(paintToggles[1],'eraser',cursor)]);
  cursor=messages.length;
  settings.set(paintToggles[0],{exe:node,otherPaintTool:'selected'});
  settings.set(paintToggles[1],{exe:node,otherPaintTool:'last'});
  for (const kind of paintToggles) send(kind,'didReceiveSettings');
  await Promise.all([waitOtherImage(paintToggles[0],'eraser',cursor),waitOtherImage(paintToggles[1],'brush',cursor)]);
  setState({...readState(),savedBrushPresets:undefined});
  for (const [brushPreset,brushErase,savedBrushErase,state] of [
    ['自作ペン',true,false,0], ['自作消し',true,true,1], ['名前に消しとあるペン',true,false,0],
  ]) {
    cursor=messages.length;
    setState({...readState(),tool:'brush',brushPreset,brushErase,savedBrushErase,itemHistory:[brushPreset]});
    await Promise.all(paintToggles.map(kind=>waitFor(m=>m.context===kind && m.event==='setState' && m.payload.state===state,cursor)));
  }
  cursor=messages.length;
  send('paint-brush-toggle-server','keyDown');
  await Promise.all(paintToggles.map(kind=>waitFor(m=>m.context===kind && m.event==='setState' && m.payload.state===1,cursor)));
  assert.ok(!messages.slice(cursor).some(m=>paintToggles.includes(m.context) && m.event==='showOk'));
  for (const kind of paintToggles) send(kind,'willDisappear');
  cursor=messages.length;send('roulette','keyDown');
  await waitForQuietCompletion('roulette',cursor);
  for (const [category, name, policy] of [
    ['eraser','ラフ用消しゴム',{last:'ラフ用消しゴム'}],
    ['eraser','仕上げ用消しゴム',{last:'仕上げ用消しゴム'}],
    ['eraser','固定消しゴム',{last:'仕上げ用消しゴム',fixed:'固定消しゴム'}],
    ['brush','下描きペン',{last:'下描きペン'}],
  ]) {
    const kind = category === 'eraser' ? 'paint-eraser' : 'paint-brush';
    setState({...readState(),recallPolicy:{[category]:policy}});
    const first = markCalls();
    cursor=messages.length; send(kind,'keyDown');
    await waitForQuietCompletion(kind,cursor);
    assert.equal(readState().tool, 'brush');
    assert.equal(readState().brushPreset, name);
    assert.equal(readState().brushErase, category === 'eraser');
    assert.deepEqual(callsSince(first).filter(([id]) => ['workflow','tool.set','brush.set','fav.pick','tool.recall','tool.recall_config'].includes(id)), [
      ['tool.recall',{category}],
    ]);
  }
  setState({...readState(),reject:'tool.recall'});
  const beforeFailedBrush = markCalls();
  cursor=messages.length; send('paint-eraser','keyDown');
  await waitFor(m=>m.event==='showAlert' && m.context==='paint-eraser',cursor);
  assert.equal(readState().brushErase, false);
  assert.deepEqual(callsSince(beforeFailedBrush).filter(([id]) => ['workflow','tool.set','brush.set','fav.pick','tool.recall','tool.recall_config'].includes(id)), [
    ['tool.recall',{category:'eraser'}],
  ]);
  setState({...readState(),reject:undefined});
  const retainedSelection = {active:true,texels:17};
  setState({...readState(),tool:'fill',selection:retainedSelection});
  for (const [mode, tool, shape] of [['lasso','selection','lasso'], ['wand','selection','wand'], ['wand','fill','wand']]) {
    settings.set('selection-tool',{exe:node,selectionMode:mode});
    cursor=messages.length; send('selection-tool','keyDown');
    await waitForQuietCompletion('selection-tool',cursor);
    assert.equal(readState().tool, tool);
    assert.equal(readState().shape, shape);
    assert.deepEqual(readState().selection, retainedSelection);
  }
  setState({...readState(),tool:'selection',dismissal:{available:false}});
  cursor=messages.length; send('selection-tool','keyDown');
  await waitFor(m=>m.event==='showAlert' && m.context==='selection-tool',cursor);
  assert.equal(readState().tool, 'selection');
  const spins = readFileSync(join(cwd,'mock-calls.jsonl'),'utf8').trim().split('\n')
    .map(line=>JSON.parse(line)).filter(args=>args[0]==='dopa.roulette');
  assert.deepEqual(spins,[['dopa.roulette','--input','{"pay":true}','--pid','123']]);
  setState({...readState(),reject:'dopa.roulette'});
  cursor=messages.length;send('roulette','keyDown');
  await waitFor(m=>m.event==='showAlert' && m.context==='roulette',cursor);
  setState({...readState(),reject:undefined});
  cursor = messages.length;
  send('toggle', 'keyDown');
  await waitFor(m => m.event === 'setState' && m.payload.state === 1, cursor);
  assert.equal(readState().on, true);
  setState({...readState(), on:false, layout:'C'});
  cursor = messages.length;
  await waitFor(m => m.event === 'setState' && m.payload.state === 0, cursor);
  await waitFor(m => m.event === 'setTitle' && m.context === 'cycle' && m.payload.title === 'C', cursor);
  for (const expected of ['A','B','C','A']) {
    cursor = messages.length;
    send('cycle', 'keyDown');
    await waitFor(m => m.event === 'setTitle' && m.context === 'cycle' && m.payload.title === expected, cursor);
    assert.equal(readState().layout, expected);
  }
  settings.set('cycle', { exe:node, layouts:['A','B'], restore:'saved' });
  send('cycle', 'didReceiveSettings');
  cursor = messages.length;
  send('cycle', 'keyDown');
  await waitFor(m => m.event === 'setTitle' && m.context === 'cycle' && m.payload.title === 'B', cursor);
  assert.equal(readState().layout, 'B');
  send('settings', 'keyDown');
  // A following legacy button's state refresh also marks completion of the settings request.
  cursor = messages.length;
  send('on', 'keyDown');
  await waitFor(m => m.event === 'setState' && m.payload.state === 1, cursor);
  assert.equal(readState().tab, 'Settings');
  cursor = messages.length;
  send('off', 'keyDown');
  await waitFor(m => m.event === 'setState' && m.payload.state === 0, cursor);
  cursor = messages.length;
  send('layout', 'keyDown');
  await waitFor(m => m.event === 'setTitle' && m.context === 'cycle' && m.payload.title === 'A', cursor);
  setState({...readState(),tabs:['C','A','B']});
  cursor=messages.length; send('tabs','keyDown');
  await waitFor(m=>m.event==='setTitle' && m.context==='tabs' && m.payload.title==='B',cursor);
  assert.equal(readState().layout,'B');
  setState({...readState(),tabs:['B','C']});
  cursor=messages.length; send('tabs','keyDown');
  await waitFor(m=>m.event==='setTitle' && m.context==='tabs' && m.payload.title==='C',cursor);
  cursor=messages.length; send('tabs','keyDown');
  await waitFor(m=>m.event==='setTitle' && m.context==='tabs' && m.payload.title==='B',cursor);
  setState({...readState(), reject:'dopa.set'});
  cursor = messages.length;
  send('toggle', 'keyDown');
  await waitFor(m => m.event === 'showAlert' && m.context === 'toggle', cursor);
  assert.equal(readState().on, false);
  setState({...readState(), reject:undefined, windows:[]});
  cursor = messages.length;
  await waitFor(m => m.event === 'setTitle' && m.context === 'toggle' && m.payload.title === '接続を確認', cursor);
  setState({...readState(), windows:[{pid:123},{pid:456}]});
  cursor = messages.length;
  send('toggle', 'keyDown');
  await waitFor(m => m.event === 'showAlert' && m.context === 'toggle', cursor);
  assert.equal(readState().on, false);
  setState({...readState(), windows:[{pid:123}]});
  cursor = messages.length;
  await waitFor(m => m.event === 'setState' && m.payload.state === 0, cursor);
  send('toggle', 'willDisappear'); send('cycle', 'willDisappear'); send('tabs','willDisappear');
  await new Promise(resolve => setTimeout(resolve, 400));
  const callsBefore = readFileSync(join(cwd, 'mock-calls.jsonl'), 'utf8');
  await new Promise(resolve => setTimeout(resolve, 2300));
  const callsAfter = readFileSync(join(cwd, 'mock-calls.jsonl'), 'utf8');
  assert.equal(callsAfter, callsBefore);
  const calls = callsAfter.trim().split('\n').map(line => JSON.parse(line));
  assert.ok(calls.some(args => args[0] === 'layout.apply'));
  assert.ok(calls.filter(args => args[0] !== '--windows').every(args =>
    args.includes('--pid') && args[args.indexOf('--pid') + 1] === '123'));
  assert.ok(calls.filter(args => args[0] === 'workflow').every(args => args[1] === '--live' && args.at(-2) === '-'));

  // Run the server variants after hiding the CLI polling buttons.
  setState({...readState(),layout:'A',tabs:['A','B','C'],tool:'brush',on:false,dismissal:undefined,helpPointer:undefined});
  for (const kind of ['layout','cycle','tabs','on','off','toggle','settings','fill','erase','roulette','paint-eraser',
    'selection-tool','delete-active-layer','help','brush-size','brush-size-opacity','brush-size-shortcut']) {
    const id = kind+'-server';
    settings.set(id,{exe:'invalid-do-not-start.exe',layout:'C',layouts:['A','B','C'],selectionMode:'lasso'});
    send(id,'willAppear');
  }
  const clickServer = async (id, expected = id === 'help-server' ? 'showOk' : 'quiet', extra = {}) => {
    const after = messages.length;
    send(id,'keyDown',extra);
    if (expected === 'quiet') {
      await waitForQuietCompletion(id,after);
      return;
    }
    const reply = await waitFor(m=>['showOk','showAlert'].includes(m.event) && m.context===id,after);
    const log = join(cwd,'logs',basename(cwd)+'.0.log');
    if (reply.event !== expected) {
      assert.fail(`${id}: ${reply.event}\n${existsSync(log) ? readFileSync(log,'utf8').trim().split('\n').slice(-18).join('\n') : stderr}`);
    }
  };
  cursor = messages.length;
  send('cycle-server','propertyInspectorDidAppear');
  send('cycle-server','sendToPlugin',{event:'getLayouts',requestId:'server-layouts',settings:{}});
  const serverCatalog = await waitFor(m=>m.payload?.requestId==='server-layouts',cursor);
  assert.equal(serverCatalog.payload.layouts.length,2);
  send('cycle-server','propertyInspectorDidDisappear');
  for (const [id, command, input] of [
    ['layout','layout.open',{name:'C'}], ['cycle','layout.open',{name:'A'}], ['tabs','layout.open',{name:'B'}],
    ['on','dopa.set',{on:true}], ['off','dopa.set',{on:false}], ['toggle','dopa.set',{on:true}],
    ['settings','ui.settings_page',{name:'general'}], ['fill','sel.fill',{}], ['erase','sel.fill',{erase:true}],
    ['roulette','dopa.roulette',{pay:true}], ['paint-eraser','tool.recall',{category:'eraser'}],
    ['selection-tool','tool.set',{tool:'selection',shape:'lasso'}], ['help','cmd.skill',{group:'brush',copy:false}],
  ]) {
    const first = directCalls.length;
    await clickServer(id+'-server');
    assert.ok(directCalls.slice(first).some(call=>JSON.stringify(call)===JSON.stringify(['POST','/actions/'+command,input])),id);
  }
  assert.match(helpText(),/Brush Skill full text END_SKILL/);
  await clickServer('selection-tool-server');
  assert.equal(readState().tool,'brush');
  for (const [layers, picks] of [[sampleLayers,[41,45]],[noBackground,[41,42,46]]]) {
    setState({...readState(),layers,pickedLayers:picks,activeLayer:41});
    const first = directCalls.length;
    await clickServer('delete-active-layer-server','showAlert');
    assert.ok(!directCalls.slice(first).some(([,url])=>url==='/actions/layer.delete'));
    assert.deepEqual(readState().layers,layers);
  }
  setState({...readState(),layers:sampleLayers,pickedLayers:[41,42],activeLayer:41});
  await clickServer('delete-active-layer-server');
  assert.deepEqual(readState().layers.map(row=>row.id),[45,46]);
  assert.equal(readState().activeLayer,45);

  async function waitDirect(index, predicate) {
    const deadline = Date.now()+4500;
    while (!directCalls.slice(index).some(predicate)) {
      assert.ok(Date.now()<deadline, JSON.stringify(directCalls.slice(index)));
      await new Promise(resolve=>setTimeout(resolve,25));
    }
  }
  for (const [kind, prepare] of [
    ['brush-size', async first=>{
      await waitDirect(first,([,url,input])=>url==='/actions/brush.adjust' && input.begin);
      point(1000,400);
      await waitDirect(first,([,url,input])=>url==='/actions/brush.adjust' && input.dx===100);
    }],
    ['brush-size-opacity', async first=>{
      await waitDirect(first,([,url,input])=>url==='/actions/ui.settings' && input.path==='/profile/ui/drag_adjust');
      await new Promise(resolve=>setTimeout(resolve,150));
      point(1000,350);
      await waitDirect(first,([,url,input])=>url==='/actions/view.drag' && input.hold);
    }],
    ['brush-size-shortcut', async first=>{
      await waitDirect(first,([,url])=>url==='/actions/brush.adjust' &&
        readFileSync(join(cwd,'mock-key-adjusting.txt'),'utf8').trim()==='active');
    }],
  ]) {
    const id = kind+'-server';
    point(800,400);
    const first = directCalls.length;
    const after = messages.length;
    send(id,'keyDown');
    await prepare(first);
    send(id,'keyUp');
    await waitDirect(first,([,url,input])=>kind==='brush-size-opacity'
      ? url==='/actions/view.drag' && input.release===true
      : url==='/actions/brush.adjust' && input.confirm===true);
    await new Promise(resolve=>setTimeout(resolve,150));
    assert.ok(!messages.slice(after).some(m=>m.context===id && ['showOk','showAlert'].includes(m.event)));
  }
  assert.equal(readFileSync(join(cwd,'mock-calls.jsonl'),'utf8'),callsAfter);
  assert.deepEqual(new Set(messages.filter(m=>m.event==='showOk').map(m=>m.context)),new Set(['help','help-server']));
  for (const id of ['brush-size-server','brush-size-opacity-server','brush-size-shortcut-server']) {
    send(id,'willDisappear');
  }

  const swap='color-swap-server';
  const swapCli='color-swap';
  settings.set(swap,{});
  socket.on('message', raw=>{
    const message=JSON.parse(raw);
    if (message.context!==swap && message.context!==swapCli) return;
    if (message.event==='setSettings') settings.set(message.context,message.payload);
    if (message.event==='getSettings') send(message.context,'didReceiveSettings');
  });
  const blue=[0,0.217,1], red=[0.861,0,0];
  const colorCalls=first=>directCalls.slice(first).filter(([,url])=>url.startsWith('/actions/color.'));
  const storedColor=message=>message.context===swap && message.event==='setSettings';
  function swatches(front,back,context=swap) {
    return message=>{
      if (message.context!==context || message.event!=='setImage') return false;
      const image=message.payload.image;
      if (typeof image!=='string' || !image.startsWith('data:image/svg+xml;base64,')) return false;
      const svg=Buffer.from(image.split(',')[1],'base64').toString();
      return svg.includes(`width="89" height="80" rx="7" fill="${front}"`)
        && svg.includes(`width="71" height="66" rx="7" fill="${back}"`);
    };
  }
  setState({...readState(),color:blue});
  let after=messages.length;
  send(swap,'willAppear');
  await waitFor(swatches('rgb(0,55,255)','#465267'),after);
  let first=directCalls.length;
  after=messages.length;
  send(swap,'keyDown');
  await waitFor(storedColor,after);
  await waitFor(swatches('rgb(0,55,255)','rgb(0,55,255)'),after);
  assert.deepEqual(colorCalls(first),[['POST','/actions/color.get',{}]]);
  assert.deepEqual(settings.get(swap).spareColor,blue);
  assert.deepEqual(readState().color,blue);

  // The user chooses red without drawing, then presses twice before the first exchange completes.
  setState({...readState(),color:red});
  first=directCalls.length;
  after=messages.length;
  send(swap,'keyDown');
  send(swap,'keyDown');
  await waitFor(m=>storedColor(m) && JSON.stringify(m.payload.spareColor)===JSON.stringify(blue),after);
  assert.deepEqual(colorCalls(first),[
    ['POST','/actions/color.get',{}],['POST','/actions/color.set',{color:blue}],
    ['POST','/actions/color.get',{}],['POST','/actions/color.set',{color:red}],
  ]);
  assert.deepEqual(readState().color,red);

  setState({...readState(),reject:'color.set'});
  after=messages.length;
  send(swap,'keyDown');
  await waitFor(m=>m.context===swap && m.event==='showAlert',after);
  assert.ok(!messages.slice(after).some(storedColor));
  assert.deepEqual(settings.get(swap).spareColor,blue);
  assert.deepEqual(readState().color,red);

  // The idle display tracks a DopaPaint-side change without changing the spare.
  const green=[0,0.75,0];
  setState({...readState(),reject:undefined,color:green});
  after=messages.length;
  first=directCalls.length;
  const recolored=await waitFor(swatches('rgb(0,191,0)','rgb(0,55,255)'),after);
  const svg=Buffer.from(recolored.payload.image.split(',')[1],'base64').toString();
  const rearOutline=svg.indexOf('<rect x="61" y="46"');
  const frontFill=svg.indexOf('<rect x="15" y="11"');
  assert.ok(rearOutline>=0 && rearOutline<frontFill,'The front swatch must cover the rear outline');
  assert.deepEqual(colorCalls(first),[['POST','/actions/color.get',{}]]);
  send(swap,'willDisappear');
  // Queue barrier confirms the disappearance event was handled before the next poll interval.
  await waitForQuietCompletion('paint-brush-server',messages.length);
  first=directCalls.length;
  await new Promise(resolve=>setTimeout(resolve,3200));
  assert.deepEqual(colorCalls(first),[]);
  after=messages.length;
  send(swap,'willAppear');
  await waitFor(swatches('rgb(0,191,0)','rgb(0,55,255)'),after);
  assert.deepEqual(settings.get(swap).spareColor,blue);
  send(swap,'willDisappear');

  settings.set(swapCli,{exe:node,pid:'123',colorAutoRefresh:false,colorRefreshSeconds:1});
  const cliColors=first=>callsSince(first).filter(([id])=>id.startsWith('color.'));
  first=markCalls();
  send(swapCli,'willAppear');
  await new Promise(resolve=>setTimeout(resolve,1200));
  assert.deepEqual(cliColors(first),[]);
  after=messages.length;
  send(swapCli,'keyDown');
  await waitFor(swatches('rgb(0,191,0)','rgb(0,191,0)',swapCli),after);
  assert.deepEqual(cliColors(first),[['color.get',{}]]);
  setState({...readState(),color:red});
  first=markCalls();
  after=messages.length;
  send(swapCli,'keyDown');
  await waitFor(swatches('rgb(0,191,0)','rgb(220,0,0)',swapCli),after);
  assert.deepEqual(cliColors(first),[['color.get',{}],['color.set',{color:green}]]);
  assert.deepEqual(readState().color,green);
  settings.set(swapCli,{...settings.get(swapCli),colorAutoRefresh:true});
  send(swapCli,'didReceiveSettings');
  setState({...readState(),color:blue});
  after=messages.length;
  await waitFor(swatches('rgb(0,55,255)','rgb(220,0,0)',swapCli),after);
  after=messages.length;
  setState({...readState(),color:red});
  const changed=Date.now();
  await waitFor(swatches('rgb(220,0,0)','rgb(220,0,0)',swapCli),after);
  assert.ok(Date.now()-changed<2900,'The 1-second refresh must beat the 3-second default');
  settings.set(swapCli,{...settings.get(swapCli),colorAutoRefresh:false});
  send(swapCli,'didReceiveSettings');
  first=markCalls();
  await new Promise(resolve=>setTimeout(resolve,1400));
  assert.deepEqual(cliColors(first),[]);
  send(swapCli,'willDisappear');
});
