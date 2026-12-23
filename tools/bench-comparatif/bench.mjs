// Banc comparatif Laterna (lecteur Lumen) ↔ jellyfin-web, mêmes fichiers, même navigateur, même
// machine. Mesure, par profil de navigateur et par fichier : l'ouverture (appui sur Lire → première
// image), les sauts (clic sur la barre → première image à la nouvelle position), le changement de
// piste son (choix → lecture reprise), et 10 minutes de lecture continue avec le CPU des conteneurs,
// l'énergie RAPL du paquet et les octets envoyés au navigateur. Lancé par run.sh ; voir README.md.
//
// Rien n'est jugé ici : chaque mesure est écrite brute dans /out/raw.jsonl, l'analyse est à part
// (analyse.py). Un « image affichée » est un rappel `requestVideoFrameCallback` de l'élément vidéo
// du lecteur : le même instrument pour les deux lecteurs.
import { chromium, webkit } from "playwright";
import fs from "node:fs";

const LAT = process.env.LAT_BASE || "http://localhost:3098";
const JF = process.env.JF_BASE || "http://localhost:8097";
const JF_KEY = process.env.JF_KEY; // clé d'administration : lecture de /Sessions seulement
const PROFILES = (process.env.PROFILES || "chromium webkit").split(/\s+/).filter(Boolean);
const PLAYERS = (process.env.PLAYERS || "laterna jellyfin").split(/\s+/).filter(Boolean);
const FILES = JSON.parse(fs.readFileSync("/tool-files/fichiers.json", "utf8")).filter((f) => !process.env.ONLY || process.env.ONLY.split(",").includes(f.key));
const STEPS = (process.env.STEPS || "idle open seek audio sustain").split(/\s+/);
const OPEN_REPS = Number(process.env.OPEN_REPS || 10);
const SEEKS = Number(process.env.SEEKS || 30);
const AUDIO_SWITCHES = Number(process.env.AUDIO_SWITCHES || 6);
const SUSTAIN_S = Number(process.env.SUSTAIN_S || 600);
const IDLE_S = Number(process.env.IDLE_S || 600);
const SEED = Number(process.env.SEED || 20261029);
const OUT = "/out/raw.jsonl";
const VP = { width: 1920, height: 1080 };

const cred = Object.fromEntries(
  fs.readFileSync("/creds.txt", "utf8").trim().split("\n").map((l) => [l.slice(0, l.indexOf("=")).trim(), l.slice(l.indexOf("=") + 1).trim()]),
);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const write = (rec) => fs.appendFileSync(OUT, JSON.stringify({ at: new Date().toISOString(), ...rec }) + "\n");

// ---------- compteurs de la machine (lus dans le conteneur, montages en lecture seule) ----------
const CG = "/hostcg/system.slice";
// Le conteneur du navigateur partage le réseau de l'hôte (et son nom) : run.sh écrit son identifiant ici après le départ.
const selfScope = () => {
  try {
    return `docker-${fs.readFileSync("/out/.self-id", "utf8").trim()}.scope`;
  } catch {
    return null;
  }
};
const cpuUsec = (scope) => {
  try {
    return Number(fs.readFileSync(`${CG}/${scope}/cpu.stat`, "utf8").match(/usage_usec (\d+)/)[1]);
  } catch {
    return null;
  }
};
const RAPL = "/rapl/intel-rapl/intel-rapl:0";
const raplUj = () => {
  const r = (p) => Number(fs.readFileSync(p, "utf8"));
  return { pkg: r(`${RAPL}/energy_uj`), core: r(`${RAPL}/intel-rapl:0:0/energy_uj`), uncore: r(`${RAPL}/intel-rapl:0:1/energy_uj`), max: r(`${RAPL}/max_energy_range_uj`) };
};
const txBytes = (pid) => {
  try {
    const line = fs.readFileSync(`/hostproc/${pid}/net/dev`, "utf8").split("\n").find((l) => l.trim().startsWith("eth0:"));
    const f = line.split(":")[1].trim().split(/\s+/).map(Number);
    return { rx: f[0], tx: f[8] };
  } catch {
    return null;
  }
};
const SCOPES = { jellyfin: process.env.CG_JELLYFIN, laterna: process.env.CG_LATERNA, relais: process.env.CG_RELAY };
const PIDS = { laterna: process.env.PID_LATERNA, relais: process.env.PID_RELAY };
function sample() {
  const s = { t: Date.now(), cpu: {}, net: {}, rapl: raplUj() };
  for (const [k, v] of Object.entries(SCOPES)) s.cpu[k] = cpuUsec(v);
  s.cpu.navigateur = cpuUsec(selfScope());
  for (const [k, v] of Object.entries(PIDS)) s.net[k] = txBytes(v);
  return s;
}
function delta(a, b) {
  const dt = (b.t - a.t) / 1000;
  const wrap = (x, y) => (y >= x ? y - x : y + a.rapl.max - x);
  const d = { seconds: dt, cpuSeconds: {}, energyJ: {}, netBytes: {} };
  for (const k of Object.keys(a.cpu)) d.cpuSeconds[k] = a.cpu[k] == null || b.cpu[k] == null ? null : (b.cpu[k] - a.cpu[k]) / 1e6;
  for (const k of ["pkg", "core", "uncore"]) d.energyJ[k] = wrap(a.rapl[k], b.rapl[k]) / 1e6;
  for (const k of Object.keys(a.net)) d.netBytes[k] = a.net[k] && b.net[k] ? { tx: b.net[k].tx - a.net[k].tx, rx: b.net[k].rx - a.net[k].rx } : null;
  return d;
}

