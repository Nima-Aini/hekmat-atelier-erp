Unicode true
!include "MUI2.nsh"
!include "x64.nsh"
!include "LogicLib.nsh"
!define APP "HEKMAT Atelier Desktop"
!define KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\HekmatAtelierOffline"
Name "${APP}"
OutFile "${OUT}\Hekmat-Atelier-Offline-Setup-x64.exe"
InstallDir "$LOCALAPPDATA\Programs\HEKMAT Atelier Desktop"
RequestExecutionLevel user
SetCompressor /SOLID lzma
Icon "atelier.ico"
UninstallIcon "atelier.ico"
VIProductVersion "0.1.0.0"
VIAddVersionKey "ProductName" "HEKMAT Atelier Desktop"
VIAddVersionKey "FileDescription" "Hekmat Atelier Offline Installer"
VIAddVersionKey "LegalCopyright" "HEKMAT Atelier"
VIAddVersionKey "FileVersion" "0.1.0"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "Farsi"
Function .onInit
  ${IfNot} ${RunningX64}
    MessageBox MB_OK "نسخهٔ ۶۴ بیتی ویندوز لازم است."
    Abort
  ${EndIf}
FunctionEnd
Section "HEKMAT"
  SetShellVarContext current
  SetOutPath "$INSTDIR"
  SetOverwrite on
  File /r "${OUT}\win\*"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  CreateShortcut "$DESKTOP\HEKMAT Atelier Desktop.lnk" "$INSTDIR\Hekmat.exe"
  CreateShortcut "$SMPROGRAMS\HEKMAT Atelier Desktop.lnk" "$INSTDIR\Hekmat.exe"
  WriteRegStr HKCU "${KEY}" "DisplayName" "حکمت آتلیه — نسخه آفلاین"
  WriteRegStr HKCU "${KEY}" "DisplayVersion" "0.1.0"
  WriteRegStr HKCU "${KEY}" "DisplayIcon" "$INSTDIR\Hekmat.exe"
  WriteRegStr HKCU "${KEY}" "Publisher" "HEKMAT Atelier"
  WriteRegStr HKCU "${KEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
SectionEnd
Section "Uninstall"
  SetShellVarContext current
  Delete "$DESKTOP\HEKMAT Atelier Desktop.lnk"
  Delete "$SMPROGRAMS\HEKMAT Atelier Desktop.lnk"
  DeleteRegKey HKCU "${KEY}"
  Delete "$INSTDIR\Hekmat.exe"
  Delete "$INSTDIR\Uninstall.exe"
  Delete "$INSTDIR\*.dll"
  Delete "$INSTDIR\*.bin"
  Delete "$INSTDIR\*.pak"
  Delete "$INSTDIR\LICENSE*"
  Delete "$INSTDIR\icudtl.dat"
  Delete "$INSTDIR\version"
  Delete "$INSTDIR\vk_swiftshader_icd.json"
  Delete "$INSTDIR\resources\app.asar"
  Delete "$INSTDIR\locales\*.pak"
  RMDir "$INSTDIR\resources"
  RMDir "$INSTDIR\locales"
  RMDir "$INSTDIR"
  IfSilent keepData
  MessageBox MB_YESNO|MB_DEFBUTTON2|MB_ICONQUESTION "اطلاعات آفلاین این حساب ویندوز نیز پاک شود؟" IDNO keepData
  Delete "$APPDATA\HEKMAT Atelier Desktop\offline\snapshot.v1"
  Delete "$APPDATA\HEKMAT Atelier Desktop\offline\snapshot.v1.pending"
  Delete "$APPDATA\HEKMAT Atelier Desktop\offline\preferences.json"
  Delete "$APPDATA\HEKMAT Atelier Desktop\offline\attempts.json"
  RMDir "$APPDATA\HEKMAT Atelier Desktop\offline"
  keepData:
SectionEnd
