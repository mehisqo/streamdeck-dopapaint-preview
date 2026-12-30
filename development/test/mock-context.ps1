param([string]$Mode,[int]$TargetProcessId)
$ErrorActionPreference='Stop'
[Console]::InputEncoding=[System.Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false)
$state=Get-Content -LiteralPath 'mock-state.json' -Raw -Encoding UTF8 | ConvertFrom-Json
if($Mode -eq 'watch') {
  Add-Type -TypeDefinition @'
using System;
using System.Collections.Concurrent;
using System.Threading;
public static class MockCommands {
  static readonly BlockingCollection<string> Queue = new BlockingCollection<string>();
  public static bool Finished { get { return Queue.IsCompleted; } }
  public static void Start() {
    var reader = new Thread(() => {
      try { string line; while ((line = Console.ReadLine()) != null) Queue.Add(line); }
      finally { Queue.CompleteAdding(); }
    });
    reader.IsBackground = true;
    reader.Start();
  }
  public static string Next(int timeout) {
    string value;
    return Queue.TryTake(out value, timeout) ? value : null;
  }
}
'@
  Add-Content -LiteralPath 'mock-watch-starts.txt' -Value $PID
  [MockCommands]::Start()
  $id = $null
  while(-not [MockCommands]::Finished) {
    $command = [MockCommands]::Next($(if ($id) { 20 } else { -1 }))
    if ($command -match '^start ([1-9]\d*) ([1-9]\d*)$') {
      $id = $Matches[1]
      $last = ''
    } elseif ($command -eq "stop $id") { $id = $null }
    if ($id) {
      $line = Get-Content -LiteralPath 'mock-pointer.jsonl' -Tail 1
      if ($line -and $line.EndsWith('}') -and $line -ne $last) {
        Write-Output ('{"id":' + $id + ',' + $line.Substring(1))
        $last = $line
      }
      if ($command -match '^tap ([1-9]\d*) \d+ -?\d+ -?\d+ -?\d+ -?\d+ ([0-9,]+)$' -and $Matches[1] -eq $id) {
        Add-Content -LiteralPath 'mock-key-taps.txt' -Value $Matches[2]
        Set-Content -LiteralPath 'mock-key-adjusting.txt' -Value 'active'
        Write-Output ('{"id":' + $id + ',"tapped":true}')
      }
    }
  }
} elseif($Mode -eq 'capture') {
  if($state.helpPointer){$state.helpPointer|ConvertTo-Json -Compress}
  else{Write-Output '{"valid":true,"point":[40,240],"client":[2000,1600]}'}
} else {
  if($state.copyError){throw 'Mock clipboard error'}
  [System.IO.File]::WriteAllText((Join-Path (Get-Location) 'copied-help.txt'),[Console]::In.ReadToEnd(),[System.Text.UTF8Encoding]::new($false))
  Write-Output '{"ok":true}'
}
