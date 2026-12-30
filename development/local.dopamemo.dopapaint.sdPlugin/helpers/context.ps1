param(
  [ValidateSet('capture','copy','watch')][string]$Mode,
  [int]$TargetProcessId
)
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
if ($Mode -eq 'copy') {
  $copyText = [Console]::In.ReadToEnd()
  if ([string]::IsNullOrWhiteSpace($copyText)) { throw 'Nothing to copy.' }
  Set-Clipboard -Value $copyText
  if ((Get-Clipboard -Raw) -ne $copyText) { throw 'Clipboard verification failed.' }
  Write-Output '{"ok":true}'
  exit 0
}
Add-Type -TypeDefinition @'
using System;
using System.Collections.Concurrent;
using System.Runtime.InteropServices;
using System.Threading;
public static class DopaContextNative {
  private static readonly BlockingCollection<string> Commands = new BlockingCollection<string>();
  public static bool Finished { get { return Commands.IsCompleted; } }
  public static void ReadCommands() {
    var reader = new Thread(() => {
      try {
        string line;
        while ((line = Console.ReadLine()) != null) Commands.Add(line);
      } catch (System.IO.IOException) {
        // The plugin closed the pipe.
      } finally {
        Commands.CompleteAdding();
      }
    });
    reader.IsBackground = true;
    reader.Start();
  }
  public static string NextCommand(int timeout) {
    string command;
    return Commands.TryTake(out command, timeout) ? command : null;
  }
  [StructLayout(LayoutKind.Sequential)] public struct Point { public int X; public int Y; }
  [StructLayout(LayoutKind.Sequential)] public struct Rect { public int Left; public int Top; public int Right; public int Bottom; }
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out Point point);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(Point point);
  [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr window, uint flags);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr window, out uint processId);
  [DllImport("user32.dll")] public static extern bool ScreenToClient(IntPtr window, ref Point point);
  [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr window, out Rect rect);
  [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
  [DllImport("user32.dll")] private static extern short GetAsyncKeyState(int key);
  [DllImport("user32.dll")] private static extern uint SendInput(uint count, Input[] inputs, int size);
  [StructLayout(LayoutKind.Sequential)] private struct Input { public uint Type; public InputData Data; }
  [StructLayout(LayoutKind.Explicit)] private struct InputData {
    [FieldOffset(0)] public KeyInput Key;
    [FieldOffset(0)] public MouseInput Mouse;
  }
  [StructLayout(LayoutKind.Sequential)] private struct KeyInput {
    public ushort Key, Scan;
    public uint Flags, Time;
    public UIntPtr Extra;
  }
  [StructLayout(LayoutKind.Sequential)] private struct MouseInput {
    public int X,Y;
    public uint Data,Flags,Time;
    public UIntPtr Extra;
  }
  private static Input KeyEvent(int key, bool up) {
    uint extended = (key >= 0x21 && key <= 0x28) || key == 0x2D || key == 0x2E ? 1u : 0u;
    return new Input { Type = 1, Data = new InputData { Key = new KeyInput {
      Key = (ushort)key, Flags = extended | (up ? 2u : 0u)
    } } };
  }
  public static bool Tap(IntPtr window, int[] keys) {
    if (keys.Length < 1 || keys.Length > 4 || GetForegroundWindow() != window) return false;
    foreach (int modifier in new int[] { 0x10, 0x11, 0x12, 0x5B, 0x5C }) {
      if (GetAsyncKeyState(modifier) < 0) return false;
    }
    var inputs = new Input[keys.Length * 2];
    for (int i = 0; i < keys.Length; i++) {
      if (keys[i] <= 0 || keys[i] > 0xFE || GetAsyncKeyState(keys[i]) < 0) return false;
      inputs[i] = KeyEvent(keys[i], false);
      inputs[inputs.Length - 1 - i] = KeyEvent(keys[i], true);
    }
    if (GetForegroundWindow() != window) return false;
    int size = Marshal.SizeOf(typeof(Input));
    int sent = (int)SendInput((uint)inputs.Length, inputs, size);
    if (sent == inputs.Length) return true;
    int held = Math.Min(sent, inputs.Length - sent);
    if (held > 0) {
      var releases = new Input[held];
      Array.Copy(inputs, inputs.Length - held, releases, 0, held);
      SendInput((uint)held, releases, size);
    }
    return false;
  }
}
'@
# Match the physical client pixels used by the cursor query, including high-DPI displays.
[void][DopaContextNative]::SetThreadDpiAwarenessContext([IntPtr]::new(-4))
if ($Mode -eq 'watch') {
  [DopaContextNative]::ReadCommands()
  Write-Output '{"ready":true}'
  $watchId = $null
  while (-not [DopaContextNative]::Finished) {
    $command = [DopaContextNative]::NextCommand($(if ($watchId) { 16 } else { -1 }))
    if ($command -match '^start ([1-9]\d*) ([1-9]\d*)$') {
      $watchId = $Matches[1]
      $process = Get-Process -Id ([int]$Matches[2]) -ErrorAction SilentlyContinue
      $mainWindow = $process.MainWindowHandle
      $last = ''
      $watchTime = [Diagnostics.Stopwatch]::StartNew()
    } elseif ($command -eq "stop $watchId") {
      $watchId = $null
    }
    if (-not $watchId) { continue }
    $point = [DopaContextNative+Point]::new()
    $bounds = [DopaContextNative+Rect]::new()
    if ($watchTime.Elapsed.TotalSeconds -ge 35 -or -not $mainWindow -or
        [DopaContextNative]::GetForegroundWindow() -ne $mainWindow -or
        -not [DopaContextNative]::GetCursorPos([ref]$point) -or
        [DopaContextNative]::GetAncestor([DopaContextNative]::WindowFromPoint($point), 2) -ne $mainWindow -or
        -not [DopaContextNative]::ScreenToClient($mainWindow, [ref]$point) -or
        -not [DopaContextNative]::GetClientRect($mainWindow, [ref]$bounds)) {
      Write-Output ('{"id":' + $watchId + ',"valid":false,"reason":"DopaPaintのメインウィンドウに戻ってください。"}')
      $watchId = $null
      continue
    }
    $line = '{"id":' + $watchId + ',"valid":true,"point":[' + $point.X + ',' + $point.Y + '],"client":[' +
      $bounds.Right + ',' + $bounds.Bottom + ']}'
    if ($line -ne $last) { Write-Output $line; $last = $line }
    if ($command -match '^tap ([1-9]\d*) (\d+) (-?\d+) (-?\d+) (-?\d+) (-?\d+) ([0-9,]+)$' -and $Matches[1] -eq $watchId) {
      $inside = $point.X -ge [int]$Matches[3] -and $point.Y -ge [int]$Matches[4] -and
        $point.X -lt [int]$Matches[5] -and $point.Y -lt [int]$Matches[6]
      $sent = $inside -and [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() -lt [long]$Matches[2] -and
        [DopaContextNative]::Tap($mainWindow, [int[]]($Matches[7] -split ','))
      Write-Output ('{"id":' + $watchId + ',"tapped":' + $sent.ToString().ToLowerInvariant() + '}')
    }
  }
  exit 0
}
$cursorPoint = [DopaContextNative+Point]::new()
if (-not [DopaContextNative]::GetCursorPos([ref]$cursorPoint)) { throw 'Cannot read cursor.' }
$rootWindow = [DopaContextNative]::GetAncestor([DopaContextNative]::WindowFromPoint($cursorPoint), 2)
[uint32]$ownerProcessId = 0
[void][DopaContextNative]::GetWindowThreadProcessId($rootWindow, [ref]$ownerProcessId)
if ($ownerProcessId -ne $TargetProcessId) {
  Write-Output '{"valid":false,"reason":"カーソルが接続先のDopaPaint上にありません。"}'
  exit 0
}
$mainWindow = [System.Diagnostics.Process]::GetProcessById($TargetProcessId).MainWindowHandle
if ($rootWindow -ne $mainWindow) {
  Write-Output '{"valid":false,"reason":"この試作はメインウィンドウが対象です。別ウィンドウ上の対象は未対応です。"}'
  exit 0
}
$clientRect = [DopaContextNative+Rect]::new()
if (-not [DopaContextNative]::GetClientRect($rootWindow,[ref]$clientRect)) { throw 'Cannot read client size.' }
if (-not [DopaContextNative]::ScreenToClient($rootWindow,[ref]$cursorPoint)) { throw 'Cannot map cursor.' }
@{valid=$true;point=@($cursorPoint.X,$cursorPoint.Y);client=@($clientRect.Right,$clientRect.Bottom);source='Windows cursor / main client'} | ConvertTo-Json -Compress

