// Opt-in verification against a running app. Cursor positions are fixtures.
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { defaultExe } from '../src/commands.mjs';
import { collectHelp } from '../src/help-copy.mjs';
import { pointer, panels, draw } from './help-fixture.mjs';

const exe = process.argv[2] || defaultExe;
const run = args => JSON.parse(execFileSync(exe,args,{
  encoding:'utf8',windowsHide:true,timeout:10000,maxBuffer:8*1024*1024,
}));
const windows = run(['ctl','--windows']);
assert.equal(windows.length,1,'Expected one running window');

for (const [name,panel,kind,expected] of [
  ['Color','Color','panel',['color']],
  ['スカルプト','Sculpt','panel-tab',['mesh']],
  ['open Shader panel','Setup','control-candidate',['shader']],
  ['Transform','Presets','control-candidate',[]],
  ['Puppet warp','Presets','control-candidate',['fav','xform']],
]) {
  const layout = structuredClone(panels);
  const painted = structuredClone(draw);
  const group = layout.windows[0].groups[0];
  group.panels[0] = group.shown = panel;
  group.tab_names[0] = name;
  group.panels[1] = 'Quick';
  painted.button_rects[0][0] = panel;
  painted.button_rects[1][0] = 'Quick';
  painted.button_rects[3][0] = name;
  painted.targets = {};
  const p = kind === 'panel' ? {...pointer,point:[260,300]} :
    kind === 'panel-tab' ? {...pointer,point:[40,120]} : pointer;
  const client = async (id,input) => {
    if (id === 'ui.state') return {tool:'brush',mode:'paint'};
    if (id === 'panel.list') return layout;
    if (id === 'debug.panel') return painted;
    const response = run(['ctl',id,'--input',JSON.stringify(input),'--pid',String(windows[0].pid)]);
    if (!response.ok) throw Error(JSON.stringify(response.error));
    return response.result;
  };
  const result = await collectHelp(client,p);
  const packet = JSON.parse(result.text.split('```json\n')[1].split('\n```')[0]);
  const candidates = packet.nativeSources.skillCandidates;
  console.log(JSON.stringify({target:packet.target,skills:candidates,issues:packet.issues}));
  assert.equal(packet.target.kind,kind);
  assert.deepEqual(candidates.map(candidate=>candidate.group),expected);
  assert.ok(candidates.every(candidate=>candidate.retrieved));
  if (!expected.length) assert.match(result.text,/対応するSkillを絞り込めませんでした/);
}
