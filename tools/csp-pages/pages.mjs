// Toutes les pages de l'application, dans un vrai navigateur, sous la politique stricte des scripts
// (DECISIONS.md §204). Lancé par run.sh ; voir README.md.
import { chromium, firefox, webkit, devices } from "playwright";
import fs from "node:fs";

const { BASE, SETUP_BASE, ENGINE, MODE } = process.env; // MODE : observe | strict
const strict = MODE === "strict";
const cookies = JSON.parse(fs.readFileSync("/work/sessions.json", "utf8"));
const cred = Object.fromEntries(fs.readFileSync("/creds.txt", "utf8").trim().split("\n").map((l) => [l.slice(0, l.indexOf("=")).trim(), l.slice(l.indexOf("=") + 1).trim()]));
const RO = "content-security-policy-report-only";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const DEFS = {
  chromium: [chromium, { args: ["--autoplay-policy=no-user-gesture-required"] }, { viewport: { width: 1440, height: 900 } }],
  firefox: [firefox, { firefoxUserPrefs: { "media.autoplay.default": 0, "media.autoplay.blocking_policy": 0 } }, { viewport: { width: 1440, height: 900 } }],
  webkit: [webkit, {}, { viewport: { width: 1440, height: 900 } }],
  iphone: [webkit, {}, devices["iPhone 15 Pro"]],
};
const [type, launch, view] = DEFS[ENGINE];
const browser = await type.launch(launch);

/** Écritures permises au navigateur : ses propres journaux et la lecture. Le reste est coupé, administrateur compris. */
const WRITES = /\/api\/(client-error|player-log|startup-timing|viewport-diag|presence|auth\/logout|jellyfin\/(playback|stream)|player\/)/;

async function context(session, extra = {}) {
  const ctx = await browser.newContext({ ...view, locale: "fr-FR", timezoneId: "Europe/Paris", serviceWorkers: strict ? "block" : "allow", ...extra });
  if (session) await ctx.addCookies([{ name: "cine_session", value: session, url: BASE }]);
  await ctx.addInitScript(() => {
    window.__refus = [];
    addEventListener("securitypolicyviolation", (e) =>
      window.__refus.push({ d: e.effectiveDirective, b: e.blockedURI.split("?")[0], s: (e.sample || "").slice(0, 60), f: (e.sourceFile || "").split("?")[0], mode: e.disposition }));
    try { sessionStorage.setItem("cine:onboarding-skipped", String(Date.now())); } catch {}
  });
  await ctx.route("**/*", async (route) => {
    const r = route.request();
    if (r.method() !== "GET" && r.method() !== "HEAD" && !WRITES.test(r.url())) return route.abort();
    if (r.resourceType() !== "document" || !r.url().startsWith("http://localhost")) return route.continue();
    const temoin = r.url().includes("temoin-csp");
    if (!strict && !temoin) return route.continue();
    const res = await route.fetch({ maxRedirects: 0 });
    if (res.status() >= 300 && res.status() < 400) return route.continue();
    const headers = res.headers();
    if (strict && headers[RO]) { headers["content-security-policy"] = headers[RO]; delete headers[RO]; headers["x-banc-strict"] = "1"; }
    const body = temoin ? (await res.text()).replace("</body>", "<script>window.__temoin=1</script></body>") : undefined;
    return route.fulfill({ response: res, headers, ...(body ? { body } : {}) });
  });
  return ctx;
}

