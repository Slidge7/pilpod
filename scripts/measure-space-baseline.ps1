# Runs measure-webview.ps1 on request, so the app can be put in each state without typing
# in a terminal. A request is a file scripts\.measure\request.txt containing "label|seconds".
# Each result row is appended to scripts\.measure\results.md. Create stop.txt to end.
#
# The request "touch" instead bumps the modified time of every file under src\ changed
# in the last 12 hours. Edits made from outside Windows (a mounted folder) do not always
# reach Vite's file watcher; a change made here does, so `tauri dev` reloads them.

$dir = Join-Path $PSScriptRoot ".measure"
New-Item -ItemType Directory -Force $dir | Out-Null
$request = Join-Path $dir "request.txt"
$results = Join-Path $dir "results.md"
$busy = Join-Path $dir "busy.txt"
$stop = Join-Path $dir "stop.txt"
Set-Content (Join-Path $dir "ready.txt") (Get-Date -Format o)

Write-Host "PilPod Space baseline: waiting for measurement requests. Leave this window open."
while (-not (Test-Path $stop)) {
  if (Test-Path $request) {
    $parts = (Get-Content $request -Raw).Trim() -split '\|'
    Remove-Item $request
    $label = $parts[0]
    if ($label -eq "touch") {
      $since = (Get-Date).AddHours(-12)
      $src = Join-Path (Split-Path $PSScriptRoot -Parent) "src"
      $files = @(Get-ChildItem $src -Recurse -File | Where-Object { $_.LastWriteTime -gt $since })
      $files | ForEach-Object { $_.LastWriteTime = Get-Date }
      Add-Content $results "touched $($files.Count) files at $(Get-Date -Format o)"
      Write-Host "Touched $($files.Count) files."
      continue
    }
    $seconds = if ($parts.Count -gt 1) { [int]$parts[1] } else { 30 }
    Set-Content $busy $label
    $row = & (Join-Path $PSScriptRoot "measure-webview.ps1") -Label $label -Seconds $seconds 2>&1 |
      Select-Object -Last 1
    Add-Content $results "$row"
    Remove-Item $busy
    Write-Host $row
  }
  Start-Sleep -Milliseconds 300
}
Remove-Item $stop
Write-Host "Done."
