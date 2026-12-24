#!/usr/bin/env bash
# Cross-compile the LGPL FFmpeg of the Windows app on Linux, from the same source as the Mac app.
# Needs: gcc-mingw-w64-x86-64, libz-mingw-w64-dev, nasm. Usage: scripts/windows/build-ffmpeg.sh <output folder>
# h264_mf and aac come from Windows (Media Foundation) and FFmpeg: no GPL or nonfree codec.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
mkdir -p "${1:?usage: scripts/windows/build-ffmpeg.sh <output folder>}"
OUT="$(cd "$1" && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
read -r URL SHA < <(python3 -c 'import json,sys
f = json.load(open(sys.argv[1]))["ffmpeg_source"]; print(f["url"], f["sha256"])' "$ROOT/scripts/mac/deps.lock.json")
curl -fsSL --retry 3 "$URL" -o "$WORK/ffmpeg.tar.xz"
echo "$SHA  $WORK/ffmpeg.tar.xz" | sha256sum --check -
tar -xJf "$WORK/ffmpeg.tar.xz" -C "$WORK" --strip-components=1
cd "$WORK"
./configure \
  --arch=x86_64 --target-os=mingw32 --cross-prefix=x86_64-w64-mingw32- \
  --extra-ldflags=-static \
  --disable-shared --enable-static --disable-autodetect --disable-gpl --disable-nonfree \
  --disable-doc --disable-debug --disable-ffplay \
  --enable-w32threads --enable-schannel --enable-mediafoundation --enable-zlib \
  --pkg-config=false || { tail -30 ffbuild/config.log; exit 1; }
make -j"$(nproc)" ffmpeg.exe ffprobe.exe
grep -q '^#define CONFIG_H264_MF_ENCODER 1' config_components.h
grep -q '^#define CONFIG_GPL 0' config.h && grep -q '^#define CONFIG_NONFREE 0' config.h
cp ffmpeg.exe ffprobe.exe "$OUT/"
cp COPYING.LGPLv2.1 "$OUT/ffmpeg-LICENSE.txt"
printf 'FFmpeg, unchanged source: %s\nBuild: scripts/windows/build-ffmpeg.sh in https://github.com/tryvinci/vinci\n' "$URL" > "$OUT/ffmpeg-SOURCE.txt"
ls -l "$OUT"
