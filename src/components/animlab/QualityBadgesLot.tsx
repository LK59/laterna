"use client";

import { useMemo, useState, type ReactNode } from "react";
import type { CinemaMoviesPayload } from "@/app/api/cinema/movies/route";
import { tmdbResize } from "@/lib/images";
import { qualityBadges } from "@/lib/videoQuality";

/**
 * Lot K — les pastilles de qualité (26/12/2026). Des styles à comparer sur l'appareil qu'on tient, sur de
 * vrais visuels du catalogue, avant de toucher à `QualityBadges` : « 4K » et « Dolby Vision » ont aujourd'hui
 * exactement le même contour gris que « 720p », et un film sans pastille ne dit pas qu'il est en Full HD.
 *
 * Pas d'or, qui dit ce qui est « à moi » (`design-tokens.test.ts`) — sauf Faisceau, à l'essai : l'adopter changerait la règle. Et des plaques qui évoquent les marques
 * sans copier leurs logos : ils sont déposés, et ce dépôt est public.
 */
type LabMovie = CinemaMoviesPayload["recentlyAdded"][number];
type Style = "platine" | "capsule" | "signature" | "hybride" | "titane" | "faisceau" | "reflet" | "hybride-reflet" | "champagne" | "nacre" | "grave";
type Tone = "clair" | "satine" | "sombre";

const STYLES: { id: Style; name: string; hint: string }[] = [
  { id: "platine", name: "A · Platine", hint: "« 4K » en métal clair, le reste en verre sombre à fin liseré." },
  { id: "capsule", name: "B · Capsule", hint: "Une seule capsule de verre, gravée et divisée." },
  { id: "signature", name: "C · Signature", hint: "Aucun cadre : seulement la typographie." },
  { id: "hybride", name: "D · Hybride", hint: "« 4K » en métal, « Dolby Vision » et « HDR » sans cadre, « Full HD » garde sa pastille." },
  { id: "titane", name: "E · Titane", hint: "Du métal sombre brossé, texte clair." },
  { id: "faisceau", name: "F · Faisceau", hint: "Verre sombre et trait de lumière aux couleurs de Laterna." },
  { id: "reflet", name: "G · Reflet", hint: "Platine, et un éclat qui traverse le « 4K » une seule fois. Retouchez le bouton pour le rejouer." },
  { id: "hybride-reflet", name: "H · Hybride + reflet", hint: "Hybride, avec le même éclat unique. Retouchez le bouton pour le rejouer." },
  { id: "champagne", name: "I · Champagne", hint: "H, et un métal à peine chaud réservé aux films 4K en Dolby Vision." },
  { id: "nacre", name: "J · Nacre", hint: "H, avec un voile irisé très léger sur le métal." },
  { id: "grave", name: "K · Gravé", hint: "Le « 4K » découpé dans le métal : l'image du film passe à travers les lettres." },
];

/** La teinte du métal, pour D, H et leurs variantes : le premier essai était trop clair (26/12/2026). */
const TONES: { id: Tone; name: string }[] = [
  { id: "clair", name: "Clair" },
  { id: "satine", name: "Satiné" },
  { id: "sombre", name: "Sombre" },
];

const KIND: Record<string, string> = { "4K": "uhd", "Dolby Vision": "dv", HDR: "hdr", "Full HD": "std" };

/** Un style composé porte les classes de ses deux parties : Reflet n'est que Platine plus l'éclat. */
const CLASSES: Partial<Record<Style, string>> = {
  reflet: "alab-q-platine alab-q-glint",
  "hybride-reflet": "alab-q-hybride alab-q-glint",
  champagne: "alab-q-hybride alab-q-glint alab-q-champagne",
  nacre: "alab-q-hybride alab-q-glint alab-q-nacre",
  grave: "alab-q-hybride alab-q-grave",
};

/** Les pastilles d'aujourd'hui, plus « Full HD » là où elles se taisent. */
function labBadges(movie: LabMovie): string[] {
  const badges = qualityBadges(movie.quality);
  const height = movie.quality?.resolution ?? 0;
  return height >= 1080 && height < 2160 ? ["Full HD", ...badges] : badges;
}

/** Un film par cas, le premier trouvé : le catalogue n'a pas forcément les cinq. */
function examples(movies: readonly LabMovie[]): LabMovie[] {
  const seen = new Set<string>();
  const out: LabMovie[] = [];
  for (const movie of movies) {
    const key = labBadges(movie).join("+");
    if (!key || !movie.backdropUrl || seen.has(key)) continue;
    seen.add(key);
    out.push(movie);
  }
  const rank = (m: LabMovie) => (m.quality?.resolution ?? 0) * 10 + (m.quality?.dynamicRange === "DV" ? 2 : m.quality?.dynamicRange ? 1 : 0);
  return out.sort((a, b) => rank(b) - rank(a));
}

