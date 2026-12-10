!macro customUnInstall
  ; An update runs the old uninstaller too, and must leave the agents as they are.
  ${ifNot} ${isUpdated}
    ExecWait '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" --remove-agent-setup'
  ${endIf}
!macroend
