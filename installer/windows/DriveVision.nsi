Unicode true
ManifestSupportedOS all
RequestExecutionLevel user
SetCompressor lzma

!include "MUI2.nsh"
!include "LogicLib.nsh"
!include "nsDialogs.nsh"
!include "FileFunc.nsh"

!ifndef APP_VERSION
  !error "APP_VERSION is required"
!endif
!ifndef CHANNEL
  !define CHANNEL ""
!endif
!ifndef SOURCE_DIR
  !error "SOURCE_DIR is required"
!endif
!ifndef OUT_FILE
  !error "OUT_FILE is required"
!endif

!if "${CHANNEL}" == "internal-preview"
  !define CHANNEL_LABEL "内部预览（未签名）"
  !define PRODUCT_NAME "盘影 ${APP_VERSION} 内部预览（未签名）"
!else
  !define CHANNEL_LABEL ""
  !define PRODUCT_NAME "盘影 ${APP_VERSION}"
!endif

!define APP_EXE "DriveVision.exe"
!define CLI_EXE "drivevision-cli.exe"
!define UNINSTALL_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\DriveVision"
!define WEBVIEW2_CLIENT "{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"
!define WEBVIEW2_URL "https://go.microsoft.com/fwlink/p/?LinkId=2124703"
!define WEBVIEW2_PAGE "https://developer.microsoft.com/microsoft-edge/webview2/"

Name "${PRODUCT_NAME}"
OutFile "${OUT_FILE}"
ShowInstDetails show
ShowUninstDetails show

VIProductVersion "${APP_VERSION}.0"
VIAddVersionKey "ProductName" "盘影 DriveVision"
VIAddVersionKey "FileDescription" "盘影桌面端安装程序"
VIAddVersionKey "FileVersion" "${APP_VERSION}"
VIAddVersionKey "ProductVersion" "${APP_VERSION}"
VIAddVersionKey "CompanyName" "DriveVision"
VIAddVersionKey "LegalCopyright" "DriveVision"

!define MUI_ABORTWARNING
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_CONFIRM
UninstPage custom un.DataPage un.DataPageLeave
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_UNPAGE_FINISH

!insertmacro MUI_LANGUAGE "SimpChinese"

Var DataCheckbox
Var DeleteData
Var DataRoot
Var WebView2Path
Var WebView2Result
Var WebView2Exit

Function .onInit
  StrCpy $DeleteData "0"
  ReadEnvStr $R0 "LOCALAPPDATA"
  ${If} $R0 == ""
    StrCpy $R0 "$LOCALAPPDATA"
  ${EndIf}
  StrCpy $DataRoot "$R0\DriveVision"
  ${If} $InstDir == ""
    ReadRegStr $R1 HKCU "${UNINSTALL_KEY}" "InstallLocation"
    ${If} $R1 != ""
      StrCpy $InstDir $R1
    ${Else}
      StrCpy $InstDir "$R0\Programs\DriveVision"
    ${EndIf}
  ${EndIf}
FunctionEnd

Function un.onInit
  StrCpy $DeleteData "0"
  ReadEnvStr $R0 "LOCALAPPDATA"
  ${If} $R0 == ""
    StrCpy $R0 "$LOCALAPPDATA"
  ${EndIf}
  StrCpy $DataRoot "$R0\DriveVision"
  ${GetParameters} $R0
  ${GetOptions} $R0 "/DELETEAPPDATA" $R1
  ${IfNot} ${Errors}
    StrCpy $DeleteData "1"
  ${EndIf}
FunctionEnd

Function IsWebView2Installed
  StrCpy $R0 "0"
  ReadRegStr $R1 HKLM "SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\${WEBVIEW2_CLIENT}" "pv"
  ${If} $R1 != ""
  ${AndIf} $R1 != "0.0.0.0"
    StrCpy $R0 "1"
    Return
  ${EndIf}
  ReadRegStr $R1 HKLM "SOFTWARE\Microsoft\EdgeUpdate\Clients\${WEBVIEW2_CLIENT}" "pv"
  ${If} $R1 != ""
  ${AndIf} $R1 != "0.0.0.0"
    StrCpy $R0 "1"
    Return
  ${EndIf}
  ReadRegStr $R1 HKCU "Software\Microsoft\EdgeUpdate\Clients\${WEBVIEW2_CLIENT}" "pv"
  ${If} $R1 != ""
  ${AndIf} $R1 != "0.0.0.0"
    StrCpy $R0 "1"
  ${EndIf}
FunctionEnd

