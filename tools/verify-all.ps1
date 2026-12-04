<#
  verify-all.ps1 - one-shot end-to-end verification of the v4 deliverable.
  Must be run with full access: the Chrome crash handler cannot start inside the
  workspace-write sandbox (exit 4294930433, crashpad OpenProcess 0x5), so every
  browser step below fails there for environmental reasons only.
  Usage:  & 'H:/rm_codex/three-body-browser/tools/verify-all.ps1'
#>
$ErrorActionPreference = 'Continue'
$nl   = [char]10
$node = 'C:/Users/Huawei/.dsh/dsh-runtimes/dsh-primary-runtime/dependencies/node/bin/node.exe'
$root = 'H:/rm_codex'
$src  = "$root/three-body-browser"
$log  = "$src/test-results/v4-final-log.txt"
New-Item -ItemType Directory -Force -Path "$src/test-results" | Out-Null
"=== v4 verification run $(Get-Date -Format o) ===" | Set-Content -Encoding UTF8 $log

$steps = @(
  @{ name = 'unit: physics';        args = @("$src/tests/physics.test.cjs") },
  @{ name = 'unit: dynamics';       args = @("$src/tests/dynamics.test.cjs") },
  @{ name = 'unit: epochs';         args = @("$src/tests/epochs.test.cjs") },
  @{ name = 'unit: initial-state';  args = @("$src/tests/initial-state.test.cjs") },
  @{ name = 'unit: nbody';          args = @("$src/tests/nbody.test.cjs") },
  @{ name = 'unit: relativity';     args = @("$src/tests/relativity.test.cjs") },
  @{ name = 'analysis: precession'; args = @("$src/tests/verify-relativity.cjs") },
  @{ name = 'contract: ui probe';   args = @("$src/tests/ui-contract-probe.cjs") },
  @{ name = 'path: pointer wiring'; args = @("$src/tests/pointer-path.test.cjs") },
  @{ name = 'build: single file';   args = @("$src/tools/build.mjs") },
  @{ name = 'audit: bundle';        args = @("$src/tools/check-bundle.mjs") },
  @{ name = 'browser: suite';       args = @("$src/tests/browser.test.mjs") },
  @{ name = 'browser: v4 ui';       args = @("$src/tests/verify-v4-ui.mjs") },
  @{ name = 'browser: god hand';    args = @("$src/tests/verify-god-hand.mjs") },
  @{ name = 'browser: previews';    args = @("$src/tests/make-previews-v4.mjs") },
  @{ name = 'package: zip';         args = @("$src/tools/package.mjs") }
)

$rows = @()
foreach ($s in $steps) {
  "$nl########## $($s.name) ##########" | Add-Content -Encoding UTF8 $log
  $sw = [System.Diagnostics.Stopwatch]::StartNew()
  $out = & $node @($s.args) 2>&1
  $code = $LASTEXITCODE
  $sw.Stop()
  $out | Add-Content -Encoding UTF8 $log
  $tail = ($out | Where-Object { "$_" -match 'passed|PASS|FAIL|checks|wrote|bytes|rror' } | Select-Object -Last 6) -join ' || '
  $rows += [pscustomobject]@{ step = $s.name; exit = $code; seconds = [math]::Round($sw.Elapsed.TotalSeconds, 1); summary = $tail }
  Write-Host ("[{0}] {1} ({2}s) {3}" -f $(if ($code -eq 0) { 'ok  ' } else { 'FAIL' }), $s.name, [math]::Round($sw.Elapsed.TotalSeconds, 1), $tail)
}

"$nl=== summary ===" | Add-Content -Encoding UTF8 $log
$rows | Format-Table -AutoSize | Out-String -Width 400 | Add-Content -Encoding UTF8 $log
$failed = @($rows | Where-Object { $_.exit -ne 0 })
Write-Host ("$nl=== {0}/{1} steps ok; log: {2}" -f ($rows.Count - $failed.Count), $rows.Count, $log)
if ($failed.Count) { Write-Host ('failed: ' + (($failed | ForEach-Object { $_.step }) -join ', ')) }
exit $failed.Count
