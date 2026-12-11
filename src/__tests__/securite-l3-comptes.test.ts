import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { NextRequest } from "next/server";

/**
 * Le compte administrateur local et les secrets des services (remédiation du 11/12/2026, F3, F22, F42).
 * Une base à lui : ce fichier écrit des sessions et des réglages.
 */

vi.hoisted(() => {
  const { mkdtempSync } = require("node:fs") as typeof import("node:fs");
  const { tmpdir } = require("node:os") as typeof import("node:os");
  process.env.DATA_DIR = mkdtempSync(`${tmpdir()}/securite-l3-comptes-`);
  process.env.SESSION_SECRET = "un-secret-de-test-assez-long-pour-signer-0123456789";
});

const scrypt = vi.hoisted(() => ({ calls: [] as string[] }));
vi.mock("../../server-boot/adminAccount.mjs", async (orig) => {
  const real = await orig<typeof import("../../server-boot/adminAccount.mjs")>();
  return {
    ...real,
    verifyAdminPassword: (password: string, stored: string) => {
      scrypt.calls.push(stored);
      return real.verifyAdminPassword(password, stored);
    },
    // Revue R3, §4 : la connexion vérifie désormais hors de la boucle d'événements.
    verifyAdminPasswordAsync: (password: string, stored: string) => {
      scrypt.calls.push(stored);
      return real.verifyAdminPasswordAsync(password, stored);
    },
  };
});
vi.mock("@/lib/server-cache", () => ({ invalidateByPrefix: () => {} }));
const logged = vi.hoisted(() => [] as { action: string; context: Record<string, unknown> }[]);
vi.mock("@/lib/logger", async (orig) => ({
  ...(await orig<typeof import("@/lib/logger")>()),
  logAdminAction: (_admin: string, action: string, context: Record<string, unknown>) => logged.push({ action, context }),
}));

import { createSessionToken } from "@/lib/auth";
import { sessionDb } from "@/lib/db";
import { verifySessionFull } from "@/lib/session";
import * as setup from "@/lib/settings/setup";
import { deleteOverride } from "@/lib/settings/store";
import { DELETE } from "@/app/api/settings/route";

const { createSetupAdmin, resetSetting, saveSettings, settingValue, verifySetupAdmin } = setup;
/** Un nouveau processus. Optionnel : la preuve « rouge avant » tourne sur le code d'avant, qui ne l'avait pas. */
const forgetLocalAdminRotationForTests = () => (setup as { forgetLocalAdminRotationForTests?: () => void }).forgetLocalAdminRotationForTests?.();

const ENV_KEYS = ["APP_ADMIN_USER", "APP_ADMIN_PASSWORD", "RADARR_URL", "RADARR_API_KEY", "JELLYFIN_URL", "JELLYFIN_API_KEY"];
const saved: Record<string, string | undefined> = {};

