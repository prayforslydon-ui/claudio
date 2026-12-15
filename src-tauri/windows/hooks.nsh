; Claudio — étapes ajoutées à l'installateur Windows (NSIS, mode utilisateur, sans droits admin).
; Les CLI ne sont pas embarquées (licences propriétaires, et cela garde l'installateur léger) :
; elles sont téléchargées depuis leurs sources officielles, en binaires natifs (pas de Node.js).

!macro NSIS_HOOK_POSTINSTALL
  ; Lancé par ClaudioSetup.exe (interface animée) : il installe lui-même les CLI, avec sa propre progression.
  ReadEnvStr $1 CLAUDIO_SKIP_CLI
  StrCmp $1 "1" claudio_agy_ok 0
  DetailPrint "Claudio : préparation des connexions à tes abonnements…"

  ; --- Claude Code (abonnement Claude Pro / Max) ---
  IfFileExists "$PROFILE\.local\bin\claude.exe" claudio_claude_ok 0
    DetailPrint "Téléchargement de Claude Code (binaire officiel Anthropic)…"
    nsExec::ExecToLog 'powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "irm https://claude.ai/install.ps1 | iex"'
    Pop $0
    StrCmp $0 "0" claudio_claude_ok 0
      DetailPrint "Claude Code n'a pas pu être installé (code $0) : Claudio proposera de réessayer au premier lancement."
  claudio_claude_ok:

  ; --- Antigravity CLI (Gemini avec ton compte Google) ---
  IfFileExists "$LOCALAPPDATA\agy\bin\agy.exe" claudio_agy_ok 0
    DetailPrint "Téléchargement d'Antigravity CLI (binaire officiel Google)…"
    nsExec::ExecToLog 'powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "irm https://antigravity.google/cli/install.ps1 | iex"'
    Pop $0
    StrCmp $0 "0" claudio_agy_ok 0
      DetailPrint "Antigravity CLI n'a pas pu être installé (code $0) : Claudio proposera de réessayer au premier lancement."
  claudio_agy_ok:

  ; --- Raccourci sur le Bureau ---
  CreateShortcut "$DESKTOP\Claudio.lnk" "$INSTDIR\Claudio.exe" "" "$INSTDIR\Claudio.exe" 0
  DetailPrint "Claudio est prêt."
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  Delete "$DESKTOP\Claudio.lnk"
!macroend
