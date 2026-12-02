!macro customUnInstall
  ${If} ${FileExists} "$INSTDIR\MirrorDeck.exe"
    ExecWait '"$INSTDIR\MirrorDeck.exe" --stop-bundled-adb' $0
    ${If} $0 != 0
      DetailPrint "Could not close the bundled Android debugging server."
      SetErrorLevel 1
      Abort
    ${EndIf}
  ${EndIf}
!macroend
