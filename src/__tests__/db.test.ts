import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";

// db.ts reads process.env.DATA_DIR at module-evaluation time, so it must be
// set before the module is first imported — use a dynamic import in beforeAll
// rather than a static top-level import.
const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "cine-db-test-"));

let db: typeof import("@/lib/db");

beforeAll(async () => {
  process.env.DATA_DIR = TMP_DIR;
  db = await import("@/lib/db");
  // Force schema creation
  db.getDb();
});

afterAll(() => {
  fs.rmSync(TMP_DIR, { recursive: true, force: true });
});

describe("watchlistDb", () => {
  it("upserts and reads back an item", () => {
    const item = db.watchlistDb.upsert({
      userId: "u1",
      mediaType: "movie",
      tmdbId: 100,
      tvdbId: null,
      title: "Inception",
      year: 2010,
      posterPath: "/poster.jpg",
      voteAverage: 8.5,
      status: "to_watch",
      note: null,
    });
    expect(item.title).toBe("Inception");
    expect(item.status).toBe("to_watch");

    const fetched = db.watchlistDb.get("u1", "movie", 100);
    expect(fetched?.title).toBe("Inception");
  });

  it("upsert updates status/note on conflict without touching identity fields", () => {
    db.watchlistDb.upsert({
      userId: "u1",
      mediaType: "movie",
      tmdbId: 101,
      tvdbId: null,
      title: "Interstellar",
      year: 2014,
      posterPath: null,
      voteAverage: null,
      status: "to_watch",
      note: null,
    });
    const updated = db.watchlistDb.upsert({
      userId: "u1",
      mediaType: "movie",
      tmdbId: 101,
      tvdbId: null,
      title: "Interstellar",
      year: 2014,
      posterPath: null,
      voteAverage: null,
      status: "to_watch",
      note: "great movie",
    });
    expect(updated.status).toBe("to_watch");
    expect(updated.note).toBe("great movie");
  });

  it("preserves vote_average via COALESCE when a later upsert passes null", () => {
    db.watchlistDb.upsert({
      userId: "u1",
      mediaType: "movie",
      tmdbId: 102,
      tvdbId: null,
      title: "Dune",
      year: 2021,
      posterPath: null,
      voteAverage: 7.9,
      status: "to_watch",
      note: null,
    });
    const updated = db.watchlistDb.upsert({
      userId: "u1",
      mediaType: "movie",
      tmdbId: 102,
      tvdbId: null,
      title: "Dune",
      year: 2021,
      posterPath: null,
      voteAverage: null,
      status: "to_watch",
      note: null,
    });
    expect(updated.voteAverage).toBe(7.9);
  });

  it("getAll lists one user's titles, filtered or not", () => {
    db.watchlistDb.upsert({
      userId: "u2",
      mediaType: "series",
      tmdbId: 200,
      tvdbId: null,
      title: "Breaking Bad",
      year: 2008,
      posterPath: null,
      voteAverage: null,
      status: "to_watch",
      note: null,
    });
    db.watchlistDb.upsert({
      userId: "u2",
      mediaType: "series",
      tmdbId: 201,
      tvdbId: null,
      title: "The Wire",
      year: 2002,
      posterPath: null,
      voteAverage: null,
      status: "to_watch",
      note: null,
    });
    expect(db.watchlistDb.getAll("u2", "to_watch")).toHaveLength(2);

    const all = db.watchlistDb.getAll("u2");
    expect(all).toHaveLength(2);
  });

  it("isInWatchlist reflects presence", () => {
    expect(db.watchlistDb.isInWatchlist("u1", "movie", 100)).toBe(true);
    expect(db.watchlistDb.isInWatchlist("u1", "movie", 999)).toBe(false);
  });

  it("getBulkStatus returns only matching keys, with their status", () => {
    const result = db.watchlistDb.getBulkStatus("u1", [
      { mediaType: "movie", tmdbId: 100 },
      { mediaType: "movie", tmdbId: 999 },
    ]);
    expect(result.has("movie:100")).toBe(true);
    expect(result.get("movie:100")).toBe("to_watch");
    expect(result.has("movie:999")).toBe(false);
  });

  it("getBulkStatus returns empty map for empty input", () => {
    expect(db.watchlistDb.getBulkStatus("u1", [])).toEqual(new Map());
  });

  it("remove scopes by userId and reports whether a row was deleted", () => {
    const item = db.watchlistDb.upsert({
      userId: "u3",
      mediaType: "movie",
      tmdbId: 300,
      tvdbId: null,
      title: "Arrival",
      year: 2016,
      posterPath: null,
      voteAverage: null,
      status: "to_watch",
      note: null,
    });
    expect(db.watchlistDb.remove("someone-else", item.id)).toBe(false);
    expect(db.watchlistDb.remove("u3", item.id)).toBe(true);
    expect(db.watchlistDb.get("u3", "movie", 300)).toBeNull();
  });
});

