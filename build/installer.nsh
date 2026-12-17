; PowerShell on some machines exits 0 without running anything, which makes electron-builder's default
; "is the app running?" check loop and give up. Use taskkill through cmd instead.
!macro customCheckAppRunning
  ${if} ${isUpdated}
    Sleep 1500
  ${endIf}
  nsExec::Exec `"$SYSDIR\cmd.exe" /C taskkill /F /T /IM "${APP_EXECUTABLE_FILENAME}"`
  Pop $0
  Sleep 1500
!macroend

; Uninstallers from 1.1.11/1.1.12 use the default check and fail on such machines.
; The app is already stopped above, so ignore their result and install over the old files.
!macro customUnInstallCheck
  ${if} $R0 != 0
    DetailPrint "Old uninstaller returned $R0; installing over the old files."
  ${endIf}
!macroend

!macro customUnInstallCheckCurrentUser
  !insertmacro customUnInstallCheck
!macroend
