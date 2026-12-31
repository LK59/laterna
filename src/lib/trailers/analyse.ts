import { spawn } from "node:child_process";

/**
 * Ce qu'une bande-annonce a de gênant pour la bannière, lu une fois à son arrivée (DECISIONS.md §218) :
 *
 * - **le carton de classification** (l'écran vert américain) et le noir qui l'entoure : `start` dit où
 *   le film commence vraiment ;
 * - **les bandes noires gravées dans le fichier** : beaucoup de bandes-annonces en 2.39 sont publiées
 *   en 16:9. `bars` dit la part de la hauteur que prend chaque bande, et la bannière les place hors de
 *   l'écran — sans elle, un bandeau noir coupait le haut de l'accueil.
 *
 * Sur le serveur et non dans le navigateur : le carton devait sinon défiler en accéléré derrière
 * l'affiche à chaque lecture, et la bande ne se connaît qu'après plusieurs plans.
 */
export interface TrailerFacts {
  /** La première image du film, en secondes. */
  start: number;
  /** Chaque bande noire, en part de la hauteur (0 : aucune). */
  bars: number;
}

export type OpeningKind = "black" | "card" | "green" | "scene";

/**
 * Une image du début : noire, le carton (un aplat vert très uniforme avec des lettres claires), du
 * vert sans lettres (le carton qui apparaît ou s'efface), ou le film. Une forêt n'est pas un aplat.
 */
export function classifyOpening(rgb: Uint8Array): OpeningKind {
  let green = 0;
  let lettering = 0;
  let dark = 0;
  const bins = new Uint32Array(16);
  const count = rgb.length / 3;
  for (let i = 0; i < rgb.length; i += 3) {
    const r = rgb[i];
    const g = rgb[i + 1];
    const b = rgb[i + 2];
    if (Math.max(r, g, b) < 24) dark++;
    if (r > 145 && b > 145 && g > 145 && g - Math.min(r, b) < 65) lettering++;
    if (g > 28 && Math.max(r, b) < g * 0.6) {
      green++;
      bins[g >> 4]++;
    }
  }
  if (dark > count * 0.975) return "black";
  let uniform = 0;
  for (let i = 1; i < bins.length; i++) uniform = Math.max(uniform, bins[i] + bins[i - 1]);
  if (green > count * 0.6 && uniform > count * 0.42) return lettering > count * 0.003 ? "card" : "green";
  return "scene";
}

const OPENING_FPS = 8;
const OPENING_SECONDS = 16;
/** Sans carton, seul un court noir se saute : au-delà, c'est un choix de montage. */
const BLACK_SECONDS = 3;

/** Où le film commence, d'après la suite des images du début. */
export function openingEnd(kinds: readonly OpeningKind[], fps = OPENING_FPS): number {
  const first = kinds.indexOf("scene");
  if (first <= 0) return 0;
  const lead = kinds.slice(0, first);
  const card = lead.includes("card");
  if (!card && (lead.includes("green") || first > BLACK_SECONDS * fps)) return 0;
  // Un rien après l'image reconnue : le saut ne doit jamais retomber sur la dernière du carton.
  return Math.round((first / fps + 0.08) * 100) / 100;
}

const BARS_WIDTH = 80;
const BARS_HEIGHT = 180;

/**
 * La bande noire commune au haut et au bas, d'après des images grises de `width` × `height`.
 *
 * Les trois quarts des images doivent la porter : un logo de studio plein cadre ne l'annule pas, et
 * quelques plans sombres n'en inventent pas une.
 */
export function letterbox(frames: readonly Uint8Array[], width = BARS_WIDTH, height = BARS_HEIGHT): number {
  const found: number[] = [];
  for (const frame of frames) {
    const dark = (row: number) => {
      let sum = 0;
      for (let x = 0; x < width; x++) {
        const v = frame[row * width + x];
        if (v > 30) return false;
        sum += v;
      }
      return sum <= width * 9;
    };
    let top = 0;
    while (top < height && dark(top)) top++;
    if (top === height) continue; // une image noire ne dit rien
    let bottom = 0;
    while (bottom < height - top && dark(height - 1 - bottom)) bottom++;
    found.push(Math.min(top, bottom));
  }
  if (found.length < 4) return 0;
  found.sort((a, b) => a - b);
  const bar = found[Math.floor(found.length / 4)] / height;
  // Sous 3 %, un liseré ; au-delà de 20 %, un plan sombre plutôt qu'un format.
  return bar < 0.03 || bar > 0.2 ? 0 : Math.round((bar + 0.003) * 1000) / 1000;
}

/** Les images qu'un filtre d'ffmpeg rend, brutes — bornées en temps comme en taille. */
function rawFrames(args: string[], frameBytes: number, maxFrames: number): Promise<Uint8Array[]> {
  return new Promise((resolve) => {
    const frames: Uint8Array[] = [];
    let rest: Buffer = Buffer.alloc(0);
    const child = spawn("ffmpeg", ["-v", "quiet", "-nostdin", ...args, "-f", "rawvideo", "-"], { stdio: ["ignore", "pipe", "ignore"] });
    const timer = setTimeout(() => child.kill("SIGKILL"), 15_000);
    child.stdout.on("data", (chunk: Buffer) => {
      rest = rest.length ? Buffer.concat([rest, chunk]) : chunk;
      while (rest.length >= frameBytes && frames.length < maxFrames) {
        frames.push(new Uint8Array(rest.subarray(0, frameBytes)));
        rest = rest.subarray(frameBytes);
      }
      if (frames.length >= maxFrames) child.kill("SIGKILL");
    });
    const done = () => {
      clearTimeout(timer);
      resolve(frames);
    };
    child.once("error", done);
    child.once("close", done);
  });
}

/** Une analyse qui échoue ne prive de rien : la bande-annonce se lit telle quelle, depuis son début. */
export async function analyseTrailer(file: string): Promise<TrailerFacts> {
  const [opening, keyframes] = await Promise.all([
    // Le centre de l'image seulement : ni bandes noires, ni liseré autour du carton.
    rawFrames(
      ["-t", String(OPENING_SECONDS), "-i", file, "-an", "-vf", `fps=${OPENING_FPS},crop=iw*0.88:ih*0.68,scale=120:64`, "-pix_fmt", "rgb24"],
      120 * 64 * 3,
      OPENING_SECONDS * OPENING_FPS,
    ),
    rawFrames(
      ["-skip_frame", "nokey", "-i", file, "-an", "-vf", `scale=${BARS_WIDTH}:${BARS_HEIGHT}`, "-fps_mode", "passthrough", "-pix_fmt", "gray"],
      BARS_WIDTH * BARS_HEIGHT,
      400,
    ),
  ]);
  return { start: openingEnd(opening.map(classifyOpening)), bars: letterbox(keyframes) };
}