describe("userPrefsDb", () => {
  it("returns instance default when no preference is stored", () => {
    expect(db.userPrefsDb.getLang("new-user", "en")).toBe("en");
  });

  it("stores and retrieves a language preference", () => {
    db.userPrefsDb.setLang("lang-user", "es");
    expect(db.userPrefsDb.getLang("lang-user", "en")).toBe("es");
  });

  it("overwrites an existing preference on conflict", () => {
    db.userPrefsDb.setLang("lang-user", "de");
    expect(db.userPrefsDb.getLang("lang-user", "en")).toBe("de");
  });

  // DECISIONS.md §50 : coupé par défaut depuis le 22/12/2026, sans migration (NULL suit le défaut).
  it("défilement guidé : coupé pour un compte inconnu ou qui n'a rien choisi, gardé pour qui l'a activé", () => {
    expect(db.userPrefsDb.getGuidedScroll("jamais-vu")).toBe(false);
    db.userPrefsDb.setLang("sans-choix", "fr");
    expect(db.userPrefsDb.getGuidedScroll("sans-choix")).toBe(false);
    db.userPrefsDb.setGuidedScroll("sans-choix", true);
    expect(db.userPrefsDb.getGuidedScroll("sans-choix")).toBe(true);
    db.userPrefsDb.setGuidedScroll("sans-choix", false);
    expect(db.userPrefsDb.getGuidedScroll("sans-choix")).toBe(false);
  });
});

describe("sessionDb", () => {
  it("creates and detects an existing session", () => {
    db.sessionDb.create("jti-1", "user-a");
    expect(db.sessionDb.exists("jti-1")).toBe(true);
    expect(db.sessionDb.exists("unknown-jti")).toBe(false);
  });

  it("deletes a session", () => {
    db.sessionDb.create("jti-2", "user-a");
    db.sessionDb.delete("jti-2");
    expect(db.sessionDb.exists("jti-2")).toBe(false);
  });

  // 24/12/2026 : un invité absent plus de sept jours perdait sa session, son lien encore ouvert.
  it("le ménage garde la session d'un lien encore ouvert, et son appareil Jellyfin", () => {
    const now = Date.now();
    const old = now - 10 * 24 * 3600_000;
    const share = db.getDb().prepare(
      "INSERT INTO shares (id, code, password_hash, kind, item_id, title, label, created_by, created_at, expires_at, revoked_at, jf_user_id) VALUES (?, ?, 'x', 'movie', 'i', 't', 'l', 'a', 1, ?, ?, ?)"
    );
    share.run("ouvert", "c-ouvert", now + 1e9, null, "u-ouvert");
    share.run("passe", "c-passe", now - 1, null, "u-passe");
    share.run("revoque", "c-revoque", now + 1e9, now - 1, "u-revoque");
    const users = ["u-ouvert", "u-passe", "u-revoque", "u-foyer"];
    for (const u of users) db.sessionDb.create(`j-${u}`, u, null, `cine-app-${u}`);
    db.getDb().prepare("UPDATE sessions SET last_seen_at = ? WHERE user_id LIKE 'u-%'").run(old);
    expect(db.sessionDb.liveJfDevices().filter((d) => d.startsWith("cine-app-u-"))).toEqual(["cine-app-u-ouvert"]);
    expect(db.sessionDb.create("j-nouvelle", "autre").sort()).toEqual(["cine-app-u-foyer", "cine-app-u-passe", "cine-app-u-revoque"]);
    expect(users.filter((u) => db.sessionDb.exists(`j-${u}`))).toEqual(["u-ouvert"]);
    // Gardée n'est pas « active » : rien n'est préparé pour un invité qui ne vient plus (§137).
    expect(db.sessionDb.activeUsers().has("u-ouvert")).toBe(false);
    expect(db.sessionDb.activeUsers().has("autre")).toBe(true);
  });

  it("countOthers excludes the current session", () => {
    db.sessionDb.create("jti-3", "user-b");
    db.sessionDb.create("jti-4", "user-b");
    expect(db.sessionDb.countOthers("user-b", "jti-3")).toBe(1);
  });

  it("deleteOthers removes all sessions for a user except current", () => {
    db.sessionDb.create("jti-5", "user-c");
    db.sessionDb.create("jti-6", "user-c");
    db.sessionDb.create("jti-7", "user-c");
    const deleted = db.sessionDb.deleteOthers("user-c", "jti-5");
    expect(deleted).toBe(2);
    expect(db.sessionDb.exists("jti-5")).toBe(true);
    expect(db.sessionDb.exists("jti-6")).toBe(false);
    expect(db.sessionDb.exists("jti-7")).toBe(false);
  });
});

