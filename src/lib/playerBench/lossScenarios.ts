/**
 * Les simulations de perte de source (« Tests divers », lot P) : un toucher, un essai, un relevé.
 *
 * Trois familles. Celles qui **cherchent** la perte réelle (ouvertures, sauts rapprochés, sauts dans le
 * chargé) ferment le film dès la première : WebKit ferme toutes les pages à la troisième mort de son
 * processus vidéo en trente secondes, d'où aussi le repos entre deux essais. Celles qui la **provoquent**
 * laissent au contraire le lecteur agir, et disent s'il est revenu au bon endroit. Un essai seul ne prouve
 * rien : le bras est tiré au sort par blocs de deux et n'est montré qu'à la fin.
 */
import { traceRecent } from "../webcodecs/trace";
import type { BenchBridge } from "./bridge";
import { LossProbe, type LossReport } from "./lossProbe";
import { clearRunning, noteRealLoss } from "./lossMemory";
import type { BenchDeps, BenchItem, CheckResult, ItemResult } from "./runner";

export type LossScenario = "ouvertures" | "rafale" | "saut-unique" | "sauts-charges" | "reprise";
export type SimulatedLoss = "rechargement" | "rechargement-apres-saut" | "rechargement-en-pause" | "erreur-decodage" | "tampons-retires";

export interface LossTrial {
  scenario: LossScenario;
  simulated?: SimulatedLoss;
}

const SAMPLE_MS = 250;
const TRIAL_MAX_MS = 120_000;
const OPEN_TIMEOUT_MS = 30_000;
const OPENINGS = 4;
const OPENING_WATCH_MS = 22_000;
const AFTER_SEEKS_MS = 12_000;
const RECOVERY_MS = 25_000;
/** Une reprise tombe un peu avant ou après l'endroit quitté : l'image clé, et le temps de rouvrir. */
const RECOVERY_TOLERANCE_S = 4;

/** L'essai s'arrête : perte constatée, page cachée, durée dépassée. Ce n'est pas un échec du banc. */
class TrialOver extends Error {}

/** Provoquer la perte sur l'élément, comme le navigateur le ferait. Rend faux si rien n'a pu être fait. */
export async function simulateLoss(video: HTMLVideoElement, kind: SimulatedLoss, sleep: (ms: number) => Promise<void>): Promise<boolean> {
  if (kind === "rechargement" || kind === "rechargement-apres-saut" || kind === "rechargement-en-pause") {
    const playing = !video.paused;
    // `load()` seul, sans réécrire la position : elle vaut 0 après la vraie perte, et c'est ce zéro que le
    // lecteur doit savoir ignorer. WebKit relance ensuite la lecture lui-même.
    video.load();
    if (playing) void video.play().catch(() => {});
    return true;
  }
  const source = (video as unknown as { srcObject: MediaSource | null }).srcObject;
  if (!source || !("sourceBuffers" in source)) return false;
  for (let i = 0; i < 100 && Array.from(source.sourceBuffers).some((b) => b.updating); i++) await sleep(20);
  if (source.readyState === "closed") return false;
  if (kind === "erreur-decodage") source.endOfStream("decode");
  else for (const buffer of Array.from(source.sourceBuffers)) source.removeSourceBuffer(buffer);
  return true;
}