// ---------- Jellyfin : API (état du compte de test, séances) ----------
const jfAdmin = (path) => fetch(`${JF}${path}`, { headers: { Authorization: `MediaBrowser Token="${JF_KEY}"` } }).then((r) => r.json());
let testToken = null;
let testUserId = null;
const DEVICE_ID = "bench-comparatif-claude-test";
async function testLogin() {
  const r = await fetch(`${JF}/Users/AuthenticateByName`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `MediaBrowser Client="bench", Device="bench", DeviceId="${DEVICE_ID}-api", Version="1"` },
    body: JSON.stringify({ Username: cred.user, Pw: cred.password }),
  });
  const j = await r.json();
  testToken = j.AccessToken;
  testUserId = j.User.Id;
}
const jfTest = (path, init = {}) =>
  fetch(`${JF}${path}`, { ...init, headers: { ...(init.headers || {}), "Content-Type": "application/json", Authorization: `MediaBrowser Token="${testToken}"` } });
/** Le film repart du début : ni position ni « vu » sur le compte de test (le seul écrit du banc). */
async function resetItem(jfId) {
  await jfTest(`/UserItems/${jfId}/UserData?userId=${testUserId}`, { method: "POST", body: JSON.stringify({ PlaybackPositionTicks: 0, Played: false }) }).catch(() => {});
}
/** Les séances du compte de test et le nombre de lectures des autres comptes (sans nom). */
async function sessions() {
  const all = await jfAdmin("/Sessions?activeWithinSeconds=120").catch(() => []);
  const mine = all.filter((s) => s.UserId === testUserId && s.NowPlayingItem);
  const others = all.filter((s) => s.UserId !== testUserId && s.NowPlayingItem && !s.PlayState?.IsPaused);
  return {
    mine: mine.map((s) => ({
      client: s.Client,
      device: s.DeviceId === DEVICE_ID ? "jellyfin-web" : "laterna",
      playMethod: s.PlayState?.PlayMethod,
      audioIndex: s.PlayState?.AudioStreamIndex,
      transcode: s.TranscodingInfo
        ? {
            container: s.TranscodingInfo.Container,
            videoDirect: s.TranscodingInfo.IsVideoDirect,
            audioDirect: s.TranscodingInfo.IsAudioDirect,
            videoCodec: s.TranscodingInfo.VideoCodec,
            audioCodec: s.TranscodingInfo.AudioCodec,
            hw: s.TranscodingInfo.HardwareAccelerationType ?? null,
            width: s.TranscodingInfo.Width,
            height: s.TranscodingInfo.Height,
            bitrate: s.TranscodingInfo.Bitrate,
            channels: s.TranscodingInfo.AudioChannels,
            reasons: s.TranscodingInfo.TranscodeReasons,
          }
        : null,
    })),
    othersPlaying: others.length,
    othersTranscoding: others.filter((s) => s.TranscodingInfo && !s.TranscodingInfo.IsVideoDirect).length,
  };
}
/** Plus aucun transcodage du compte de test chez Jellyfin (plafond 20 s), sinon on l'arrête. */
async function waitNoEncode() {
  const until = Date.now() + 20000;
  while (Date.now() < until) {
    const all = await jfAdmin("/Sessions?activeWithinSeconds=600").catch(() => []);
    if (!all.some((s) => s.UserId === testUserId && (s.TranscodingInfo || s.NowPlayingItem))) return true;
    await sleep(1000);
  }
  await jfTest(`/Videos/ActiveEncodings?deviceId=${DEVICE_ID}`, { method: "DELETE" }).catch(() => {});
  return false;
}