describe("notificationPrefsDb", () => {
  it("returns defaults when nothing is stored", () => {
    const prefs = db.notificationPrefsDb.getForUser("fresh-user");
    expect(prefs["torrent-complete"]).toBe(true);
    expect(prefs["torrent-started"]).toBe(false);
  });

  it("set overrides a single category and leaves others at default", () => {
    db.notificationPrefsDb.set("pref-user", "torrent-started", true);
    const prefs = db.notificationPrefsDb.getForUser("pref-user");
    expect(prefs["torrent-started"]).toBe(true);
    expect(prefs["torrent-complete"]).toBe(true); // untouched default
  });

  it("isEnabled reflects the stored value", () => {
    db.notificationPrefsDb.set("pref-user2", "watchlist-available", false);
    expect(db.notificationPrefsDb.isEnabled("pref-user2", "watchlist-available")).toBe(false);
  });
});

describe("pushDb", () => {
  it("upserts a subscription and lists it by user", () => {
    db.pushDb.upsert("push-user", "https://push.example/ep1", "p256dh-1", "auth-1");
    const subs = db.pushDb.getByUser("push-user");
    expect(subs).toHaveLength(1);
    expect(subs[0].endpoint).toBe("https://push.example/ep1");
  });

  it("upsert on same endpoint updates rather than duplicates", () => {
    db.pushDb.upsert("push-user", "https://push.example/ep1", "p256dh-2", "auth-2");
    const subs = db.pushDb.getByUser("push-user");
    expect(subs).toHaveLength(1);
    expect(subs[0].p256dh).toBe("p256dh-2");
  });

  it("removeByUserEndpointPrefix removes only matching endpoints", () => {
    db.pushDb.upsert("push-user2", "https://fcm.example/aaa", "p", "a");
    db.pushDb.upsert("push-user2", "https://apple.example/bbb", "p", "a");
    db.pushDb.removeByUserEndpointPrefix("push-user2", "https://fcm.example");
    const remaining = db.pushDb.getByUser("push-user2");
    expect(remaining).toHaveLength(1);
    expect(remaining[0].endpoint).toBe("https://apple.example/bbb");
  });

  it("removeByUser deletes all subscriptions for that user", () => {
    db.pushDb.upsert("push-user3", "https://push.example/x", "p", "a");
    db.pushDb.removeByUser("push-user3");
    expect(db.pushDb.getByUser("push-user3")).toHaveLength(0);
  });
});

describe("availabilityNotifDb", () => {
  it("tracks notified state per media", () => {
    expect(db.availabilityNotifDb.hasBeenNotified("movie", 500)).toBe(false);
    db.availabilityNotifDb.markNotified("movie", 500);
    expect(db.availabilityNotifDb.hasBeenNotified("movie", 500)).toBe(true);
    // Une marque plus ancienne que le rangement en cours ne compte pas.
    expect(db.availabilityNotifDb.hasBeenNotified("movie", 500, Date.now() + 1000)).toBe(false);
  });

  // 24/12/2026 : la marque d'un titre resté dans « À voir », effacée à trente jours, le faisait annoncer
  // de nouveau chaque mois.
  it("le ménage n'efface que les marques d'épisodes", () => {
    const mark = db.getDb().prepare("INSERT INTO availability_notifications (media_type, tmdb_id, notified_at) VALUES (?, ?, 1)");
    for (const key of ["watchlist:ugo:movie", "series", "episode:ugo", "episode-id:ugo"]) mark.run(key, 77);
    db.availabilityNotifDb.cleanupEpisodes(30 * 24 * 3600_000);
    const left = ["watchlist:ugo:movie", "series", "episode:ugo", "episode-id:ugo"].filter((k) => db.availabilityNotifDb.hasBeenNotified(k, 77));
    expect(left).toEqual(["watchlist:ugo:movie", "series"]);
  });
});

describe("kvCacheDb.cleanup", () => {
  // 24/12/2026 : le cadre de l'image, prévu pour six mois, partait avec le reste à trente jours.
  it("épargne les clés qui se gardent plus longtemps, et elles seules", () => {
    const old = Date.now() - 60 * 24 * 3600_000;
    db.kvCacheDb.set("frame:v1:a:10", 1, old);
    db.kvCacheDb.set("tmdb:titles:a", 1, old);
    db.kvCacheDb.cleanup(30 * 24 * 3600_000, "frame:*");
    expect(db.kvCacheDb.get("frame:v1:a:10")).not.toBeNull();
    expect(db.kvCacheDb.get("tmdb:titles:a")).toBeNull();
    db.kvCacheDb.cleanup(30 * 24 * 3600_000);
    expect(db.kvCacheDb.get("frame:v1:a:10")).toBeNull();
  });
});



