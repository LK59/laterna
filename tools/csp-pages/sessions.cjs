// Lancé DANS l'instance jetable (`docker exec`) : deux sessions que seul son propre `cine.db` connaît — un
// administrateur sans jeton Jellyfin, et un visiteur de lien de partage. Rien n'est écrit chez Jellyfin.
// Rend les cookies sur la sortie standard ; run.sh les range dans un fichier effacé à la fin.
const { createHmac, randomBytes } = require("node:crypto");
const db = require("better-sqlite3")("/app/data/cine.db");
const now = Date.now();
const token = (payload) => {
  const jti = randomBytes(16).toString("base64url");
  const body = Buffer.from(JSON.stringify({ ...payload, jti })).toString("base64url");
  db.prepare("INSERT INTO sessions (jti, user_id, created_at, last_seen_at) VALUES (?, ?, ?, ?)").run(jti, payload.u, now, now);
  return `${body}.${createHmac("sha256", process.env.SESSION_SECRET).update(body).digest("base64url")}`;
};
const [film, itemId] = process.argv.slice(2);
const exp = now + 3600_000;
db.prepare(
  "INSERT OR REPLACE INTO shares (id, code, password_hash, kind, item_id, radarr_id, title, label, created_by, created_at, expires_at, jf_user_id) VALUES ('banc-csp', 'banccsp', 'x', 'movie', ?, ?, 'Banc', 'Banc', 'banc', ?, ?, '00000000000000000000000000000000')",
).run(itemId || "0".repeat(32), Number(film) || 1, now, exp);
console.log(JSON.stringify({
  admin: token({ u: "banc-csp", jfUser: "banc-csp", jfId: "0".repeat(32), role: "admin", exp }),
  share: token({ u: "partage:banc-csp", role: "share", sh: "banc-csp", exp }),
}));