// ---------- graine ----------
function mulberry32(a) {
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
/** Les 30 cibles d'un fichier : alternance lointain / proche (8 à 28 s de la précédente), les mêmes pour les deux lecteurs. */
function seekPlan(file) {
  const rnd = mulberry32(SEED + file.key.charCodeAt(0));
  const D = file.durationS;
  const out = [];
  let prev = 30;
  for (let i = 0; i < SEEKS; i++) {
    let target;
    let kind;
    if (i % 2 === 0) {
      target = D * (0.05 + 0.85 * rnd());
      kind = "lointain";
    } else {
      const d = (8 + 20 * rnd()) * (rnd() < 0.5 ? -1 : 1);
      target = Math.min(D * 0.95, Math.max(20, prev + d));
      kind = "proche";
    }
    out.push({ i, target: Math.round(target * 10) / 10, kind, plannedDeltaS: Math.round((target - prev) * 10) / 10 });
    prev = target;
  }
  return out;
}

// ---------- instrument dans la page : images présentées, événements de l'élément ----------
function instrument() {
  const B = (window.__bench = { frames: [], events: [], downs: [] });
  addEventListener("pointerdown", () => B.downs.push(performance.now()), true);
  const seen = new WeakMap();
  let nextId = 1;
  const hook = (v) => {
    if (seen.has(v)) return;
    const st = { id: nextId++, gen: 0, last: 0 };
    seen.set(v, st);
    for (const ev of ["emptied", "loadstart", "seeking", "seeked", "playing", "waiting", "pause"]) {
      v.addEventListener(ev, () => B.events.push([performance.now(), st.id, ev, v.currentTime]));
    }
    if (v.audioTracks && v.audioTracks.addEventListener) {
      v.audioTracks.addEventListener("change", () => B.events.push([performance.now(), st.id, "audiotrackchange", v.currentTime]));
    }
    const arm = () => {
      const gen = ++st.gen;
      const loop = (now, md) => {
        if (gen !== st.gen) return;
        st.last = performance.now();
        const r = v.getBoundingClientRect();
        B.frames.push([now, st.id, md.mediaTime, md.presentedFrames, Math.round((r.width * r.height) / (innerWidth * innerHeight) * 100) / 100]);
        if (B.frames.length > 6000) B.frames.splice(0, 3000);
        v.requestVideoFrameCallback(loop);
      };
      v.requestVideoFrameCallback(loop);
    };
    st.arm = arm;
    arm();
  };
  setInterval(() => {
    document.querySelectorAll("video").forEach((v) => {
      hook(v);
      const st = seen.get(v);
      // Un rappel peut se perdre quand la source change : réarmé si l'élément joue sans image depuis 500 ms.
      if (!v.paused && performance.now() - st.last > 500) st.arm();
    });
  }, 100);
}
const big = (f) => f[4] >= 0.3;
const benchState = (page) => page.evaluate(() => ({ now: performance.now(), frames: window.__bench.frames.slice(-3000), events: window.__bench.events.slice(-500), downs: window.__bench.downs.slice(-20) }));
const nowIn = (page) => page.evaluate(() => performance.now());

/** Attend la première image (du grand élément vidéo) après `t0`, puis l'horloge qui avance d'1 s : { firstFrameMs, playingMs }. */
async function waitFirstFrame(page, t0, capMs, pred = () => true) {
  const until = Date.now() + capMs;
  let first = null;
  while (Date.now() < until) {
    const s = await benchState(page);
    const fr = s.frames.filter((f) => f[0] > t0 && big(f) && pred(f));
    if (!first && fr.length) first = fr[0];
    if (first) {
      const adv = fr.find((f) => f[1] === first[1] && f[2] >= first[2] + 1);
      if (adv) return { firstFrameMs: Math.round(first[0] - t0), playingMs: Math.round(adv[0] - t0), firstMedia: first[2], vid: first[1] };
    }
    await sleep(50);
  }
  return first ? { firstFrameMs: Math.round(first[0] - t0), playingMs: null, firstMedia: first[2], vid: first[1] } : null;
}
/** La dernière image du grand élément : [now, id, mediaTime, …]. */
async function lastFrame(page) {
  const s = await benchState(page);
  const fr = s.frames.filter(big);
  return { now: s.now, f: fr[fr.length - 1] ?? null };
}
/** Attend `seconds` de film joué (horloge de l'élément), plafond. */
async function playFor(page, seconds, capMs = 30000) {
  const a = await lastFrame(page);
  const until = Date.now() + capMs;
  while (Date.now() < until) {
    const b = await lastFrame(page);
    if (a.f && b.f && b.f[1] === a.f[1] && b.f[2] - a.f[2] >= seconds) return true;
    if (!a.f && b.f) return playFor(page, seconds, until - Date.now());
    await sleep(100);
  }
  return false;
}

// ---------- les deux lecteurs : ouvrir, barre, menu son, fermer ----------
/** Des mouvements de souris à des positions différentes : les deux lecteurs montrent leurs commandes au mouvement. */
let wig = 0;
async function wiggle(page) {
  wig = (wig + 1) % 7;
  for (let i = 0; i < 5; i++) {
    await page.mouse.move(VP.width / 2 - 200 + i * 40 + wig * 11, VP.height / 2 - 50 + i * 9);
    await sleep(60);
  }
  await sleep(250);
}
async function clickAt(page, x, y) {
  await page.mouse.move(x, y);
  const before = await page.evaluate(() => window.__bench.downs.length);
  await page.mouse.down();
  await page.mouse.up();
  const t = await page.evaluate((n) => window.__bench.downs[n] ?? null, before);
  return t;
}
async function stableBox(locator, capMs = 3000) {
  let prev = null;
  const until = Date.now() + capMs;
  while (Date.now() < until) {
    const b = await locator.boundingBox().catch(() => null);
    if (b && prev && JSON.stringify(b) === JSON.stringify(prev)) return b;
    prev = b;
    await sleep(60);
  }
  return prev;
}
const PLAYER = {
  laterna: {
    base: LAT,
    async openPage(page, file) {
      await page.goto(`${LAT}/#film=${file.radarrId}`, { waitUntil: "load" });
      // Le bouton de la fiche : « Lire » (la position a été remise à zéro), sinon « Recommencer… ».
      const until = Date.now() + 30000;
      while (Date.now() < until) {
        const ok = await page.evaluate(() => {
          for (const el of document.querySelectorAll("[data-bench-play]")) el.removeAttribute("data-bench-play");
          const roots = document.querySelectorAll("[data-sheet-morph-root]");
          const scope = roots[roots.length - 1];
          if (!scope) return false;
          const name = (b) => (b.getAttribute("aria-label") || b.innerText || "").trim().replace(/\s+/g, " ");
          const bs = [...scope.querySelectorAll("button")].filter((b) => b.getBoundingClientRect().width > 0);
          const hit = bs.filter((b) => /^Recommencer depuis le début/.test(name(b))).pop() || bs.filter((b) => /^Lire( |$)/.test(name(b))).pop();
          if (!hit) return false;
          hit.setAttribute("data-bench-play", "");
          return true;
        });
        if (ok) break;
        await sleep(200);
      }
      return page.locator("[data-bench-play]");
    },
    async showControls(page) {
      await wiggle(page);
    },
    bar: (page) => page.locator('[data-chrome] input[type="range"]').last(),
    async audioRows(page) {
      await this.showControls(page);
      const btn = page.locator('[data-player-nav="audio"]').first();
      if (!(await btn.isVisible().catch(() => false))) return null;
      await btn.click();
      await sleep(400);
      return page.evaluate(() =>
        [...document.querySelectorAll("button:has(> svg.lucide-check)")]
          .map((b, i) => ({ i, r: b.getBoundingClientRect(), on: !!b.querySelector("svg[data-option-on]"), label: b.innerText.trim().replace(/\s+/g, " ") }))
          .filter((x) => x.r.width > 0 && x.r.height > 0)
          .map((x) => ({ x: x.r.x + x.r.width / 2, y: x.r.y + x.r.height / 2, on: x.on, label: x.label })),
      );
    },
    async close(page) {
      await this.showControls(page);
      const c = page.locator('[data-player-nav="close"]').first();
      if (await c.isVisible().catch(() => false)) await c.click().catch(() => {});
      await sleep(1500);
    },
  },
  // Laterna rouvert par l'intention que ses propres rechargements écrivent (`cine:player-reload-intent`,
  // serverReload.ts) : `server: true` monte le lecteur serveur (Jellyfin remuxe ou transcode en HLS),
  // sans rien changer au produit. L'ouverture se compte alors depuis le début de la navigation (pas
  // d'appui) — à comparer entre ces deux-là seulement.
  "laterna-intent-natif": null,
  "laterna-intent-serveur": null,
  jellyfin: {
    base: JF,
    async openPage(page, file) {
      await page.goto(`${JF}/web/#/details?id=${file.jfId}&serverId=${file.serverId}`, { waitUntil: "load" });
      const btn = page.locator(".detailPagePrimaryContainer .btnPlay, .mainDetailButtons .btnPlay").first();
      await btn.waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
      await sleep(500);
      return btn;
    },
    async showControls(page) {
      await wiggle(page);
    },
    bar: (page) => page.locator(".osdPositionSlider").first(),
    async audioRows(page) {
      await this.showControls(page);
      const btn = page.locator(".btnAudio").first();
      if (!(await btn.isVisible().catch(() => false))) return null;
      await btn.click();
      await page.locator(".actionSheetMenuItem").first().waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
      await sleep(300);
      return page.evaluate(() =>
        [...document.querySelectorAll(".actionSheetMenuItem")]
          .map((b) => ({ r: b.getBoundingClientRect(), on: [...b.querySelectorAll(".check")].some((c) => getComputedStyle(c).visibility !== "hidden" && c.getBoundingClientRect().width > 0), label: b.innerText.trim().replace(/\s+/g, " ") }))
          .filter((x) => x.r.width > 0)
          .map((x) => ({ x: x.r.x + x.r.width / 2, y: x.r.y + x.r.height / 2, on: x.on, label: x.label })),
      );
    },
    async close(page) {
      // Le retour arrière arrête la lecture (jellyfin-web prévient le serveur, qui arrête le transcodage).
      await page.goBack().catch(() => {});
      await sleep(1500);
    },
  },
};

for (const [name, server] of [["laterna-intent-natif", false], ["laterna-intent-serveur", true]]) {
  PLAYER[name] = {
    ...PLAYER.laterna,
    viaIntent: { server },
    async openPage(page) {
      await page.goto(`${LAT}/`, { waitUntil: "load" });
      return null;
    },
  };
}
const isLaterna = (player) => player.startsWith("laterna");

// ---------- connexion, une fois par profil et par lecteur ----------
async function loginState(browser, player) {
  const ctx = await browser.newContext({ viewport: VP, locale: "fr-FR", timezoneId: "Europe/Paris" });
  try {
    if (player === "laterna") {
      const res = await ctx.request.post(`${LAT}/api/auth/jellyfin`, { data: { username: cred.user, password: cred.password }, headers: { Origin: LAT } });
      if (!res.ok()) throw new Error(`Laterna : connexion refusée (${res.status()})`);
    } else {
      const page = await ctx.newPage();
      await page.addInitScript((id) => localStorage.setItem("_deviceId2", id), DEVICE_ID);
      await page.goto(`${JF}/web/#/login`);
      await page.locator("#txtManualName").waitFor({ state: "visible", timeout: 30000 });
      await page.fill("#txtManualName", cred.user);
      await page.fill("#txtManualPassword", cred.password);
      await page.locator("button.button-submit").click();
      await page.waitForURL(/#\/home/, { timeout: 30000 });
      await sleep(1500);
    }
    return await ctx.storageState();
  } finally {
    await ctx.close();
  }
}
async function newPlayerPage(browser, player, state, file) {
  const ctx = await browser.newContext({ viewport: VP, locale: "fr-FR", timezoneId: "Europe/Paris", storageState: state });
  await ctx.addInitScript(instrument);
  if (player === "jellyfin" && browser.browserType().name() === "webkit") {
    // WebKit pour Linux lit le MKV par GStreamer et le dit (« maybe ») ; Safari répond « » et jellyfin-web
    // demande alors un remux HLS au serveur. Sans cette réponse de Safari, jellyfin-web tentait la lecture
    // directe du MKV et restait sur son indicateur de chargement : ce n'est pas ce que voit un Mac ou un iPhone.
    await ctx.addInitScript(() => {
      const orig = HTMLMediaElement.prototype.canPlayType;
      HTMLMediaElement.prototype.canPlayType = function (t) {
        return /matroska/i.test(String(t)) ? "" : orig.call(this, t);
      };
    });
  }
  if (PLAYER[player].viaIntent) {
    // Une seule fois par contexte : le lecteur serveur réécrit lui-même l'intention quand il recharge la page.
    await ctx.addInitScript(
      ({ itemId, server }) => {
        try {
          if (sessionStorage.getItem("bench:intent")) return;
          sessionStorage.setItem("bench:intent", "1");
          sessionStorage.setItem("cine:player-reload-intent", JSON.stringify({ itemId, title: "", resumeAt: 0, ...(server ? { server: true } : {}) }));
        } catch {}
      },
      { itemId: file.jfId, server: PLAYER[player].viaIntent.server },
    );
  }
  if (isLaterna(player)) {
    await ctx.addInitScript(() => {
      try {
        sessionStorage.setItem("cine:onboarding-skipped", String(Date.now()));
      } catch {}
    });
  }
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e.message).slice(0, 160)));
  return { ctx, page, errors };
}
/** Ouvre le film depuis sa fiche et attend la première image : la mesure d'ouverture. */
// `anywhere` : la position d'ouverture n'est pas ce qui est mesuré (changement de piste). La lecture précédente peut
// avoir réécrit sa position après la remise à zéro : le film reprend alors au milieu, et exiger le début le comptait
// comme une ouverture ratée (23/12/2026, deux fois).
async function openAndPlay(browser, profile, player, state, file, anywhere = false) {
  await resetItem(file.jfId);
  const P = PLAYER[player];
  const { ctx, page, errors } = await newPlayerPage(browser, player, state, file);
  if (P.viaIntent) {
    await P.openPage(page, file);
    const res = await waitFirstFrame(page, 0, 90000, (f) => f[2] < 60);
    if (!res) await page.screenshot({ path: `/out/shots/${profile}-${player}-${file.key}-ouverture.png` }).catch(() => {});
    return { ctx, page, errors, res, why: res ? null : "pas d'image en 90 s" };
  }
  const btn = await P.openPage(page, file);
  const box = await stableBox(btn);
  if (!box) {
    await page.screenshot({ path: `/out/shots/${profile}-${player}-${file.key}-bouton.png` }).catch(() => {});
    return { ctx, page, errors, res: null, why: "bouton Lire absent" };
  }
  // Le cinéma (ou jellyfin-web) a fini de se monter : une seconde de calme avant l'appui.
  await sleep(1000);
  const t0 = await clickAt(page, box.x + box.width / 2, box.y + box.height / 2);
  const res = await waitFirstFrame(page, t0, 90000, (f) => anywhere || f[2] < 60);
  if (!res) await page.screenshot({ path: `/out/shots/${profile}-${player}-${file.key}-ouverture.png` }).catch(() => {});
  return { ctx, page, errors, res, why: res ? null : "pas d'image en 90 s" };
}
async function closeAll(o, player) {
  try {
    await PLAYER[player].close(o.page);
  } catch {}
  await o.ctx.close().catch(() => {});
  await waitNoEncode();
}

