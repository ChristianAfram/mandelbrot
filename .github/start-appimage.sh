#!/bin/bash
# Start an AppImage on a virtual screen and wait until it has shown pictures.
#   bash start-appimage.sh program.AppImage
# The application itself writes "settled" into its note once computed pictures have
# been on the screen for a few seconds, so a blank or crashed window never passes.
export APPIMAGE_EXTRACT_AND_RUN=1
exec xvfb-run -a -s "-screen 0 1920x1080x24 +extension GLX" bash -c '
  openbox & sleep 1
  export XDG_STATE_HOME=$(mktemp -d)
  note=$XDG_STATE_HOME/infinite-mandelbrot/start
  "$1" & app=$!
  result=1
  for second in $(seq 90); do
    if grep -qsx settled "$note"; then echo "Pictures on the screen after $second s"; result=0; break; fi
    if ! kill -0 $app 2>/dev/null; then echo "The application ended by itself"; break; fi
    sleep 1
  done
  [ $result = 0 ] || echo "No settled note"
  cat "$note"
  kill $app 2>/dev/null
  exit $result
' _ "$(realpath "$1")"
