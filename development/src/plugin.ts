import streamDeck, { SingletonAction, type KeyDownEvent, type KeyUpEvent, type WillAppearEvent,
  type WillDisappearEvent, type DidReceiveSettingsEvent, type SendToPluginEvent, type KeyAction } from '@elgato/streamdeck';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { JsonValue } from '@elgato/utils';
import { defaultExe, argumentsFor, parseReply, executeAction, readDopa, readLayout, layoutNames } from './commands.mjs';
import { builtinOptions } from './catalog.mjs';
import { collectHelp } from './help-copy.mjs';
import { closePointerHelper, warmPointerHelper, watchPointer, windowsHelper } from './windows-context.mjs';
import { runBrushHold } from './brush-hold.mjs';
import { readBrushShortcuts, runBrushShortcut, virtualKeys } from './brush-shortcut.mjs';
import { serverClientFor } from './server-client.mjs';
import { readBrushErase, readPaintCategory, nextPaintCategory } from './paint-tools.mjs';

type RGB = [number, number, number];
type Settings = { exe?: string; pid?: string; layout?: string; restore?: string; layouts?: string[]; adjustFocus?: boolean; selectionMode?: string; keepBrushSize?: boolean; blockEraser?: boolean; otherPaintTool?: string; spareColor?: RGB; colorAutoRefresh?: boolean; colorRefreshSeconds?: number };
type Visible = { action: KeyAction<Settings>; kind: string; server: boolean; settings: Settings; display?: string };
type WorkflowOp = { action: string; input: object };
const run = promisify(execFile);
const visible = new Map<string, Visible>();
let pending: Promise<void> = Promise.resolve();
let timer: ReturnType<typeof setTimeout> | undefined;
let polling = false;

function queue(work: () => Promise<void>): Promise<void> {
  const task = pending.then(work);
  pending = task.catch(error => { streamDeck.logger.error(error); });
  return task;
}

async function clientFor(settings: Settings, timeoutMs = 8000) {
  const exe = settings.exe?.trim() || defaultExe;
  async function invoke(args: string[], input?: string) {
    const task = run(exe, args, { windowsHide: true, timeout: input === undefined ? timeoutMs : 15000,
      maxBuffer: 4 * 1024 * 1024, encoding: 'utf8' });
    if (input !== undefined) {
      // A failed child may close stdin before it has consumed the recipe.
      task.child.stdin?.on('error', () => {});
      task.child.stdin?.end(input, 'utf8');
    }
    const result = await task.catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') {
        throw new Error('DopaPaintの実行ファイルが見つかりません。ボタン設定の「実行ファイル」を指定してください。');
      }
      throw error;
    });
    return result.stdout.trim();
  }
  let pid = settings.pid?.trim();
  if (!pid) {
    const windows = JSON.parse(await invoke(['ctl', '--windows']));
    if (!Array.isArray(windows) || windows.length !== 1) {
      throw new Error(Array.isArray(windows) && windows.length > 1
        ? 'DopaPaintが複数あります。ボタン設定のPIDで接続先を指定してください。'
        : 'DopaPaintが見つかりません。先に起動してください。');
    }
    pid = String(windows[0].pid);
  }
  // Pin read / write / read-back to one window for the entire operation.
  const targetPid = pid;
  argumentsFor('ui.state', {}, targetPid);
  return Object.assign(async (command: string, input: object) => parseReply(await invoke(argumentsFor(command, input, targetPid))), {
    pid:Number(targetPid),
    async workflow(ops: WorkflowOp[]): Promise<void> {
      const report = JSON.parse(await invoke(
        ['workflow', '--live', '--pid', targetPid, '--wait-seconds', '5', '-'], JSON.stringify({ ops }),
      ));
      if (report?.ok !== true) throw new Error('DopaPaintのワークフローの完了を確認できませんでした。');
    },
  });
}

function connect(settings: Settings, server: boolean) {
  return server ? serverClientFor(settings) : clientFor(settings);
}

function targetKey(settings: Settings, server: boolean) {
  return JSON.stringify([server ? null : settings.exe?.trim() || defaultExe, settings.pid?.trim() || '']);
}

const unknownIcon = 'data:image/svg+xml;base64,' + Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" width="144" height="144"><rect width="144" height="144" rx="18" fill="#4b5563"/><text x="72" y="88" text-anchor="middle" font-family="sans-serif" font-size="72" fill="white">?</text></svg>'
).toString('base64');

