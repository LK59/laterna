import { describe, it, expect, vi, beforeEach } from "vitest";

// Les annonces de téléchargement partaient à tous les abonnés jusqu'au 21/09/2026.

const subs = [
  { userId: "victor", endpoint: "e1", p256dh: "p", auth: "a" },
  { userId: "simon", endpoint: "e2", p256dh: "p", auth: "a" },
  { userId: "admin", endpoint: "e3", p256dh: "p", auth: "a" },
];
const sendWebPush = vi.fn(async () => {});
vi.mock("@/lib/webPush", () => ({
  isWebPushConfigured: () => true,
  sendWebPush: (...a: unknown[]) => sendWebPush(...(a as [])),
  shouldRemovePushSubscription: () => false,
}));
vi.mock("@/lib/db", () => ({
  pushDb: { getAll: () => subs, getByUser: (u: string) => subs.filter((s) => s.userId === u), remove: vi.fn() },
  notificationPrefsDb: { getForUser: () => ({ "torrent-complete": true }) },
}));
vi.mock("@/lib/clients/jellyfin", () => ({
  jellyfin: {
    getUsers: async () => [
      { Id: "1", Name: "victor", Policy: { IsAdministrator: true } },
      { Id: "2", Name: "simon", Policy: { IsAdministrator: false } },
    ],
  },
}));
// Le compte local de secours existe, sous le nom « admin » : les annonces le visent par ce compte réel
// (`localAdmin`), plus par le seul nom de `config.app.adminUser` (F76, 11/12/2026).
vi.mock("@/lib/settings/setup", () => ({ localAdmin: () => ({ user: "admin", source: "env" }) }));

beforeEach(() => sendWebPush.mockClear());

describe("sendPushToAdmins", () => {
  it("n'envoie qu'aux administrateurs de Jellyfin et au compte local", async () => {
    const { sendPushToAdmins } = await import("@/lib/push");
    await sendPushToAdmins({ title: "Téléchargement terminé", body: "X", category: "torrent-complete" });
    const endpoints = sendWebPush.mock.calls.map((c) => (c as unknown as [{ endpoint: string }])[0].endpoint).sort();
    expect(endpoints).toEqual(["e1", "e3"]);
  });
});