const results = [];
/** Ce qu'une page a donné : les refus de scripts, ses erreurs, si React l'a prise en main, les scripts sans jeton. */
async function collect(page, name, errors, response, more = {}) {
  const frames = await Promise.all(page.frames().map((f) => f.evaluate(() => ({
    refus: window.__refus || [],
    react: [...document.querySelectorAll("body, body *")].slice(0, 400).some((e) => Object.keys(e).some((k) => k.startsWith("__reactFiber") || k.startsWith("__reactContainer"))),
    sansJeton: [...document.querySelectorAll("script:not([src])")].filter((s) => !s.nonce && s.type !== "application/json").length,
    texte: document.body?.innerText.trim().length ?? 0,
    chemin: location.pathname + location.hash,
  })).catch(() => null)));
  const ok = frames.filter(Boolean);
  results.push({
    page: name, statut: response?.status() ?? null, chemin: ok[0]?.chemin, politique: Boolean(response?.headers()[strict ? "x-banc-strict" : RO]),
    react: ok[0]?.react ?? false, texte: ok[0]?.texte ?? 0, sansJeton: ok.reduce((n, f) => n + f.sansJeton, 0),
    refus: ok.flatMap((f) => f.refus).filter((r) => r.d.startsWith("script-src")), autresRefus: ok.flatMap((f) => f.refus).filter((r) => !r.d.startsWith("script-src")).map((r) => `${r.d} ${r.b}`),
    erreurs: [...new Set(errors)].slice(0, 5), ...more,
  });
}

// ONLY : une expression, pour rejouer quelques écrans ; les témoins sont toujours joués.
const only = process.env.ONLY ? new RegExp(process.env.ONLY) : null;
async function open(ctx, name, url, { settle = 2500, after } = {}) {
  if (only && !only.test(name) && !name.startsWith("TÉMOIN")) return;
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e.message).slice(0, 200)));
  page.on("console", (m) => { if (m.type() === "error" && /hydrat|minified react|content security/i.test(m.text()) && !/report-only/i.test(m.text())) errors.push(m.text().slice(0, 200)); });
  let response = null, more = {};
  try {
    // En strict, la page finale est ouverte directement : une redirection échapperait à la réécriture.
    if (strict) {
      for (let i = 0; i < 4; i++) {
        const r = await ctx.request.get(url.split("#")[0], { maxRedirects: 0 });
        if (r.status() < 300 || r.status() >= 400) break;
        const hash = url.includes("#") ? `#${url.split("#")[1]}` : "";
        url = new URL(r.headers().location, url).toString() + hash;
      }
    }
    response = await page.goto(url, { waitUntil: "load", timeout: 45000 });
    await sleep(settle);
    if (after) more = (await after(page)) ?? {};
  } catch (e) { more = { echec: String(e.message).split("\n")[0].slice(0, 200) }; }
  await collect(page, name, errors, response, more);
  await page.close().catch(() => {});
}
async function all(jobs, width) {
  await Promise.all(Array.from({ length: width }, async () => { for (let j; (j = jobs.shift()); ) await j(); }));
}

// ── Les adresses : chaque `page.tsx` du dépôt, sans exception ; un segment variable a son exemple ou échoue.
const req = await context(cookies.admin);
const json = async (p) => (await req.request.get(BASE + p)).json().catch(() => null);
const movies = await json("/api/cinema/movies"), series = await json("/api/cinema/series");
const byTitle = (list, key, title) => list.items.find((x) => x.title === title)?.[key];
const film = movies.items[0].radarrId, serie = series.items[0].sonarrId;
const SAMPLES = { "/radarr/[id]": `/radarr/${film}`, "/sonarr/[id]": `/sonarr/${serie}`, "/person/[id]": "/person/31", "/partage/[code]": "/partage/banccsp" };
const pages = [];
(function walk(dir, url) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory() && e.name !== "api") walk(`${dir}/${e.name}`, e.name.startsWith("(") ? url : `${url}/${e.name}`);
    else if (e.name === "page.tsx") pages.push(url || "/");
  }
})("/repo/src/app", "");
for (const p of pages) if (p.includes("[") && !SAMPLES[p]) throw new Error(`pas d'exemple pour ${p}`);