beforeEach(() => {
  for (const k of ENV_KEYS) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
  for (const k of ["RADARR_URL", "RADARR_API_KEY", "JELLYFIN_URL", "JELLYFIN_API_KEY", "__LOCAL_ADMIN_FP", "__ADMIN_PASSWORD_HASH", "__ADMIN_USER"]) deleteOverride(k);
  forgetLocalAdminRotationForTests();
  scrypt.calls.length = 0;
  logged.length = 0;
});
afterEach(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

async function localSession(user: string) {
  const { token, jti } = await createSessionToken(user, "admin");
  sessionDb.create(jti, user);
  return { token, jti };
}

describe("le compte local suit ses identifiants de .env (F22)", () => {
  it("un changement de mot de passe dans .env ferme les sessions ouvertes avant", async () => {
    process.env.APP_ADMIN_USER = "gerant";
    process.env.APP_ADMIN_PASSWORD = "ancien-mot-de-passe";
    const { token } = await localSession("gerant");
    // La première lecture retient l'empreinte : un simple déploiement ne déconnecte personne.
    expect((await verifySessionFull(token))?.u).toBe("gerant");
    expect((await verifySessionFull(token))?.u).toBe("gerant");

    // « Changez la ligne et relancez le conteneur » : un nouveau processus, un nouveau mot de passe.
    process.env.APP_ADMIN_PASSWORD = "nouveau-mot-de-passe";
    forgetLocalAdminRotationForTests();
    expect(await verifySessionFull(token)).toBeNull();

    // Une session ouverte après le changement, elle, tient.
    const fresh = await localSession("gerant");
    expect((await verifySessionFull(fresh.token))?.u).toBe("gerant");
  });

  it("une session de l'ancien nom ne vaut plus après un changement d'APP_ADMIN_USER", async () => {
    process.env.APP_ADMIN_USER = "ancien";
    process.env.APP_ADMIN_PASSWORD = "mot-de-passe-1";
    const { token } = await localSession("ancien");
    expect((await verifySessionFull(token))?.u).toBe("ancien");
    process.env.APP_ADMIN_USER = "nouveau";
    expect(await verifySessionFull(token)).toBeNull();
  });

  it("sans compte local, une session administrateur sans identité Jellyfin ne vaut rien", async () => {
    const { token } = await localSession("admin");
    expect(await verifySessionFull(token)).toBeNull();
  });

  it("une session Jellyfin n'est pas concernée", async () => {
    process.env.APP_ADMIN_PASSWORD = "mot-de-passe-1";
    const { token, jti } = await createSessionToken("victor", "admin", "victor", "0123456789abcdef0123456789abcdef", "jf");
    sessionDb.create(jti, "0123456789abcdef0123456789abcdef");
    process.env.APP_ADMIN_PASSWORD = "mot-de-passe-2";
    forgetLocalAdminRotationForTests();
    expect((await verifySessionFull(token))?.u).toBe("victor");
  });

  it("le compte de l'assistant garde sa session après un changement de mot de passe fait dans l'application", async () => {
    createSetupAdmin("gerant", "mot-de-passe-1");
    const { token } = await localSession("gerant");
    expect((await verifySessionFull(token))?.u).toBe("gerant");
    createSetupAdmin("gerant", "mot-de-passe-2");
    forgetLocalAdminRotationForTests();
    expect((await verifySessionFull(token))?.u).toBe("gerant");
  });
});

describe("le temps de réponse ne dit pas le nom du compte (F42)", () => {
  it("un nom faux coûte le même scrypt qu'un nom juste", async () => {
    createSetupAdmin("gerant", "mot-de-passe-1");
    scrypt.calls.length = 0;
    expect(await verifySetupAdmin("inconnu", "mot-de-passe-1")).toBe(false);
    expect(await verifySetupAdmin("gerant", "faux")).toBe(false);
    expect(await verifySetupAdmin("gerant", "mot-de-passe-1")).toBe(true);
    expect(scrypt.calls).toHaveLength(3);
    // Le nom faux n'a pas été comparé au vrai hachage.
    expect(scrypt.calls[0]).not.toBe(scrypt.calls[1]);
  });
});

describe("rendre un secret à .env ne le fait pas partir vers une autre adresse (F3)", () => {
  const del = (key: string) => ({ nextUrl: new URL(`https://cine.example/api/settings?key=${key}`), cookies: { get: () => undefined } }) as unknown as NextRequest;

  beforeEach(() => {
    process.env.RADARR_URL = "http://radarr:7878";
    process.env.RADARR_API_KEY = "cle-reelle-du-env";
  });

  it("refuse l'effacement du secret tant que l'adresse en vigueur n'est pas celle de .env", async () => {
    // Le cookie volé : une adresse à lui, avec un secret bidon pour passer `secretsToResubmit`.
    expect(saveSettings({ RADARR_URL: "https://evil.example", RADARR_API_KEY: "bidon" }).errors).toEqual({});
    const res = await DELETE(del("RADARR_API_KEY"));
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "settings-secret-required", fields: ["RADARR_API_KEY"] });
    expect(settingValue("RADARR_API_KEY")).toBe("bidon");
    expect(resetSetting("RADARR_API_KEY")).toBe("secret-required");
  });

  it("permet l'ordre légitime : l'adresse d'abord, puis le secret — et le note", async () => {
    expect(saveSettings({ RADARR_URL: "http://radarr-2:7878", RADARR_API_KEY: "autre-cle" }).errors).toEqual({});
    expect((await DELETE(del("RADARR_URL"))).status).toBe(200);
    expect((await DELETE(del("RADARR_API_KEY"))).status).toBe(200);
    expect(settingValue("RADARR_API_KEY")).toBe("cle-reelle-du-env");
    expect(settingValue("RADARR_URL")).toBe("http://radarr:7878");
    expect(logged.map((l) => l.context.setting)).toEqual(["RADARR_URL", "RADARR_API_KEY"]);
  });

  it("laisse rendre un secret quand l'adresse n'a pas bougé, ou sans secret dans .env", async () => {
    expect(saveSettings({ RADARR_API_KEY: "cle-app" }).errors).toEqual({});
    expect(resetSetting("RADARR_API_KEY")).toBe(true);
    delete process.env.RADARR_API_KEY;
    expect(saveSettings({ RADARR_URL: "http://ailleurs:7878", RADARR_API_KEY: "cle-app" }).errors).toEqual({});
    expect(resetSetting("RADARR_API_KEY")).toBe(true);
  });
});