async function showUnknown(entry: Visible, message: string) {
  const display = `unknown:${message}`;
  if (entry.display === display || visible.get(entry.action.id) !== entry) return;
  entry.display = display;
  await entry.action.setImage(unknownIcon);
  await entry.action.setTitle(message);
}

async function showBrushErase(entry: Visible, erase: boolean) {
  const display = `erase:${erase}`;
  if (entry.display === display || visible.get(entry.action.id) !== entry) return;
  await entry.action.setState(erase ? 1 : 0);
  await entry.action.setImage();
  await entry.action.setTitle();
  entry.display = display;
}

async function showPaintCategory(entry: Visible, category: string | undefined, next: string | undefined) {
  if (!category || !next) {
    await showUnknown(entry, '切り替え\n確認できません');
    return;
  }
  const display = `paint-category:${category}:${next}`;
  if (entry.display === display || visible.get(entry.action.id) !== entry) return;
  if (category === 'other') {
    await entry.action.setImage(`imgs/prototype/paint-switch-other-${next}@2x.png`);
    await entry.action.setTitle(next === 'eraser' ? '次は消しゴム' : '次はブラシ');
  } else {
    await entry.action.setState(category === 'eraser' ? 1 : 0);
    await entry.action.setImage();
    await entry.action.setTitle();
  }
  entry.display = display;
}

async function refreshAll(server?: boolean) {
  const groups = new Map<string, Visible[]>();
  for (const entry of visible.values()) {
    if (server !== undefined && entry.server !== server) continue;
    const key = targetKey(entry.settings, entry.server);
    groups.set(key, [...(groups.get(key) || []), entry]);
  }
  for (const entries of groups.values()) {
    try {
      const client = await connect(entries[0].settings, entries[0].server);
      // All actions in this group address the same window. Share identical
      // reads for this refresh only; presses always resolve the live state again.
      const reads = new Map<string, ReturnType<typeof client>>();
      const read = (command: string, input: object) => {
        const key = JSON.stringify([command, input]);
        let result = reads.get(key);
        if (!result) { result = client(command, input); reads.set(key, result); }
        return result;
      };
      const dopa = entries.some(entry => entry.kind === 'toggle') ? await readDopa(read) : undefined;
      const layout = entries.some(entry => entry.kind === 'cycle' || entry.kind === 'tabs') ? await readLayout(read) : undefined;
      const erase = entries.some(entry => entry.kind === 'brush-erase-toggle-cli')
        ? await readBrushErase(read).catch(error => { streamDeck.logger.debug(String(error)); return undefined; })
        : undefined;
      const category = entries.some(entry => entry.kind === 'paint-brush-toggle')
        ? await readPaintCategory(read).catch(error => { streamDeck.logger.debug(String(error)); return undefined; })
        : undefined;
      const nextByPolicy = new Map<string, Promise<string | undefined>>();
      if (category) {
        for (const entry of entries) {
          if (entry.kind !== 'paint-brush-toggle') continue;
          const policy = entry.settings.otherPaintTool ?? 'selected';
          if (!nextByPolicy.has(policy)) {
            nextByPolicy.set(policy, nextPaintCategory(read, category, policy)
              .catch(error => { streamDeck.logger.debug(String(error)); return undefined; }));
          }
        }
      }
      for (const entry of entries) {
        if (visible.get(entry.action.id) !== entry) continue;
        if (entry.kind === 'toggle') {
          const display = `dopa:${dopa}`;
          if (entry.display !== display) {
            await entry.action.setState(dopa ? 1 : 0);
            await entry.action.setImage();
            await entry.action.setTitle(dopa ? 'ドパ ON' : 'ドパ OFF');
            entry.display = display;
          }
        } else if (entry.kind === 'brush-erase-toggle-cli') {
          if (erase === undefined) await showUnknown(entry, '確認できません');
          else await showBrushErase(entry, erase);
        } else if (entry.kind === 'paint-brush-toggle') {
          await showPaintCategory(entry, category, await nextByPolicy.get(entry.settings.otherPaintTool ?? 'selected'));
        } else {
          if (entry.kind === 'cycle') {
            try { layoutNames(entry.settings); }
            catch { await showUnknown(entry, 'レイアウト\n要設定'); continue; }
          }
          const display = `layout:${layout}`;
          if (entry.display !== display) {
            await entry.action.setImage();
            await entry.action.setTitle(layout);
            entry.display = display;
          }
        }
      }
    } catch (error) {
      for (const entry of entries) await showUnknown(entry, entry.kind === 'paint-brush-toggle' ? '切り替え\n接続を確認' : '接続を確認');
      streamDeck.logger.debug(String(error));
    }
  }
}

