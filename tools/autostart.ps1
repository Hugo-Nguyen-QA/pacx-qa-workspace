# Starts all bots when Hugo signs in to Windows (a shortcut in his Startup folder, no admin rights, easy to remove).
#   powershell -ExecutionPolicy Bypass -File tools\autostart.ps1 install   # add the shortcut
#   powershell -ExecutionPolicy Bypass -File tools\autostart.ps1 remove    # remove it
#   powershell -ExecutionPolicy Bypass -File tools\autostart.ps1 status
# No window is shown (hidden, no taskbar entry); start-all restarts a bot that exits. Output goes to logs\start-all.log.
# Stop: powershell -ExecutionPolicy Bypass -File tools\stop-all.ps1
param([ValidateSet('install', 'remove', 'status')][string]$Action = 'status')

$root = Split-Path -Parent $PSScriptRoot
$startup = [Environment]::GetFolderPath('Startup')
$lnk = Join-Path $startup 'PACX bots.lnk'
$vbs = Join-Path $root 'tools\autostart-hidden.vbs'

switch ($Action) {
  'install' {
    $shell = New-Object -ComObject WScript.Shell
    $s = $shell.CreateShortcut($lnk)
    # wscript runs the vbs with window style 0: nothing flashes and nothing shows in the taskbar
    $s.TargetPath = Join-Path $env:WINDIR 'System32\wscript.exe'
    $s.Arguments = "//B //nologo `"$vbs`""
    $s.WorkingDirectory = $root
    $s.WindowStyle = 7
    $s.Description = 'PACX QA bots (pacx-qa-workspace start-all, hidden)'
    $s.Save()
    Write-Output "installed: $lnk"
  }
  'remove' {
    if (Test-Path $lnk) { Remove-Item $lnk; Write-Output "removed: $lnk" } else { Write-Output 'not installed' }
  }
  'status' {
    if (Test-Path $lnk) { Write-Output "installed: $lnk" } else { Write-Output 'not installed' }
  }
}
