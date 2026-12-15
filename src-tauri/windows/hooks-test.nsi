; A tiny installer that runs the hooks in hooks.nsh against $INSTDIR, for CI
; (quality.yml, nsis-hooks). Exit code 0: skima-server.exe and skima.exe are writable
; afterwards (3: one is still locked).
; /DUNINSTALL runs the uninstall hook; /DREINSTALL the Welcome-page step that closes a
; running Skima before an older uninstaller runs; /DPOSTUNINSTALL the post-uninstall hook,
; which must leave no skima.exe behind (4: it is still there). /DNOHOOK runs none, to
; prove the test can fail.
Unicode true
RequestExecutionLevel user
SilentInstall silent
Name "Skima installer hooks test"
OutFile "${OUTFILE}"
InstallDir "$TEMP\skima-hooks-test"
; Relative includes resolve against this script's folder.
!include "hooks.nsh"

!macro EXPECT_WRITABLE FILE
  ${If} ${FileExists} "${FILE}"
    ClearErrors
    FileOpen $0 "${FILE}" a
    ${If} ${Errors}
      SetErrorLevel 3
      Return
    ${EndIf}
    FileClose $0
  ${EndIf}
!macroend

Section
  !ifndef NOHOOK
    !ifdef UNINSTALL
      !insertmacro NSIS_HOOK_PREUNINSTALL
    !else ifdef REINSTALL
      Call SkimaCloseBeforeReinstall
    !else ifdef POSTUNINSTALL
      !insertmacro NSIS_HOOK_POSTUNINSTALL
    !else
      !insertmacro NSIS_HOOK_PREINSTALL
    !endif
  !endif
  !ifdef POSTUNINSTALL
    Delete "$INSTDIR\skima.exe"
    ${If} ${FileExists} "$INSTDIR\skima.exe"
      SetErrorLevel 4
      Return
    ${EndIf}
  !endif
  !insertmacro EXPECT_WRITABLE "$INSTDIR\skima-server.exe"
  !insertmacro EXPECT_WRITABLE "$INSTDIR\skima.exe"
  SetErrorLevel 0
SectionEnd
