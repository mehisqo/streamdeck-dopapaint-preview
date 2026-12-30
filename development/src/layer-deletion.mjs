const isId = id => Number.isSafeInteger(id) && id >= 0;
const isBackground = name => ['background', '背景'].includes(name.normalize('NFKC').trim().toLowerCase());

function layerRows(snapshot) {
  const rows = snapshot?.layers;
  if (!Array.isArray(rows) || rows.some(row => !isId(row?.id)) ||
      new Set(rows.map(row => row.id)).size !== rows.length) {
    throw new Error('レイヤー一覧を確認できませんでした。');
  }
  return rows;
}

function planDeletion(snapshot) {
  const rows = layerRows(snapshot);
  const byId = new Map(rows.map(row => [row.id, row]));
  const picked = snapshot.picked;
  const picks = Array.isArray(picked) ? picked
    : rows.every(row => typeof row.picked === 'boolean') ? rows.filter(row => row.picked).map(row => row.id) : null;
  if (!picks || picks.some(id => !byId.has(id))) throw new Error('選択レイヤーを確認できませんでした。');
  const selection = new Set(picks.length ? picks : [snapshot.active]);
  if ([...selection].some(id => !byId.has(id))) throw new Error('アクティブレイヤーを確認できませんでした。');

  const targets = new Set(selection);
  for (const row of rows) {
    if (typeof row.name !== 'string' || typeof row.kind !== 'string' || !row.kind) {
      throw new Error('レイヤーの名前や種類を確認できませんでした。');
    }
    const visited = new Set([row.id]);
    let parent = row.parent;
    while (parent != null) {
      const group = byId.get(parent);
      if (!group || group.kind !== 'group' || visited.has(parent)) {
        throw new Error('レイヤーのグループ構造を確認できませんでした。');
      }
      if (selection.has(parent)) targets.add(row.id);
      visited.add(parent);
      parent = group.parent;
    }
  }

  if (rows.some(row => targets.has(row.id) && isBackground(row.name))) {
    throw new Error('削除対象に背景が含まれています。');
  }
  if (targets.size === rows.length) throw new Error('削除後にレイヤーが残りません。');
  const focusIndex = rows.findIndex(row => selection.has(row.id));
  return { selection, targets, focusIndex, remaining:rows.filter(row => !targets.has(row.id)).map(row => row.id) };
}

function sameIds(a, b) {
  return a.size === b.size && [...a].every(id => b.has(id));
}

export async function deleteSelectedLayers(client, adjustFocus = true) {
  const plan = planDeletion(await client('layer.list', {}));
  const ids = [...plan.selection];
  if (ids.length > 1) {
    // Batch deletion uses the selection in DopaPaint, so check it again
    // immediately before asking the application to delete it.
    const latest = planDeletion(await client('layer.list', {}));
    if (!sameIds(plan.selection, latest.selection) || !sameIds(plan.targets, latest.targets) ||
        plan.focusIndex !== latest.focusIndex || plan.remaining.length !== latest.remaining.length ||
        plan.remaining.some((id, index) => id !== latest.remaining[index])) {
      throw new Error('選択またはレイヤー構成が変わりました。');
    }
  }
  const ops = [
    { action:'layer.delete', input:ids.length === 1 ? { id:ids[0] } : { selected:true } },
    // A deletion that leaves all rows in place can still report success.
    { action:'expect.layers', input:{ count:plan.remaining.length } },
  ];
  const nextId = adjustFocus ? plan.remaining[Math.min(plan.focusIndex, plan.remaining.length - 1)] : undefined;
  if (nextId !== undefined) ops.push({ action:'layer.select', input:{ id:nextId } });
  await client.workflow(ops);

  const snapshot = await client('layer.list', {});
  const after = layerRows(snapshot);
  if (after.length !== plan.remaining.length || after.some((row, index) => row.id !== plan.remaining[index])) {
    throw new Error('選択レイヤーの削除結果を確認できませんでした。');
  }
  if (nextId !== undefined && isId(snapshot.active) && snapshot.active !== nextId) {
    throw new Error('削除後のアクティブレイヤーを確認できませんでした。');
  }
}
