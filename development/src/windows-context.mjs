import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

function startHelper(mode, pid) {
  const executable = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const script = fileURLToPath(new URL('../helpers/context.ps1', import.meta.url));
  return spawn(executable, ['-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass',
    '-File', script, '-Mode', mode, '-TargetProcessId', String(pid)], { windowsHide:true, stdio:['pipe','pipe','pipe'] });
}

let pointerHelper;
let nextWatchId = 0;

export function warmPointerHelper() {
  if (pointerHelper) return pointerHelper;
  const child = startHelper('watch', 0);
  const lines = createInterface({ input:child.stdout });
  const helper = { child, watch:null, close() { lines.close(); child.stdin.end(); } };
  pointerHelper = helper;
  child.stderr.resume();
  lines.on('line', line => {
    const watch = helper.watch;
    if (!watch) return;
    try {
      const sample = JSON.parse(line.replace(/^\uFEFF/, ''));
      if (sample.id !== watch.id) return;
      if (typeof sample.tapped === 'boolean') {
        watch.tapResult?.(sample.tapped);
        return;
      }
      watch.first ??= sample;
      watch.point = sample;
      if (sample.valid === false) watch.tapResult?.(false);
    } catch { watch.error = new Error('カーソル座標を読み取れませんでした。'); }
  });
  function failed(error) {
    if (helper.watch) {
      helper.watch.error ??= error;
      helper.watch.tapResult?.(false);
    }
    if (pointerHelper === helper) pointerHelper = undefined;
  }
  child.stdin.on('error', failed);
  child.on('error', failed);
  child.on('exit', () => failed(new Error('カーソルの監視が終了しました。')));
  return helper;
}

export function closePointerHelper() {
  const helper = pointerHelper;
  pointerHelper = undefined;
  helper?.close();
}

export function watchPointer(pid) {
  const helper = warmPointerHelper();
  const id = ++nextWatchId;
  const watch = {
    id, first:null, point:null, error:null, tapResult:null,
    tap(keys, bounds) {
      return new Promise((resolve, reject) => {
        if (helper.watch !== watch || watch.error || !watch.point?.valid || helper.child.stdin.writableEnded) {
          reject(new Error('キー送信の対象ウィンドウを確認できませんでした。'));
          return;
        }
        const timer = setTimeout(() => watch.tapResult?.(false), 800);
        watch.tapResult = sent => {
          clearTimeout(timer);
          watch.tapResult = null;
          if (sent) resolve(undefined);
          else reject(new Error('DopaPaintへのキー送信を確認できませんでした。'));
        };
        helper.child.stdin.write(`tap ${id} ${Date.now() + 650} ${bounds.join(' ')} ${keys.join(',')}\n`);
      });
    },
    close() {
      if (helper.watch !== watch) return;
      watch.tapResult?.(false);
      helper.watch = null;
      if (!helper.child.stdin.destroyed && !helper.child.stdin.writableEnded) helper.child.stdin.write(`stop ${id}\n`);
    },
  };
  helper.watch = watch;
  helper.child.stdin.write(`start ${id} ${pid}\n`);
  return watch;
}

export function windowsHelper(mode, pid, text = '') {
  return new Promise((resolve, reject) => {
    const child = startHelper(mode, pid);
    let stdout = '', stderr = '';
    const timeout = setTimeout(() => { child.kill(); reject(new Error('Windowsの情報取得またはコピーがタイムアウトしました。')); }, 10000);
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('error', error => { clearTimeout(timeout); reject(error); });
    child.stdin.on('error', () => {});
    child.on('close', code => {
      clearTimeout(timeout);
      if (code !== 0) { reject(new Error(`Windows補助処理に失敗しました: ${stderr.slice(0,1200)}`)); return; }
      try { resolve(JSON.parse(stdout.replace(/^\uFEFF/, '').trim())); }
      catch { reject(new Error('Windows補助処理の応答を読めませんでした。')); }
    });
    // User text is data on stdin, never PowerShell source or a command argument.
    child.stdin.end(text, 'utf8');
  });
}
