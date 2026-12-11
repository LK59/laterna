import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import type { NextRequest } from "next/server";

// Une base et un dossier de données à ce fichier seul.
vi.hoisted(() => {
  const { mkdtempSync } = require("node:fs") as typeof import("node:fs");
  const { tmpdir } = require("node:os") as typeof import("node:os");
  process.env.DATA_DIR = mkdtempSync(`${tmpdir()}/cine-reports-envois-`);
});

/**
 * Audit de sécurité du 10/12/2026, signalements : ce qui se décidait avant un `await` et s'écrivait
 * après (F5, F6/F85, F19, F34, F58), et la session que le proxy aurait fermée (F48/F101).
 */

vi.mock("@/lib/clients/jellyfin", () => ({
  jellyfin: { getUsers: async () => [], getItemRunTimeTicks: async () => 0 },
}));
vi.mock("@/lib/push", () => ({ sendPushToAdmins: async () => {}, sendPushToUser: async () => {} }));
vi.mock("@/lib/jellyfinRevoke", () => ({ revokeJellyfinDevices: vi.fn(async () => {}), revokeJellyfinToken: vi.fn(async () => {}) }));

// Ce que Jellyfin a dit des jetons, réglé par chaque test.
const verdicts = vi.hoisted(() => ({ dead: new Set<string>(), closed: new Set<string>(), asked: [] as string[] }));
vi.mock("@/lib/jellyfinToken", () => ({
  jellyfinTokenKnownDead: (jti?: string) => !!jti && verdicts.dead.has(jti),
  jellyfinAccountClosed: (jti?: string) => !!jti && verdicts.closed.has(jti),
  jellyfinTokenAlive: async (s: { jti: string }) => {
    verdicts.asked.push(s.jti);
    return !verdicts.dead.has(s.jti);
  },
  forgetJellyfinToken: () => {},
}));

const SESSIONS: Record<string, { u: string; jfUser: string; jfId: string; role: string; jti: string; jfToken?: string }> = {};
const person = (name: string, role: "user" | "admin" = "user") =>
  (SESSIONS[name] = { u: name, jfUser: name, jfId: `id-${name}`, role, jti: `jti-${name}`, jfToken: `jeton-${name}` });
vi.mock("@/lib/session", () => ({ verifySessionFull: async (token: string) => SESSIONS[token] ?? null }));

/** Un faux formulaire : `getAll` rend les objets tels quels, pour pouvoir retenir la lecture d'une image. */
function fakeForm(fields: Record<string, string>, images: File[] = [], shown: File[] = []) {
  return {
    get: (k: string) => fields[k] ?? null,
    getAll: (k: string) => (k === "images" ? images : k === "shown" ? shown : []),
  } as unknown as FormData;
}

function req(who: string, init: { form?: FormData | (() => Promise<FormData>); json?: unknown; headers?: Record<string, string> } = {}) {
  const read = { count: 0 };
  const r = {
    cookies: { get: () => ({ value: who }) },
    headers: new Headers({ "user-agent": "Mozilla/5.0", ...init.headers }),
    nextUrl: new URL("https://cine.example/api/reports"),
    formData: async () => {
      read.count++;
      return typeof init.form === "function" ? init.form() : (init.form ?? new FormData());
    },
    json: async () => {
      read.count++;
      return init.json ?? null;
    },
  } as unknown as NextRequest;
  return Object.assign(r, { read });
}
const params = (id: number | string) => ({ params: Promise.resolve({ id: String(id) }) });

const tiny = (name: string) => new File([new Uint8Array([0, 1, 2, 3])], name, { type: "image/png" });
const DRAFT = JSON.stringify({ zone: "home", element: "homeResume" });

/** Une promesse qu'on tient à la main. */
function gate() {
  let open!: () => void;
  const opened = new Promise<void>((r) => (open = r));
  return { opened, open };
}

beforeAll(async () => {
  await Promise.all([
    import("@/app/api/reports/route"),
    import("@/app/api/reports/[id]/route"),
    import("@/app/api/reports/[id]/messages/route"),
    import("@/app/api/reports/[id]/status/route"),
    import("@/lib/reportImages"),
  ]);
});
beforeEach(async () => {
  (await import("@/lib/reportUploads")).resetReportUploads();
  verdicts.dead.clear();
  verdicts.closed.clear();
  verdicts.asked.length = 0;
});

