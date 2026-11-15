# Starts all bots when Hugo signs in to Windows (a shortcut in his Startup folder, no admin rights, easy to remove).
#   powershell -ExecutionPolicy Bypass -File tools\autostart.ps1 install   # add the shortcut
#   powershell -ExecutionPolicy Bypass -File tools\autostart.ps1 remove    # remove it
#   powershell -ExecutionPolicy Bypass -File tools\autostart.ps1 status
# The window starts minimised; start-all restarts a bot that exits. Output also goes to logs\start-all.log.
param([ValidateSet('install', 'remove', 'status')][string]$Action = 'status')

$root = Split-Path -Parent $PSScriptRoot
$startup = [Environment]::GetFolderPath('Startup')
$lnk = Join-Path $startup 'PACX bots.lnk'
$runner = Join-Path $root 'tools\autostart-run.cmd'

switch ($Action) {
  'install' {
    $shell = New-Object -ComObject WScript.Shell
    $s = $shell.CreateShortcut($lnk)
    $s.TargetPath = $env:ComSpec
    $s.Arguments = "/c `"$runner`""
    $s.WorkingDirectory = $root
    $s.WindowStyle = 7   # minimised
    $s.Description = 'PACX QA bots (pacx-qa-workspace start-all)'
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
