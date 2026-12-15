; Installer hooks (tauri.conf.json, bundle.windows.nsis.installerHooks).
; Tauri includes this file near the top of its installer.nsi, before its pages and most of its defines.
; Saved with a byte order mark, because Tauri includes it as it is and it has Finnish text.
;
; "Edit with ScriptNotepad Next" in the right-click menu of files. A checkbox on the finish page turns
; it on or off, and /CONTEXTMENU=0 or /CONTEXTMENU=1 does it on the command line (silent and passive
; installs skip the finish page). The choice is kept in the "ContextMenu" value of the program's own
; key, so that updates and later installations keep it.

!define CONTEXTMENUKEY "Software\Classes\*\shell\ScriptNotepadNext"

; Tells Explorer that the menus of files changed (SHCNE_ASSOCCHANGED, SHCNF_FLUSH).
!define CONTEXTMENUNOTIFY "System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0x1000, p 0, p 0)'"

; "1" or "0".
Var ContextMenu

!macro NSIS_HOOK_POSTINSTALL
  Push $R0
  ClearErrors
  ReadRegStr $ContextMenu SHCTX "${MANUPRODUCTKEY}" "ContextMenu"
  ${If} ${Errors}
    StrCpy $ContextMenu "1"
  ${EndIf}
  ClearErrors
  ${GetOptions} $CMDLINE "/CONTEXTMENU=" $R0
  ${IfNot} ${Errors}
    StrCpy $ContextMenu $R0
  ${EndIf}
  ${If} $ContextMenu != "0"
    StrCpy $ContextMenu "1"
  ${EndIf}
  Pop $R0
  Call ApplyContextMenu
!macroend

; An update runs the old uninstaller with /UPDATE, and then the menu is kept. The choice is always
; kept for the next installation, as Tauri keeps the rest of the key, unless the user chooses to
; delete the application data, which deletes the key.
!macro NSIS_HOOK_PREUNINSTALL
  ${If} $UpdateMode <> 1
    DeleteRegKey SHCTX "${CONTEXTMENUKEY}"
    ${CONTEXTMENUNOTIFY}
  ${EndIf}
!macroend

; Tauri 2.12 has no hook for the finish page, so MUI's MUI_PAGE_FINISH is replaced with the same
; two macros (Contrib\Modern UI 2\Pages\Finish.nsh) plus a show and a leave function. The functions
; are defined here, after the page, because they use its variables and Tauri's later defines.
!macroundef MUI_PAGE_FINISH
!macro MUI_PAGE_FINISH
  !define MUI_PAGE_CUSTOMFUNCTION_SHOW ContextMenuFinishShow
  !define MUI_PAGE_CUSTOMFUNCTION_LEAVE ContextMenuFinishLeave
  !insertmacro MUI_PAGE_INIT
  !insertmacro MUI_PAGEDECLARATION_FINISH

  Var ContextMenuCheckbox

  ; Adds the checkbox below the two of Tauri, at the same distance from each other.
  Function ContextMenuFinishShow
    System::Call "*(i0,i0,i0,i0)p.r1"
    System::Call "user32::GetWindowRect(p$mui.FinishPage.Run, pr1)"
    System::Call "user32::MapWindowPoints(p0, p$mui.FinishPage, pr1, i2)"
    System::Call "*$1(i.r2,i.r3)"
    System::Call "user32::GetWindowRect(p$mui.FinishPage.ShowReadme, pr1)"
    System::Call "user32::MapWindowPoints(p0, p$mui.FinishPage, pr1, i2)"
    System::Call "*$1(i.r4,i.r5,i.r6,i.r7)"
    System::Free $1
    ; Top: the readme box's top plus the distance between the two boxes. Two lines high.
    IntOp $8 $5 - $3
    IntOp $8 $5 + $8
    IntOp $9 $6 - $4
    IntOp $0 $7 - $5
    IntOp $0 $0 * 2

    ${If} $LANGUAGE = 1035
      StrCpy $1 "Lisää tiedostojen pikavalikkoon ”Muokkaa ScriptNotepad Nextillä”"
    ${Else}
      StrCpy $1 "Add $\"Edit with ${PRODUCTNAME}$\" to the right-click menu of files"
    ${EndIf}
    ${NSD_CreateCheckbox} $4 $8 $9 $0 $1
    Pop $ContextMenuCheckbox
    SetCtlColors $ContextMenuCheckbox "${MUI_TEXTCOLOR}" "${MUI_BGCOLOR}"
    ${If} $ContextMenu == "1"
      ${NSD_Check} $ContextMenuCheckbox
    ${EndIf}
    ${If} ${IsHighContrastModeActive}
      System::Call 'UXTHEME::SetWindowTheme(p$ContextMenuCheckbox,w" ",w" ")'
    ${EndIf}
  FunctionEnd

  Function ContextMenuFinishLeave
    ${NSD_GetState} $ContextMenuCheckbox $0
    ${If} $0 == ${BST_CHECKED}
      StrCpy $ContextMenu "1"
    ${Else}
      StrCpy $ContextMenu "0"
    ${EndIf}
    Call ApplyContextMenu
  FunctionEnd

  ; Writes or removes the menu as $ContextMenu says, and remembers the choice.
  Function ApplyContextMenu
    Push $0
    WriteRegStr SHCTX "${MANUPRODUCTKEY}" "ContextMenu" $ContextMenu
    ${If} $ContextMenu == "1"
      ${If} $LANGUAGE = 1035
        StrCpy $0 "Muokkaa ScriptNotepad Nextillä"
      ${Else}
        StrCpy $0 "Edit with ${PRODUCTNAME}"
      ${EndIf}
      WriteRegStr SHCTX "${CONTEXTMENUKEY}" "" $0
      WriteRegStr SHCTX "${CONTEXTMENUKEY}" "Icon" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\",0"
      WriteRegStr SHCTX "${CONTEXTMENUKEY}\command" "" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\" $\"%1$\""
    ${Else}
      DeleteRegKey SHCTX "${CONTEXTMENUKEY}"
    ${EndIf}
    ${CONTEXTMENUNOTIFY}
    Pop $0
  FunctionEnd
!macroend
