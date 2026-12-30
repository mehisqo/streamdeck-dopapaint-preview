import { deleteSelectedLayers } from './layer-deletion.mjs';
import { selectPaintBrush, toggleSelectionTool, toggleBrushErase, togglePaintBrush } from './paint-tools.mjs';

export const defaultExe = 'dopapaint.exe';

export function commandFor(kind, settings) {
  if (kind === 'layout') {
    const name = String(settings.layout ?? '').trim();
    if (!name) throw new Error('レイアウト名を入力してください。');
    return [settings.restore === 'saved' ? 'layout.apply' : 'layout.open', { name }];
  }
  if (kind === 'on' || kind === 'off') return ['dopa.set', { on: kind === 'on' }];
  if (kind === 'roulette') return ['dopa.roulette', { pay: true }];
  if (kind === 'settings') return ['ui.settings_page', { name: 'general' }];
  throw new Error('不明な操作です。');
}

export function parseReply(stdout) {
  let reply;
  try { reply = JSON.parse(stdout); } catch { throw new Error('DopaPaintからJSON応答を取得できませんでした。'); }
  if (reply?.ok !== true) {
    const detail = typeof reply?.error === 'string' ? reply.error : JSON.stringify(reply?.error ?? reply);
    throw new Error(`DopaPaint: ${detail}`);
  }
  return reply.result;
}

export function layoutNames(settings) {
  const names = Array.isArray(settings.layouts) ? settings.layouts.map(name => String(name).trim()).filter(Boolean) : [];
  if (names.length < 2) throw new Error('巡回するレイアウトを2つ以上登録してください。');
  if (new Set(names).size !== names.length) throw new Error('同じレイアウト名が重複しています。');
  return names;
}

export function nextLayout(names, current) {
  return names[(names.indexOf(current) + 1) % names.length];
}

export async function readDopa(client) {
  const dopa = await client('ui.settings', { path: '/profile/dopa' });
  if (typeof dopa?.on !== 'boolean') throw new Error('ドパの現在の状態を読み取れませんでした。');
  return dopa.on;
}

export async function readLayout(client) {
  const state = await client('ui.state', {});
  if (typeof state?.layout !== 'string') throw new Error('現在のレイアウト名を読み取れませんでした。');
  return state.layout;
}

export async function executeAction(kind, settings, client, desiredState) {
  if (kind === 'paint-brush' || kind === 'paint-eraser') {
    await selectPaintBrush(client, kind === 'paint-eraser');
    return;
  }
  if (kind === 'paint-brush-toggle') {
    await togglePaintBrush(client, settings.otherPaintTool);
    return;
  }
  if (kind === 'brush-erase-toggle-cli') {
    await toggleBrushErase(client, settings.keepBrushSize === true, settings.blockEraser === true);
    return;
  }
  if (kind === 'selection-tool') {
    await toggleSelectionTool(client, settings.selectionMode);
    return;
  }
  if (kind === 'delete-active-layer') {
    await deleteSelectedLayers(client, settings.adjustFocus !== false);
    return;
  }
  if (kind === 'fill' || kind === 'erase') {
    const input = kind === 'erase' ? { erase: true } : {};
    const response = await client('sel.info', {});
    const hasSelection = response?.selection?.active;
    if (typeof hasSelection !== 'boolean') throw new Error('選択範囲の状態を確認できませんでした。');
    if (hasSelection) {
      await client('sel.fill', input);
      return;
    }

    await client('sel.all', {});
    try {
      await client('sel.fill', input);
    } finally {
      await client('sel.clear', {});
    }
    return;
  }
  if (kind === 'toggle') {
    const before = await readDopa(client);
    const on = desiredState === undefined ? !before : desiredState === 1;
    await client('dopa.set', { on });
    if (await readDopa(client) !== on) throw new Error('ドパの切り替え結果を確認できませんでした。');
    return;
  }
  if (kind === 'cycle') {
    const names = layoutNames(settings);
    const name = nextLayout(names, await readLayout(client));
    await client(settings.restore === 'saved' ? 'layout.apply' : 'layout.open', { name });
    if (await readLayout(client) !== name) throw new Error('レイアウトの切り替え結果を確認できませんでした。');
    return;
  }
  if (kind === 'tabs') {
    const snapshot = await client('layout.list', {});
    if (!Array.isArray(snapshot?.tabs) || snapshot.tabs.some(name => typeof name !== 'string')) {
      throw new Error('開いているレイアウトタブを読み取れませんでした。');
    }
    if (!snapshot.tabs.length) return;
    if (typeof snapshot.current !== 'string') throw new Error('現在のタブを読み取れませんでした。');
    if (!snapshot.tabs.includes(snapshot.current)) throw new Error('現在のレイアウトがタブ一覧にありません。もう一度押してください。');
    if (snapshot.tabs.length === 1) return;
    const name = nextLayout(snapshot.tabs, snapshot.current);
    await client('layout.open', { name });
    if (await readLayout(client) !== name) throw new Error('タブの切り替え結果を確認できませんでした。');
    return;
  }
  const [command, input] = commandFor(kind, settings);
  await client(command, input);
}

export function argumentsFor(command, input, pid) {
  const args = ['ctl', command, '--input', JSON.stringify(input)];
  if (pid !== undefined && String(pid).trim() !== '') {
    const value = String(pid).trim();
    if (!/^[1-9]\d*$/.test(value)) throw new Error('PIDは正の整数で指定してください。');
    args.push('--pid', value);
  }
  return args;
}
