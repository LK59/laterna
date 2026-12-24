import { describe, it, expect, vi, afterAll, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";

/**
 * Le journal du téléchargement hors ligne (19/10/2026, `offline/events.ts`) : chaque geste d'un
 * compte et chaque étape d'une version écrit une ligne `scope: "offline"` dans `server.log`, avec le
 * titre résolu côté serveur (« Série — S01E02 » pour un épisode) — et jamais une ligne par plage.
 */
const dir = vi.hoisted(() => {
  const d = require("node:fs").mkdtempSync(require("node:path").join(require("node:os").tmpdir(), "cine-offline-log-"));
  process.env.DATA_DIR = d;
  process.env.JELLYFIN_URL = "http://jf";
  process.env.JELLYFIN_API_KEY = "k";
  return d as string;
});
vi.mock("@/lib/dataDir", () => ({ DATA_DIR: dir }));
const upstream = vi.fn();
vi.mock("@/lib/jellyfinBreaker", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/jellyfinBreaker")>()), passJellyfinFetch: (...a: unknown[]) => upstream(...a) }));

import { getDb } from "@/lib/db";
import { deleteOfflineCopy, forgetOfflineJob, listOfflineCopies, offlineFile, offlineJobFor, requestOfflineJob, sweepOfflineJobs } from "@/lib/offline/jobs";
import { __testing, noteOfflineServed, titleOfItem } from "@/lib/offline/events";
import { recentDownloadEvents } from "@/lib/activity/offlineDownloads";
import { lineUsers } from "@/lib/activity/logReader";

const ITEM = "a".repeat(32);
const FIXTURE = fs.readFileSync(path.join(process.cwd(), "src/__tests__/fixtures/offline/jellyfin-like.mp4"));
const episode = {
  Id: ITEM,
  Type: "Episode",
  Name: "Le pilote",
  SeriesName: "Ted Lasso",
  ParentIndexNumber: 1,
  IndexNumber: 2,
  RunTimeTicks: 3e7,
  MediaSources: [{ Id: ITEM, ETag: "v1", MediaStreams: [{ Type: "Video", Index: 0 }, { Type: "Audio", Index: 1, DisplayTitle: "Français - AAC - Stéréo" }] }],
};
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
const LOG = path.join(dir, "logs", "server.log");
const lines = () =>
  fs.existsSync(LOG)
    ? fs.readFileSync(LOG, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>).filter((l) => l.scope === "offline")
    : [];
const events = () => lines().map((l) => l.event);

afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
beforeEach(() => {
  upstream.mockReset();
  __testing.reset();
  getDb().exec("DELETE FROM offline_jobs; DELETE FROM offline_requests;");
  fs.rmSync(LOG, { force: true });
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("titleOfItem", () => {
  it("un épisode se dit « Série — S01E02 », un film par son nom", () => {
    expect(titleOfItem(episode)).toBe("Ted Lasso — S01E02");
    expect(titleOfItem({ Type: "Movie", Name: "1917" })).toBe("1917");
  });
});

describe("le journal du téléchargement hors ligne", () => {
  it("la demande : compte, titre, qualité, piste, et si la version existait déjà", async () => {
    process.env.OFFLINE_DOWNLOADS = "false";
    upstream.mockImplementation(async () => json({ Items: [episode] }));
    await requestOfflineJob({ account: "victor", itemId: ITEM, audioIndex: 1, quality: "high", codec: "hevc" });
    await requestOfflineJob({ account: "simon", itemId: ITEM, audioIndex: 1, quality: "high", codec: "hevc", origin: "auto" });
    await vi.waitFor(() => expect(lines()).toHaveLength(2));
    const [first, second] = lines();
    expect(first).toMatchObject({ level: "info", event: "requested", user: "victor", title: "Ted Lasso — S01E02", quality: "high", codec: "hevc", audioIndex: 1, audio: "Français - AAC - Stéréo", copy: "new", origin: "manual" });
    // L'épisode suivant demandé de lui-même le dit : il se déduisait des heures (03/11/2026).
    expect(second).toMatchObject({ user: "simon", copy: "preparing", origin: "auto" });
  });

  // Audit du 10/12/2026, F11 : chaque redemande d'une version déjà en vol écrivait une ligne, et une boucle faisait
  // tourner `server.log` entier (téléchargements de fichiers d'origine, actions des administrateurs, erreurs).
  it("redemander une version déjà en vol n'écrit pas de nouvelle ligne ; relancer un échec ou redemander après l'avoir récupérée, si", async () => {
    process.env.OFFLINE_DOWNLOADS = "false";
    upstream.mockImplementation(async () => json({ Items: [episode] }));
    const job = await requestOfflineJob({ account: "victor", itemId: ITEM, audioIndex: 1, quality: "high", codec: "hevc" });
    for (let i = 0; i < 20; i++) await requestOfflineJob({ account: "victor", itemId: ITEM, audioIndex: 1, quality: "high", codec: "hevc" });
    // Un autre compte qui demande la même version : sa demande à lui s'écrit.
    await requestOfflineJob({ account: "simon", itemId: ITEM, audioIndex: 1, quality: "high", codec: "hevc" });
    await vi.waitFor(() => expect(lines()).toHaveLength(2));
    expect(lines().map((l) => [l.event, l.user])).toEqual([
      ["requested", "victor"],
      ["requested", "simon"],
    ]);
    // Échouée puis relancée : une ligne `retried`.
    getDb().prepare("UPDATE offline_jobs SET status = 'failed', error = 'x' WHERE id = ?").run(job.id);
    await requestOfflineJob({ account: "victor", itemId: ITEM, audioIndex: 1, quality: "high", codec: "hevc" });
    await vi.waitFor(() => expect(lines()).toHaveLength(3));
    expect(lines()[2]).toMatchObject({ event: "requested", user: "victor", copy: "retried" });
    // Prête et récupérée entière par victor, puis redemandée (effacée de son appareil) : une ligne `ready`.
    getDb().prepare("UPDATE offline_jobs SET status = 'done' WHERE id = ?").run(job.id);
    getDb().prepare("UPDATE offline_requests SET fetched_at = 1 WHERE account = 'victor'").run();
    await requestOfflineJob({ account: "victor", itemId: ITEM, audioIndex: 1, quality: "high", codec: "hevc" });
    await vi.waitFor(() => expect(lines()).toHaveLength(4));
    expect(lines()[3]).toMatchObject({ event: "requested", user: "victor", copy: "ready" });
  });

  it("préparation : commencée puis prête, avec durée, taille, vitesse et les comptes ; récupérée une seule fois", async () => {
    process.env.OFFLINE_DOWNLOADS = "true";
    upstream.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.includes("/stream.mp4")) return new Response(new Uint8Array(FIXTURE), { status: 200 });
      if (init?.method === "DELETE") return new Response(null, { status: 204 });
      return json({ Items: [episode] });
    });
    const job = await requestOfflineJob({ account: "victor", itemId: ITEM, audioIndex: 1, quality: "standard", codec: "h264" });
    await vi.waitFor(() => expect(events()).toContain("ready"), { timeout: 3000 });
    const ready = lines().find((l) => l.event === "ready")!;
    expect(ready).toMatchObject({ accounts: ["victor"], bytes: FIXTURE.length, title: "Ted Lasso — S01E02" });
    expect(typeof ready.durationMs).toBe("number");
    expect(events()).toEqual(["requested", "started", "ready"]);
    // La ligne d'une version sans auteur est rangée sous chacun de ses comptes (filtre « Compte »).
    expect(lineUsers(ready)).toEqual(["victor"]);

    // Une plage du milieu n'écrit rien ; la dernière, une fois par compte — pas à chaque reprise.
    const done = offlineJobFor("victor", job.id)!;
    noteOfflineServed("victor", done, 1000);
    noteOfflineServed("victor", done, done.bytes - 1);
    noteOfflineServed("victor", done, done.bytes - 1);
    await vi.waitFor(() => expect(events().filter((e) => e === "fetched")).toHaveLength(1));
    expect(lines().find((l) => l.event === "fetched")).toMatchObject({ user: "victor", bytes: done.bytes });
    expect(fs.existsSync(offlineFile(job.id))).toBe(true);

    // Retirée de l'appareil : « supprimé », la version reste sur le serveur.
    forgetOfflineJob("victor", job.id);
    await vi.waitFor(() => expect(events()).toContain("removed"));
    expect(listOfflineCopies()).toHaveLength(1);

    // Plus téléchargée depuis plus de trois jours : effacée par le balayage, et dit.
    sweepOfflineJobs(Date.now() + 4 * 24 * 3600_000);
    await vi.waitFor(() => expect(events()).toContain("expired"));
    expect(lines().find((l) => l.event === "expired")).toMatchObject({ status: "done", title: "Ted Lasso — S01E02" });
    expect(listOfflineCopies()).toHaveLength(0);
    // Et la page Téléchargements de l'activité les relit, la plus récente d'abord.
    expect(recentDownloadEvents(Date.now()).map((r) => r.event)).toEqual(["expired", "removed", "fetched", "ready", "started", "requested"]);
  });

  it("un échec s'écrit en erreur avec sa raison ; une annulation dit si la préparation s'arrête", async () => {
    process.env.OFFLINE_DOWNLOADS = "true";
    upstream.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.includes("/stream.mp4")) return new Response(new Uint8Array(FIXTURE), { status: 200 });
      if (init?.method === "DELETE") return new Response(null, { status: 204 });
      return json({ Items: [{ ...episode, RunTimeTicks: 7200e7 }] });
    });
    await requestOfflineJob({ account: "victor", itemId: ITEM, audioIndex: 1, quality: "standard", codec: "hevc" });
    await vi.waitFor(() => expect(events()).toContain("failed"), { timeout: 3000 });
    expect(lines().find((l) => l.event === "failed")).toMatchObject({ level: "error", accounts: ["victor"], reason: expect.stringMatching(/interrompu/) });

    process.env.OFFLINE_DOWNLOADS = "false";
    getDb().exec("DELETE FROM offline_jobs; DELETE FROM offline_requests;");
    const job = await requestOfflineJob({ account: "victor", itemId: ITEM, audioIndex: 1, quality: "high", codec: "hevc" });
    forgetOfflineJob("victor", job.id);
    await vi.waitFor(() => expect(events()).toContain("cancelled"));
    expect(lines().find((l) => l.event === "cancelled")).toMatchObject({ user: "victor", status: "queued", stopped: true });
  });

  it("l'administrateur efface une version : ligne à son nom, avec les comptes qui l'attendaient", async () => {
    process.env.OFFLINE_DOWNLOADS = "false";
    upstream.mockImplementation(async () => json({ Items: [episode] }));
    const job = await requestOfflineJob({ account: "simon", itemId: ITEM, audioIndex: 1, quality: "high", codec: "hevc" });
    expect(deleteOfflineCopy(job.id, "victor")).toBe(true);
    expect(deleteOfflineCopy(job.id, "victor")).toBe(false);
    await vi.waitFor(() => expect(events()).toContain("deleted"));
    expect(lines().find((l) => l.event === "deleted")).toMatchObject({ user: "victor", accounts: ["simon"] });
    expect(offlineJobFor("simon", job.id)).toBeNull();
  });

  it("la liste de l'administrateur : comptes, expiration selon les règles du balayage", async () => {
    process.env.OFFLINE_DOWNLOADS = "false";
    upstream.mockImplementation(async () => json({ Items: [episode] }));
    const job = await requestOfflineJob({ account: "victor", itemId: ITEM, audioIndex: 1, quality: "high", codec: "hevc", now: 1000 });
    await requestOfflineJob({ account: "simon", itemId: ITEM, audioIndex: 1, quality: "high", codec: "hevc", now: 2000 });
    expect(listOfflineCopies()[0]).toMatchObject({ id: job.id, status: "queued", accounts: ["victor", "simon"], expiresAt: null });
    getDb().prepare("UPDATE offline_jobs SET status = 'done', accessed_at = 5000 WHERE id = ?").run(job.id);
    expect(listOfflineCopies()[0].expiresAt).toBe(5000 + 3 * 24 * 3600_000);
  });
});
