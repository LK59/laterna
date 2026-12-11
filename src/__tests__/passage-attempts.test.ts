import { describe, it, expect, beforeEach } from "vitest";
import {
  PASSAGE_CODE_FAILURES_GLOBAL,
  PASSAGE_FAILURES_PER_ADDRESS,
  notePassageFailure,
  passageBlocked,
  resetPassageAttempts,
} from "@/lib/passage/attempts";
import { rateKey } from "@/lib/rateLimiter";

/**
 * Le frein de l'entrée du passage (DECISIONS.md §119), relu le 23/10/2026 : à cent échecs globaux,
 * un anonyme fermait l'entrée par code au foyer entier ; et une IPv6 comptée par /64 laissait à un
 * abonné d'un /48 65 536 adresses neuves.
 */
beforeEach(() => resetPassageAttempts());

const NOW = 1_800_000_000_000;

describe("plafond global des codes", () => {
  it("vaut 2 000 échecs en quinze minutes : le 1 999e ne bloque pas, le 2 000e oui — les jetons jamais", () => {
    expect(PASSAGE_CODE_FAILURES_GLOBAL).toBe(2000);
    // Des adresses toutes différentes : seul le plafond global peut jouer.
    for (let i = 0; i < 1999; i++) notePassageFailure(`10.${(i >> 16) & 255}.${(i >> 8) & 255}.${i & 255}`, "code", NOW);
    expect(passageBlocked("192.0.2.1", "code", NOW)).toBe(false);
    notePassageFailure("10.200.0.1", "code", NOW);
    expect(passageBlocked("192.0.2.1", "code", NOW)).toBe(true);
    expect(passageBlocked("192.0.2.1", "token", NOW)).toBe(false);
    // Et la fenêtre passée, l'entrée rouvre.
    expect(passageBlocked("192.0.2.1", "code", NOW + 15 * 60_000)).toBe(false);
  });
});

describe("limite par adresse", () => {
  it("une IPv6 compte par son /48 : changer de /64 dans le même /48 ne remet pas le compteur à zéro", () => {
    expect(rateKey("2001:db8:1:2::1", 48)).toBe("2001:db8:1::/48");
    expect(rateKey("2001:db8:1:ffff::9", 48)).toBe(rateKey("2001:db8:1:2::1", 48));
    expect(rateKey("2001:db8:2::1", 48)).not.toBe(rateKey("2001:db8:1::1", 48));
    for (let i = 0; i < PASSAGE_FAILURES_PER_ADDRESS; i++) notePassageFailure(`2001:db8:1:${i.toString(16)}::1`, "token", NOW);
    expect(passageBlocked("2001:db8:1:abcd::7", "token", NOW)).toBe(true);
    expect(passageBlocked("2001:db8:2::7", "token", NOW)).toBe(false);
  });

  it("une IPv4 reste comptée telle quelle", () => {
    for (let i = 0; i < PASSAGE_FAILURES_PER_ADDRESS; i++) notePassageFailure("192.0.2.7", "code", NOW);
    expect(passageBlocked("192.0.2.7", "code", NOW)).toBe(true);
    expect(passageBlocked("192.0.2.8", "code", NOW)).toBe(false);
  });
});