// ---------- étapes ----------
async function stepOpen(browser, profile, state, file) {
  // Un passage d'échauffement par lecteur, non compté : le fichier entre dans le cache disque de la
  // machine et les deux lecteurs partent du même état.
  for (const player of PLAYERS) {
    const o = await openAndPlay(browser, profile, player, state[player], file);
    if (o.res) await playFor(o.page, 3).catch(() => {});
    write({ step: "open-warmup", profile, player, file: file.key, res: o.res, why: o.why, sessions: await sessions() });
    await closeAll(o, player);
  }
  for (let rep = 0; rep < OPEN_REPS; rep++) {
    const order = rep % 2 === 0 ? PLAYERS : [...PLAYERS].reverse();
    for (const player of order) {
      const o = await openAndPlay(browser, profile, player, state[player], file);
      let sess = null;
      if (o.res) {
        await playFor(o.page, 2).catch(() => {});
        if (rep === 0) sess = await sessions();
      }
      write({ step: "open", profile, player, file: file.key, rep, res: o.res, why: o.why, errors: o.errors.slice(0, 5), sessions: sess });
      log(profile, player, file.key, "ouverture", rep, o.res ? `${o.res.firstFrameMs} ms` : o.why);
      await closeAll(o, player);
    }
  }
}

async function clickBar(page, player, frac) {
  const P = PLAYER[player];
  await P.showControls(page);
  const box = await stableBox(P.bar(page), 2000);
  if (!box) return null;
  return clickAt(page, box.x + box.width * frac, box.y + box.height / 2);
}
/** Un saut : premier rappel d'image en rupture avec la lecture continue (> 3 s d'écart), puis l'horloge qui avance de 0,5 s. */
async function oneSeek(page, player, frac, target) {
  const before = await lastFrame(page);
  const t0 = await clickBar(page, player, frac);
  if (t0 == null) return { why: "barre absente" };
  const pre = before.f;
  const until = Date.now() + 60000;
  let first = null;
  while (Date.now() < until) {
    const s = await benchState(page);
    const fr = s.frames.filter((f) => f[0] > t0 && big(f));
    if (!first) {
      first = fr.find((f) => {
        if (!pre || f[1] !== pre[1]) return Math.abs(f[2] - target) < 90;
        const expected = pre[2] + (f[0] - pre[0]) / 1000;
        // Une image près de la cible (le clic sur la barre tombe à moins de 90 s : la géométrie du curseur décale l’arrivée, et un pixel
        // vaut ~4 s d'un film de deux heures), en rupture avec la lecture continue.
        return Math.abs(f[2] - expected) > 3 && Math.abs(f[2] - target) < 90;
      });
    }
    if (first) {
      const adv = fr.find((f) => f[1] === first[1] && f[0] > first[0] && f[2] >= first[2] + 0.5);
      if (adv) return { firstFrameMs: Math.round(first[0] - t0), playingMs: Math.round(adv[0] - t0), fromMedia: pre?.[2] ?? null, toMedia: first[2] };
    }
    await sleep(50);
  }
  return first ? { firstFrameMs: Math.round(first[0] - t0), playingMs: null, fromMedia: pre?.[2] ?? null, toMedia: first[2] } : { why: "pas d'image en 60 s" };
}
async function stepSeek(browser, profile, state, file) {
  const plan = seekPlan(file);
  for (const player of PLAYERS) {
    const o = await openAndPlay(browser, profile, player, state[player], file);
    if (!o.res) {
      write({ step: "seek", profile, player, file: file.key, why: o.why });
      await closeAll(o, player);
      continue;
    }
    await playFor(o.page, 5);
    for (const s of plan) {
      const r = await oneSeek(o.page, player, s.target / file.durationS, s.target);
      write({ step: "seek", profile, player, file: file.key, ...s, res: r });
      log(profile, player, file.key, "saut", s.i, s.kind, r.firstFrameMs ?? r.why);
      if (r.why === "barre absente") await o.page.screenshot({ path: `/out/shots/${profile}-${player}-${file.key}-barre.png` }).catch(() => {});
      await playFor(o.page, 1.5, 15000);
    }
    write({ step: "seek-sessions", profile, player, file: file.key, sessions: await sessions(), errors: o.errors.slice(0, 5) });
    await closeAll(o, player);
  }
}

