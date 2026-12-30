// v2.8.0 selection shapes from sel.set. Some shapes have their own Quick item.
export const selectionModes = [
  { value: 'all', label: '選択ツール全体（前回の種類）' },
  { value: 'lasso', label: '投げ縄' },
  { value: 'rect', label: '矩形' },
  { value: 'oval', label: '円形' },
  { value: 'wand', label: '自動選択', quick: 'wand' },
  { value: 'range', label: '色域選択', quick: 'range' },
  { value: 'brush', label: '選択ブラシ' },
  { value: 'part', label: 'UV島選択', quick: 'island' },
  { value: 'face', label: 'ポリゴン選択', quick: 'polygon' },
  { value: 'weight', label: 'ウェイト選択' },
  { value: 'vector', label: 'ベクター選択', quick: 'vecsel' },
];

export async function selectPaintBrush(client, erase) {
  // Resolve the category in DopaPaint at press time so its current recall
  // policy, including its last-used custom preset, determines the result.
  await client('tool.recall', { category: erase ? 'eraser' : 'brush' });
}

export async function readBrushErase(client) {
  const erase = await client('ui.settings', { path: '/current/brush/erase' });
  if (typeof erase !== 'boolean') throw new Error('現在のブラシの「消去する」を読み取れませんでした。');
  return erase;
}

function savedEraseFlag(preset) {
  // Library presets and versioned item snapshots expose their stored brush
  // parameters in different containers. Ignore the live brush's erase flag.
  const snapshot = preset?.snapshot ?? preset;
  const body = snapshot?.body ?? snapshot;
  const species = snapshot?.species ?? preset?.species;
  const flag = body?.erase ?? body?.params?.erase ?? body?.brush?.erase ??
    body?.brush?.params?.erase ?? body?.preset?.params?.erase ??
    body?.preset?.erase ?? body?.Brush?.erase ?? body?.Brush?.params?.erase;
  if (typeof species === 'string' && species.toLowerCase() === 'eraser') return true;
  if (typeof flag === 'boolean') return flag;
  if (typeof species === 'string' && species.toLowerCase() === 'brush') return false;
  throw new Error('登録済みプリセットの消去設定を読み取れませんでした。');
}

function historyKey(item) {
  const candidates = typeof item === 'string' ? [item] :
    [item?.item, item?.key, item?.id, item?.name];
  return candidates.find(value => typeof value === 'string' && value.startsWith('@')) ??
    candidates.find(value => typeof value === 'string' && value);
}

async function savedNamedBrushErase(client, brush) {
  if (typeof brush?.name !== 'string' || !brush.name) throw new Error('現在のブラシ名を読み取れませんでした。');
  return savedEraseFlag(await client('brush.get', { name: brush.name }));
}

async function isSavedEraser(client, brush, history) {
  // Item history uses @item:<id> for an applied saved snapshot. A named
  // brush lookup alone could return the snapshot's underlying brush.
  const itemKey = historyKey(history?.items?.[0]);
  if (itemKey?.startsWith('@item:')) {
    return savedEraseFlag(await client('itempreset.get', { id: itemKey.slice('@item:'.length) }));
  }
  if (!Array.isArray(history?.items) || (history.items.length && !itemKey)) {
    throw new Error('使用中のプリセットを確認できませんでした。');
  }
  return savedNamedBrushErase(client, brush);
}

export async function readPaintCategory(client) {
  const state = await client('ui.state', {});
  if (typeof state?.tool !== 'string' || !state.tool) throw new Error('現在のツールを読み取れませんでした。');
  if (state.tool !== 'brush') return 'other';
  const [brush, history] = await Promise.all([
    client('ui.settings', { path: '/current/brush' }),
    client('tool.history', {}),
  ]);
  return await isSavedEraser(client, brush, history) ? 'eraser' : 'brush';
}

