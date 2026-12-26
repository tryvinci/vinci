#!/bin/bash
# look.sh <the installed app> <folder>: start the app with a home of its own, make mock media at $0, and look at three pages.
app="$1"; out="$2"; mkdir -p "$out" home
sw_vers; plutil -extract CFBundleShortVersionString raw /Applications/Safari.app/Contents/Info.plist
open -n --env VINCI_HOME="$PWD/home" "$app"
for i in $(seq 200); do
  main=$(pgrep -f "$app/Contents/MacOS/VinciStudio" | head -1); child=$(pgrep -P "${main:-0}" | head -1)
  session=$([ -n "$child" ] && ps eww -o command= -p "$child" | tr ' ' '\n' | sed -n 's/^VINCI_STUDIO_SESSION=//p' | head -1)
  port=$(sed -n 's/.*Local:  *http:.*:\([0-9]*\)$/\1/p' ~/Library/Logs/Vinci/studio.log 2>/dev/null | tail -1); curl -s -m 2 -o /dev/null "http://127.0.0.1:${port:-1}/" || port=""
  [ -n "$session" ] && [ -n "$port" ] && break
  sleep 0.3
done
echo "app $(plutil -extract CFBundleShortVersionString raw "$app/Contents/Info.plist"), Studio port ${port:-NONE}, session $([ -n "$session" ] && echo found || echo NONE)"
python3 -I seed.py "http://127.0.0.1:$port/vinci-api" "$session"
swiftc -O -o look look.swift 2>&1 | grep error
sed -i "" "s/SLUG/$(cat slug.txt)/" pages.json
./look "http://127.0.0.1:$port" "$session" pages.json "$out"
sleep 3; node=$(lsof -ti "tcp:$port" -sTCP:LISTEN | head -1); echo "LEFT connections of the Studio to the engine: $(lsof -nP -a -p "$node" -iTCP -sTCP:ESTABLISHED | grep -c -- "->127.0.0.1"), data in them $(netstat -an -p tcp | awk '$4 ~ /127.0.0.1/ {s+=$2+$3} END{printf "%.1f", s/1e6}') MB, $(netstat -m | grep "in use)")"
screencapture -x "$out/whole-screen.png"; ls -la "$out"
