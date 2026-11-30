!include "MUI2.nsh"
!include "LogicLib.nsh"
!include "x64.nsh"

!define MR99_UNINSTALL_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\com.mr99.stallmanagement"
!define MR99_EXE "${PRODUCT_FILENAME}.exe"
!define MR99_PAYLOAD "$INSTDIR\MR99-runtime"
!define MUI_FINISHPAGE_RUN "${MR99_PAYLOAD}\${MR99_EXE}"

Name "${PRODUCT_NAME}"
BrandingText "MR99 ${VERSION}"
InstallDir "$LOCALAPPDATA\Programs\${PRODUCT_FILENAME}"
InstallDirRegKey HKCU "${MR99_UNINSTALL_KEY}" "InstallLocation"
RequestExecutionLevel user

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

Function .onInit
    ${IfNot} ${RunningX64}
        MessageBox MB_OK|MB_ICONSTOP "MR99 requires 64-bit Windows."
        Abort
    ${EndIf}
FunctionEnd

Section "MR99"
    SetShellVarContext current
    InitPluginsDir
    SetOutPath "${MR99_PAYLOAD}"
    SetCompress off
    File /oname=$PLUGINSDIR\mr99.zip "${APP_64}"
    SetCompress auto
    nsisunz::Unzip "$PLUGINSDIR\mr99.zip" "${MR99_PAYLOAD}"
    Pop $0
    ${If} $0 != "success"
        MessageBox MB_OK|MB_ICONSTOP "Could not extract MR99. Close any running MR99 window and retry."
        SetErrorLevel 1
        Abort
    ${EndIf}
    WriteUninstaller "$INSTDIR\Uninstall MR99.exe"
    CreateShortcut "$DESKTOP\${SHORTCUT_NAME}.lnk" "${MR99_PAYLOAD}\${MR99_EXE}"
    CreateShortcut "$SMPROGRAMS\${SHORTCUT_NAME}.lnk" "${MR99_PAYLOAD}\${MR99_EXE}"
    WriteRegStr HKCU "${MR99_UNINSTALL_KEY}" "DisplayName" "${PRODUCT_NAME}"
    WriteRegStr HKCU "${MR99_UNINSTALL_KEY}" "DisplayVersion" "${VERSION}"
    WriteRegStr HKCU "${MR99_UNINSTALL_KEY}" "DisplayIcon" "${MR99_PAYLOAD}\${MR99_EXE}"
    WriteRegStr HKCU "${MR99_UNINSTALL_KEY}" "InstallLocation" "$INSTDIR"
    WriteRegStr HKCU "${MR99_UNINSTALL_KEY}" "UninstallString" '$\"$INSTDIR\Uninstall MR99.exe$\"'
    WriteRegDWORD HKCU "${MR99_UNINSTALL_KEY}" "NoModify" 1
    WriteRegDWORD HKCU "${MR99_UNINSTALL_KEY}" "NoRepair" 1
SectionEnd

Section "Uninstall"
    SetShellVarContext current
    ${If} ${FileExists} "${MR99_PAYLOAD}\${MR99_EXE}"
        ClearErrors
        RMDir /r "${MR99_PAYLOAD}"
        ${If} ${Errors}
            MessageBox MB_OK|MB_ICONSTOP "Close MR99 and run the uninstaller again."
            SetErrorLevel 1
            Abort
        ${EndIf}
    ${EndIf}
    Delete "$DESKTOP\${SHORTCUT_NAME}.lnk"
    Delete "$SMPROGRAMS\${SHORTCUT_NAME}.lnk"
    Delete "$INSTDIR\Uninstall MR99.exe"
    RMDir "$INSTDIR"
    DeleteRegKey HKCU "${MR99_UNINSTALL_KEY}"
SectionEnd