async function lastPaintCategory(client) {
  const history = await client('tool.history', {});
  if (!Array.isArray(history?.items)) throw new Error('アイテム履歴を読み取れませんでした。');
  const toolKeys = new Set((history.tools ?? []).map(historyKey));
  for (const entry of history.items) {
    const key = historyKey(entry);
    if (!key) throw new Error('アイテム履歴の項目を読み取れませんでした。');
    if (key.startsWith('@item:')) {
      const saved = await client('itempreset.get', { id: key.slice('@item:'.length) });
      const species = String(saved?.snapshot?.species ?? saved?.species ?? '').toLowerCase();
      // Item presets can also represent non-brush tools. Their species
      // identifies them independently of the user's chosen preset name.
      if (['fill', 'gun', 'clone', 'stamp', 'selection', 'shape', 'vector', 'text', 'light',
        'light3d', 'sculpt', 'creative', 'physics', 'eyedropper', 'transform', 'stamp3d', 'gradient'].includes(species)) continue;
      return savedEraseFlag(saved);
    }
    if (key.startsWith('@') || toolKeys.has(key)) continue;
    return savedEraseFlag(await client('brush.get', { name: key }));
  }
  return false;
}

export async function nextPaintCategory(client, category, otherTool = 'selected') {
  if (category === 'brush') return 'eraser';
  if (category === 'eraser') return 'brush';
  if (category !== 'other') throw new Error('現在のツールを確認できませんでした。');
  if (otherTool === 'brush' || otherTool === 'eraser') return otherTool;
  if (otherTool === 'last') return await lastPaintCategory(client) ? 'eraser' : 'brush';
  // The item history may omit a brush that was selected without drawing.
  // Resolve the brush DopaPaint still holds and its saved erase attribute.
  const brush = await client('ui.settings', { path: '/current/brush' });
  return await savedNamedBrushErase(client, brush) ? 'eraser' : 'brush';
}

export async function togglePaintBrush(client, otherTool = 'selected') {
  const category = await readPaintCategory(client);
  const next = await nextPaintCategory(client, category, otherTool);
  await selectPaintBrush(client, next === 'eraser');
}

export async function toggleBrushErase(client, keepBrushSize, blockEraser) {
  const brushPath = '/current/brush';
  const [before, history] = await Promise.all([
    keepBrushSize || blockEraser
      ? client('ui.settings', { path: brushPath })
      : readBrushErase(client).then(erase => ({ erase })),
    blockEraser ? client('tool.history', {}) : undefined,
  ]);
  if (typeof before?.erase !== 'boolean') throw new Error('現在のブラシの「消去する」を読み取れませんでした。');
  if (blockEraser && await isSavedEraser(client, before, history)) return;
  if (keepBrushSize && (!Number.isFinite(before.size) || before.size <= 0 ||
      (typeof before.id !== 'number' && typeof before.id !== 'string' && !before.name))) {
    throw new Error('現在のブラシとサイズを読み取れませんでした。');
  }
  const erase = !before.erase;
  await client('brush.set', { erase });
  if (!keepBrushSize) return;

  // Let DopaPaint load the destination mode's remembered size first.
  const after = await client('ui.settings', { path: brushPath });
  if (!after || after.id !== before.id || after.name !== before.name || after.erase !== erase) {
    throw new Error('ブラシまたは消去設定が切り替わったため、サイズを引き継げませんでした。');
  }
  if (after.size !== before.size) await client('brush.set', { size: before.size });
}

export async function toggleSelectionTool(client, value = 'all') {
  const mode = selectionModes.find(item => item.value === value);
  if (!mode) throw new Error('選択ツールの種類を設定し直してください。');
  const state = await client('ui.state', {});
  if (!state?.tool) throw new Error('現在のツールを読み取れませんでした。');

  if (state.tool === 'selection') {
    // A different explicitly requested shape switches the active Selection tool in place.
    const shape = value === 'all' ? undefined : (await client('sel.set', {}))?.shape;
    if (!shape || shape === value) {
      const exit = await client('tool.dismiss', {});
      if (exit?.available === false || exit?.targets?.length > 1) {
        throw new Error('選択ツールを終了できません。先に編集中の操作を確定してください。');
      }
      const target = typeof exit?.target === 'string' ? exit.target : undefined;
      await client('tool.dismiss', target ? { dismiss: true, target } : { dismiss: true });
      const after = await client('ui.state', {});
      if (!after?.tool || after.tool === 'selection') throw new Error('選択ツールの終了を確認できませんでした。');
      return;
    }
  }

  if (mode.quick) {
    await client('fav.pick', { tool: mode.quick });
  } else if (value === 'weight') {
    // weight is documented on sel.set, but not in tool.set's shape list.
    if (state.tool !== 'selection') await client('tool.set', { tool: 'selection' });
    await client('sel.set', { shape: 'weight' });
  } else {
    await client('tool.set', value === 'all' ? { tool: 'selection' } : { tool: 'selection', shape: value });
  }
}
