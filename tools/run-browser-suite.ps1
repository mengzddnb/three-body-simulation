# One-shot real-browser verification for the v4 deliverable.
# Chrome cannot start under the restricted token (crashpad OpenProcess 0x5 -> exit 4294930433),
# so this script must run with an unrestricted token.
$ErrorActionPreference = 'Continue'
$node = 'C:/Users/Huawei/.dsh/dsh-runtimes/dsh-primary-runtime/dependencies/node/bin/node.exe'
$log  = 'three-body-browser/test-results/v4-browser-log.txt'
Set-Content -Path $log -Value ('browser verification ' + (Get-Date -Format o))
$steps = @(
  @{ n = 'build: single file';   f = 'three-body-browser/tools/build.mjs' },
  @{ n = 'browser: suite';       f = 'three-body-browser/tests/browser.test.mjs' },
  @{ n = 'browser: v4 ui';       f = 'three-body-browser/tests/verify-v4-ui.mjs' },
  @{ n = 'browser: god hand';    f = 'three-body-browser/tests/verify-god-hand.mjs' },
  @{ n = 'browser: previews';    f = 'three-body-browser/tests/make-previews-v4.mjs' }
)
$failed = 0
foreach ($s in $steps) {
  $started = Get-Date
  $out = (& $node $s.f 2>&1 | Out-String)
  $code = $LASTEXITCODE
  $seconds = [math]::Round(((Get-Date) - $started).TotalSeconds, 1)
  if ($code -ne 0) { $failed = $failed + 1 }
  Add-Content -Path $log -Value ('===== ' + $s.n + ' exit=' + $code + ' in ' + $seconds + 's')
  Add-Content -Path $log -Value $out
  Write-Output ('[' + $(if ($code -eq 0) { 'OK  ' } else { 'FAIL' }) + '] ' + $s.n + ' exit=' + $code + ' (' + $seconds + 's)')
  $tail = (($out -split "\r?\n") | Where-Object { $_ -match 'PASS|FAIL|passed|checks|verification|Built' } | Select-Object -Last 3) -join ' | '
  if ($tail) { Write-Output ('        ' + $tail) }
}
Write-Output ('browser verification: ' + ($steps.Count - $failed) + '/' + $steps.Count + ' steps ok; log: ' + $log)
exit $failed
