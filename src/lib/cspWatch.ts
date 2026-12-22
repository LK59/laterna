/**
 * Ce que la politique stricte des scripts refuserait (DECISIONS.md §204), ramassé dans la page et envoyé avec les
 * erreurs du navigateur (`scope: "client"`, `source: "csp"` dans `server.log`).
 *
 * Deux temps : un script en ligne est jugé pendant la lecture du HTML, bien avant que notre code tourne. Un petit
 * script, le premier du document, range donc les refus dans `window.__cineCsp` ; `ClientErrorListener` les vide
 * puis écoute la suite. Pas de `report-uri` : ce serait une adresse d'écriture de plus, ouverte à ce que n'importe
 * quelle extension provoque, alors que cette route a déjà ses bornes.
 */

export interface CspRefusal {
  /** La directive, `script-src-elem` pour un script. */
  d: string;
  /** `inline`, `eval`, ou l'adresse refusée. */
  b: string;
  /** Les premiers caractères du script refusé. */
  s: string;
  f: string;
  l: number;
}

declare global {
  interface Window {
    __cineCsp?: CspRefusal[] | null;
  }
}

/** Borné à vingt : une page dont tout serait refusé n'a rien de plus à apprendre au vingt et unième. */
export function cspWatchScript(): string {
  return `(function(){var q=window.__cineCsp=[];addEventListener("securitypolicyviolation",function(e){if(window.__cineCsp===q&&q.length<20)q.push({d:e.effectiveDirective,b:e.blockedURI,s:e.sample,f:e.sourceFile,l:e.lineNumber})})})()`;
}

/** Vingt refus distincts par page : au-delà, la page a dit ce qu'elle avait à dire (30 envois par minute et par compte). */
const MAX_PER_PAGE = 20;
const seen = new Set<string>();
let extensions = 0;

/** Vide les refus du début de page, puis écoute. Toutes les directives ; ceux d'une extension sont comptés, pas envoyés. */
export function watchCsp(report: (message: string) => void): () => void {
  const send = (r: CspRefusal) => {
    if (/^[a-z-]*extension/.test(r.b) || /^[a-z-]*extension:/.test(r.f)) {
      extensions += 1;
      return;
    }
    const message = `${r.d} refuserait ${r.b.split("?")[0] || "?"}${r.s ? ` « ${r.s} »` : ""}${r.f ? ` (${r.f.split("?")[0]}:${r.l})` : ""}`;
    if (seen.has(message) || seen.size >= MAX_PER_PAGE) return;
    seen.add(message);
    report(message);
  };
  const early = window.__cineCsp ?? [];
  window.__cineCsp = null;
  early.forEach(send);
  const onRefusal = (e: SecurityPolicyViolationEvent) =>
    send({ d: e.effectiveDirective, b: e.blockedURI, s: e.sample, f: e.sourceFile, l: e.lineNumber });
  window.addEventListener("securitypolicyviolation", onRefusal);
  return () => window.removeEventListener("securitypolicyviolation", onRefusal);
}

/**
 * Ce que l'observation a vu à l'ouverture, pour `startup.log` : sans cela, un appareil sans ligne `csp` peut être
 * un appareil sans refus ou un appareil que rien n'observe. `cspWatched` : nos scripts portent leur jeton et l'écoute
 * est en place.
 */
export function cspFacts(): { cspWatched?: boolean; cspRefused?: number; cspExtensions?: number } {
  // Dans sa garde : la mesure d'ouverture ne se perd pas pour elle.
  try {
    const nonced = [...document.querySelectorAll("script")].some((script) => Boolean(script.nonce));
    return { cspWatched: nonced && window.__cineCsp === null, cspRefused: seen.size, cspExtensions: extensions };
  } catch {
    return {};
  }
}

/** Pour les tests : chaque cas repart d'une page neuve. */
export function resetCspWatchForTests(): void {
  seen.clear();
  extensions = 0;
}
