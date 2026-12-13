Unicode true
!include "MUI2.nsh"
!include "x64.nsh"
!include "WinVer.nsh"
!include "LogicLib.nsh"
!define APP "HEKMAT Atelier Desktop"
!define KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\HekmatAtelierOffline"
Name "${APP}"
OutFile "${OUT}\${SETUP}"
InstallDir "$LOCALAPPDATA\Programs\HEKMAT Atelier Desktop"
RequestExecutionLevel user
SetCompressor /SOLID zlib
Icon "atelier.ico"
UninstallIcon "atelier.ico"
VIProductVersion "0.3.0.0"
VIAddVersionKey "ProductName" "HEKMAT Atelier Desktop"
VIAddVersionKey "FileDescription" "Hekmat Atelier Offline Installer"
VIAddVersionKey "LegalCopyright" "HEKMAT Atelier"
VIAddVersionKey "FileVersion" "0.3.0"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "Farsi"
Function .onInit
!ifdef LEGACY
  ${IfNot} ${IsWin7}
  ${OrIfNot} ${AtLeastServicePack} 1
    MessageBox MB_OK "این نسخه فقط برای ویندوز ۷ سرویس پک ۱ است."
    Abort
  ${EndIf}
!else
  ${IfNot} ${AtLeastWin10}
    MessageBox MB_OK "ویندوز ۱۰ یا ۱۱ لازم است."
    Abort
  ${EndIf}
!endif
!ifndef X86
  ${IfNot} ${RunningX64}
    MessageBox MB_OK "نسخهٔ ۶۴ بیتی ویندوز لازم است."
    Abort
  ${EndIf}
!endif
FunctionEnd
Section "HEKMAT"
  SetShellVarContext current
  SetOutPath "$INSTDIR"
  SetOverwrite on
  File /r "${OUT}\win\*"
!ifdef COMMON
  CreateShortcut "$SMPROGRAMS\HEKMAT Synthetic.lnk" "$INSTDIR\Hekmat.exe" "--synthetic"
!endif
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  CreateShortcut "$DESKTOP\HEKMAT Atelier Desktop.lnk" "$INSTDIR\Hekmat.exe"
  CreateShortcut "$SMPROGRAMS\HEKMAT Atelier Desktop.lnk" "$INSTDIR\Hekmat.exe"
  WriteRegStr HKCU "${KEY}" "DisplayName" "حکمت آتلیه — نسخه آفلاین"
  WriteRegStr HKCU "${KEY}" "DisplayVersion" "0.3.0"
  WriteRegStr HKCU "${KEY}" "DisplayIcon" "$INSTDIR\Hekmat.exe"
  WriteRegStr HKCU "${KEY}" "Publisher" "HEKMAT Atelier"
  WriteRegStr HKCU "${KEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
SectionEnd
Section "Uninstall"
  SetShellVarContext current
  Delete "$DESKTOP\HEKMAT Atelier Desktop.lnk"
  Delete "$SMPROGRAMS\HEKMAT Atelier Desktop.lnk"
  Delete "$SMPROGRAMS\HEKMAT Synthetic.lnk"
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
  Delete "$APPDATA\HEKMAT Atelier Desktop\${PROFILE}\*.hka"
  Delete "$APPDATA\HEKMAT Atelier Desktop\${PROFILE}\snapshot.v1"
  Delete "$APPDATA\HEKMAT Atelier Desktop\${PROFILE}\snapshot.v1.pending"
  Delete "$APPDATA\HEKMAT Atelier Desktop\${PROFILE}\preferences.json"
  Delete "$APPDATA\HEKMAT Atelier Desktop\${PROFILE}\attempts.json"
  RMDir "$APPDATA\HEKMAT Atelier Desktop\${PROFILE}"
  keepData:
SectionEnd