Function EnsureWebView2
  Call IsWebView2Installed
  ${If} $R0 == "1"
    DetailPrint "WebView2 Runtime 已安装"
    Return
  ${EndIf}
  DetailPrint "未检测到 WebView2 Runtime，正在下载微软 Evergreen Bootstrapper…"
  InitPluginsDir
  StrCpy $WebView2Path "$PLUGINSDIR\MicrosoftEdgeWebview2Setup.exe"
  NSISdl::download "${WEBVIEW2_URL}" "$WebView2Path"
  Pop $WebView2Result
  ${If} $WebView2Result != "success"
    DetailPrint "WebView2 Bootstrapper 下载失败: $WebView2Result"
    Goto webview2_failed
  ${EndIf}
  DetailPrint "正在静默安装 WebView2 Runtime…"
  ExecWait '"$WebView2Path" /silent /install' $WebView2Exit
  Call IsWebView2Installed
  ${If} $R0 == "1"
    DetailPrint "WebView2 Runtime 安装完成"
    Return
  ${EndIf}
  DetailPrint "WebView2 Runtime 安装失败，退出码 $WebView2Exit"

  webview2_failed:
  ${If} ${Silent}
    DetailPrint "WebView2 Runtime 未就绪，继续安装；首次启动时应用会提示修复方式"
    Return
  ${EndIf}
  MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION "未能自动安装 WebView2 Runtime。$\n$\n请手动下载并安装后重新启动盘影：$\n${WEBVIEW2_PAGE}$\n$\n点击“确定”继续安装（首次启动会提示修复方式），点击“取消”中止安装。" IDOK webview2_continue
  Abort
  webview2_continue:
FunctionEnd

Section "Install"
  SetShellVarContext current
  SetOutPath "$INSTDIR"
  File "${SOURCE_DIR}\${APP_EXE}"
  File "${SOURCE_DIR}\${CLI_EXE}"
  WriteUninstaller "$INSTDIR\Uninstall.exe"

  CreateShortcut "$SMPROGRAMS\盘影.lnk" "$INSTDIR\${APP_EXE}"
  CreateShortcut "$DESKTOP\盘影.lnk" "$INSTDIR\${APP_EXE}"

  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayName" "${PRODUCT_NAME}"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayVersion" "${APP_VERSION}"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayIcon" "$INSTDIR\${APP_EXE}"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "Publisher" "DriveVision"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegStr HKCU "${UNINSTALL_KEY}" "QuietUninstallString" '"$INSTDIR\Uninstall.exe" /S'
  WriteRegDWORD HKCU "${UNINSTALL_KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINSTALL_KEY}" "NoRepair" 1
  ${GetSize} "$INSTDIR" "/S=0K" $0 $1 $2
  IntFmt $0 "0x%08X" $0
  WriteRegDWORD HKCU "${UNINSTALL_KEY}" "EstimatedSize" "$0"

  Call EnsureWebView2
SectionEnd

Function un.DataPage
  !insertmacro MUI_HEADER_TEXT "卸载盘影" "确认卸载并选择是否保留应用数据。"
  nsDialogs::Create 1018
  Pop $0
  ${If} $0 == error
    Abort
  ${EndIf}
  ${NSD_CreateLabel} 0 0 100% 30u "卸载将移除程序和快捷方式。默认保留应用数据（$DataRoot）。"
  Pop $0
  ${NSD_CreateCheckbox} 0 40u 100% 24u "同时删除应用数据（$DataRoot），包括数据库、密钥、插件和备份"
  Pop $DataCheckbox
  ${NSD_SetState} $DataCheckbox ${BST_UNCHECKED}
  nsDialogs::Show
FunctionEnd

Function un.DataPageLeave
  ${NSD_GetState} $DataCheckbox $0
  ${If} $0 == ${BST_CHECKED}
    StrCpy $DeleteData "1"
  ${Else}
    StrCpy $DeleteData "0"
  ${EndIf}
FunctionEnd

Section "Uninstall"
  SetShellVarContext current
  Delete "$SMPROGRAMS\盘影.lnk"
  Delete "$DESKTOP\盘影.lnk"
  Delete "$INSTDIR\${APP_EXE}"
  Delete "$INSTDIR\${CLI_EXE}"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  DeleteRegKey HKCU "${UNINSTALL_KEY}"
  ${If} $DeleteData == "1"
    RMDir /r "$DataRoot"
    DetailPrint "已删除应用数据：$DataRoot"
  ${Else}
    DetailPrint "已保留应用数据：$DataRoot"
  ${EndIf}
SectionEnd
