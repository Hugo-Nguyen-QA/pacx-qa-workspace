' Starts tools\autostart-run.cmd with no window at all (window style 0): no console flash, no taskbar entry.
' Used by the "PACX bots" Startup shortcut (tools\autostart.ps1). Stop everything with tools\stop-all.ps1.
Set fso = CreateObject("Scripting.FileSystemObject")
here = fso.GetParentFolderName(WScript.ScriptFullName)
Set sh = CreateObject("WScript.Shell")
sh.Run "cmd /c """ & here & "\autostart-run.cmd""", 0, False
