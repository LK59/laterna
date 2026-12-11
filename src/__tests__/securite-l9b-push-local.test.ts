import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

// Une vraie base SQLite, à ce fichier seul : le test vide et réécrit les tables des abonnements.
await vi.hoisted(async () => {
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  process.env.DATA_DIR = mkdtempSync(`${tmpdir()}/cine-l9b-push-`);
});

/**
 * P6 (remédiation de l'audit, 11/12/2026) : les abonnements push et les préférences de notification
 * du compte local de secours étaient rangés sous son nom nu, comme ceux des comptes Jellyfin. Un compte
 * Jellyfin ordinaire homonyme partageait donc ses abonnements (et ses réglages) avec lui.
 */

const sendWebPush = vi.fn(async (..._a: unknown[]) => {});
vi.mock("@/lib/webPush", () => ({
  isWebPushConfigured: () => true,
  sendWebPush: (...a: unknown[]) => sendWebPush(...a),
  shouldRemovePushSubscription: () => false,
}));
const jf = vi.hoisted(() => ({ users: [] as { Id: string; Name: string; Policy: { IsAdministrator: boolean } }[] | null, calls: 0 }));
vi.mock("@/lib/clients/jellyfin", () => ({
  jellyfin: {
    getUsers: async () => {
      jf.calls += 1;
      if (!jf.users) throw new Error("injoignable");
      return jf.users;
    },
  },
}));
const local = vi.hoisted(() => ({ value: { user: "gerant", source: "setup" } as { user: string; source: string } | null }));
vi.mock("@/lib/settings/setup", () => ({ localAdmin: () => local.value }));
vi.mock("@/lib/taskLog", () => ({ taskLog: vi.fn() }));
vi.mock("@/lib/eventLogs", () => ({ logNotificationSent: vi.fn() }));
const session = vi.hoisted(() => ({ value: null as Record<string, unknown> | null }));
vi.mock("@/lib/session", () => ({ verifySessionFull: async () => session.value }));

const LOCAL = { u: "gerant", role: "admin", jti: "j-local" };
const HOMONYM = { u: "gerant", role: "user", jfId: "aaaabbbbccccddddeeeeffff00001111", jti: "j-jf" };
const ep = (n: string) => `https://web.push.apple.com/${n}`;

async function reset() {
  const { getDb } = await import("@/lib/db");
  const db = getDb();
  db.exec("DELETE FROM push_subscriptions; DELETE FROM notification_preferences; DELETE FROM migrations_done WHERE name LIKE 'push-local-account:%'");
}

function req(body: unknown, method = "POST") {
  return new NextRequest("https://laterna.test/api/push/subscribe", {
    method,
    headers: { "content-type": "application/json", cookie: "cine_session=x" },
    body: JSON.stringify(body),
  }) as never;
}
const subscription = (n: string) => ({ endpoint: ep(n), keys: { p256dh: "p", auth: "a" } });
const sentTo = () => sendWebPush.mock.calls.map((c) => (c[0] as { endpoint: string }).endpoint).sort();

beforeEach(async () => {
  await reset();
  sendWebPush.mockClear();
  jf.calls = 0;
  local.value = { user: "gerant", source: "setup" };
  jf.users = [
    { Id: "1", Name: "victor", Policy: { IsAdministrator: true } },
    { Id: "2", Name: "gerant", Policy: { IsAdministrator: false } },
  ];
});