async function stepAudio(browser, profile, state, file) {
  for (const player of PLAYERS) {
    const o = await openAndPlay(browser, profile, player, state[player], file, true);
    if (!o.res) {
      write({ step: "audio", profile, player, file: file.key, why: o.why });
      await closeAll(o, player);
      continue;
    }
    await playFor(o.page, 5);
    let curVid = o.res.vid;
    for (let k = 0; k < AUDIO_SWITCHES; k++) {
      const rows = await PLAYER[player].audioRows(o.page);
      // Laterna marque la piste en cours (`data-option-on`). Le menu de jellyfin-web ne la marque pas de
      // façon lisible dans WebKit : la piste par défaut est la première des deux fichiers qui changent de
      // piste (A, D), et le k-ième changement prend la suivante, en boucle.
      const target = player === "jellyfin" ? (rows?.length > 1 ? rows[(k + 1) % rows.length] : null) : (rows?.find((r) => !r.on) ?? null);
      if (!target) {
        write({ step: "audio", profile, player, file: file.key, k, why: rows ? "aucune autre piste" : "menu absent", rows });
        await o.page.screenshot({ path: `/out/shots/${profile}-${player}-${file.key}-audio.png` }).catch(() => {});
        await o.page.keyboard.press("Escape").catch(() => {});
        break;
      }
      const t0 = await clickAt(o.page, target.x, target.y);
      // Fin : une remise à zéro de l'élément (ou un nouvel élément, un saut, un changement de piste
      // native), puis une image et l'horloge qui avance de 0,5 s.
      const until = Date.now() + 60000;
      let res = null;
      let resetAt = null;
      while (Date.now() < until && !res) {
        const s = await benchState(o.page);
        const ev = s.events.find((e) => e[0] > t0 && ["emptied", "loadstart", "seeking", "audiotrackchange"].includes(e[2]));
        const fr = s.frames.filter((f) => f[0] > t0 && big(f));
        const newEl = fr.find((f) => f[1] !== curVid);
        if (ev && !resetAt) resetAt = ev;
        const after = resetAt ? fr.filter((f) => f[0] > resetAt[0]) : newEl ? fr.filter((f) => f[1] === newEl[1]) : [];
        if (after.length) {
          const adv = after.find((f) => f[1] === after[0][1] && f[2] >= after[0][2] + 0.5);
          if (adv) res = { firstFrameMs: Math.round(after[0][0] - t0), playingMs: Math.round(adv[0] - t0), reset: resetAt?.[2] ?? "nouvel élément" };
        }
        await sleep(50);
      }
      if (!res) res = { why: resetAt ? "pas de reprise en 60 s" : "aucune coupure vue (changement sans remise à zéro ?)" };
      curVid = (await lastFrame(o.page)).f?.[1] ?? curVid;
      write({ step: "audio", profile, player, file: file.key, k, to: target.label, res, sessions: await sessions() });
      log(profile, player, file.key, "piste", k, res.playingMs ?? res.why);
      await playFor(o.page, 2, 15000);
    }
    write({ step: "audio-sessions", profile, player, file: file.key, sessions: await sessions(), errors: o.errors.slice(0, 5) });
    await closeAll(o, player);
  }
}

