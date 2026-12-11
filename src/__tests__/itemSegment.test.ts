import { describe, it, expect } from "vitest";
import { itemSegment } from "@/lib/itemSegment";
import { directInfoKey } from "@/lib/playbackPrefetch";

/** Un identifiant de titre ne quitte jamais son segment d'adresse (audit de sécurité du 10/12/2026, F73). */
describe("itemSegment", () => {
  it("laisse intact un identifiant Jellyfin, et les identifiants des tests", () => {
    for (const id of ["436d8b070e24e6c70a6e7b5be03af50b", "film-1", "ep-1"]) expect(itemSegment(id)).toBe(id);
    expect(directInfoKey("436d8b070e24e6c70a6e7b5be03af50b")).toBe("/api/jellyfin/direct/436d8b070e24e6c70a6e7b5be03af50b");
  });
  it("un identifiant forgé ne remonte plus l'arborescence une fois résolu par le navigateur", () => {
    for (const id of ["../../radarr/movies/5/releases", "..", ".", "", "%2e%2e", "a/../../b", "x?refresh=1#y"]) {
      const resolved = new URL(`/api/player/item/${itemSegment(id)}`, "https://laterna.example").pathname;
      expect(resolved.startsWith("/api/player/item/"), id).toBe(true);
      expect(resolved.slice("/api/player/item/".length)).not.toMatch(/\//);
      expect(new URL(directInfoKey(id), "https://laterna.example").pathname.startsWith("/api/jellyfin/direct/"), id).toBe(true);
    }
  });
});
