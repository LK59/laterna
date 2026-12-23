#!/usr/bin/env bash
# Lance bench.mjs dans l'image Playwright, avec les compteurs de la machine montés en lecture seule.
# Variables : BENCH_WORK (dépendances Playwright), BENCH_FILES (fichiers.json : ids, durées — hors dépôt),
# BENCH_CREDS (user=/password= du compte de test), BENCH_OUT, LAT_CONTAINER, RELAY_CONTAINER (relais
# localhost:8097 → Jellyfin), et celles de bench.mjs (PROFILES, PLAYERS, STEPS, ONLY, OPEN_REPS…).
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
: "${BENCH_WORK:?}" "${BENCH_FILES:?}" "${BENCH_CREDS:?}" "${BENCH_OUT:?}"
LAT_CONTAINER="${LAT_CONTAINER:?}"; RELAY_CONTAINER="${RELAY_CONTAINER:-bench-jf-relay}"
scope() { echo "docker-$(docker inspect -f '{{.Id}}' "$1").scope"; }
pid() { docker inspect -f '{{.State.Pid}}' "$1"; }
mkdir -p "$BENCH_OUT"
# La clé de Jellyfin (lecture de /Sessions) passe par l'environnement, jamais affichée.
JF_KEY="$(docker exec cine-app printenv JELLYFIN_API_KEY)"
export JF_KEY
docker rm -f bench-comparatif-pw >/dev/null 2>&1 || true
rm -f "$BENCH_OUT/.self-id"
docker run -d --name bench-comparatif-pw --network host --ipc host \
  -v "$BENCH_WORK/pw/node_modules:/w/node_modules:ro" -v "$HERE:/tool:ro" -v "$BENCH_FILES:/tool-files/fichiers.json:ro" \
  -v "$BENCH_CREDS:/creds.txt:ro" -v "$BENCH_OUT:/out" \
  -v /sys/fs/cgroup:/hostcg:ro -v /sys/devices/virtual/powercap:/rapl:ro -v /proc:/hostproc:ro \
  -e JF_KEY -e CG_JELLYFIN="$(scope jellyfin)" -e CG_LATERNA="$(scope "$LAT_CONTAINER")" -e CG_RELAY="$(scope "$RELAY_CONTAINER")" \
  -e PID_LATERNA="$(pid "$LAT_CONTAINER")" -e PID_RELAY="$(pid "$RELAY_CONTAINER")" \
  -e PROFILES="${PROFILES:-chromium webkit}" -e PLAYERS="${PLAYERS:-laterna jellyfin}" -e STEPS="${STEPS:-idle open seek audio sustain}" \
  -e ONLY="${ONLY:-}" -e OPEN_REPS="${OPEN_REPS:-10}" -e SEEKS="${SEEKS:-30}" -e AUDIO_SWITCHES="${AUDIO_SWITCHES:-6}" \
  -e SUSTAIN_S="${SUSTAIN_S:-600}" -e IDLE_S="${IDLE_S:-600}" \
  -w /w mcr.microsoft.com/playwright:v1.63.0-noble sh -c "cp /tool/bench.mjs /w/ && node /w/bench.mjs" >/dev/null
docker inspect -f '{{.Id}}' bench-comparatif-pw > "$BENCH_OUT/.self-id"
docker logs -f bench-comparatif-pw
code="$(docker wait bench-comparatif-pw)"
docker rm bench-comparatif-pw >/dev/null
exit "$code"