describe("statusHistoryDb — l'historique des services", () => {
  it("agrège la latence et les échecs de chaque service sur une fenêtre", () => {
    const now = Date.now();
    db.statusHistoryDb.recordServiceChecks(
      { radarr: { status: "ok", latencyMs: 10 }, sonarr: { status: "down", latencyMs: null } },
      now - 1000
    );
    db.statusHistoryDb.recordServiceChecks(
      { radarr: { status: "ok", latencyMs: 30 }, sonarr: { status: "ok", latencyMs: 50 } },
      now - 500
    );

    const stats = db.statusHistoryDb.getServiceLatencyStats(now - 10_000);
    const radarr = stats.find((s) => s.service === "radarr")!;
    const sonarr = stats.find((s) => s.service === "sonarr")!;

    expect(radarr).toMatchObject({ samples: 2, avgMs: 20, maxMs: 30, failures: 0 });
    // Un relevé sans latence ne compte pas dans la moyenne, mais compte comme échec.
    expect(sonarr).toMatchObject({ samples: 2, avgMs: 50, maxMs: 50, failures: 1 });
  });

  it("ignore ce qui est hors de la fenêtre", () => {
    const now = Date.now();
    db.statusHistoryDb.recordServiceChecks({ vieux: { status: "ok", latencyMs: 5 } }, now - 60_000);
    expect(db.statusHistoryDb.getServiceLatencyStats(now - 1000).map((s) => s.service)).not.toContain("vieux");
  });

  it("rend une moyenne nulle, et non zéro, pour un service jamais joignable", () => {
    const now = Date.now();
    db.statusHistoryDb.recordServiceChecks({ muet: { status: "down", latencyMs: null } }, now - 100);
    const stat = db.statusHistoryDb.getServiceLatencyStats(now - 10_000).find((s) => s.service === "muet")!;
    expect(stat.avgMs).toBeNull();
    expect(stat.failures).toBe(1);
  });

  it("le ménage se positionne par la date au lieu de balayer tout l'index", () => {
    // La faute d'origine : les deux index commencent par le nom du service, donc une suppression
    // « tout ce qui est plus vieux que X » parcourait le million d'entrées — et better-sqlite3
    // étant synchrone, elle tenait la boucle d'événements pendant tout ce temps.
    const plan = db
      .getDb()
      .prepare("EXPLAIN QUERY PLAN SELECT rowid FROM capability_checks WHERE checked_at < ?")
      .all(Date.now()) as { detail: string }[];
    expect(plan.map((r) => r.detail).join(" ")).toMatch(/SEARCH/);
  });

  it("supprime au-delà de la rétention et garde le reste", () => {
    const now = Date.now();
    db.statusHistoryDb.recordCapabilityChecks([{ id: "ancien", status: "ok" }], now - 20 * 24 * 3600_000);
    db.statusHistoryDb.recordCapabilityChecks([{ id: "recent", status: "ok" }], now - 1000);
    db.statusHistoryDb.cleanup(10 * 24 * 3600_000);
    expect(db.statusHistoryDb.getCapabilityHistory("ancien", 0)).toHaveLength(0);
    expect(db.statusHistoryDb.getCapabilityHistory("recent", 0)).toHaveLength(1);
  });
});

describe("le ménage par tranches", () => {
  it("efface un retard qui dépasse largement une tranche", () => {
    const old = Date.now() - 30 * 24 * 3600_000;
    // Plus que CLEANUP_BATCH (5 000), donc plusieurs tours de boucle : c'est le cas d'une
    // rétention qu'on vient de raccourcir, ou d'une application arrêtée trois semaines.
    const rows = Array.from({ length: 12_000 }, (_, i) => ({ id: `retard-${i % 3}`, status: "ok" }));
    for (let i = 0; i < 4; i++) db.statusHistoryDb.recordCapabilityChecks(rows.slice(0, 3000), old + i);

    // L'horloge figée : le ménage s'arrête aussi sur un budget de temps (`CLEANUP_BUDGET_MS`), et
    // sous la charge de plusieurs suites en parallèle une tranche de 5 000 dépassait à elle seule les
    // 250 ms — le test lisait alors un arrêt sur budget, voulu, comme un ménage inachevé. Ce qu'il
    // prouve, c'est l'enchaînement des tranches.
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      db.statusHistoryDb.cleanup(10 * 24 * 3600_000);
    } finally {
      vi.useRealTimers();
    }

    for (const id of ["retard-0", "retard-1", "retard-2"]) {
      expect(db.statusHistoryDb.getCapabilityHistory(id, 0)).toHaveLength(0);
    }
  });
});
