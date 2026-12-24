"use client";

import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { CinemaMovie } from "@/app/api/cinema/movies/route";
import { clearRunning, markRunning, nextArm, restLeft, takeInterrupted } from "@/lib/playerBench/lossMemory";
import type { LossTrial, SimulatedLoss } from "@/lib/playerBench/lossScenarios";
import { benchStore, startBench } from "@/lib/playerBench/store";

/**
 * Lot P — la source vidéo que Safari reprend en cours de film (enquête du 24/12/2026).
 *
 * En haut, les essais qui cherchent la vraie perte sur l'appareil touché ; en bas, ceux qui la provoquent
 * pour voir ce que le lecteur en fait. Le film se joue dans le vrai lecteur, sous le banc : rien n'est
 * rapporté à Jellyfin, et le relevé va dans `bench.log`.
 */

const SEARCH: { id: string; name: string; hint: string; pick: () => LossTrial }[] = [
  { id: "ouvertures", name: "Quatre ouvertures", hint: "1 min 45. L'essai de référence, à faire en premier : huit fois avant d'en tirer quoi que ce soit.", pick: () => ({ scenario: "ouvertures" }) },
  {
    id: "sauts",
    name: "Sauts rapprochés",
    hint: "35 s. Tire au sort cinq sauts de 10 s en arrière, ou un seul de 50 s ; le tirage n'est montré qu'à la fin.",
    pick: () => ({ scenario: nextArm("sauts", ["rafale", "saut-unique"]) }),
  },
  { id: "sauts-charges", name: "Sauts dans le chargé", hint: "55 s. Huit sauts de 5 s en avant : la panne propre à Safari 18.", pick: () => ({ scenario: "sauts-charges" }) },
];

const SIMULATED: { id: SimulatedLoss; name: string }[] = [
  { id: "rechargement", name: "Rechargée par Safari" },
  { id: "rechargement-apres-saut", name: "Rechargée après trois sauts" },
  { id: "rechargement-en-pause", name: "Rechargée pendant une pause" },
  { id: "erreur-decodage", name: "Erreur de décodage" },
  { id: "tampons-retires", name: "Tampons retirés" },
];

const label = (movie: CinemaMovie) =>
  `${movie.title}${movie.quality?.resolution ? ` · ${movie.quality.resolution >= 2160 ? "4K" : `${movie.quality.resolution}p`}` : ""}${movie.quality?.dynamicRange ? ` ${movie.quality.dynamicRange}` : ""}`;

function launchTrial(film: CinemaMovie, loss: LossTrial): void {
  if (restLeft() > 0) return;
  const startedAt = Date.now();
  const runId = `perte-${startedAt.toString(36)}`;
  // 30 % du film : passé le générique, et toujours le même endroit pour un film donné.
  const resumeAt = Math.round((film.runtimeMinutes ?? 40) * 60 * 0.3);
  markRunning({ runId, itemId: film.jellyfinItemId, title: film.title, scenario: loss.simulated ?? loss.scenario, startedAt });
  startBench({ runId, items: [{ itemId: film.jellyfinItemId, title: film.title, resumeAt }], depth: "quick", interactive: false, loss });
  if (benchStore.get().config?.runId !== runId) clearRunning();
}

