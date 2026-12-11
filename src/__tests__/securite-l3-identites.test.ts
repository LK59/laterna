import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/**
 * Qui est qui pour Jellyseerr et pour les notifications (remédiation du 11/12/2026, F40, F76).
 */

const sendWebPush = vi.fn(async (..._a: unknown[]) => {});
vi.mock("@/lib/webPush", () => ({
  isWebPushConfigured: () => true,
  sendWebPush: (...a: unknown[]) => sendWebPush(...a),
  shouldRemovePushSubscription: () => false,
}));
const subs = [
  { userId: "victor", endpoint: "e-victor", p256dh: "p", auth: "a" },
  { userId: "admin", endpoint: "e-admin", p256dh: "p", auth: "a" },
  { userId: "gerant", endpoint: "e-gerant", p256dh: "p", auth: "a" },
];
vi.mock("@/lib/db", () => ({
  pushDb: { getAll: () => subs, getByUser: (u: string) => subs.filter((s) => s.userId === u), remove: vi.fn() },
  notificationPrefsDb: { getForUser: () => ({ "torrent-complete": true }) },
}));
const jfUsers = vi.hoisted(() => ({
  list: [] as { Id: string; Name: string; Policy: { IsAdministrator: boolean } }[],
}));
vi.mock("@/lib/clients/jellyfin", () => ({ jellyfin: { getUsers: async () => jfUsers.list } }));
const localAdmin = vi.hoisted(() => ({ value: null as { user: string; source: "env" | "setup" } | null }));
vi.mock("@/lib/settings/setup", () => ({ localAdmin: () => localAdmin.value }));
vi.mock("@/lib/taskLog", () => ({ taskLog: vi.fn() }));
vi.mock("@/lib/eventLogs", () => ({ logNotificationSent: vi.fn() }));

const sentTo = () => sendWebPush.mock.calls.map((c) => (c[0] as { endpoint: string }).endpoint).sort();

beforeEach(() => {
  sendWebPush.mockClear();
  jfUsers.list = [
    { Id: "1", Name: "victor", Policy: { IsAdministrator: true } },
    { Id: "2", Name: "admin", Policy: { IsAdministrator: false } },
  ];
  localAdmin.value = null;
});
afterEach(() => vi.clearAllMocks());

describe("les annonces des administrateurs (F76)", () => {
  const payload = { title: "Téléchargement terminé", body: "X", category: "torrent-complete" as const };

  it("un compte Jellyfin ordinaire nommé « admin » ne les reçoit pas quand aucun compte local n'existe", async () => {
    const { sendPushToAdmins } = await import("@/lib/push");
    await sendPushToAdmins(payload);
    expect(sentTo()).toEqual(["e-victor"]);
  });

  it("le compte local les reçoit sous son vrai nom, celui que l'assistant lui a donné", async () => {
    localAdmin.value = { user: "gerant", source: "setup" };
    const { sendPushToAdmins } = await import("@/lib/push");
    await sendPushToAdmins(payload);
    expect(sentTo()).toEqual(["e-gerant", "e-victor"]);
  });

  it("homonyme d'un compte ordinaire, le compte local ne partage pas ses annonces avec lui", async () => {
    localAdmin.value = { user: "Admin", source: "env" };
    const { sendPushToAdmins } = await import("@/lib/push");
    await sendPushToAdmins(payload);
    expect(sentTo()).toEqual(["e-victor"]);
  });

  it("Jellyfin injoignable : le compte local reçoit quand même", async () => {
    localAdmin.value = { user: "admin", source: "env" };
    jfUsers.list = null as unknown as typeof jfUsers.list;
    const { sendPushToAdmins } = await import("@/lib/push");
    await sendPushToAdmins(payload);
    expect(sentTo()).toEqual(["e-admin"]);
  });
});

describe("le compte Jellyseerr d'une session (F40)", () => {
  const linkedOld = { id: 7, displayName: "tom", jellyfinUsername: "tom", jellyfinUserId: "aaaa1111" };

  it("une session à identifiant n'hérite jamais du compte d'un homonyme lié à un autre identifiant", async () => {
    const { findJellyseerrUser } = await import("@/lib/jellyseerrIdentity");
    expect(findJellyseerrUser([linkedOld] as never, "bbbb2222", "tom")).toBeUndefined();
    expect(findJellyseerrUser([linkedOld] as never, "aaaa-1111", "autre-nom")?.id).toBe(7);
  });

  it("sans identifiant, le nom ne retrouve qu'un compte lié à personne", async () => {
    const { findJellyseerrUser } = await import("@/lib/jellyseerrIdentity");
    expect(findJellyseerrUser([linkedOld] as never, undefined, "tom")).toBeUndefined();
    expect(findJellyseerrUser([{ id: 8, displayName: "tom", jellyfinUsername: "Tom" }] as never, undefined, "tom")?.id).toBe(8);
  });
});