const admin = await context(cookies.admin), anonymous = await context(null), share = await context(cookies.share);
const PUBLIC = ["/login", "/status", "/hors-ligne", "/livres/hors-ligne", "/partage", "/partage/[code]", "/passage"];
const jobs = pages.filter((p) => p !== "/setup").map((p) => () => open(admin, `admin ${p}`, BASE + (SAMPLES[p] ?? p)));
for (const p of PUBLIC) jobs.push(() => open(anonymous, `anonyme ${p}`, BASE + (SAMPLES[p] ?? p)));
jobs.push(() => open(share, "lien de partage /", `${BASE}/`), () => open(admin, "page inconnue", `${BASE}/nexiste-pas`));
jobs.push(() => open(admin, "immersion (chalet)", `${BASE}/immersion`, { settle: 9000 }));
if (SETUP_BASE) jobs.push(() => open(anonymous, "premier lancement /setup", `${SETUP_BASE}/setup`));
// Les écrans du cinéma, qui vivent dans l'ancre.
const person = 31, books = await json("/api/books/home").then((b) => JSON.stringify(b ?? "").match(/"id":"([0-9a-f]{32})"/)?.[1]);
const HASHES = { "fiche film": `film=${film}`, "fiche série": `tab=series&serie=${serie}`, épisodes: `tab=series&serie=${serie}&episodes=1`, séries: "tab=series", recherche: "recherche=1", "ma liste": "liste=1", compte: "compte=1", "fiche TMDB": "decouvrir=603&type=movie", personne: `personne=${person}`, "grille complète": "parcourir=*", activité: "activite=1", journaux: "activite=journaux", signalement: "signalement=nouveau", nouveautés: "nouveautes=1", téléchargements: "telechargements=1", livres: "livres=1", ...(books ? { "lecteur de livres": `livres=1&livre=${books}&lire=1` } : {}) };
for (const [name, hash] of Object.entries(HASHES)) jobs.push(() => open(admin, `cinéma : ${name}`, `${BASE}/#${hash}`, { settle: name.startsWith("lecteur") ? 7000 : 3000 }));
await all(jobs, 3);

// ── Le kit Chromecast : un navigateur sans interface n'en offre pas ; ses scripts sont chargés comme le fait l'app.
if (ENGINE === "chromium") await open(admin, "kit Chromecast", `${BASE}/`, { after: async (page) => ({ kit: await page.evaluate(() => new Promise((r) => { const s = document.createElement("script"); s.src = "https://www.gstatic.com/cv/js/sender/v1/cast_sender.js?loadCastFramework=1"; s.onload = () => setTimeout(() => r("chargé"), 1500); s.onerror = () => r("refusé"); document.head.append(s); })) }) });

// ── La lecture, avec le compte de test : décodeurs WebAssembly, worker, lecteur serveur.
const player = await context(null);
const signed = await player.request.post(`${BASE}/api/auth/jellyfin`, { data: { username: cred.user, password: cred.password }, headers: { Origin: BASE } });
if (!signed.ok()) throw new Error(`connexion du compte de test refusée (${signed.status()})`);
const start = (page) => page.evaluate(() => {
  const root = [...document.querySelectorAll("[data-sheet-morph-root], [role=dialog]")].pop();
  const name = (b) => (b.getAttribute("aria-label") || b.innerText || "").trim();
  const hit = root && [/^Recommencer depuis le début/, /^À suivre S\d+/, /^Lire( |$)/].map((re) => [...root.querySelectorAll("button")].find((b) => re.test(name(b)) && b.getBoundingClientRect().width)).find(Boolean);
  hit?.click();
  return Boolean(hit);
});
const play = async (page) => {
  let ok = false;
  for (let i = 0; i < 60 && !(ok = await start(page)); i++) await sleep(500);
  if (!ok) return { lecture: "bouton introuvable" };
  for (let i = 0; i < 120; i++) {
    const t = await page.evaluate(() => { const v = document.querySelector("video"); return v && !v.paused ? v.currentTime : 0; }).catch(() => 0);
    if (t > 1.5) return { lecture: "joue" };
    await sleep(500);
  }
  return { lecture: "pas d'image en 60 s" };
};
for (const [title, kind] of [["Braveheart", "film"], ["The Kissing Booth", "film"], ["Des gens bien", "serie"]]) {
  const id = kind === "film" ? byTitle(movies, "radarrId", title) : byTitle(series, "sonarrId", title);
  if (id) await open(player, `lecture : ${title}`, `${BASE}/#${kind === "film" ? `film=${id}` : `tab=series&serie=${id}`}`, { after: play });
}

