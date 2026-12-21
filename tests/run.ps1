$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Push-Location $root
try {
  Write-Host '=== [1/4] Running static checks (ESM syntax, DOM IDs, decoupling, style) ===' -ForegroundColor Cyan
  node --experimental-vm-modules --no-warnings tests/check.mjs
  if ($LASTEXITCODE -ne 0) {
    exit $LASTEXITCODE
  }

  Write-Host ''
  Write-Host '=== [2/4] Running offline sync and keyword tests ===' -ForegroundColor Cyan
  node --experimental-default-type=module tests/local.mjs
  if ($LASTEXITCODE -ne 0) {
    exit $LASTEXITCODE
  }

  Write-Host ''
  Write-Host '=== [3/4] Running Playwright E2E regression tests ===' -ForegroundColor Cyan
  python -X utf8 tests/e2e.py
  if ($LASTEXITCODE -ne 0) {
    exit $LASTEXITCODE
  }

  Write-Host ''
  Write-Host '=== [4/4] Running offline MV3 recording tests ===' -ForegroundColor Cyan
  python -X utf8 tests/recorder.py
  if ($LASTEXITCODE -ne 0) {
    exit $LASTEXITCODE
  }
  Write-Host 'PageWeave regression suite passed.' -ForegroundColor Green
} finally {
  Pop-Location
}