export async function runLossTrial(item: BenchItem, trial: LossTrial, deps: BenchDeps): Promise<ItemResult> {
  const startedAt = deps.now();
  const checks: CheckResult[] = [];
  const probe = new LossProbe(deps.now);
  const step = (text: string) => deps.progress(0, text);
  let openMs: number | null = null;
  let path: string | null = null;
  let duration = 0;
  let outcome = "allé au bout, aucune perte";
  /** Un essai qui cherche la perte réelle s'arrête à la première ; une reprise simulée la traverse. */
  const seeking = trial.scenario !== "reprise";

  const live = (): BenchBridge | null => {
    const bridge = deps.bridge();
    return bridge && bridge.itemId === item.itemId ? bridge : null;
  };
  const guard = () => {
    if (deps.cancelled()) throw new TrialOver("arrêté à la main");
    if (deps.hidden?.()) throw new TrialOver("page cachée : essai sans valeur");
    if (deps.now() - startedAt > TRIAL_MAX_MS) throw new TrialOver("durée maximale atteinte");
    if (seeking && probe.firstLoss()) throw new TrialOver("source perdue");
  };
  const tick = async (ms = SAMPLE_MS) => {
    guard();
    probe.follow(live()?.media() ?? null);
    probe.sample();
    await deps.sleep(ms);
    guard();
  };
  const watch = async (ms: number) => {
    for (const end = deps.now() + ms; deps.now() < end; ) await tick();
  };
  const open = async () => {
    const at = deps.now();
    deps.open(item);
    for (;;) {
      await tick(100);
      const bridge = live();
      const media = bridge?.media();
      if (bridge?.error()) throw new TrialOver(`erreur affichée : ${bridge.error()}`);
      if (bridge?.ready() && media && media.readyState >= 2) {
        path = bridge.path();
        duration = bridge.duration();
        if (media.paused) {
          await media.play().catch(() => {});
          // Le navigateur veut un geste : la question le porte, et son attente n'est pas celle du lecteur.
          if (media.paused) await deps.ask({ id: "tap", kind: "tap", onTap: () => void live()?.media()?.play().catch(() => {}) });
        }
        const took = deps.now() - at;
        openMs ??= took;
        probe.mark(`ouvert en ${Math.round(took)} ms, chemin ${path ?? "?"}`);
        return;
      }
      if (deps.handedOver?.(item.itemId)) throw new TrialOver("confié au lecteur serveur à l'ouverture");
      if (deps.now() - at > OPEN_TIMEOUT_MS) throw new TrialOver("jamais ouvert");
    }
  };
  const seek = (target: number, why: string) => {
    const bridge = live();
    if (!bridge) throw new TrialOver("le lecteur natif s'est fermé");
    probe.mark(`${why} vers ${target.toFixed(1)} s`);
    bridge.seek(Math.max(0, target));
  };
  const head = () => live()?.media()?.currentTime ?? 0;

  try {
    if (deps.handedOver?.(item.itemId)) throw new TrialOver("film déjà confié au lecteur serveur : recharger l'app avant de le rejouer");
    probe.armWitness();
    step("ouverture");
    await open();
    if (trial.scenario === "ouvertures") {
      for (let n = 1; ; n++) {
        step(`ouverture ${n} sur ${OPENINGS}`);
        await watch(OPENING_WATCH_MS);
        if (n === OPENINGS) break;
        probe.mark("fermeture voulue");
        // Débranché d'abord : la fermeture demandée n'est pas une perte.
        probe.detach();
        deps.close();
        await deps.sleep(1500);
        await open();
      }
    } else if (trial.scenario === "rafale" || trial.scenario === "saut-unique") {
      step("sauts, puis attente");
      await watch(8000);
      const from = head();
      if (trial.scenario === "rafale") {
        for (let n = 1; n <= 5; n++) {
          seek(from - 10 * n, `saut ${n}`);
          await watch(1000);
        }
      } else {
        // Le même instant et la même arrivée que le dernier saut de la rafale : seul leur nombre change.
        await watch(4000);
        seek(from - 50, "saut unique");
        await watch(1000);
      }
      await watch(AFTER_SEEKS_MS);
    } else if (trial.scenario === "sauts-charges") {
      step("sauts dans le chargé");
      await watch(8000);
      for (let n = 1; n <= 8; n++) {
        seek(head() + 5, `saut chargé ${n}`);
        await watch(5000);
      }
    } else {
      await recovery(trial.simulated ?? "rechargement");
    }
  } catch (error) {
    outcome = error instanceof Error ? error.message : String(error);
    if (!(error instanceof TrialOver)) checks.push({ id: "essai interrompu", verdict: "fail", detail: outcome });
  }

  async function recovery(kind: SimulatedLoss): Promise<void> {
    step("perte simulée");
    await watch(6000);
    const media = live()?.media();
    if (!media) throw new TrialOver("aucun élément média");
    let expected = media.currentTime;
    const paused = kind === "rechargement-en-pause";
    if (paused) {
      media.pause();
      await watch(500);
      expected = media.currentTime;
    }
    if (kind === "rechargement-apres-saut") {
      // Le cas du 24/12/2026 : la perte arrive avant que le dernier saut ait abouti. C'est sa cible qui compte.
      for (let n = 1; n <= 3; n++) {
        expected = Math.max(0, expected - 30);
        seek(expected, `saut ${n}`);
        await tick(n < 3 ? 400 : 100);
      }
    }
    probe.mark(`perte simulée : ${kind}`);
    if (!(await simulateLoss(media, kind, deps.sleep))) {
      checks.push({ id: "perte simulée", verdict: "skip", detail: "ce navigateur ne montre pas sa source : rien à provoquer" });
      return;
    }
    const lostAt = deps.now();
    const back = () => {
      const bridge = live();
      const now = bridge?.media();
      // Une seconde de patience : juste après la perte, le lecteur se dit encore prêt sur son ancien pipeline.
      return !!bridge && !!now && deps.now() - lostAt > 1000 && bridge.ready() && now.readyState >= 2 && !now.seeking && Math.abs(now.currentTime - expected) < RECOVERY_TOLERANCE_S + (paused ? 0 : (deps.now() - lostAt) / 1000);
    };
    let gone = false;
    while (deps.now() - lostAt < RECOVERY_MS && !back()) {
      gone ||= deps.handedOver?.(item.itemId) ?? false;
      if (gone) break;
      await tick(100);
    }
    const ms = Math.round(deps.now() - lostAt);
    const at = head();
    if (gone) {
      outcome = "passé au lecteur serveur";
      checks.push({ id: "reprise", verdict: "fail", ms, detail: `passé au lecteur serveur au bout de ${ms} ms au lieu de reconstruire sur place` });
    } else if (!back()) {
      outcome = "jamais revenu";
      checks.push({ id: "reprise", verdict: "fail", ms, detail: `jamais revenu en ${RECOVERY_MS / 1000} s (attendu ${expected.toFixed(1)} s, tête à ${at.toFixed(1)} s)` });
    } else {
      outcome = "reconstruit sur place";
      checks.push({ id: "reprise", verdict: "ok", ms, detail: `revenu à ${at.toFixed(1)} s en ${ms} ms (attendu ${expected.toFixed(1)} s)` });
      if (paused && live()?.media()?.paused === false) {
        checks.push({ id: "pause", verdict: "fail", detail: "le film était en pause, il est reparti seul" });
      }
      await watch(4000);
    }
  }

  const report = probe.stop();
  // Une perte que rien n'a demandée, dans n'importe quel scénario : le navigateur a droit à son repos.
  if (report.losses.some((loss) => loss.origin !== "page") && trial.simulated !== "erreur-decodage" && trial.simulated !== "tampons-retires") noteRealLoss();
  clearRunning();
  if (seeking) checks.push(...readTrial(report, outcome));
  else if (checks.length === 0) checks.push({ id: "reprise", verdict: "skip", detail: outcome });
  return {
    itemId: item.itemId,
    title: item.title,
    verdict: checks.some((c) => c.verdict === "fail") ? "fail" : checks.some((c) => c.verdict === "warn") ? "warn" : checks.every((c) => c.verdict === "skip") ? "skip" : "ok",
    path,
    openMs,
    durationSeconds: duration,
    audioTracks: 0,
    subtitleTracks: 0,
    elapsedMs: deps.now() - startedAt,
    checks,
    facts: { essai: "perte-source", ...trial, outcome, resumeAt: item.resumeAt ?? 0, ...report, trace: traceRecent(30_000, 120).join(" | ").slice(-12_000) },
  };
}

/** Ce que le relevé permet de dire, sans plus : la cause d'une mort du processus vidéo ne se lit pas d'une page. */
function readTrial(report: LossReport, outcome: string): CheckResult[] {
  const loss = report.losses.find((l) => l.origin !== "page");
  if (!loss) {
    return [{ id: "source gardée", verdict: outcome.startsWith("allé au bout") ? "ok" : "skip", detail: outcome }];
  }
  const witness = !report.webgl.available
    ? "témoin WebGL absent"
    : report.webgl.lostAt.some((at) => Math.abs(at - loss.at) < 500)
      ? "témoin WebGL perdu au même instant : le processus vidéo du navigateur est mort"
      : "témoin WebGL intact";
  const what = loss.origin === "navigateur" ? "rechargée par le navigateur, sans erreur" : `erreur ${loss.errorCode} de l'élément`;
  return [{ id: "source perdue", verdict: "fail", ms: loss.at, detail: `${what}, ${(loss.at / 1000).toFixed(1)} s après le début, tête à ${loss.lastTime.toFixed(1)} s ; ${witness} ; heure à chercher dans les rapports de l'appareil : ${loss.clock}` }];
}