// ── Hors ligne, servi par le service worker avec les en-têtes qu'il a gardés (observation seulement).
if (ENGINE === "chromium" && !strict) await open(player, "hors ligne (service worker)", `${BASE}/`, { after: async (page) => {
  await page.evaluate(async () => (await navigator.serviceWorker.ready).active.postMessage({ type: "cine:warm-offline-entry" }));
  await sleep(20000);
  await player.setOffline(true);
  const seen = {};
  for (const path of ["/hors-ligne", "/status"]) {
    const r = await page.goto(BASE + path, { timeout: 20000 }).catch((e) => e);
    await sleep(3000);
    seen[path] = { titre: await page.title(), politique: Boolean(r?.headers?.()[RO]), refus: await page.evaluate(() => window.__refus.filter((x) => x.d.startsWith("script-src"))) };
  }
  await player.setOffline(false);
  return { horsLigne: seen };
} });

// ── Le témoin : un script sans jeton doit être vu (observation) ou empêché (strict). Sinon le banc ne prouve rien.
// Dans un contexte sans service worker : il va chercher la page lui-même, hors de portée de la réécriture.
const plain = await context(null, { serviceWorkers: "block" });
await open(plain, "TÉMOIN", `${BASE}/login?temoin-csp=1`, { after: async (page) => ({ temoinExecute: await page.evaluate(() => window.__temoin === 1) }) });
// Et un témoin connecté : le refus doit arriver jusqu'au journal de l'application (`cspWatch.ts`), que run.sh relit.
const signedPlain = await context(cookies.admin, { serviceWorkers: "block" });
await open(signedPlain, "TÉMOIN connecté", `${BASE}/status?temoin-csp=1`);
await player.request.post(`${BASE}/api/auth/logout`, { headers: { Origin: BASE } }).catch(() => {});
await browser.close();

const witness = results.find((r) => r.page === "TÉMOIN");
const witnessOk = witness.refus.length > 0 && witness.temoinExecute === !strict;
const rest = results.filter((r) => !r.page.startsWith("TÉMOIN"));
// `horsLigne` finit sur `offline.html`, sans React et dont le script est autorisé par son empreinte ; la copie de
// `/hors-ligne` que garde le worker ne porte aucune politique (`keepPolicy`, réservé aux livres).
const badOffline = (r) => r.refus.length || Object.values(r.horsLigne).some((h) => h.refus.length) || !r.horsLigne["/status"].politique || !/^Laterna/.test(r.horsLigne["/hors-ligne"].titre);
const bad = rest.filter((r) => r.horsLigne ? badOffline(r) : r.refus.length || r.sansJeton || r.echec || !r.politique || !r.react || r.erreurs.some((e) => /content security|hydrat|#4\d\d/i.test(e)) || (r.lecture && r.lecture !== "joue") || (r.page.startsWith("lien de partage") && !r.chemin?.startsWith("/partage/")) || r.kit === "refusé");
fs.writeFileSync(`/out/${ENGINE}-${MODE}.json`, JSON.stringify(results, null, 1));
console.log(`${ENGINE} ${MODE} : ${rest.length} écrans, ${rest.length - bad.length} sans rien à signaler ; témoin ${witnessOk ? "vu" : "MANQUÉ"}`);
for (const r of bad) console.log(`  ${r.page} → ${r.statut} ${r.chemin} · politique ${r.politique} · react ${r.react} · sans jeton ${r.sansJeton} · ${r.lecture ?? ""} ${r.kit ?? ""} ${r.echec ?? ""} ${JSON.stringify(r.refus.slice(0, 2))} ${JSON.stringify(r.erreurs)} ${r.horsLigne ? JSON.stringify(r.horsLigne) : ""}`);
process.exit(witnessOk && !bad.length ? 0 : 1);