async function stepSustain(browser, profile, state, file) {
  for (const player of PLAYERS) {
    const o = await openAndPlay(browser, profile, player, state[player], file);
    if (!o.res) {
      write({ step: "sustain", profile, player, file: file.key, why: o.why });
      await closeAll(o, player);
      continue;
    }
    await playFor(o.page, 5);
    const sess0 = await sessions();
    const a = sample();
    const startMedia = (await lastFrame(o.page)).f?.[2] ?? null;
    let othersMax = sess0.othersPlaying;
    let othersTranscodingMax = sess0.othersTranscoding;
    let sessMid = null;
    const until = Date.now() + SUSTAIN_S * 1000;
    let k = 0;
    while (Date.now() < until) {
      await sleep(Math.min(30000, until - Date.now()));
      const s = await sessions();
      othersMax = Math.max(othersMax, s.othersPlaying);
      othersTranscodingMax = Math.max(othersTranscodingMax, s.othersTranscoding);
      if (k++ === 1) sessMid = s;
    }
    const b = sample();
    const endMedia = (await lastFrame(o.page)).f?.[2] ?? null;
    const d = delta(a, b);
    write({ step: "sustain", profile, player, file: file.key, delta: d, playedS: startMedia != null && endMedia != null ? endMedia - startMedia : null, sessions: sessMid ?? sess0, othersMax, othersTranscodingMax, errors: o.errors.slice(0, 5) });
    log(profile, player, file.key, "continu", `${d.seconds.toFixed(0)} s, joué ${(endMedia - startMedia).toFixed(0)} s, ${d.energyJ.pkg.toFixed(0)} J`);
    await closeAll(o, player);
  }
}