function Badges({ list, style, tone }: { list: string[]; style: Style; tone: Tone }) {
  return (
    <span className={`alab-q ${CLASSES[style] ?? `alab-q-${style}`} alab-q-tone-${tone}`}>
      {list.map((badge) => (
        <span key={badge} className={`alab-q-badge alab-q-${KIND[badge] ?? "low"}`}>
          <span>{badge}</span>
        </span>
      ))}
    </span>
  );
}

function Plate({ top, bottom, tone = "word" }: { top: string; bottom: string; tone?: "big" | "word" | "hdr" }) {
  return (
    <li className="alab-q-plate">
      <span className={`alab-q-top-${tone}`}>{top}</span>
      <span className="alab-q-under">{bottom}</span>
    </li>
  );
}

function Wall({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="rounded-2xl border border-white/8 bg-white/[0.06] px-4 py-3.5">
      <p className="mb-2.5 text-sm font-medium text-white">{title}</p>
      <ul className="grid grid-cols-3 gap-2">{children}</ul>
    </div>
  );
}

export function QualityBadgesLot({ movies }: { movies: readonly LabMovie[] }) {
  const [style, setStyle] = useState<Style>("hybride-reflet");
  const [tone, setTone] = useState<Tone>("satine");
  // Compte les appuis : la clé remonte les pastilles, donc rejoue l'éclat, même sur le style déjà choisi.
  const [replay, setReplay] = useState(0);
  const shown = useMemo(() => examples(movies), [movies]);
  return (
    <section className="space-y-4">
      <div className="flex flex-wrap gap-1.5">
        {STYLES.map((s) => (
          <button key={s.id} type="button" aria-pressed={style === s.id} className={`chip ${style === s.id ? "chip-on" : ""}`} onClick={() => { setStyle(s.id); setReplay((n) => n + 1); }}>
            {s.name}
          </button>
        ))}
      </div>
      <p className="text-sm text-muted">{STYLES.find((s) => s.id === style)?.hint}</p>
      {(CLASSES[style] ?? style).includes("hybride") && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="mr-1 text-xs text-subtle">Métal</span>
          {TONES.map((o) => (
            <button key={o.id} type="button" aria-pressed={tone === o.id} className={`chip ${tone === o.id ? "chip-on" : ""}`} onClick={() => setTone(o.id)}>
              {o.name}
            </button>
          ))}
        </div>
      )}
      {shown.length === 0 && <p className="text-sm text-muted">Chargement du catalogue…</p>}
      <ul className="grid gap-3 sm:grid-cols-2">
        {shown.map((movie) => (
          <li key={movie.jellyfinItemId} className="relative flex min-h-44 flex-col justify-end overflow-hidden rounded-2xl border border-white/8">
            {/* eslint-disable-next-line @next/next/no-img-element -- visuel du catalogue déjà dimensionné, comme les autres lots */}
            <img src={tmdbResize(movie.backdropUrl ?? "", "w780") ?? movie.backdropUrl ?? ""} alt="" className="absolute inset-0 h-full w-full object-cover" />
            <div className="absolute inset-0 bg-gradient-to-t from-ink via-ink/50 to-transparent" />
            <div className="relative space-y-1.5 p-4">
              <p className="line-clamp-1 font-display text-xl font-semibold text-white">{movie.title}</p>
              <div className="flex flex-wrap items-center gap-2 text-sm text-muted">
                <span>{movie.year}</span>
                <Badges key={replay} list={labBadges(movie)} style={style} tone={tone} />
              </div>
            </div>
          </li>
        ))}
      </ul>
      <h3 className="pt-2 font-display text-lg font-semibold text-white">Fenêtre « Détails »</h3>
      <p className="text-sm text-muted">Une plaque par technologie du fichier. Valeurs d&apos;exemple.</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <Wall title="Un film 4K">
          <Plate top="4K" bottom="Ultra HD" tone="big" />
          <Plate top="Dolby" bottom="Vision" />
          <Plate top="HDR10+" bottom="Dynamique" tone="hdr" />
          <Plate top="HEVC" bottom="10 bits" />
          <Plate top="Dolby" bottom="Atmos 7.1" />
          <Plate top="48" bottom="Mb/s" tone="big" />
        </Wall>
        <Wall title="Un film Full HD">
          <Plate top="1080" bottom="Full HD" tone="big" />
          <Plate top="H.264" bottom="AVC" />
          <Plate top="Dolby" bottom="Digital+ 5.1" />
        </Wall>
      </div>
    </section>
  );
}