describe("plafond d'images du jour : contrôlé et réservé d'un seul pas (F19, F34, F58)", () => {
  it("deux envois simultanés ne passent pas tous les deux un plafond qu'un seul tient", async () => {
    const { reportsDb } = await import("@/lib/db");
    const { MAX_IMAGES_PER_DAY, MAX_IMAGES } = await import("@/lib/reportLimits");
    const { POST } = await import("@/app/api/reports/route");
    person("zelie");
    // Le compte a déjà joint 54 images aujourd'hui : il reste la place d'un envoi de six, pas de deux.
    const base = reportsDb.create("id-zelie", "zelie", { zone: "home", element: null, elementOther: null, issue: null, issueOther: null, itemId: null, itemTitle: null, itemKind: null, description: "" }, true, {});
    for (let i = 0; i < MAX_IMAGES_PER_DAY - MAX_IMAGES; i++) {
      reportsDb.addImage({ reportId: base.id, messageId: null, file: null, original: `x${i}.orig.png`, mime: "image/png", originalName: null, width: null, height: null, bytes: 4 });
    }
    const sending = () => POST(req("zelie", { form: fakeForm({ draft: "1", report: DRAFT }, Array.from({ length: MAX_IMAGES }, (_, i) => tiny(`i${i}.png`))) }));
    const results = await Promise.all([sending(), sending()]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 429]);
    expect(reportsDb.imagesSince("id-zelie", Date.now() - 24 * 3600_000)).toBe(MAX_IMAGES_PER_DAY);
  });

  it("le plafond par signalement tient aussi sous des commentaires simultanés", async () => {
    const { reportsDb } = await import("@/lib/db");
    const { MAX_IMAGES_PER_REPORT, MAX_IMAGES } = await import("@/lib/reportLimits");
    const { POST: comment } = await import("@/app/api/reports/[id]/messages/route");
    person("leon", "admin");
    const sent = reportsDb.create("id-leon", "leon", { zone: "home", element: null, elementOther: null, issue: null, issueOther: null, itemId: null, itemTitle: null, itemKind: null, description: "x" }, false, {});
    for (let i = 0; i < MAX_IMAGES_PER_REPORT - MAX_IMAGES; i++) {
      reportsDb.addImage({ reportId: sent.id, messageId: null, file: null, original: `y${i}.orig.png`, mime: "image/png", originalName: null, width: null, height: null, bytes: 4 });
    }
    const commenting = () => comment(req("leon", { form: fakeForm({ body: "et ça" }, Array.from({ length: MAX_IMAGES }, (_, i) => tiny(`c${i}.png`))) }), params(sent.id));
    const results = await Promise.all([commenting(), commenting()]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 400]);
    expect(reportsDb.images(sent.id)).toHaveLength(MAX_IMAGES_PER_REPORT);
  });

  it("une réservation refusée ou finie est rendue : les envois suivants passent", async () => {
    const { pendingImages, accountPendingKey } = await import("@/lib/reportUploads");
    const { POST } = await import("@/app/api/reports/route");
    person("maya");
    expect((await POST(req("maya", { form: fakeForm({ draft: "1", report: DRAFT }, [tiny("a.png")]) }))).status).toBe(201);
    // Un formulaire refusé après la réservation (aucune ici : refusé avant) ne laisse rien derrière.
    expect((await POST(req("maya", { form: fakeForm({ draft: "1", report: "{" }, [tiny("b.png")]) }))).status).toBe(400);
    expect(pendingImages(accountPendingKey("id-maya"))).toBe(0);
  });
});

describe("lectures de corps simultanées bornées (F6, F85)", () => {
  it("au-delà de deux envois en cours pour un compte, 429 « busy » sans lire le corps ; la place revient", async () => {
    const { POST } = await import("@/app/api/reports/route");
    const { REPORT_UPLOADS_PER_ACCOUNT } = await import("@/lib/reportUploads");
    person("noor");
    const hold = gate();
    const held = Array.from({ length: REPORT_UPLOADS_PER_ACCOUNT }, () =>
      POST(req("noor", { form: async () => (await hold.opened, fakeForm({ draft: "1", report: DRAFT })) }))
    );
    await new Promise((r) => setTimeout(r, 0));
    const extra = req("noor", { form: fakeForm({ draft: "1", report: DRAFT }) });
    const refused = await POST(extra);
    expect(refused.status).toBe(429);
    expect(await refused.json()).toMatchObject({ code: "busy" });
    expect(extra.read.count).toBe(0);
    // Le PUT d'un brouillon aussi (F85).
    const { PUT } = await import("@/app/api/reports/[id]/route");
    const { reportsDb } = await import("@/lib/db");
    const draft = reportsDb.create("id-noor", "noor", { zone: "home", element: null, elementOther: null, issue: null, issueOther: null, itemId: null, itemTitle: null, itemKind: null, description: "" }, true, {});
    const put = req("noor", { form: fakeForm({ report: DRAFT }) });
    expect((await PUT(put, params(draft.id))).status).toBe(429);
    expect(put.read.count).toBe(0);
    hold.open();
    expect((await Promise.all(held)).map((r) => r.status)).toEqual([201, 201]);
    expect((await POST(req("noor", { form: fakeForm({ draft: "1", report: DRAFT }) }))).status).toBe(201);
  });

  it("quatre corps au plus pour toute l'installation, quel que soit le compte", async () => {
    const { POST } = await import("@/app/api/reports/route");
    const { REPORT_UPLOADS_TOTAL } = await import("@/lib/reportUploads");
    const hold = gate();
    const held = Array.from({ length: REPORT_UPLOADS_TOTAL }, (_, i) =>
      POST(req(person(`foyer${i}`).u, { form: async () => (await hold.opened, fakeForm({ draft: "1", report: DRAFT })) }))
    );
    await new Promise((r) => setTimeout(r, 0));
    const late = req(person("tardif").u, { form: fakeForm({ draft: "1", report: DRAFT }) });
    expect((await POST(late)).status).toBe(429);
    expect(late.read.count).toBe(0);
    hold.open();
    await Promise.all(held);
  });

  it("une route qui ne lit qu'un état refuse un corps annoncé au-delà de 16 Ko, sans le lire", async () => {
    const { POST: status } = await import("@/app/api/reports/[id]/status/route");
    person("olga");
    const r = req("olga", { json: { status: "closed" }, headers: { "content-length": String(95 * 1024 * 1024) } });
    expect((await status(r, params(1))).status).toBe(413);
    expect(r.read.count).toBe(0);
  });

  it("une erreur pendant l'envoi rend aussi la place", async () => {
    const { POST } = await import("@/app/api/reports/route");
    person("pia");
    for (let i = 0; i < 5; i++) {
      const res = await POST(req("pia", { form: async () => Promise.reject(new Error("coupé")) }));
      expect(res.status).toBe(400);
    }
    expect((await POST(req("pia", { form: fakeForm({ draft: "1", report: DRAFT }) }))).status).toBe(201);
  });
});