// Audit du 10/12/2026 (F23) : une adresse lue de `X-Forwarded-For` sans relais de confiance peut être
// n'importe quelle chaîne. La carte gardait chaque clé quinze minutes, sans plafond, et chaque échec la
// parcourait entière au-delà de 5 000.
describe("la carte des adresses reste bornée (F23)", () => {
  it("au-delà du plafond, la plus ancienne adresse s'en va — et aucun échec ne parcourt la carte", async () => {
    const { PASSAGE_TRACKED_ADDRESSES, passageTrackedAddresses } = await import("@/lib/passage/attempts");
    const n = PASSAGE_TRACKED_ADDRESSES + 5000;
    const started = performance.now();
    for (let i = 0; i < n; i++) notePassageFailure(`10.${(i >> 16) & 255}.${(i >> 8) & 255}.${i & 255}`, "token", NOW + i);
    // Linéaire : 15 000 échecs en bien moins d'une seconde (le parcours entier à chaque échec en
    // prenait des dizaines).
    expect(performance.now() - started).toBeLessThan(1000);
    expect(passageTrackedAddresses()).toBeLessThanOrEqual(PASSAGE_TRACKED_ADDRESSES);
    // La plus récente est toujours suivie.
    for (let k = 0; k < PASSAGE_FAILURES_PER_ADDRESS; k++) notePassageFailure("10.0.0.1", "token", NOW + n);
    expect(passageBlocked("10.0.0.1", "token", NOW + n)).toBe(true);
  });

  it("les fenêtres passées partent d'elles-mêmes, une adresse renouvelée repasse en queue", async () => {
    const { passageTrackedAddresses } = await import("@/lib/passage/attempts");
    for (let i = 0; i < 100; i++) notePassageFailure(`192.0.2.${i}`, "code", NOW);
    expect(passageTrackedAddresses()).toBe(100);
    // Quinze minutes plus tard, une adresse neuve : les cent anciennes sont parties.
    notePassageFailure("198.51.100.1", "code", NOW + 15 * 60_000);
    expect(passageTrackedAddresses()).toBe(1);
  });

  it("ce qui n'est pas une adresse IP tombe dans un seul compteur, quelle que soit sa longueur", async () => {
    const { passageTrackedAddresses } = await import("@/lib/passage/attempts");
    for (let i = 0; i < 50; i++) notePassageFailure(`${"x".repeat(15_000)}-${i}`, "token", NOW);
    expect(passageTrackedAddresses()).toBe(1);
    expect(passageBlocked("n'importe-quoi", "token", NOW)).toBe(true);
    // Une vraie adresse n'est pas prise dedans.
    expect(passageBlocked("192.0.2.9", "token", NOW)).toBe(false);
    expect(passageBlocked("2001:db8::1", "token", NOW)).toBe(false);
  });
});

// Audit du 10/12/2026 (F62, F44) : l'essai est compté au contrôle, pas après les `await` de la route.
describe("l'essai réservé avant d'être regardé (F62)", () => {
  it("cinq réservations en vol bloquent la sixième, avant qu'aucune n'ait échoué", async () => {
    const { reservePassageAttempt } = await import("@/lib/passage/attempts");
    const held = Array.from({ length: PASSAGE_FAILURES_PER_ADDRESS }, () => reservePassageAttempt("192.0.2.50", "code", NOW));
    expect(held.every((a) => !a.blocked)).toBe(true);
    expect(reservePassageAttempt("192.0.2.50", "code", NOW).blocked).toBe(true);
  });

  it("une réussite rend sa place, une seule fois", async () => {
    const { reservePassageAttempt } = await import("@/lib/passage/attempts");
    for (let i = 0; i < 20; i++) {
      const a = reservePassageAttempt("192.0.2.51", "code", NOW);
      expect(a.blocked).toBe(false);
      if (!a.blocked) {
        a.refund();
        a.refund();
      }
    }
    expect(passageBlocked("192.0.2.51", "code", NOW)).toBe(false);
  });

  it("le plafond global compte aussi à la réservation, et se rend de même", async () => {
    const { reservePassageAttempt } = await import("@/lib/passage/attempts");
    const held = [];
    for (let i = 0; i < PASSAGE_CODE_FAILURES_GLOBAL; i++) held.push(reservePassageAttempt(`10.1.${(i >> 8) & 255}.${i & 255}`, "code", NOW));
    expect(reservePassageAttempt("192.0.2.60", "code", NOW).blocked).toBe(true);
    const first = held[0];
    if (!first.blocked) first.refund();
    expect(reservePassageAttempt("192.0.2.61", "code", NOW).blocked).toBe(false);
  });

  it("un blocage n'est signalé « premier » qu'une fois par fenêtre et par adresse (F44)", async () => {
    const { reservePassageAttempt } = await import("@/lib/passage/attempts");
    for (let i = 0; i < PASSAGE_FAILURES_PER_ADDRESS; i++) reservePassageAttempt("192.0.2.70", "token", NOW);
    const firsts = Array.from({ length: 10 }, () => reservePassageAttempt("192.0.2.70", "token", NOW)).map((a) => a.blocked && a.firstBlock);
    expect(firsts).toEqual([true, ...Array(9).fill(false)]);
    // La fenêtre suivante a de nouveau droit à sa ligne.
    for (let i = 0; i < PASSAGE_FAILURES_PER_ADDRESS; i++) reservePassageAttempt("192.0.2.70", "token", NOW + 15 * 60_000);
    const next = reservePassageAttempt("192.0.2.70", "token", NOW + 15 * 60_000);
    expect(next.blocked && next.firstBlock).toBe(true);
  });
});
