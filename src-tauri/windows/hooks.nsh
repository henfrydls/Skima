; NSIS installer hooks (bundle > windows > nsis > installerHooks in tauri.conf.json).
!include LogicLib.nsh

; Wait up to 10 seconds until FILE can be opened for writing: a running executable cannot.
; $0 = 1 when it can (or it does not exist), 0 when it is still locked.
!macro SKIMA_WAIT_RELEASED FILE
  Push $1
  Push $2
  StrCpy $0 1
  ${If} ${FileExists} "${FILE}"
    StrCpy $2 0
    ${Do}
      ClearErrors
      FileOpen $1 "${FILE}" a
      ${IfNot} ${Errors}
        FileClose $1
        StrCpy $0 1
        ${Break}
      ${EndIf}
      StrCpy $0 0
      IntOp $2 $2 + 1
      ${If} $2 >= 20
        ${Break}
      ${EndIf}
      Sleep 500
    ${Loop}
  ${EndIf}
  Pop $2
  Pop $1
!macroend

; Stop the copy of an executable that runs from $INSTDIR (and no other), then wait until
; Windows releases its file. Leaves $0 = 1 if the file is writable afterwards (or absent),
; 0 if it is still locked after 10 seconds.
; Win32_Process gives the path of a 64-bit process to this 32-bit installer; Get-Process
; does not. The path goes through the environment so no quote in it can break the command.
!macro SKIMA_STOP_EXE NAME
  Push $1
  System::Call 'Kernel32::SetEnvironmentVariable(t "SKIMA_EXE", t "$INSTDIR\${NAME}")'
  nsExec::ExecToLog 'powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "Get-CimInstance Win32_Process | Where-Object { $$_.ExecutablePath -eq $$env:SKIMA_EXE } | ForEach-Object { Stop-Process -Id $$_.ProcessId -Force -ErrorAction SilentlyContinue; Wait-Process -Id $$_.ProcessId -Timeout 10 -ErrorAction SilentlyContinue }"'
  Pop $0
  !insertmacro SKIMA_WAIT_RELEASED "$INSTDIR\${NAME}"
  Pop $1
!macroend

; skima-server.exe is the API sidecar that Skima.exe starts. When Skima.exe is killed
; (the installer's "Skima is running" prompt, Task Manager, a crash), the sidecar keeps
; running and keeps its file locked, so installing over it fails with "Error opening file
; for writing".
!macro SKIMA_STOP_SIDECAR
  Push $0
  !insertmacro SKIMA_STOP_EXE "skima-server.exe"
  Pop $0
!macroend

; $0 = 1 if FILE is writable right now (or absent), 0 if it is locked. No waiting.
!macro SKIMA_IS_RELEASED FILE
  Push $1
  StrCpy $0 1
  ${If} ${FileExists} "${FILE}"
    ClearErrors
    FileOpen $1 "${FILE}" a
    ${If} ${Errors}
      StrCpy $0 0
    ${Else}
      FileClose $1
    ${EndIf}
  ${EndIf}
  Pop $1
!macroend

; If Skima runs from $INSTDIR, ask, close it and its sidecar, and wait until skima.exe is
; released. Aborts (stays on the page) if the user cancels or Skima does not close.
; With the wizard shown, a leave callback that finishes after the prompt and the wait has
; been seen to leave the wizard on its page, so that Next had to be clicked again. Once
; Skima is closed it therefore stays on the page and clicks Next itself: the click is
; posted, so it runs after this callback returns, and the callback then runs again and
; finds skima.exe released. Silent installs (CI) have no page to leave.
; Uses $0.
!macro SKIMA_CLOSE_RUNNING_APP
  !insertmacro SKIMA_IS_RELEASED "$INSTDIR\skima.exe"
  ${If} $0 = 0
    ${IfCmd} MessageBox MB_OKCANCEL|MB_ICONINFORMATION "Skima is running. Click OK to close it and continue." /SD IDOK IDCANCEL ${||} Abort ${|}
    !insertmacro SKIMA_STOP_EXE "skima.exe"
    ${If} $0 = 0
      MessageBox MB_ICONEXCLAMATION "Skima could not be closed. Close it, then click Next again." /SD IDOK
      Abort
    ${EndIf}
    !insertmacro SKIMA_STOP_EXE "skima-server.exe"
    ${IfNot} ${Silent}
      ; 0x408 is WM_NOTIFY_OUTER_NEXT; wParam 1 moves one page forward, like Next.
      System::Call 'user32::PostMessage(p $HWNDPARENT, i 0x408, p 1, p 0)'
      Abort
    ${EndIf}
  ${EndIf}
!macroend

; "Uninstall before installing" runs the uninstaller of the version already installed.
; Tauri's uninstaller (1.6.0's included) kills a running skima.exe, waits 500 ms and
; deletes it; if the process has not exited by then the delete fails without a word,
; skima.exe stays, and this installer stops with "Unable to uninstall!". An uninstaller
; already on the user's disk cannot be changed, so this installer closes Skima itself,
; and waits until skima.exe is released, before that uninstaller runs. The Welcome page
; is the last page before that step that a hook can reach: Tauri's template leaves its
; Leave callback free. Updates (/UPDATE) and silent or passive installs do not run the
; old uninstaller and skip this page.
!define MUI_PAGE_CUSTOMFUNCTION_LEAVE SkimaCloseBeforeReinstall

Function SkimaCloseBeforeReinstall
  !insertmacro SKIMA_CLOSE_RUNNING_APP
FunctionEnd

!macro NSIS_HOOK_PREINSTALL
  !insertmacro SKIMA_STOP_SIDECAR
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  !insertmacro SKIMA_STOP_SIDECAR
!macroend

; The same 500 ms race in this version's own uninstaller (run from Windows Settings, or by
; a later installer) would leave skima.exe behind: once Skima has exited, delete it.
!macro NSIS_HOOK_POSTUNINSTALL
  ${If} ${FileExists} "$INSTDIR\skima.exe"
    Push $0
    !insertmacro SKIMA_WAIT_RELEASED "$INSTDIR\skima.exe"
    Delete "$INSTDIR\skima.exe"
    Pop $0
  ${EndIf}
!macroend