function scheduleRefresh(immediate = false) {
  if (!visible.size) { if (timer) clearTimeout(timer); timer = undefined; return; }
  if (polling) return;
  if (timer) {
    if (!immediate) return;
    clearTimeout(timer);
  }
  timer = setTimeout(() => {
    timer = undefined;
    polling = true;
    void queue(refreshAll).finally(() => { polling = false; scheduleRefresh(); }).catch(error => streamDeck.logger.error(error));
  }, immediate ? 0 : 2000);
}

class DopaAction extends SingletonAction<Settings> {
  override readonly manifestId: string;

  constructor(id: string, private readonly kind = id, private readonly server = false) {
    super();
    this.manifestId = `local.dopamemo.dopapaint.${id}`;
  }

  override onWillAppear(ev: WillAppearEvent<Settings>): void {
    if (['toggle', 'cycle', 'tabs', 'brush-erase-toggle-cli', 'paint-brush-toggle'].includes(this.kind) && ev.action.isKey()) {
      visible.set(ev.action.id, { action: ev.action, kind: this.kind, server: this.server, settings: { ...ev.payload.settings } });
      scheduleRefresh(true);
    }
  }

  override onWillDisappear(ev: WillDisappearEvent<Settings>): void {
    visible.delete(ev.action.id);
    scheduleRefresh();
  }

  override onDidReceiveSettings(ev: DidReceiveSettingsEvent<Settings>): void {
    const entry = visible.get(ev.action.id);
    if (entry) {
      visible.set(ev.action.id, { ...entry, settings: { ...ev.payload.settings }, display: undefined });
      scheduleRefresh(true);
    }
  }

  override async onSendToPlugin(ev: SendToPluginEvent<JsonValue, Settings>): Promise<void> {
    const payload = ev.payload as { event?: string; requestId?: string; settings?: Settings } | null;
    if (payload?.event !== 'getLayouts' || typeof payload.requestId !== 'string') return;
    const requestId = payload.requestId;
    const settings: Settings = {
      exe: typeof payload.settings?.exe === 'string' ? payload.settings.exe : undefined,
      pid: typeof payload.settings?.pid === 'string' ? payload.settings.pid : undefined,
    };
    await queue(async () => {
      try {
        const client = await connect(settings, this.server);
        const catalog = await client('layout.list', {});
        if (!Array.isArray(catalog?.layouts)) throw new Error('レイアウト一覧を読み取れませんでした。');
        await streamDeck.ui.sendToPropertyInspector({ event:'layoutCatalog', requestId, layouts:builtinOptions(catalog?.layouts) });
      } catch (error) {
        await streamDeck.ui.sendToPropertyInspector({ event:'layoutCatalog', requestId, error:String(error) });
      }
    });
  }

  override async onKeyDown(ev: KeyDownEvent<Settings>): Promise<void> {
    if (this.kind === 'delete-active-layer' && ev.payload.isInMultiAction) return;
    const settings = { ...ev.payload.settings };
    await queue(async () => {
      try {
        const client = await connect(settings, this.server);
        if (this.kind === 'help') {
          let pointer;
          try { pointer = await windowsHelper('capture',client.pid); }
          catch { pointer = {valid:false,reason:'Windowsのカーソル情報を取得できませんでした。'}; }
          const help = await collectHelp(client,pointer);
          const copied = await windowsHelper('copy',client.pid,help.text) as {ok?:boolean};
          if (!copied?.ok) throw new Error('クリップボードへのコピーを確認できませんでした。');
          await ev.action.setTitle(help.identified ? '説明文\nコピー済み' : '対象不明\nコピー済み');
          await ev.action.showOk();
          return;
        }
        const desired = this.kind === 'toggle' && ev.payload.isInMultiAction ? ev.payload.userDesiredState : undefined;
        await executeAction(this.kind, settings, client, desired);
        if (this.kind === 'brush-erase-toggle-cli') {
          const entry = visible.get(ev.action.id);
          if (entry && targetKey(entry.settings, this.server) === targetKey(settings, this.server)) {
            await showBrushErase(entry, await readBrushErase(client));
          }
        }
        if (['paint-brush', 'paint-eraser', 'paint-brush-toggle', 'selection-tool'].includes(this.kind) &&
            [...visible.values()].some(entry => entry.kind === 'paint-brush-toggle')) {
          scheduleRefresh(true);
        }
        if (['fill', 'erase', 'roulette', 'delete-active-layer', 'paint-brush', 'paint-eraser', 'paint-brush-toggle', 'selection-tool', 'brush-erase-toggle-cli'].includes(this.kind)) {
          return;
        }
        await refreshAll(this.server);
      } catch (error) {
        streamDeck.logger.error(error);
        const entry = visible.get(ev.action.id);
        if (entry) await showUnknown(entry, '確認できません');
        await ev.action.showAlert();
      }
    });
  }
}

