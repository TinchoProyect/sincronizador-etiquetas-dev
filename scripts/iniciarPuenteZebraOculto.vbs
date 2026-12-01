Option Explicit
' Wrapper liviano oculto (sin ventana negra) para el Puente Zebra :3099
' Resuelve dinámicamente la carpeta raíz del repositorio a partir de su ubicación.

Dim WshShell, fso, scriptDir, repoDir, agentScript, nodeExe, candidates, i, cmd, exitCode

Set WshShell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")

scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
repoDir = fso.GetParentFolderName(scriptDir)
agentScript = fso.BuildPath(repoDir, "scripts\lamdaPrintBridgeAgent.js")

If Not fso.FileExists(agentScript) Then
    WScript.Quit 2
End If

nodeExe = ""
candidates = Array( _
    "C:\Program Files\nodejs\node.exe", _
    "C:\Program Files (x86)\nodejs\node.exe" _
)
For i = 0 To UBound(candidates)
    If fso.FileExists(candidates(i)) Then
        nodeExe = candidates(i)
        Exit For
    End If
Next
If nodeExe = "" Then
    nodeExe = "node.exe"
End If

WshShell.CurrentDirectory = repoDir
cmd = """" & nodeExe & """ """ & agentScript & """"

' 0 = Ventana oculta; True = Espera sincrónica para que el Programador de Tareas reinicie ante caída y respete MultipleInstances=IgnoreNew
exitCode = WshShell.Run(cmd, 0, True)
WScript.Quit exitCode
