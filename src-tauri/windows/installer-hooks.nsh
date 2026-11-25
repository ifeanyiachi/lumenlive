; LumenLive installer hooks (Tauri NSIS).
;
; Collaboration: allow incoming connections to LumenLive on *Private*
; networks only, so volunteers on the church network can join a hosted
; session. Program-based (not a fixed port) because the host falls back to a
; free port when its default is taken.
;
; Adding a firewall rule needs elevation. Per-machine installs get the rule
; here; per-user installs can't, and Windows shows its own "Allow access"
; prompt the first time LumenLive hosts (Private is ticked by default there).
; Failures are ignored so an install never fails over the firewall.

!macro NSIS_HOOK_POSTINSTALL
  nsExec::Exec 'netsh advfirewall firewall delete rule name="LumenLive Collaboration"'
  Pop $0
  nsExec::Exec 'netsh advfirewall firewall add rule name="LumenLive Collaboration" dir=in action=allow program="$INSTDIR\${MAINBINARYNAME}.exe" enable=yes profile=private'
  Pop $0
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  nsExec::Exec 'netsh advfirewall firewall delete rule name="LumenLive Collaboration"'
  Pop $0
!macroend
