#!/usr/bin/env bash
# Toutes les pages sous la politique stricte des scripts — voir README.md.
#   run.sh <image à essayer> <dossier de résultats>
# Variables : CSP_ENV (.env), CSP_DB (cine.db, lue seulement), CREDS (compte de test, user=/password=),
# ENGINES (« chromium firefox webkit iphone »), MODES (« observe strict »), ONLY (écrans à rejouer), CSP_MEDIA, CSP_NETWORK, PW_MODULES.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"; REPO="$(cd "$HERE/../.." && pwd)"
IMAGE="$1"; OUT="$(mkdir -p "$2" && cd "$2" && pwd)"
ENV_FILE="${CSP_ENV:-$REPO/.env}"; DB="${CSP_DB:-$REPO/data/cine.db}"; MEDIA="${CSP_MEDIA:-/mnt/media/video}"
NETWORK="${CSP_NETWORK:-proxy_media}"; PW_IMAGE="${PW_IMAGE:-mcr.microsoft.com/playwright:v1.63.0-noble}"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/csp-pages.XXXX")"; chmod 700 "$WORK"
cleanup() {
  docker rm -f csp-pages-app csp-pages-setup >/dev/null 2>&1 || true
  docker run --rm --name csp-pages-rm -v "$WORK:/w" alpine:3.22 sh -c 'rm -rf /w/* /w/.[!.]*' >/dev/null 2>&1 || true
  rmdir "$WORK" 2>/dev/null || true
}
trap cleanup EXIT
mkdir -p "$WORK/data" "$WORK/setup"
python3 "$REPO/tools/regress-lecteur/prepare-data.py" "$DB" "$WORK/data" >/dev/null
chmod -R 777 "$WORK/data" "$WORK/setup"
# L'instance du banc : aucune tâche de fond (DECISIONS.md §145), rien d'autre que la lecture chez les vrais services.
docker run -d --name csp-pages-app --env-file "$ENV_FILE" -e COOKIE_SECURE=false -e TZ=Europe/Paris -e CINE_BACKGROUND_JOBS=off \
  -e REQUEST_HIDE_ACCOUNT= -e NEW_ACCOUNT_BLOCKED_TAGS= -e REPLIQUES_ENABLED=false -e XRAY_ENABLED=off -e NEWS_LATERNA_ADDRESS= -e BOOKS_ENABLED=true \
  -v "$MEDIA:$MEDIA:ro" -v "$WORK/data:/app/data" --user 1001:1000 --network "$NETWORK" -p 127.0.0.1:3096:3000 \
  --memory 3g --security-opt no-new-privileges:true --cap-drop ALL "$IMAGE" >/dev/null
# Une installation neuve, sans réglage : la seule façon de voir l'assistant de premier lancement.
docker run -d --name csp-pages-setup -e COOKIE_SECURE=false -e CINE_BACKGROUND_JOBS=off -v "$WORK/setup:/app/data" --user 1001:1000 \
  -p 127.0.0.1:3095:3000 --memory 1g --security-opt no-new-privileges:true --cap-drop ALL "$IMAGE" >/dev/null
for port in 3096 3095; do for _ in $(seq 60); do curl -fs -o /dev/null "http://127.0.0.1:$port/api/ping" && break; sleep 1; done; done
sleep 8
docker exec -i csp-pages-app node - < "$HERE/sessions.cjs" > "$WORK/sessions.json"
if [ -z "${PW_MODULES:-}" ]; then
  PW_MODULES="$WORK/pw/node_modules"; mkdir -p "$WORK/pw"
  docker run --rm --name csp-pages-npm -v "$WORK/pw:/w" -w /w "$PW_IMAGE" sh -c "npm init -y >/dev/null && npm i --no-audit --no-fund playwright@1.63.0 >/dev/null"
fi
status=0
for mode in ${MODES:-observe strict}; do
  pids=()
  for engine in ${ENGINES:-chromium firefox webkit iphone}; do
    docker run --rm --name "csp-pages-$engine" --network host --ipc host -v "$PW_MODULES:/w/node_modules:ro" -v "$HERE:/tool:ro" -v "$REPO:/repo:ro" \
      -v "$WORK/sessions.json:/work/sessions.json:ro" -v "$CREDS:/creds.txt:ro" -v "$OUT:/out" -e ONLY="${ONLY:-}" -e ENGINE="$engine" -e MODE="$mode" \
      -e BASE=http://localhost:3096 -e SETUP_BASE=http://localhost:3095 -w /w "$PW_IMAGE" sh -c "cp /tool/pages.mjs /w/ && node /w/pages.mjs" > "$OUT/$engine-$mode.log" 2>&1 &
    pids+=($!)
  done
  for pid in "${pids[@]}"; do wait "$pid" || status=1; done
  cat "$OUT"/*-"$mode".log
done
# Le témoin connecté de chaque navigateur doit être arrivé dans le journal, et lui seul.
lines="$(grep -h '"source":"csp"' "$WORK/data/logs/server.log" 2>/dev/null || true)"
seen="$(printf '%s' "$lines" | grep -c '__temoin' || true)"; others="$(printf '%s' "$lines" | grep -vc '__temoin' || true)"
echo "journal de l'application : $seen témoin(s), $others autre(s) refus"
[ "$others" -eq 0 ] || printf '%s\n' "$lines" | grep -v __temoin | cut -c1-400
[ "$seen" -gt 0 ] && [ "$others" -eq 0 ] || status=1
exit $status
