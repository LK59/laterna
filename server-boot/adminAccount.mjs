// Le mot de passe du compte administrateur créé par l'assistant (DECISIONS.md §48) : son hachage,
// sa vérification, et sa réinitialisation hors de l'application.
//
// Un seul module pour les trois, lu par l'application (`src/lib/settings/setup.ts`) et par la
// commande `reset-admin-password.mjs` : une réinitialisation qui hacherait autrement que la
// connexion ne vérifie fabriquerait un mot de passe que personne ne peut plus saisir.

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const ADMIN_USER_KEY = "__ADMIN_USER";
export const ADMIN_HASH_KEY = "__ADMIN_PASSWORD_HASH";
export const MIN_ADMIN_PASSWORD = 8;

function scrypt(password, salt) {
  return crypto.scryptSync(password, salt, 32, { N: 16384, r: 8, p: 1 });
}

/** `scrypt$<sel>$<hachage>`, sel aléatoire de 16 octets. */
export function hashAdminPassword(password) {
  const salt = crypto.randomBytes(16);
  return `scrypt$${salt.toString("hex")}$${scrypt(password, salt).toString("hex")}`;
}

/** Comparaison à temps constant ; un hachage illisible ne vérifie rien. */
export function verifyAdminPassword(password, stored) {
  const [scheme, saltHex, hashHex] = String(stored ?? "").split("$");
  if (scheme !== "scrypt" || !saltHex || !hashHex) return false;
  const actual = scrypt(password, Buffer.from(saltHex, "hex"));
  const expected = Buffer.from(hashHex, "hex");
  return expected.length === actual.length && crypto.timingSafeEqual(actual, expected);
}

/**
 * La même vérification, hors de la boucle d'événements : `crypto.scrypt` tourne dans le pool de threads
 * de libuv (revue R3, §4). `scryptSync` gelait le serveur ~46 ms par essai — catalogue, relais de flux et
 * lecteur compris —, et depuis que tout nom en paie un (F42), des noms tirés au hasard suffisaient à
 * saturer la boucle. Mêmes paramètres, même résultat que `verifyAdminPassword`.
 */
export async function verifyAdminPasswordAsync(password, stored) {
  const [scheme, saltHex, hashHex] = String(stored ?? "").split("$");
  if (scheme !== "scrypt" || !saltHex || !hashHex) return false;
  const actual = await new Promise((resolve, reject) =>
    crypto.scrypt(password, Buffer.from(saltHex, "hex"), 32, { N: 16384, r: 8, p: 1 }, (err, key) => (err ? reject(err) : resolve(key)))
  );
  const expected = Buffer.from(hashHex, "hex");
  return expected.length === actual.length && crypto.timingSafeEqual(actual, expected);
}

/**
 * Pose un nouveau mot de passe directement dans la base, application arrêtée ou non (SQLite en WAL
 * accepte une seconde connexion). Le nom du compte est gardé, sauf si `user` en donne un. Rend le
 * nom du compte.
 */
export async function resetAdminPassword(dataDir, password, user) {
  return (await resetLocalAdmin(dataDir, password, user)).name;
}

/**
 * La même réinitialisation, qui ferme aussi les sessions du compte local — dans la même transaction
 * que le nouveau hachage. On réinitialise un mot de passe parce qu'on l'a oublié, ou parce qu'on le
 * croit connu d'un autre ; dans le second cas, un cookie volé restait valable sept jours après
 * (P5, remédiation de l'audit, 11/12/2026). `admin-password` (le changement dans l'application)
 * fermait déjà les autres sessions ; cette commande-ci annonçait qu'elle les laissait.
 *
 * Seules les sessions *locales* tombent : rangées sous le nom du compte (`adminSession.ts`) et sans
 * appareil Jellyfin. Un compte Jellyfin est rangé sous son identifiant, et un homonyme sans
 * identifiant porte son appareil — ni l'un ni l'autre n'est touché. Renommé par `--user`, l'ancien
 * nom perd aussi les siennes (elles étaient déjà refusées : `localAdminSessionAllowed`). Rend le nom
 * et le nombre de sessions fermées.
 */
export async function resetLocalAdmin(dataDir, password, user) {
  if (typeof password !== "string" || password.length < MIN_ADMIN_PASSWORD) {
    throw new Error(`le mot de passe doit faire au moins ${MIN_ADMIN_PASSWORD} caractères`);
  }
  const { default: Database } = await import("better-sqlite3");
  fs.mkdirSync(dataDir, { recursive: true });
  const db = new Database(path.join(dataDir, "cine.db"));
  try {
    db.pragma("journal_mode = WAL");
    db.exec(`CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`);
    const write = db.prepare(
      "INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, datetime('now')) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at"
    );
    const current = db.prepare("SELECT value FROM app_settings WHERE key = ?").get(ADMIN_USER_KEY)?.value;
    const name = user || current || "admin";
    // Une base neuve (l'application n'a jamais démarré) n'a pas de table de sessions, et une très
    // ancienne pas encore la colonne de l'appareil Jellyfin : sans elle, aucune session n'en porte.
    const columns = db.prepare("PRAGMA table_info(sessions)").all().map((c) => c.name);
    const closeFor = !columns.length
      ? null
      : db.prepare(
          columns.includes("jf_device")
            ? "DELETE FROM sessions WHERE user_id = ? AND jf_device IS NULL"
            : "DELETE FROM sessions WHERE user_id = ?"
        );
    let closedSessions = 0;
    db.transaction(() => {
      write.run(ADMIN_USER_KEY, name);
      write.run(ADMIN_HASH_KEY, hashAdminPassword(password));
      for (const owner of new Set([name, current].filter(Boolean))) {
        closedSessions += closeFor?.run(owner).changes ?? 0;
      }
    })();
    return { name, closedSessions };
  } finally {
    db.close();
  }
}