function isRgb(value: unknown): value is RGB {
  return Array.isArray(value) && value.length === 3 && value.every(channel =>
    typeof channel === 'number' && Number.isFinite(channel) && channel >= 0 && channel <= 1);
}

type ColorButton = { action: KeyAction<Settings>; settings: Settings; server: boolean; nextRefresh: number; revision: number; busy: boolean; display?: string };
const colorButtons = new Map<string, ColorButton>();
let colorTimer: ReturnType<typeof setTimeout> | undefined;
let colorPolling = false;

function colorInterval(settings: Settings): number {
  const seconds = settings.colorRefreshSeconds;
  if (settings.colorAutoRefresh === false) return Infinity;
  return typeof seconds === 'number' && Number.isInteger(seconds) && seconds >= 1 && seconds <= 300
    ? seconds * 1000 : 3000;
}

function swatchFill(rgb: unknown, fallback: string) {
  return isRgb(rgb) ? `rgb(${rgb.map(value => Math.round(value * 255)).join(',')})` : fallback;
}

async function showColorSwatches(entry: ColorButton, current: unknown) {
  const front = swatchFill(current, '#9CA8B8');
  const back = swatchFill(entry.settings.spareColor, '#465267');
  const display = `${front}:${back}`;
  if (entry.display === display || colorButtons.get(entry.action.id) !== entry) return;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="144" height="144" viewBox="0 0 144 144">
    <rect x="57" y="42" width="71" height="66" rx="7" fill="${back}" stroke="#15202E" stroke-width="5"/>
    <rect x="61" y="46" width="63" height="58" rx="4" fill="none" stroke="#E7EEF7" stroke-width="1.5" opacity=".8"/>
    <rect x="15" y="11" width="89" height="80" rx="7" fill="${front}" stroke="#15202E" stroke-width="5"/>
    <rect x="19" y="15" width="81" height="72" rx="4" fill="none" stroke="#E7EEF7" stroke-width="1.5" opacity=".8"/>
  </svg>`;
  await entry.action.setImage(`data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`);
  entry.display = display;
}

async function refreshColorSwatches() {
  const groups = new Map<string, ColorButton[]>();
  const now = performance.now() + 25;
  for (const entry of colorButtons.values()) {
    if (entry.busy || colorInterval(entry.settings) === Infinity || entry.nextRefresh > now) continue;
    const key = targetKey(entry.settings, entry.server);
    const group = groups.get(key) ?? [];
    group.push(entry);
    groups.set(key, group);
  }
  await Promise.all([...groups.values()].map(async entries => {
    const revisions = entries.map(entry => entry.revision);
    const { settings, server } = entries[0];
    const isCurrent = (entry: ColorButton, index: number) => colorButtons.get(entry.action.id) === entry &&
      entry.revision === revisions[index] && !entry.busy;
    let current: unknown;
    try {
      const client = server ? await serverClientFor(settings, undefined, 1000) : await clientFor(settings, 1000);
      if (!entries.some(isCurrent)) return;
      current = (await client('color.get', {}))?.rgb;
    } catch (error) {
      streamDeck.logger.debug(String(error));
    }
    const completed = performance.now();
    await Promise.all(entries.map((entry, index) => {
      if (!isCurrent(entry, index)) return;
      entry.nextRefresh = completed + colorInterval(entry.settings);
      return showColorSwatches(entry, current);
    }));
  }));
}

function scheduleColorRefresh() {
  if (colorTimer) clearTimeout(colorTimer);
  colorTimer = undefined;
  if (colorPolling) return;
  let next = Infinity;
  for (const entry of colorButtons.values()) {
    if (!entry.busy && colorInterval(entry.settings) !== Infinity) next = Math.min(next, entry.nextRefresh);
  }
  if (next === Infinity) return;
  colorTimer = setTimeout(() => {
    colorTimer = undefined;
    colorPolling = true;
    // Display reads have their own short deadline and never queue behind presses.
    void refreshColorSwatches().catch(error => streamDeck.logger.debug(String(error)))
      .finally(() => { colorPolling = false; scheduleColorRefresh(); });
  }, Math.max(0, next - performance.now()));
}

class SwapPaintColorAction extends SingletonAction<Settings> {
  override readonly manifestId: string;

  constructor(private readonly server: boolean) {
    super();
    this.manifestId = server ? 'local.dopamemo.dopapaint.color-swap-server' : 'local.dopamemo.dopapaint.color-swap';
  }

  override onWillAppear({ action, payload }: WillAppearEvent<Settings>): void {
    if (!action.isKey() || action.isInMultiAction()) return;
    colorButtons.set(action.id, { action, settings: payload.settings, server: this.server, nextRefresh: performance.now(), revision: 0, busy: false });
    scheduleColorRefresh();
  }

  override onWillDisappear({ action }: WillDisappearEvent<Settings>): void {
    colorButtons.delete(action.id);
    scheduleColorRefresh();
  }

  override onDidReceiveSettings({ action, payload }: DidReceiveSettingsEvent<Settings>): void {
    const entry = colorButtons.get(action.id);
    if (!entry) return;
    const changedTarget = targetKey(entry.settings, this.server) !== targetKey(payload.settings, this.server);
    const changedInterval = colorInterval(entry.settings) !== colorInterval(payload.settings);
    entry.settings = payload.settings;
    if (changedTarget || changedInterval) {
      entry.revision++;
      entry.nextRefresh = performance.now();
      scheduleColorRefresh();
    }
  }

  override async onKeyDown({ action, payload }: KeyDownEvent<Settings>): Promise<void> {
    if (payload.isInMultiAction) return;
    await queue(async () => {
      const entry = colorButtons.get(action.id);
      if (entry) { entry.busy = true; entry.revision++; }
      try {
        // A press queued during another exchange must use the latest saved color.
        const settings = await action.getSettings();
        const spare = settings.spareColor;
        if (spare !== undefined && !isRgb(spare)) throw new Error('控えの色を読み取れませんでした。');
        const client = await connect(settings, this.server);
        const current: unknown = (await client('color.get', {}))?.rgb;
        if (!isRgb(current)) throw new Error('現在の描画色を読み取れませんでした。');
        if (spare !== undefined) await client('color.set', { color: spare });
        const updated = { ...(entry?.settings ?? settings), spareColor: current };
        await action.setSettings(updated);
        if (entry) {
          // Keep any PID edit received while the exchange was in flight.
          entry.settings = { ...entry.settings, spareColor: current };
          if (targetKey(entry.settings, this.server) === targetKey(settings, this.server)) {
            await showColorSwatches(entry, spare ?? current);
          }
        }
      } catch (error) {
        streamDeck.logger.error(error);
        await action.showAlert();
      } finally {
        if (entry) {
          entry.busy = false;
          entry.revision++;
          entry.nextRefresh = performance.now() + colorInterval(entry.settings);
          scheduleColorRefresh();
        }
      }
    });
  }
}

type BrushSession = { id: string; end?: 'confirm' | 'cancel' };
let brushSession: BrushSession | undefined;
const brushKeys = new Set<string>();
type SavedKeys = { client: Awaited<ReturnType<typeof connect>>; bindings: Record<string, string> };
const savedBrushKeys = new Map<string, { target: string; pending: Promise<SavedKeys> }>();

function loadBrushKeys(id: string, settings: Settings, server: boolean, refresh = false): Promise<SavedKeys> {
  const target = targetKey(settings, server);
  const previous = savedBrushKeys.get(id);
  if (!refresh && previous?.target === target) return previous.pending;
  const pending = connect(settings, server).then(async client => ({ client, bindings:await readBrushShortcuts(client) }));
  savedBrushKeys.set(id, { target, pending });
  void pending.catch(() => {
    if (savedBrushKeys.get(id)?.pending === pending) savedBrushKeys.delete(id);
  });
  return pending;
}

class BrushHoldAction extends SingletonAction<Settings> {
  override readonly manifestId: string;

  constructor(id: string, private readonly combined: boolean | 'shortcut', private readonly server = false) {
    super();
    this.manifestId = `local.dopamemo.dopapaint.${id}`;
  }

  override onWillAppear(ev: WillAppearEvent<Settings>): void {
    if (!ev.action.isKey()) return;
    brushKeys.add(ev.action.id);
    warmPointerHelper();
    if (this.combined === 'shortcut') void loadBrushKeys(ev.action.id, ev.payload.settings, this.server);
  }

  override onDidReceiveSettings(ev: DidReceiveSettingsEvent<Settings>): void {
    if (this.combined === 'shortcut' && brushKeys.has(ev.action.id)) void loadBrushKeys(ev.action.id, ev.payload.settings, this.server);
  }

  override async onSendToPlugin(ev: SendToPluginEvent<JsonValue, Settings>): Promise<void> {
    const payload = ev.payload as { event?: string; requestId?: string; settings?: Settings } | null;
    if (this.combined !== 'shortcut' || payload?.event !== 'getBrushKeys' || typeof payload.requestId !== 'string') return;
    const settings: Settings = {
      exe:typeof payload.settings?.exe === 'string' ? payload.settings.exe : undefined,
      pid:typeof payload.settings?.pid === 'string' ? payload.settings.pid : undefined,
    };
    let result;
    try {
      const { bindings } = await loadBrushKeys(ev.action.id, settings, this.server, true);
      result = Object.entries(bindings).map(([scope, key]) => ({ scope, key, supported:virtualKeys(key).length > 0 }));
    } catch (error) {
      streamDeck.logger.debug(String(error));
      await streamDeck.ui.sendToPropertyInspector({ event:'brushKeys', requestId:payload.requestId, error:String(error) });
      return;
    }
    await streamDeck.ui.sendToPropertyInspector({ event:'brushKeys', requestId:payload.requestId, bindings:result });
  }

  override async onKeyDown(ev: KeyDownEvent<Settings>): Promise<void> {
    if (ev.payload.isInMultiAction || brushSession) return;
    const session: BrushSession = { id:ev.action.id };
    brushSession = session;
    try {
      if (this.combined === 'shortcut') {
        const { client, bindings } = await loadBrushKeys(ev.action.id, ev.payload.settings, this.server, this.server);
        if (session.end) return;
        await runBrushShortcut(client, watchPointer(client.pid), session, bindings);
      } else {
        const client = await connect(ev.payload.settings, this.server);
        if (session.end) return;
        await runBrushHold(client, watchPointer(client.pid), session, this.combined);
      }
    } catch (error) {
      if (this.combined === 'shortcut') savedBrushKeys.delete(ev.action.id);
      streamDeck.logger.error(error);
      if (session.end !== 'cancel') await ev.action.showAlert();
    } finally {
      brushSession = undefined;
    }
  }

  override onKeyUp(ev: KeyUpEvent<Settings>): void {
    if (brushSession?.id === ev.action.id && !brushSession.end) brushSession.end = 'confirm';
  }

  override onWillDisappear(ev: WillDisappearEvent<Settings>): void {
    if (brushSession?.id === ev.action.id) brushSession.end = 'cancel';
    savedBrushKeys.delete(ev.action.id);
    brushKeys.delete(ev.action.id);
    if (!brushKeys.size) closePointerHelper();
  }
}

for (const kind of ['layout', 'on', 'off', 'toggle', 'settings', 'cycle', 'tabs', 'help', 'fill',
  'erase', 'delete-active-layer', 'roulette', 'paint-brush', 'paint-eraser', 'paint-brush-toggle', 'selection-tool', 'brush-erase-toggle-cli']) {
  streamDeck.actions.registerAction(new DopaAction(kind));
  const serverId = `${kind.replace(/-cli$/, '')}-server`;
  streamDeck.actions.registerAction(new DopaAction(serverId, kind, true));
}
for (const [id, combined] of [
  ['brush-size', false],
  ['brush-size-opacity', true],
  ['brush-size-shortcut', 'shortcut'],
] as const) {
  streamDeck.actions.registerAction(new BrushHoldAction(id, combined));
  streamDeck.actions.registerAction(new BrushHoldAction(`${id}-server`, combined, true));
}
streamDeck.actions.registerAction(new SwapPaintColorAction(false));
streamDeck.actions.registerAction(new SwapPaintColorAction(true));
streamDeck.connect();
