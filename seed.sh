#!/bin/bash
# seed.sh <base address of the engine API> [cookie]: 5 mock videos and 5 mock pictures in "My work". Nothing costs money.
api="$1"; cookie="$2"
curl -s -m 60 -w ' set up %{http_code}\n' ${cookie:+-H "cookie: vinci_studio_session=$cookie"} -H "origin: ${api%/vinci-api}" -H 'content-type: application/json' -d '{"demo":true}' "$api/init" | tail -c 300
for words in "a red boat" "a kite over the sea" "a lighthouse at dusk" "rain on a window" "a green hill"; do
  curl -s -m 60 -o /dev/null -w "video %{http_code} " ${cookie:+-H "cookie: vinci_studio_session=$cookie"} -H "origin: ${api%/vinci-api}" -H 'content-type: application/json' -d "{\"inputs\":{\"prompt\":\"$words\",\"aspect_ratio\":\"16:9\",\"duration\":3,\"resolution\":\"1280x720\"},\"preference\":\"cheapest\",\"skill\":\"@tryvinci/video-generate\",\"model_id\":\"mock:mp4:v1\",\"project_id\":\"default\"}" "$api/runs"
  curl -s -m 60 -o /dev/null -w "picture %{http_code} " ${cookie:+-H "cookie: vinci_studio_session=$cookie"} -H "origin: ${api%/vinci-api}" -H 'content-type: application/json' -d "{\"inputs\":{\"prompt\":\"$words\",\"aspect_ratio\":\"1:1\",\"resolution\":\"1x1\"},\"preference\":\"cheapest\",\"skill\":\"@tryvinci/image-generate\",\"model_id\":\"mock:png:v1\",\"project_id\":\"default\"}" "$api/runs"
done; echo