export function SourceLossLot({ movies }: { movies: CinemaMovie[] }) {
  const [search, setSearch] = useState("");
  const [filmId, setFilmId] = useState("");
  const [rest, setRest] = useState(0);
  const [interrupted, setInterrupted] = useState<string | null>(null);
  const running = useSyncExternalStore(benchStore.subscribe, () => benchStore.get().phase === "running", () => false);

  // Les films 4K d'abord : c'est là que la perte a été vue.
  const shown = useMemo(() => {
    const wanted = search.trim().toLocaleLowerCase();
    return movies
      .filter((m) => !wanted || m.title.toLocaleLowerCase().includes(wanted))
      .sort((a, b) => Number((b.quality?.resolution ?? 0) >= 2160) - Number((a.quality?.resolution ?? 0) >= 2160))
      .slice(0, 100);
  }, [movies, search]);
  const film = shown.find((m) => m.jellyfinItemId === filmId) ?? shown[0] ?? null;

  useEffect(() => {
    const id = setInterval(() => setRest(restLeft()), 500);
    return () => clearInterval(id);
  }, []);

  // Un essai commencé et jamais fini : la page a été fermée sous lui. Dit à l'écran et au journal.
  useEffect(() => {
    if (benchStore.get().phase === "running") return;
    const trial = takeInterrupted();
    if (!trial) return;
    void fetch("/api/player/bench", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        kind: "item", runId: trial.runId, itemId: trial.itemId, title: trial.title, verdict: "fail",
        checks: [{ id: "page fermée", verdict: "fail", detail: "essai jamais terminé : la page a été fermée ou rechargée pendant l'essai" }],
        facts: { essai: "perte-source", scenario: trial.scenario, outcome: "page fermée", startedAt: new Date(trial.startedAt).toISOString() },
      }),
    }).catch(() => {});
    const id = setTimeout(() => setInterrupted(`${trial.title}, ${new Date(trial.startedAt).toLocaleTimeString("fr-FR")}`), 0);
    return () => clearTimeout(id);
  }, []);

  const launch = (loss: LossTrial) => {
    if (film && !running) launchTrial(film, loss);
  };
  const blocked = !film || running || rest > 0;

  return (
    <section className="space-y-5 rounded-2xl border border-white/8 bg-white/[0.03] p-4">
      <p className="text-sm text-muted">
        Safari ferme parfois la vidéo en cours de film, puis la rouvre vide. Ces essais jouent un vrai film dans le vrai lecteur et relèvent chaque événement. Gardez l&apos;écran allumé et la page devant vous ; un essai en 4K peut recevoir plusieurs centaines de mégaoctets.
      </p>
      {interrupted && <p className="text-sm text-warning">Essai interrompu : la page a été fermée ou rechargée ({interrupted}). C&apos;est noté au journal.</p>}
      <div className="flex flex-wrap gap-2">
        <input className="input min-w-0 flex-1" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Chercher un film" aria-label="Chercher un film" />
        <select className="select max-w-full" value={film?.jellyfinItemId ?? ""} onChange={(e) => setFilmId(e.target.value)} aria-label="Film">
          {shown.map((m) => <option key={m.jellyfinItemId} value={m.jellyfinItemId}>{label(m)}</option>)}
        </select>
      </div>
      {rest > 0 && <p className="text-sm text-warning">Source perdue : repos de {Math.ceil(rest / 1000)} s avant l&apos;essai suivant, sans quoi Safari peut fermer la page.</p>}
      <div className="space-y-3">
        <h4 className="text-sm font-semibold text-white">Chercher la vraie panne</h4>
        {SEARCH.map((s) => (
          <div key={s.id} className="flex items-start justify-between gap-4">
            <div className="min-w-0">
              <p className="text-sm text-white">{s.name}</p>
              <p className="mt-0.5 text-xs text-subtle">{s.hint}</p>
            </div>
            <button type="button" className="btn btn-primary btn-sm shrink-0" disabled={blocked} onClick={() => launch(s.pick())}>Lancer</button>
          </div>
        ))}
      </div>
      <div className="space-y-3">
        <h4 className="text-sm font-semibold text-white">Provoquer la panne et juger la reprise</h4>
        <p className="text-xs text-subtle">Environ 20 s. Dit si le lecteur revient au bon endroit, pas pourquoi Safari ferme la vidéo.</p>
        <div className="flex flex-wrap gap-2">
          {SIMULATED.map((s) => (
            <button key={s.id} type="button" className="chip" disabled={blocked} onClick={() => launch({ scenario: "reprise", simulated: s.id })}>{s.name}</button>
          ))}
        </div>
      </div>
    </section>
  );
}
