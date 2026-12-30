import { setTimeout as delay } from 'node:timers/promises';
import { checkBrushView, currentPointer, firstPointer } from './brush-hold.mjs';

const modifiers = new Map([['ctrl', 0xA2], ['alt', 0xA4], ['shift', 0xA0]]);
const namedKeys = new Map([
  ['space', 0x20], ['tab', 0x09], ['enter', 0x0D], ['escape', 0x1B],
  ['backspace', 0x08], ['insert', 0x2D], ['delete', 0x2E], ['home', 0x24], ['end', 0x23],
  ['pageup', 0x21], ['pagedown', 0x22], ['left', 0x25], ['up', 0x26], ['right', 0x27], ['down', 0x28],
]);

export function virtualKeys(binding) {
  if (typeof binding !== 'string' || !binding.trim()) return [];
  const parts = binding.toLowerCase().split('+').map(part => part.trim());
  const codes = [];
  for (const [index, part] of parts.entries()) {
    let code = modifiers.get(part);
    if (code === undefined && index === parts.length - 1) {
      if (/^[a-z0-9]$/.test(part)) code = part.toUpperCase().charCodeAt(0);
      else if (/^f(?:[1-9]|1[0-9]|2[0-4])$/.test(part)) code = 0x6F + Number(part.slice(1));
      else code = namedKeys.get(part);
    }
    if (code === undefined || codes.includes(code)) return [];
    codes.push(code);
  }
  return codes;
}

export async function readBrushShortcuts(client) {
  const entries = await Promise.all(['2d', '3d'].map(async scope => {
    const list = await client('keys.list', { scope });
    const entry = list?.commands?.find(command => command.id === 'brush.size_adjust');
    if (typeof entry?.key !== 'string') throw new Error('ブラシサイズ変更のキー割り当てを取得できませんでした。');
    return [scope, entry.key];
  }));
  return Object.fromEntries(entries);
}

export async function runBrushShortcut(client, watch, session, bindings) {
  let started = false;
  let confirmed = false;
  try {
    const [pointer, state, panels, before] = await Promise.all([
      firstPointer(watch, session), client('ui.state', {}), client('panel.list', {}), client('brush.adjust', {}),
    ]);
    if (session.end) return false;
    const view = checkBrushView(pointer, state, panels, before);
    const current = currentPointer(watch);
    if (current?.client.some((value, i) => value !== pointer.client[i])) return false;
    const binding = bindings[view.name.toLowerCase()];
    const keys = virtualKeys(binding);
    if (!keys.length) throw new Error(`${view.name}のブラシサイズ変更キーが未設定か、この試作で未対応です。`);
    await watch.tap(keys, view.bounds);

    // The native key event and the CLI status request arrive on separate queues.
    const startedBy = Date.now() + 550;
    do {
      started = (await client('brush.adjust', {}))?.adjusting === true;
      if (started) break;
      await delay(15);
    } while (Date.now() < startedBy);
    if (!started) throw new Error('ブラシサイズ調整が始まりませんでした。Deckの設定でキー割り当てを更新してください。');

    const deadline = Date.now() + 30000;
    while (!session.end) {
      currentPointer(watch);
      if (Date.now() >= deadline) throw new Error('ブラシ調整の保持時間を超えました。');
      await delay(12);
    }
    if (session.end === 'cancel') return false;
    currentPointer(watch);
    if ((await client('brush.adjust', {}))?.adjusting !== true || session.end !== 'confirm') return false;
    await client('brush.adjust', { confirm:true });
    confirmed = true;
    return true;
  } finally {
    watch.close();
    if (started && !confirmed) await client('brush.adjust', { cancel:true });
  }
}
