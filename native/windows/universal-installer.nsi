; BozorTJ · универсальный установщик для Windows.
; Внутри два установщика: 64-битный и 32-битный. Скрипт сам выбирает нужный
; по разрядности Windows — продавцу не надо думать, что скачивать.
;
; Сборка (на Windows):
;   makensis /DX64_EXE=BozorTJ-x64.exe /DIA32_EXE=BozorTJ-ia32.exe \
;            /DOUT_FILE=BozorTJ-Setup.exe universal-installer.nsi
Unicode True
!include LogicLib.nsh

!ifndef X64_EXE
  !define X64_EXE "BozorTJ-x64.exe"
!endif
!ifndef IA32_EXE
  !define IA32_EXE "BozorTJ-ia32.exe"
!endif
!ifndef OUT_FILE
  !define OUT_FILE "BozorTJ-Setup.exe"
!endif
!ifndef PRODUCT_VERSION
  !define PRODUCT_VERSION "1.0.0"
!endif

Name "BozorTJ"
OutFile "${OUT_FILE}"
RequestExecutionLevel user
SilentInstall silent
SetCompressor /SOLID lzma

VIProductVersion "${PRODUCT_VERSION}.0"
VIAddVersionKey "ProductName" "BozorTJ"
VIAddVersionKey "FileDescription" "BozorTJ — маркетплейс Таджикистана"
VIAddVersionKey "LegalCopyright" "BozorTJ"

Section "BozorTJ"
  CreateDirectory "$TEMP\BozorTJSetup"
  SetOutPath "$TEMP\BozorTJSetup"
  ; /oname: внутри установщика файлы называются просто, независимо от имени исходника.
  File /oname=BozorTJ-x64.exe "${X64_EXE}"
  File /oname=BozorTJ-ia32.exe "${IA32_EXE}"

  ; 64-битная Windows: есть папка «Program Files (x86)».
  ReadRegStr $0 HKLM "SOFTWARE\Microsoft\Windows\CurrentVersion" "ProgramFilesDir (x86)"
  ${If} $0 != ""
    ExecWait '"$TEMP\BozorTJSetup\BozorTJ-x64.exe"'
  ${Else}
    ExecWait '"$TEMP\BozorTJSetup\BozorTJ-ia32.exe"'
  ${EndIf}

  RMDir /r "$TEMP\BozorTJSetup"
SectionEnd
