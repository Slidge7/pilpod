# Average GPU % and CPU % of PilPod's WebView2 processes over a few seconds.
# Same GPU counter as plans/GPU_PERF_PLAN.md (read through CIM), plus CPU from process time.
#
# Usage (PowerShell, PilPod running, the app already in the state to measure):
#   powershell -ExecutionPolicy Bypass -File scripts\measure-webview.ps1 -Label "Sky minimised, Space was open"
#
# Prints one Markdown table row to paste into the day's CHANGES_YYYY-MM-DD.md.
# CPU % is of the whole machine (all cores together), like Task Manager's Processes tab.
# Memory is the private memory of the largest WebView2 process (the page's renderer) at
# the start and at the end, in MB.

param(
  [string]$Label = "unnamed",
  [int]$Seconds = 30
)

$ids = @(
  Get-CimInstance Win32_Process -Filter "Name='msedgewebview2.exe'" |
    Where-Object { $_.CommandLine -match 'com\.t14\.pilpod' } |
    ForEach-Object { $_.ProcessId }
)
if ($ids.Count -eq 0) {
  Write-Error "No PilPod WebView2 processes found. Is PilPod running?"
  exit 1
}

function Get-CpuSeconds {
  ($ids | ForEach-Object { (Get-Process -Id $_ -ErrorAction SilentlyContinue).CPU } |
    Measure-Object -Sum).Sum
}

Write-Host "Measuring '$Label' for $Seconds s across $($ids.Count) WebView2 processes. Leave the app as it is..."

$procs = @(
  Get-CimInstance Win32_Process -Filter "Name='msedgewebview2.exe'" |
    Where-Object { $_.CommandLine -match 'com\.t14\.pilpod' }
)
function Get-MemByType {
  # Private MB of the largest renderer and of the GPU process, e.g. "r 812 / gpu 640".
  $r = 0; $g = 0
  foreach ($p in $procs) {
    $mb = [math]::Round(((Get-Process -Id $p.ProcessId -ErrorAction SilentlyContinue).PrivateMemorySize64) / 1MB)
    if ($p.CommandLine -match '--type=renderer') { if ($mb -gt $r) { $r = $mb } }
    elseif ($p.CommandLine -match '--type=gpu-process') { $g = $mb }
  }
  "r $r / gpu $g"
}
function Get-LargestMb { Get-MemByType }

$memStart = Get-LargestMb
$cpuStart = Get-CpuSeconds
$clock = [Diagnostics.Stopwatch]::StartNew()
# The CIM class name is the same on every Windows language; Get-Counter paths are translated.
$gpu = 1..$Seconds | ForEach-Object {
  $samples = Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUEngine -ErrorAction SilentlyContinue |
    Where-Object { $name = $_.Name; $ids | Where-Object { $name -like "pid_$($_)_*" } }
  $sum = ($samples | Measure-Object UtilizationPercentage -Sum).Sum
  Start-Sleep -Milliseconds 1000
  if ($null -eq $sum) { 0 } else { $sum }
}
$elapsed = $clock.Elapsed.TotalSeconds
$cpu = ((Get-CpuSeconds) - $cpuStart) / $elapsed / [Environment]::ProcessorCount * 100
$gpuAvg = ($gpu | Measure-Object -Average).Average

$memEnd = Get-LargestMb
"| {0} | {1} | {2:N1} % | {3:N1} % | {4} → {5} MB |" -f (Get-Date -Format "yyyy-MM-dd"), $Label, $gpuAvg, $cpu, $memStart, $memEnd
