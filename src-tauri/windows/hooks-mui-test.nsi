; Compile-only check, for CI (quality.yml, nsis-hooks). hooks.nsh gives the Welcome page a
; Leave callback through MUI_PAGE_CUSTOMFUNCTION_LEAVE. This script includes the hooks and
; declares the Welcome page the way Tauri's NSIS template (CLI 2.10.1) does, and is built
; with /WX: if the callback were not attached, makensis would warn that
; SkimaCloseBeforeReinstall is never referenced, and that warning fails the build.
Unicode true
RequestExecutionLevel user
Name "Skima installer hooks MUI check"
OutFile "${OUTFILE}"
InstallDir "$TEMP\skima-hooks-mui"
!include MUI2.nsh
!include "hooks.nsh"

Function SkipIfPassive
FunctionEnd

!define MUI_PAGE_CUSTOMFUNCTION_PRE SkipIfPassive
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

Section
SectionEnd
