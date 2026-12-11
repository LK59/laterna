import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { resetAdminPassword, resetLocalAdmin } from "../../server-boot/adminAccount.mjs";

// P5 (remédiation de l'audit, 11/12/2026) : `reset-admin-password.mjs` remplaçait le mot de passe du
// compte de l'assistant et laissait ses sessions ouvertes — un cookie volé, la raison même d'une
// réinitialisation, survivait sept jours au nouveau mot de passe.

function base(withSessions = true) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cine-reset-l9b-"));
  const db = new Database(path.join(dir, "cine.db"));
  db.exec("CREATE TABLE app_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL DEFAULT (datetime('now')))");
  db.prepare("INSERT INTO app_settings (key, value) VALUES ('__ADMIN_USER', 'gerant')").run();
  if (withSessions) {
    db.exec("CREATE TABLE sessions (jti TEXT PRIMARY KEY, user_id TEXT NOT NULL, created_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL, device TEXT, jf_device TEXT)");
    const add = db.prepare("INSERT INTO sessions VALUES (?, ?, 0, 0, NULL, ?)");
    add.run("local-1", "gerant", null);
    add.run("local-2", "gerant", null);
    // Un compte Jellyfin : rangé sous son identifiant, et même homonyme (identifiant absent), il porte
    // son appareil Jellyfin — jamais une session du compte local.
    add.run("jf-1", "0123456789abcdef0123456789abcdef", "cine-app-x");
    add.run("jf-homonyme", "gerant", "cine-app-y");
    add.run("autre", "ancien-nom", null);
  }
  db.close();
  return dir;
}

function remaining(dir: string): string[] {
  const db = new Database(path.join(dir, "cine.db"), { readonly: true });
  const rows = db.prepare("SELECT jti FROM sessions ORDER BY jti").all() as { jti: string }[];
  db.close();
  return rows.map((r) => r.jti);
}

describe("P5 — la réinitialisation hors application ferme les sessions du compte local", () => {
  it("ferme les sessions locales du compte, et elles seules", async () => {
    const dir = base();
    const result = await resetLocalAdmin(dir, "nouveau-secret");
    expect(result).toEqual({ name: "gerant", closedSessions: 2 });
    expect(remaining(dir)).toEqual(["autre", "jf-1", "jf-homonyme"]);
  });

  it("renommé par --user : l'ancien nom et le nouveau perdent leurs sessions locales", async () => {
    const dir = base();
    const db = new Database(path.join(dir, "cine.db"));
    db.prepare("INSERT INTO sessions VALUES ('nouveau-1', 'patron', 0, 0, NULL, NULL)").run();
    db.close();
    const result = await resetLocalAdmin(dir, "nouveau-secret", "patron");
    expect(result).toEqual({ name: "patron", closedSessions: 3 });
    expect(remaining(dir)).toEqual(["autre", "jf-1", "jf-homonyme"]);
  });

  it("l'ancienne signature rend toujours le nom, et ferme aussi", async () => {
    const dir = base();
    expect(await resetAdminPassword(dir, "nouveau-secret")).toBe("gerant");
    expect(remaining(dir)).not.toContain("local-1");
  });

  it("une base sans table de sessions (premier lancement) ne fait pas échouer la réinitialisation", async () => {
    const dir = base(false);
    expect(await resetLocalAdmin(dir, "nouveau-secret")).toEqual({ name: "gerant", closedSessions: 0 });
  });

  it("un mot de passe refusé ne ferme rien", async () => {
    const dir = base();
    await expect(resetLocalAdmin(dir, "court")).rejects.toThrow();
    expect(remaining(dir)).toContain("local-1");
  });
});
