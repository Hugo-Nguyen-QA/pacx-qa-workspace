# Stops the bots started hidden (autostart or tools\start-hidden.cmd): first the start-all supervisor (it would restart
# a bot that exits), then whatever still listens on the bot ports.
#   powershell -ExecutionPolicy Bypass -File tools\stop-all.ps1
$stopped = @()
Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" | Where-Object { $_.CommandLine -match 'start-all\.(?:js|ts|mjs)' } | ForEach-Object {
  Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue; $stopped += "start-all ($($_.ProcessId))"
}
Start-Sleep -Milliseconds 500
foreach ($port in 3900, 3888, 3000) {
  Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue | ForEach-Object {
    & taskkill /PID $_.OwningProcess /T /F | Out-Null; $stopped += "port $port ($($_.OwningProcess))"
  }
}
if ($stopped.Count) { Write-Output ("stopped: " + ($stopped -join ', ')) } else { Write-Output 'nothing was running' }
