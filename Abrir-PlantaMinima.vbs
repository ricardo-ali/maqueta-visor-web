Option Explicit

Dim shell, files, folder, reader, powershell, command, result
Set shell = CreateObject("WScript.Shell")
Set files = CreateObject("Scripting.FileSystemObject")
folder = files.GetParentFolderName(WScript.ScriptFullName)
reader = files.BuildPath(folder, "Abrir-PlantaMinima.ps1")
powershell = shell.ExpandEnvironmentStrings("%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe")
command = Quote(powershell) & " -NoLogo -NoProfile -WindowStyle Hidden -File " & Quote(reader) & " -ManagedSession"

On Error Resume Next
result = shell.Run(command, 0, True)
If Err.Number <> 0 Or result <> 0 Then
    MsgBox "No se pudo iniciar el lector local. Para elegir una maqueta desde el navegador, abri PlantaMinima.html. Abrir-PlantaMinima.cmd muestra el detalle del error.", vbExclamation, "Planta Minima"
    WScript.Quit 1
End If

Function Quote(value)
    Quote = Chr(34) & value & Chr(34)
End Function
