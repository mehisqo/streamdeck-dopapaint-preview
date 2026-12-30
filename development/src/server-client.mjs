import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { parseReply } from './commands.mjs';

function liveProcess(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

export async function serverClientFor(settings, home = process.env.DOPAPAINT_HOME ||
  process.env.DOPAGAKI_HOME || (process.env.APPDATA && join(process.env.APPDATA, 'dopagaki')), timeoutMs = 8000) {
  const pid = settings.pid?.trim();
  if (pid && !/^[1-9]\d*$/.test(pid)) throw new Error('PIDは正の整数で指定してください。');
  if (!home) throw new Error('DopaPaintの設定フォルダーを特定できませんでした。');
  const directory = join(home, 'windows');
  const files = await readdir(directory, { withFileTypes: true }).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const windows = await Promise.all(files.filter(file =>
    file.isFile() && /^[1-9]\d*\.json$/.test(file.name) && (!pid || file.name === `${pid}.json`)
  ).map(async file => {
    try {
      const entry = JSON.parse(await readFile(join(directory, file.name), 'utf8'));
      if (Number.isSafeInteger(entry?.pid) && entry.pid <= 0xffffffff && `${entry.pid}.json` === file.name &&
          Number.isInteger(entry.port) && entry.port > 0 && entry.port <= 65535 &&
          typeof entry.token === 'string' && /^[\x21-\x7e]+$/.test(entry.token) && liveProcess(entry.pid)) {
        return entry;
      }
    } catch (error) {
      if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
    }
  }));
  const available = windows.filter(Boolean);
  if (available.length !== 1) {
    throw new Error(available.length > 1
      ? 'DopaPaintが複数あります。ボタン設定のPIDで接続先を指定してください。'
      : 'DopaPaintの直接接続先が見つかりません。起動とPIDを確認してください。');
  }

  // Pin this button press to one loopback window. Each new press re-discovers
  // the server so a restart picks up the new port and token.
  const { port, token, pid: targetPid } = available[0];
  const invoke = async (command, input) => {
    const response = await fetch(`http://127.0.0.1:${port}/actions/${encodeURIComponent(command)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Dopagaki-Token': token, Connection: 'close' },
      body: JSON.stringify(input),
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) throw new Error(`DopaPaintの直接接続でエラーが発生しました（HTTP ${response.status}）。`);
    return parseReply(await response.text());
  };
  return Object.assign(invoke, {
    pid: targetPid,
    async workflow(ops) {
      for (const { action, input } of ops) await invoke(action, input);
    },
  });
}
