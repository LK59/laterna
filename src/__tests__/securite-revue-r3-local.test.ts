import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * Revue adverse R3 du 11/12/2026, §4 et §6 : le compte local de l'assistant, et les points mineurs.
 *
 * §4 — F42 faisait payer un `scryptSync` (~46 ms de boucle d'événements gelée) à **tout** nom : des noms
 * tirés au hasard suffisaient à geler catalogue, relais de flux et lecteur sur une installation créée par
 * l'assistant. La vérification tourne désormais dans le pool de threads, une à la fois, le même travail
 * pour un nom juste et un nom faux.
 */

vi.hoisted(() => {
  const { mkdtempSync } = require("node:fs") as typeof import("node:fs");
  const { tmpdir } = require("node:os") as typeof import("node:os");
  process.env.DATA_DIR = mkdtempSync(`${tmpdir()}/securite-revue-r3-local-`);
  process.env.SESSION_SECRET = "un-secret-de-test-assez-long-pour-signer-0123456789";
});

const derivations = vi.hoisted(() => ({ hashes: [] as string[] }));
vi.mock("../../server-boot/adminAccount.mjs", async (orig) => {
  const real = await orig<typeof import("../../server-boot/adminAccount.mjs")>();
  return {
    ...real,
    verifyAdminPassword: (password: string, stored: string) => {
      derivations.hashes.push(`sync:${stored}`);
      return real.verifyAdminPassword(password, stored);
    },
    verifyAdminPasswordAsync: (password: string, stored: string) => {
      derivations.hashes.push(stored);
      return real.verifyAdminPasswordAsync(password, stored);
    },
  };
});
vi.mock("@/lib/server-cache", () => ({ invalidateByPrefix: () => {} }));

import * as setup from "@/lib/settings/setup";
import { isKnownLoginAddress, localLoginAccount, rememberLoginAddress } from "@/lib/loginGuard";
import { clientAddressOf } from "@/lib/trustedProxy";

beforeEach(() => {
  derivations.hashes.length = 0;
});

describe("R3 §4 : la vérification du compte de l'assistant ne gèle pas le serveur", () => {
  it("la boucle d'événements tourne pendant la dérivation", async () => {
    setup.createSetupAdmin("gerant", "mot-de-passe-1");
    let ticked = false;
    setTimeout(() => (ticked = true), 0);
    const result = await setup.verifySetupAdmin("inconnu", "mot-de-passe-1");
    expect(result).toBe(false);
    // Avec `scryptSync`, la fonction rendait la main sans qu'aucun minuteur n'ait pu passer.
    expect(ticked).toBe(true);
    expect(derivations.hashes.some((h) => h.startsWith("sync:"))).toBe(false);
  });

  it("nom juste ou faux, une forme ou deux : le même nombre de dérivations", async () => {
    setup.createSetupAdmin("gerant", "mot-de-passe-1");
    for (const forms of [["faux"], ["faux ", "faux"]]) {
      derivations.hashes.length = 0;
      expect(await setup.verifySetupAdmin("inconnu", forms)).toBe(false);
      const wrongName = derivations.hashes.length;
      derivations.hashes.length = 0;
      expect(await setup.verifySetupAdmin("gerant", forms)).toBe(false);
      expect(derivations.hashes).toHaveLength(wrongName);
      expect(wrongName).toBe(forms.length);
    }
    // Le bon mot de passe suivi d'une espace : la seconde forme ouvre toujours.
    expect(await setup.verifySetupAdmin("gerant", ["mot-de-passe-1 ", "mot-de-passe-1"])).toBe(true);
  });

  it("une vérification à la fois ; une file pleine refuse sans calculer, l'adresse connue passe", async () => {
    setup.createSetupAdmin("gerant", "mot-de-passe-1");
    const settled = await Promise.allSettled(Array.from({ length: 40 }, (_, i) => setup.verifySetupAdmin(`nom-${i}`, "x")));
    const busy = settled.filter((s) => s.status === "rejected");
    // Une en cours, trente-deux en file : les autres refusées aussitôt.
    expect(busy).toHaveLength(7);
    expect(busy.every((s) => s.status === "rejected" && s.reason instanceof setup.SetupVerifyBusyError)).toBe(true);
    expect(derivations.hashes).toHaveLength(33);
    // Pendant une rafale, l'administrateur chez lui passe devant et n'est jamais refusé.
    const flood = Array.from({ length: 40 }, (_, i) => setup.verifySetupAdmin(`nom-${i}`, "x").catch(() => false));
    expect(await setup.verifySetupAdmin("gerant", "mot-de-passe-1", { priority: true })).toBe(true);
    await Promise.all(flood);
  });
});

describe("R3 §6 : points mineurs", () => {
  it("le compte local est rangé à part d'un compte Jellyfin du même nom", () => {
    rememberLoginAddress(["gerant"], "198.51.100.61");
    expect(isKnownLoginAddress("gerant", "198.51.100.61")).toBe(true);
    expect(isKnownLoginAddress(localLoginAccount("gerant"), "198.51.100.61")).toBe(false);
    rememberLoginAddress([localLoginAccount("gerant")], "198.51.100.62");
    expect(isKnownLoginAddress(localLoginAccount("gerant"), "198.51.100.62")).toBe(true);
    expect(isKnownLoginAddress("gerant", "198.51.100.62")).toBe(false);
  });

  it("une entrée de X-Forwarded-For portant un port est crue, sans le port", () => {
    process.env.CINE_PEER_HEADER = "1";
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const h = (xff: string) => ({ get: (name: string) => ({ "x-cine-peer": "172.20.0.9", "x-forwarded-for": xff })[name] ?? null });
      expect(clientAddressOf(h("203.0.113.5:51234"), "")).toBe("203.0.113.5");
      expect(clientAddressOf(h("[2001:db8::5]:443"), "")).toBe("2001:db8::5");
      // Ce qui n'est pas une adresse reste refusé, port ou non.
      expect(clientAddressOf(h("999.1.1.1:80"), "")).toBe("172.20.0.9");
      expect(clientAddressOf(h("pas-une-adresse:80"), "")).toBe("172.20.0.9");
      expect(clientAddressOf(h("1.2.3.4:123456"), "")).toBe("172.20.0.9");
    } finally {
      warn.mockRestore();
      delete process.env.CINE_PEER_HEADER;
    }
  });
});