describe("un brouillon supprimé pendant l'envoi de ses images (F5)", () => {
  it("rien n'est réécrit sur le disque, aucune ligne orpheline, et la route le dit", async () => {
    const fs = await import("node:fs");
    const { reportsDb } = await import("@/lib/db");
    const { POST } = await import("@/app/api/reports/route");
    const { PUT, DELETE } = await import("@/app/api/reports/[id]/route");
    person("rosa");
    const created = await POST(req("rosa", { form: fakeForm({ draft: "1", report: DRAFT }, [tiny("premiere.png")]) }));
    const { id } = (await created.json()) as { id: number };
    const dir = `${process.env.DATA_DIR}/reports/${id}`;
    expect(fs.existsSync(dir)).toBe(true);

    // La deuxième image a une version convertie par le navigateur, dont la lecture attend : la
    // suppression passe pendant cette attente, entre l'original écrit et la ligne posée.
    const reading = gate();
    const hold = gate();
    class Retenue extends File {
      override async arrayBuffer() {
        reading.open();
        await hold.opened;
        return super.arrayBuffer();
      }
    }
    const images = [tiny("a.png"), tiny("b.png"), tiny("c.png"), tiny("d.png")];
    const shown = [tiny("a.jpg"), new Retenue([new Uint8Array([9])], "b.jpg", { type: "image/jpeg" })];
    const uploading = PUT(req("rosa", { form: fakeForm({ report: DRAFT }, images, shown) }), params(id));
    await reading.opened;
    expect((await DELETE(req("rosa"), params(id))).status).toBe(200);
    expect(fs.existsSync(dir)).toBe(false);
    hold.open();
    const res = await uploading;

    expect(res.status).toBe(404);
    expect(fs.existsSync(dir)).toBe(false);
    expect(reportsDb.images(id)).toHaveLength(0);
  });
});

describe("la session que le proxy aurait fermée (F48, F101)", () => {
  it("un administrateur dont Jellyfin refuse le jeton perd la lecture des signalements", async () => {
    const { GET } = await import("@/app/api/reports/route");
    const admin = person("sami", "admin");
    expect((await GET(req("sami"))).status).toBe(200);
    // La question est posée en arrière-plan, comme par le proxy.
    expect(verdicts.asked).toContain(admin.jti);
    verdicts.dead.add(admin.jti);
    const res = await GET(req("sami"));
    expect(res.status).toBe(401);
    expect(res.headers.get("x-session-expired")).toBe("1");
    expect(res.headers.get("set-cookie") ?? "").toMatch(/cine_session=;/);
  });

  it("un compte désactivé aussi ; un compte ordinaire au jeton seulement refusé garde l'accès, comme dans le proxy", async () => {
    const { GET } = await import("@/app/api/reports/route");
    const user = person("tess");
    verdicts.dead.add(user.jti);
    expect((await GET(req("tess"))).status).toBe(200);
    verdicts.closed.add(user.jti);
    expect((await GET(req("tess"))).status).toBe(401);
  });

  it("chaque route des signalements passe par là", async () => {
    const { readFileSync, readdirSync, statSync } = await import("node:fs");
    const walk = (dir: string): string[] =>
      readdirSync(dir).flatMap((f) => (statSync(`${dir}/${f}`).isDirectory() ? walk(`${dir}/${f}`) : f === "route.ts" ? [`${dir}/${f}`] : []));
    const routes = walk("src/app/api/reports");
    expect(routes.length).toBeGreaterThan(4);
    for (const file of routes) {
      const src = readFileSync(file, "utf8");
      const handlers = src.match(/export async function (GET|POST|PUT|DELETE|PATCH)/g) ?? [];
      expect((src.match(/await reportCaller\(req/g) ?? []).length, file).toBe(handlers.length);
    }
  });
});