async function stepIdle(label) {
  // Référence à vide : aucun navigateur ouvert, rien du banc ne joue.
  const s0 = await sessions();
  const a = sample();
  await sleep(IDLE_S * 1000);
  const b = sample();
  const s1 = await sessions();
  const d = delta(a, b);
  write({ step: "idle", label, delta: d, othersPlaying: Math.max(s0.othersPlaying, s1.othersPlaying), othersTranscoding: Math.max(s0.othersTranscoding, s1.othersTranscoding) });
  log("à vide", label, `${(d.energyJ.pkg / d.seconds).toFixed(1)} W`);
}

// ---------- déroulé ----------
fs.mkdirSync("/out/shots", { recursive: true });
await testLogin();
write({ step: "meta", seed: SEED, files: FILES.map((f) => ({ key: f.key, spec: f.spec, durationS: f.durationS })), plans: Object.fromEntries(FILES.map((f) => [f.key, seekPlan(f)])) });
if (STEPS.includes("idle")) await stepIdle("début");
const DEFS = {
  chromium: { type: chromium, launch: { args: ["--autoplay-policy=no-user-gesture-required"] } },
  webkit: { type: webkit, launch: {} },
};
for (const profile of PROFILES) {
  const browser = await DEFS[profile].type.launch(DEFS[profile].launch);
  write({ step: "browser", profile, version: browser.version() });
  const state = {};
  for (const player of PLAYERS) state[player] = await loginState(browser, isLaterna(player) ? "laterna" : player);
  for (const file of FILES) {
    if (STEPS.includes("open")) await stepOpen(browser, profile, state, file);
    if (STEPS.includes("seek")) await stepSeek(browser, profile, state, file);
    if (STEPS.includes("audio") && file.audio) await stepAudio(browser, profile, state, file);
    if (STEPS.includes("sustain")) await stepSustain(browser, profile, state, file);
  }
  // Laterna : la déconnexion rend l'appareil Jellyfin inscrit à la connexion.
  for (const player of PLAYERS.filter(isLaterna)) {
    const ctx = await browser.newContext({ storageState: state[player] });
    await ctx.request.post(`${LAT}/api/auth/logout`, { headers: { Origin: LAT } }).catch(() => {});
    await ctx.close();
  }
  await browser.close();
}
if (STEPS.includes("idle")) await stepIdle("fin");
log("fini");
