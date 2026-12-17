$ErrorActionPreference = 'Stop'
$root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
Set-Location -LiteralPath $root
$entry = Join-Path $root 'dist\ccagent.js'
function Get-EnergyListener {
  $listener = Get-NetTCPConnection -State Listen -LocalPort 4173 -ErrorAction SilentlyContinue
  if (!$listener) { return }
  $proc = Get-CimInstance Win32_Process -Filter "ProcessId=$($listener.OwningProcess)"
  $pattern = '(?i)^"?[^"]*node\.exe"?\s+"?' + [regex]::Escape($entry) + '"?\s+web\s+--port 4173\s+--workspace\s+"?' + [regex]::Escape($root) + '"?\s*$'
  if (!$proc -or $proc.CommandLine.Replace('/', '\') -notmatch $pattern) { throw 'Port 4173 belongs to another process or workspace.' }
  return $proc.ProcessId
}
$initial = Get-EnergyListener
npm.cmd run typecheck
if ($LASTEXITCODE -ne 0) { throw 'Typecheck failed' }
npm.cmd run build
if ($LASTEXITCODE -ne 0) { throw 'Build failed' }
node.exe --import tsx --input-type=module -e "await import('./src/energy/office-report-variants.ts')"
if ($LASTEXITCODE -ne 0) { throw 'Building packs failed validation' }
$current = Get-EnergyListener
if ($initial -ne $current) { throw 'Listener changed while building' }
if ($current) {
  Stop-Process -Id $current -ErrorAction Stop
  Wait-Process -Id $current -Timeout 10 -ErrorAction SilentlyContinue
}
$node = (Get-Command node.exe).Source
$p = Start-Process -FilePath $node -ArgumentList @('"'+$entry+'" web --port 4173 --workspace "'+$root+'"') -WorkingDirectory $root -WindowStyle Hidden -PassThru
for ($i = 0; $i -lt 40; $i++) {
  Start-Sleep -Milliseconds 500
  if ($p.HasExited) { throw 'Web server stopped' }
  try { $health = Invoke-RestMethod 'http://127.0.0.1:4173/api/health' -TimeoutSec 2 } catch { continue }
  if ($health.ok -and $health.build.matched -and (Get-EnergyListener) -eq $p.Id) { Write-Output ($health.build | ConvertTo-Json -Compress); exit 0 }
}
throw 'Build and web assets did not match'