describe("P6 — le compte local reçoit ses notifications à part des comptes Jellyfin", () => {
  it("l'abonnement d'une session locale est rangé sous local:<nom>, celui d'un homonyme Jellyfin sous son nom", async () => {
    const { POST } = await import("@/app/api/push/subscribe/route");
    const { pushDb } = await import("@/lib/db");
    session.value = LOCAL;
    expect((await POST(req(subscription("local")))).status).toBe(200);
    session.value = HOMONYM;
    expect((await POST(req(subscription("jf")))).status).toBe(200);
    expect(pushDb.getByUser("local:gerant").map((s) => s.endpoint)).toEqual([ep("local")]);
    expect(pushDb.getByUser("gerant").map((s) => s.endpoint)).toEqual([ep("jf")]);
  });

  it("homonyme ordinaire : les annonces des administrateurs vont au compte local, jamais au compte Jellyfin", async () => {
    const { pushDb } = await import("@/lib/db");
    pushDb.upsert("local:gerant", ep("local"), "p", "a");
    pushDb.upsert("gerant", ep("jf"), "p", "a");
    pushDb.upsert("victor", ep("victor"), "p", "a");
    const { sendPushToAdmins } = await import("@/lib/push");
    await sendPushToAdmins({ title: "T", body: "B" });
    expect(sentTo()).toEqual([ep("local"), ep("victor")]);
  });

  it("homonyme ordinaire : une notification personnelle du compte Jellyfin n'atteint pas le compte local", async () => {
    const { pushDb } = await import("@/lib/db");
    pushDb.upsert("local:gerant", ep("local"), "p", "a");
    pushDb.upsert("gerant", ep("jf"), "p", "a");
    const { sendPushToAdmins, sendPushToUser } = await import("@/lib/push");
    await sendPushToAdmins({ title: "réglé", body: "" }); // tranche l'homonymie une fois
    sendWebPush.mockClear();
    await sendPushToUser("gerant", { title: "Nouvel épisode", body: "X" });
    expect(sentTo()).toEqual([ep("jf")]);
  });

  it("les préférences de la session locale ne sont pas celles de l'homonyme", async () => {
    const { GET, PUT } = await import("@/app/api/notifications/settings/route");
    const { notificationPrefsDb } = await import("@/lib/db");
    session.value = HOMONYM;
    notificationPrefsDb.set("gerant", "torrent-complete", false);
    session.value = LOCAL;
    const put = new NextRequest("https://laterna.test/api/notifications/settings", {
      method: "PUT",
      headers: { "content-type": "application/json", cookie: "cine_session=x" },
      body: JSON.stringify({ preferences: { "torrent-complete": true } }),
    });
    await PUT(put as never);
    expect(notificationPrefsDb.getForUser("gerant")["torrent-complete"]).toBe(false);
    expect(notificationPrefsDb.getForUser("local:gerant")["torrent-complete"]).toBe(true);
    const got = await (await GET(new NextRequest("https://laterna.test/x", { headers: { cookie: "cine_session=x" } }) as never)).json();
    expect(got.preferences["torrent-complete"]).toBe(true);
  });

  it("sans homonyme, les abonnements et réglages d'avant sont déplacés une fois, et rien ne se perd", async () => {
    jf.users = [{ Id: "1", Name: "victor", Policy: { IsAdministrator: true } }];
    const { pushDb, notificationPrefsDb } = await import("@/lib/db");
    pushDb.upsert("gerant", ep("ancien"), "p", "a");
    notificationPrefsDb.set("gerant", "torrent-complete", false);
    const { sendPushToAdmins, sendPushToUser } = await import("@/lib/push");
    await sendPushToAdmins({ title: "T", body: "B", category: "torrent-complete" });
    expect(sentTo()).toEqual([]); // catégorie coupée : le réglage a suivi
    await sendPushToAdmins({ title: "T", body: "B", category: "report-new" });
    expect(sentTo()).toEqual([ep("ancien")]);
    expect(pushDb.getByUser("gerant")).toEqual([]);
    expect(pushDb.getByUser("local:gerant").map((s) => s.endpoint)).toEqual([ep("ancien")]);
    // Une notification adressée au nom nu (une demande du compte local) l'atteint toujours.
    sendWebPush.mockClear();
    await sendPushToUser("gerant", { title: "Disponible", body: "X" });
    expect(sentTo()).toEqual([ep("ancien")]);
    // Tranché une fois : la liste des comptes n'est plus relue, et un homonyme créé ensuite ne
    // se voit rien prendre.
    const calls = jf.calls;
    jf.users = [...jf.users, { Id: "3", Name: "Gerant", Policy: { IsAdministrator: false } }];
    pushDb.upsert("gerant", ep("nouveau-jf"), "p", "a");
    session.value = LOCAL;
    const { GET } = await import("@/app/api/notifications/settings/route");
    await GET(new NextRequest("https://laterna.test/x", { headers: { cookie: "cine_session=x" } }) as never);
    expect(pushDb.getByUser("gerant").map((s) => s.endpoint)).toEqual([ep("nouveau-jf")]);
    expect(jf.calls).toBe(calls);
  });

  it("Jellyfin injoignable : rien n'est déplacé, le compte local reçoit encore sous les deux clés", async () => {
    jf.users = null;
    const { pushDb } = await import("@/lib/db");
    pushDb.upsert("gerant", ep("ancien"), "p", "a");
    pushDb.upsert("local:gerant", ep("neuf"), "p", "a");
    const { sendPushToAdmins } = await import("@/lib/push");
    await sendPushToAdmins({ title: "T", body: "B" });
    expect(sentTo()).toEqual([ep("ancien"), ep("neuf")]);
    expect(pushDb.getByUser("gerant").map((s) => s.endpoint)).toEqual([ep("ancien")]);
  });

  it("un compte Jellyfin ordinaire et une session de partage gardent leur nom nu", async () => {
    const { pushAccountOf } = await import("@/lib/pushAccountKey");
    expect(pushAccountOf(HOMONYM)).toBe("gerant");
    expect(pushAccountOf({ u: "victor", role: "admin", jfId: "1111" })).toBe("victor");
    expect(pushAccountOf({ u: "invite-x", role: "share" })).toBe("invite-x");
    expect(pushAccountOf(LOCAL)).toBe("local:gerant");
  });
});
