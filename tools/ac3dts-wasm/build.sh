#!/bin/sh
# Construit src/lib/webcodecs/ac3dts/ac3dts-wasm.mjs : les décodeurs AC-3, E-AC3 et DTS de FFmpeg
# 7.1.6, en WebAssembly — essai demux-son du 19/11/2026, sur le modèle exact de tools/truehd-wasm
# (même FFmpeg vérifié, même image emscripten).
#
# 7.1.6 depuis le 18/12/2026 (7.1.5 avant) : les objets compilés des décodeurs AC-3, E-AC3 et DTS sont
# identiques à l'octet entre les deux versions, seul le code commun de FFmpeg diffère. Empreinte, la
# même sur deux constructions complètes —
#   ca12ef7d13c6301282405fc7231350a325f1cacad2c5c3d5450863583f251fc3
set -eu

FFMPEG=ffmpeg-7.1.6
SHA256=d1406dea139dba8b99409d78222272fe25fe30cc5dad7e11c70874f45e4ed17f
EMSDK=emscripten/emsdk:4.0.15

HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/../.." && pwd)
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT

curl -sSL -o "$WORK/$FFMPEG.tar.xz" "https://ffmpeg.org/releases/$FFMPEG.tar.xz"
echo "$SHA256  $WORK/$FFMPEG.tar.xz" | sha256sum -c -
cp "$HERE/ac3dts.c" "$HERE/compile.sh" "$WORK/"

# Dans le conteneur, avec l'utilisateur courant : le fichier produit lui appartient.
docker run --rm -u "$(id -u):$(id -g)" -e HOME=/tmp -e FFMPEG="$FFMPEG" \
  -v "$WORK":/work -w /work "$EMSDK" sh compile.sh

cp "$WORK/ac3dts-wasm.mjs" "$ROOT/src/lib/webcodecs/ac3dts/ac3dts-wasm.mjs"
sha256sum "$ROOT/src/lib/webcodecs/ac3dts/ac3dts-wasm.mjs"
