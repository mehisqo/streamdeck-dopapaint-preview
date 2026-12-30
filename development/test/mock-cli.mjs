// Copied as "ctl" beside the temporary test plugin, then run by Node.exe.
// This never connects to DopaPaint.
import { readFileSync, writeFileSync, appendFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { panels, draw } from './help-fixture.mjs';
const readState = path => JSON.parse(readFileSync(path, 'utf8'));
export function invoke(command, input, cwd = process.cwd()) {
  const stateFile = join(cwd, 'mock-state.json');
  const adjustingFile = join(cwd, 'mock-key-adjusting.txt');
  const state = readState(stateFile);
  if (state.reject === command) {
    return { ok: false, error: 'Rejected in test' };
  } else if (command === 'expect.layers' && state.layers.length !== input.count) {
    return { ok:false, error:'Unexpected layer count' };
  } else {
    let result = {};
    if (command === 'color.get') result = { rgb: state.color };
    if (command === 'color.set') state.color = input.color;
    if (command === 'sel.info') result = {selection:state.selection ?? {active:false,texels:0}};
    if (command === 'sel.all') state.selection = {active:true,texels:100};
    if (command === 'sel.clear') state.selection = {active:false,texels:0};
    if (command === 'tool.recall') {
      const {category} = input;
      if (category !== 'brush' && category !== 'eraser') return {ok:false,error:'unknown tool category'};
      if (state.tool !== 'brush') state.previousTool = state.tool ?? 'brush';
      state.tool = 'brush';
      const preferred = state.recallPolicy?.[category];
      state.brushPreset = preferred?.fixed ?? preferred?.last ?? {brush:'Ink pen',eraser:'Eraser'}[category];
      state.brushErase = category === 'eraser';
      state.savedBrushErase = category === 'eraser';
    } else if (command === 'tool.set' || command === 'fav.pick') {
      const quick = {wand:'wand', range:'range', island:'part', polygon:'face', vecsel:'vector'};
      const tool = command === 'fav.pick' ? 'selection' : input.tool;
      if (tool !== state.tool) state.previousTool = state.tool ?? 'brush';
      state.tool = tool;
      state.shape = input.shape ?? quick[input.tool] ?? state.shape;
    }
    if (command === 'sel.set') {
      state.shape = input.shape ?? state.shape;
      result = {shape:state.shape};
    }
    if (command === 'tool.history') result = {items:state.itemHistory ?? [state.brushPreset]};
    if (command === 'brush.get') result = {params:{erase:state.savedBrushPresets?.[input.name] ?? state.savedBrushErase}};
    if (command === 'itempreset.get') result = {snapshot:{body:{brush:{erase:state.savedItemErase}}}};
    if (command === 'brush.set' && typeof input.erase === 'boolean') state.brushErase = input.erase;
    if (command === 'brush.set' && state.brushSizes && typeof input.size === 'number') {
      state.brushSizes[state.brushErase ? 'erase' : 'draw'] = input.size;
    }
    if (command === 'tool.dismiss') {
      if (input.dismiss) {
        if (input.target !== 'selection') return {ok:false,error:'Unexpected dismissal target'};
        state.tool = state.previousTool ?? 'brush';
      }
      result = state.dismissal ?? {available:true,target:'selection',targets:['selection']};
    }
    if (command === 'sel.fill') {
      const field = input.erase === true ? 'erasedTexels' : 'filledTexels';
      state[field] = state.selection?.texels;
    }
    if (command === 'layer.list') result = { layers:state.layers, active:state.activeLayer, picked:state.pickedLayers };
    if (command === 'layer.delete') {
      const targets = new Set(input.selected === true ? state.pickedLayers : [input.id]);
      for (let count = -1; count !== targets.size;) {
        count = targets.size;
        for (const row of state.layers) if (targets.has(row.parent)) targets.add(row.id);
      }
      const remaining = state.layers.filter(row => !targets.has(row.id));
      if (!state.keepLayers && remaining.some(row => row.kind === 'paint')) {
        state.layers = remaining;
        state.activeLayer = remaining[0].id;
        state.pickedLayers = [state.activeLayer];
        writeFileSync(stateFile, JSON.stringify(state));
      }
    }
    if (command === 'layer.select') {
      state.activeLayer = input.id;
      state.pickedLayers = [input.id];
      writeFileSync(stateFile, JSON.stringify(state));
    }
    if (command === 'ui.settings') {
      if (input.path === '/current/brush/erase') result = state.brushErase;
      else if (input.path === '/current/brush') result = {
        id: 1, name: state.brushPreset, erase: state.brushErase,
        size: state.brushSizes?.[state.brushErase ? 'erase' : 'draw'],
      };
      else result = input.path === '/profile/ui/drag_adjust' ? true : { on: state.on };
    }
    if (command === 'brush.adjust' && Object.keys(input).length === 0) {
      const active = existsSync(adjustingFile) && readFileSync(adjustingFile,'utf8').trim() === 'active';
      result = { adjusting:active, size:30 };
    }
    if (command === 'brush.adjust' && (input.confirm || input.cancel)) writeFileSync(adjustingFile,'inactive');
    if (command === 'keys.list') result = { commands:[
      { id:'brush.size_adjust', key:input.scope === '2d' ? 'ctrl+alt' : 'shift+F5' },
      { id:'view.pan_drag', key:'' },
    ] };
    if (command === 'ui.state') result = { layout: state.layout, tab: state.tab,tool:state.tool ?? 'brush',mode:'paint',
      modal:state.modal ?? {active:false},modal_dialog:false,context_menu:null,palette:false,pie:false };
    if (command === 'panel.list') result = panels;
    if (command === 'debug.panel') result = draw;
    if (command === 'find.search') result = {places:[{id:'setting:size',shown:'サイズ',about:'Brush diameter.'}]};
    if (command === 'cmd.search') result = {fast:[{id:'brush.set',match:'word',panels:['Brush']}]};
    if (command === 'cmd.skill') result = input.group ? {group:input.group,copied:false,text:'Brush Skill full text END_SKILL'} : {groups:[{group:'brush'}]};
    if (command === 'layout.list') result = {
      current:state.layout, tabs:state.tabs ?? ['A','B','C'],
      layouts:state.catalog ?? [{name:'2D paint',builtin:true},{name:'3D paint',builtin:true},{name:'A',builtin:false}],
    };
    if (command === 'dopa.set') state.on = input.on;
    if (command === 'layout.open' || command === 'layout.apply') state.layout = input.name;
    if (command === 'ui.settings_page') state.tab = 'Settings';
    if (['dopa.set', 'layout.open', 'layout.apply', 'ui.settings_page','sel.all','sel.fill','sel.clear',
      'tool.set','fav.pick','brush.set','sel.set','tool.dismiss','tool.recall','color.set'].includes(command)) {
      writeFileSync(stateFile, JSON.stringify(state));
    }
    return { ok: true, result };
  }
}

function log(call) {
  appendFileSync('mock-calls.jsonl', JSON.stringify(call) + '\n');
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const args = process.argv.slice(2);
  if (args[0] === '--windows') {
    log(args);
    console.log(JSON.stringify(readState('mock-state.json').windows ?? [{ pid: 123 }]));
  } else if (args.includes('--live')) {
    const recipe = JSON.parse(readFileSync(0, 'utf8'));
    log(['workflow', ...args, recipe]);
    for (const { action, input } of recipe.ops) {
      const result = invoke(action, input);
      if (!result.ok) {
        console.log(JSON.stringify(result));
        process.exit(1);
      }
    }
    console.log(JSON.stringify({ ok:true }));
  } else {
    log(args);
    console.log(JSON.stringify(invoke(args[0], JSON.parse(args[args.indexOf('--input') + 1]))));
  }
}
