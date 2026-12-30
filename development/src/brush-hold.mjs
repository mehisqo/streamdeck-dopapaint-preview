import { setTimeout as delay } from 'node:timers/promises';
import { openOverlay } from './help-copy.mjs';

function drawingView(pointer, panels) {
  const window = panels?.windows?.find(item => item.id === 0 && item.floating === false);
  const [x, y] = pointer.point;
  const [width, height] = pointer.client;
  const [left, top, right, bottom] = window?.rect ?? [];
  const scale = width / right;
  if (left !== 0 || !(scale >= 0.25 && scale <= 8) ||
      !(Math.abs(height / scale - top - bottom) <= 100)) return undefined;
  const group = window.groups?.find(group => {
    if (!['2D', '3D'].includes(group.shown)) return false;
    const [gx, gy, gw, gh] = group.content ?? [];
    return x >= gx * scale && x < (gx + gw) * scale &&
      y >= gy * scale && y < (gy + gh) * scale;
  });
  if (!group) return undefined;
  const [gx, gy, gw, gh] = group.content;
  return { scale, name:group.shown, bounds:[gx, gy, gx + gw, gy + gh].map(value => Math.ceil(value * scale)) };
}

export function checkBrushView(pointer, state, panels, adjusting) {
  const view = drawingView(pointer, panels);
  if (!view || state?.mode !== 'paint' || state.tool !== 'brush' || openOverlay(state) ||
      state.transform === true || state.transform?.active === true ||
      state.grs === true || state.grs?.active === true || adjusting?.adjusting !== false) {
    throw new Error('ペイントモードのブラシで2Dまたは3Dビューを指してください。');
  }
  return view;
}

export function currentPointer(watch, pointer = watch.point) {
  if (pointer?.valid === false) throw new Error(pointer.reason);
  if (watch.error) throw watch.error;
  if (!pointer) return null;
  if (!Array.isArray(pointer.point) || pointer.point.length !== 2 ||
      !Array.isArray(pointer.client) || pointer.client.length !== 2 ||
      ![...pointer.point, ...pointer.client].every(Number.isFinite)) {
    throw new Error('カーソル座標が不明です。');
  }
  return pointer;
}

export async function firstPointer(watch, session) {
  const readyBy = Date.now() + 3500;
  while (!session.end) {
    const origin = currentPointer(watch, watch.first);
    if (origin) return origin;
    if (Date.now() >= readyBy) throw new Error('カーソル座標を取得できませんでした。');
    await delay(5);
  }
  return null;
}

function moveRightDrag(client, at) {
  return client('input.pointer', { events:[{ type:'move', at, button:'right', ctrl:true }] });
}

export async function runBrushHold(client, watch, session, combined) {
  const deadline = Date.now() + 30000;
  let origin;
  let started = false;
  let completed = false;
  try {
    const [pointer, state, panels, adjusting, enabled] = await Promise.all([
      firstPointer(watch, session), client('ui.state', {}), client('panel.list', {}), client('brush.adjust', {}),
      combined ? client('ui.settings', { path:'/profile/ui/drag_adjust' }) : true,
    ]);
    if (session.end) return false;
    origin = pointer;
    const view = checkBrushView(origin, state, panels, adjusting);
    // Confirm the native drag is enabled before sending right-button input.
    if (combined) {
      if (enabled !== true) throw new Error('視点操作の「Ctrl + 右ドラッグでサイズ / 不透明度」をオンにしてください。');
      if (view.name === '3D') {
        const keys = await client('keys.list', { scope:'3d' });
        const pan = keys?.commands?.find(command => command.id === 'view.pan_drag');
        if (typeof pan?.key !== 'string' || pan.key.toLowerCase() === 'ctrl+mouseright') {
          throw new Error('3Dの視点移動と Ctrl + 右ドラッグの割り当てを確認してください。');
        }
      }
    }

    if (session.end) return false;
    currentPointer(watch);
    let last = origin.point;
    const anchor = origin.point;
    let moved = false;
    if (!combined) {
      started = true;
      await client('brush.adjust', { begin:true, at:anchor });
    }
    while (session.end !== 'cancel') {
      if (Date.now() >= deadline) throw new Error('ブラシ調整の保持時間を超えました。');
      const current = currentPointer(watch);
      if (!current || current.client.some((value, i) => value !== origin.client[i])) {
        throw new Error('調整中にウィンドウの状態が変わりました。');
      }
      const [x, y] = current.point;
      if (x !== last[0] || (combined && y !== last[1])) {
        if (combined) {
          if (started) await moveRightDrag(client, current.point);
          else {
            started = true;
            await client('view.drag', { from:anchor, to:current.point, button:'right', ctrl:true, hold:true });
          }
        } else {
          await client('brush.adjust', { dx:(x - anchor[0]) / view.scale });
        }
        moved = true;
        last = current.point;
      }
      if (session.end === 'confirm') {
        if (moved) {
          if (combined) await client('view.drag', { release:true });
          else await client('brush.adjust', { confirm:true });
          completed = true;
        }
        return completed;
      }
      await delay(12);
    }
    return false;
  } finally {
    watch.close();
    if (started && !completed) {
      if (combined) {
        // Return the native preview to its start before releasing the drag.
        try { await moveRightDrag(client, origin.point); }
        finally { await client('view.drag', { release:true }); }
      } else await client('brush.adjust', { cancel:true });
    }
  }
}
