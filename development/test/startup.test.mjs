import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';

test('built plugin registers and handles all three buttons in the host Node runtime', { timeout: 12000 }, async (t) => {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  const cwd = fileURLToPath(new URL('../local.dopamemo.dopapaint.sdPlugin/', import.meta.url));
  const executable = process.env.STREAMDECK_NODE || process.execPath;
  const connected = once(server, 'connection');
  const child = spawn(executable, ['bin/plugin.js', '-port', String(server.address().port),
    '-pluginUUID', 'local.dopamemo.dopapaint', '-registerEvent', 'registerPlugin', '-info', JSON.stringify({
      application: { version: '7.6.1', platform: 'windows', language: 'ja' },
      plugin: { uuid: 'local.dopamemo.dopapaint', version: '0.1.2.0' },
      devices: [{ id: 'test', name: 'Test Deck', type: 0, size: { columns: 5, rows: 3 } }],
    })], { cwd, windowsHide: true });
  let stderr = '';
  t.after(async () => {
    child.kill();
    for (const client of server.clients) client.terminate();
    await new Promise(resolve => server.close(resolve));
  });
  child.stderr.on('data', data => { stderr += data; });
  const failed = new Promise((_, reject) => {
    child.once('exit', code => reject(new Error(`Plugin exited: ${code}\n${stderr}`)));
    child.once('error', reject);
  });
  try {
    const [socket] = await Promise.race([connected, failed]);
    const [raw] = await Promise.race([once(socket, 'message'), failed]);
    assert.equal(JSON.parse(raw).event, 'registerPlugin');
    // An intentionally absent executable exercises dispatch and error reporting
    // without touching the user's DopaPaint settings or artwork.
    for (const kind of ['layout', 'on', 'off']) {
      const action = `local.dopamemo.dopapaint.${kind}`;
      const context = `test-${kind}`;
      const payload = { settings: { exe: 'Z:\\missing-dopamemo-test\\dopapaint.exe', layout: '作画' },
        controller: 'Keypad', coordinates: { column: 0, row: 0 }, state: 0, isInMultiAction: false };
      socket.send(JSON.stringify({ event: 'willAppear', action, context, device: 'test', payload }));
      const message = once(socket, 'message', { signal: AbortSignal.timeout(3000) });
      socket.send(JSON.stringify({ event: 'keyDown', action, context, device: 'test', payload }));
      const [reply] = await Promise.race([message, failed]);
      assert.equal(JSON.parse(reply).event, 'showAlert');
      assert.equal(JSON.parse(reply).context, context);
    }
    assert.equal(child.exitCode, null);
  } finally { child.kill(); }
});
