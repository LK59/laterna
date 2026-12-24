import { afterEach, describe, expect, it, vi } from "vitest";
import { NORMAL_BUDGET, OFFLINE_ROOT, deviceBudget, deviceUsage, overQuota } from "@/lib/resumeCache/budget";
import { offlinePaths } from "@/lib/offline/deviceStore";

/**
 * L'occupation mesurée par le navigateur compte tout le site (24/12/2026) : un film téléchargé pour l'avion
 * dépassait à lui seul le plafond, et plus aucun titre n'était gardé pour la reprise instantanée.
 */

const MIB = 1 << 20;

const file = (size: number) => ({ kind: "file", getFile: async () => ({ size }) as Blob });
const unreadable = () => ({ kind: "file", getFile: async () => Promise.reject(new Error("NotReadableError")) });
const dir = (...children: unknown[]) => ({
  kind: "directory",
  async *values() {
    yield* children;
  },
});

function device(usage: number, offline: unknown, quota = 100e9) {
  vi.stubGlobal("navigator", {
    storage: {
      estimate: async () => ({ usage, quota }),
      getDirectory: async () => ({
        getDirectoryHandle: async (name: string) => {
          if (name !== OFFLINE_ROOT || !offline) throw new Error("NotFoundError");
          return offline;
        },
      }),
    },
  });
}

afterEach(() => vi.unstubAllGlobals());

describe("l'occupation mesurée pour la reprise instantanée", () => {
  it("ne compte pas les téléchargements hors ligne, de tous les comptes de l'appareil", async () => {
    device(3300 * MIB, dir(dir(dir(file(2000 * MIB), file(MIB))), dir(dir(file(1000 * MIB)))));
    expect(await deviceUsage()).toBe(299 * MIB);
    expect(overQuota(await deviceUsage(), NORMAL_BUDGET)).toBe(false);
  });

  it("compte tout ce qu'elle ne sait pas attribuer : le garde-fou reste entier", async () => {
    device(3300 * MIB, null);
    expect(await deviceUsage()).toBe(3300 * MIB);
    expect(overQuota(await deviceUsage(), NORMAL_BUDGET)).toBe(true);
    device(3300 * MIB, dir(dir(dir(unreadable(), file(MIB)))));
    expect(await deviceUsage()).toBe(3299 * MIB);
  });

  it("la place qui manque se mesure, elle, avec les téléchargements", async () => {
    device(97e9, dir(dir(dir(file(90e9)))));
    expect((await deviceBudget()).mode).toBe("réduit");
  });

  it("lit bien le dossier où les téléchargements sont rangés", () => {
    expect(offlinePaths("victor")[0]).toBe(OFFLINE_ROOT);
  });
});
