let socket, context, settings = {}, renderedRows, actionId, actionKind, requestId;
let requestTimer;
let builtins = DopaLayoutCatalog.builtinOptions();
const ids = ['exe', 'pid', 'layout', 'restore'];
function names() { return Array.isArray(settings.layouts) ? settings.layouts : []; }
function kindFor(index) {
  const saved = settings.layoutKinds?.[index];
  return saved === 'builtin' || saved === 'custom' ? saved : builtins.some(row => row.name === names()[index]) ? 'builtin' : 'custom';
}
function kinds() { return names().map((_, index) => kindFor(index)); }
function validate() {
  const list = names().map(name => name.trim()).filter(Boolean);
  document.getElementById('validation').textContent = list.length < 2 ? 'レイアウトを2つ以上登録してください。'
    : new Set(list).size !== list.length ? '同じレイアウト名が重複しています。' : '';
}
function save() {
  validate();
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ event:'setSettings', context, payload: settings }));
}
function option(value, label) {
  const item = document.createElement('option'); item.value = value; item.textContent = label; return item;
}
function renderRows() {
  const list = names();
  const encoded = JSON.stringify([list, kinds(), builtins]);
  if (encoded === renderedRows) return;
  renderedRows = encoded;
  const container = document.getElementById('layoutRows'); container.replaceChildren();
  list.forEach((name, index) => {
    const group = document.createElement('div'); group.className = 'layout-entry';
    const row = document.createElement('div'); row.className = 'row';
    const type = document.createElement('select'); type.className = 'layout-kind';
    type.setAttribute('aria-label', `レイアウト ${index + 1} の種類`);
    type.append(option('builtin','標準レイアウト')); type.append(option('custom','自作（手入力）'));
    type.value = kindFor(index); row.append(type);
    type.addEventListener('change', () => {
      const modes = kinds(); modes[index] = type.value; settings.layoutKinds = modes;
      settings.layouts = [...names()]; settings.layouts[index] = type.value === 'builtin' ? (builtins[0]?.name || '') : '';
      renderRows(); save();
    });
    for (const [label, title, offset] of [['↑','上へ',-1], ['↓','下へ',1], ['×','削除',0]]) {
      const button = document.createElement('button'); button.type = 'button';
      button.textContent = label; button.title = title; button.setAttribute('aria-label', title);
      button.disabled = offset !== 0 && (index + offset < 0 || index + offset >= list.length);
      button.addEventListener('click', () => {
        const updated = [...names()], modes = kinds();
        if (!offset) { updated.splice(index, 1); modes.splice(index, 1); }
        else {
          [updated[index], updated[index + offset]] = [updated[index + offset], updated[index]];
          [modes[index], modes[index + offset]] = [modes[index + offset], modes[index]];
        }
        settings.layouts = updated; settings.layoutKinds = modes; renderRows(); save();
      });
      row.append(button);
    }
    group.append(row);
    const field = document.createElement(kindFor(index) === 'builtin' ? 'select' : 'input');
    field.className = 'layout-value'; field.setAttribute('aria-label', `レイアウト ${index + 1} の名前`);
    if (kindFor(index) === 'builtin') {
      for (const entry of builtins) field.append(option(entry.name, entry.label));
      if (!builtins.some(entry => entry.name === name)) field.append(option(name, `${name || '選択してください'}（現在の候補にありません）`));
    } else { field.placeholder = '自分用_2D など保存済みの名前'; }
    field.value = name;
    field.addEventListener(kindFor(index) === 'builtin' ? 'change' : 'input', () => {
      settings.layoutKinds = kinds(); settings.layouts = [...names()]; settings.layouts[index] = field.value;
      renderedRows = JSON.stringify([names(), kinds(), builtins]); save();
    });
    group.append(field); container.append(group);
  });
}
function render() {
  for (const id of ids) {
    const element = document.getElementById(id);
    if (element !== document.activeElement) element.value = settings[id] ?? (id === 'restore' ? 'keep' : '');
  }
  document.getElementById('adjustFocus').checked = settings.adjustFocus !== false;
  document.getElementById('keepBrushSize').checked = settings.keepBrushSize === true;
  document.getElementById('blockEraser').checked = settings.blockEraser === true;
  document.getElementById('selectionMode').value = settings.selectionMode ?? 'all';
  document.getElementById('otherPaintTool').value = settings.otherPaintTool ?? 'selected';
  const colorAutoRefresh = settings.colorAutoRefresh !== false;
  document.getElementById('colorAutoRefresh').checked = colorAutoRefresh;
  document.getElementById('colorRefreshField').hidden = !colorAutoRefresh;
  const colorSeconds = document.getElementById('colorRefreshSeconds');
  if (colorSeconds !== document.activeElement) colorSeconds.value = settings.colorRefreshSeconds ?? 3;
  renderRows(); validate();
}
function requestLayouts() {
  if (actionKind !== 'cycle' || socket?.readyState !== WebSocket.OPEN) return;
  requestId = `${Date.now()}:${Math.random()}`;
  document.getElementById('catalogStatus').textContent = 'DopaPaintから標準レイアウトを取得中…';
  socket.send(JSON.stringify({event:'sendToPlugin', action:actionId, context, payload:{event:'getLayouts', requestId, settings:{exe:settings.exe || '', pid:settings.pid || ''}}}));
}
function requestBrushKeys() {
  if (actionKind !== 'brush-size-shortcut' || socket?.readyState !== WebSocket.OPEN) return;
  requestId = `${Date.now()}:${Math.random()}`;
  document.getElementById('brushKeysStatus').textContent = 'DopaPaintから割り当てを取得中…';
  socket.send(JSON.stringify({ event:'sendToPlugin', action:actionId, context,
    payload:{ event:'getBrushKeys', requestId, settings:{ exe:settings.exe || '', pid:settings.pid || '' } } }));
}
window.connectElgatoStreamDeckSocket = (port, uuid, event, info, actionInfo) => {
  context = uuid;
  const action = JSON.parse(actionInfo); actionId = action.action; settings = action.payload.settings || {};
  const server = actionId.endsWith('-server');
  actionKind = actionId.split('.').at(-1).replace(/-server$/, '');
  document.getElementById('exeField').hidden = server;
  const cycle = actionKind === 'cycle';
  document.getElementById('layoutFields').hidden = !(cycle || actionKind === 'layout');
  document.getElementById('singleLayout').hidden = cycle;
  document.getElementById('cycleFields').hidden = !cycle;
  document.getElementById('toggleHelp').hidden = actionKind !== 'toggle';
  document.getElementById('tabsHelp').hidden = actionKind !== 'tabs';
  document.getElementById('helpHelp').hidden = actionKind !== 'help';
  document.getElementById('fillHelp').hidden = actionKind !== 'fill';
  document.getElementById('eraseHelp').hidden = actionKind !== 'erase';
  document.getElementById('deleteLayerHelp').hidden = actionKind !== 'delete-active-layer';
  document.getElementById('rouletteHelp').hidden = actionKind !== 'roulette';
  document.getElementById('brushSizeHelp').hidden = actionKind !== 'brush-size';
  document.getElementById('brushOpacityHelp').hidden = actionKind !== 'brush-size-opacity';
  document.getElementById('brushShortcutHelp').hidden = actionKind !== 'brush-size-shortcut';
  document.getElementById('selectionToolFields').hidden = actionKind !== 'selection-tool';
  document.getElementById('brushEraseOptions').hidden = !['brush-erase-toggle-cli', 'brush-erase-toggle'].includes(actionKind);
  document.getElementById('paintBrushToggleOptions').hidden = actionKind !== 'paint-brush-toggle';
  document.getElementById('colorSwapHelp').hidden = actionKind !== 'color-swap';
  render();
  document.getElementById('catalogStatus').textContent = '未接続時はDopaPaint v2.8.0の標準9件を表示します。';
  socket = new WebSocket('ws://127.0.0.1:' + port);
  socket.onopen = () => { socket.send(JSON.stringify({ event, uuid })); requestLayouts(); requestBrushKeys(); };
  socket.onmessage = message => {
    const data = JSON.parse(message.data);
    if (data.event === 'didReceiveSettings') { settings = data.payload.settings || {}; render(); }
    if (data.event === 'sendToPropertyInspector' && data.payload?.event === 'brushKeys' && data.payload.requestId === requestId) {
      const { bindings, error } = data.payload;
      document.getElementById('brushKeysStatus').textContent = Array.isArray(bindings)
        ? bindings.map(({ scope, key, supported }) =>
          `${scope.toUpperCase()}：${key ? key + (supported ? '' : '（試作では未対応）') : '未割り当て'}`).join(' ／ ')
        : error || '取得できませんでした。';
    }
    if (data.event === 'sendToPropertyInspector' && data.payload?.event === 'layoutCatalog' && data.payload.requestId === requestId) {
      const reply = data.payload;
      if (Array.isArray(reply.layouts) && reply.layouts.every(row => typeof row.name === 'string' && typeof row.label === 'string')) {
        builtins = reply.layouts; renderRows();
        document.getElementById('catalogStatus').textContent = `接続先の標準レイアウト ${builtins.length}件を取得しました。`;
      } else {
        document.getElementById('catalogStatus').textContent = '取得できませんでした。前回の候補または同梱9件を表示しています。DopaPaint起動後に「候補を更新」を押してください。';
      }
    }
  };
};
for (const id of ids) document.getElementById(id).addEventListener('input', e => {
  settings[id] = e.target.value; save();
  if (id === 'exe' || id === 'pid') {
    // Invalidate responses from the old target before the debounced request.
    requestId = undefined; clearTimeout(requestTimer);
    requestTimer = setTimeout(() => { requestLayouts(); requestBrushKeys(); }, 400);
  }
});
document.getElementById('addLayout').addEventListener('click', () => {
  const modes = kinds(); settings.layouts = [...names(), builtins[0]?.name || ''];
  settings.layoutKinds = [...modes, 'builtin']; renderRows(); save();
  document.querySelector('#layoutRows .layout-entry:last-child .layout-value')?.focus();
});
document.getElementById('reloadLayouts').addEventListener('click', requestLayouts);
document.getElementById('adjustFocus').addEventListener('change', event => {
  settings.adjustFocus = event.target.checked;
  save();
});
document.getElementById('keepBrushSize').addEventListener('change', event => {
  settings.keepBrushSize = event.target.checked;
  save();
});
document.getElementById('blockEraser').addEventListener('change', event => {
  settings.blockEraser = event.target.checked;
  save();
});
document.getElementById('otherPaintTool').addEventListener('change', event => {
  settings.otherPaintTool = event.target.value;
  save();
});
document.getElementById('colorAutoRefresh').addEventListener('change', event => {
  settings.colorAutoRefresh = event.target.checked;
  render();
  save();
});
document.getElementById('colorRefreshSeconds').addEventListener('change', event => {
  const seconds = Number(event.target.value);
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > 300) {
    event.target.value = settings.colorRefreshSeconds ?? 3;
    return;
  }
  settings.colorRefreshSeconds = seconds;
  save();
});
const selectionMode = document.getElementById('selectionMode');
for (const mode of DopaLayoutCatalog.selectionModes) selectionMode.append(option(mode.value, mode.label));
selectionMode.addEventListener('change', event => {
  settings.selectionMode = event.target.value;
  save();
});
document.getElementById('reloadBrushKeys').addEventListener('click', requestBrushKeys);

