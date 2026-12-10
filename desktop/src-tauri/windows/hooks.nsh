; NSIS hooks of the Board AI installer (tauri.conf.json > bundle > windows > nsis > installerHooks).
; Uninstalling removes what the app itself wrote in the registry for "Démarrer avec Windows" (src/autostart.rs):
; the current user's Run value and Task Manager's startup-apps flag. The settings and widgets in
; %APPDATA%\com.agrica.board-ai.desktop stay, unless the user ticks "delete the application data".
!macro NSIS_HOOK_POSTUNINSTALL
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Board AI"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "Board AI"
!macroend
