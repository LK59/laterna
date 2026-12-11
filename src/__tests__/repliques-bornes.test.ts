import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { subtitleMatroska, type SubTrackSpec } from "./helpers/subtitleMatroska";
import { FileByteSource } from "@/lib/repliques/fileSource";
import { openMatroskaText, readTextTracks } from "@/lib/repliques/mkvText";

/**
 * L'index des répliques borné en objets, pas seulement en octets (audit de sécurité du 10/12/2026, F25
 * et F26) : il tourne dans le processus du serveur, et un Matroska forgé — treize millions d'entrées de
 * piste dans un élément Tracks, autant d'entrées d'index, une piste sans index d'un caractère par bloc —
 * en faisait autant d'objets, jusqu'à faire tomber Laterna. Au-delà des bornes, le fichier est tenu
 * pour abîmé : une erreur, que le moteur note comme l'échec du film.
 */

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "repliques-bornes-"));
function write(name: string, bytes: Uint8Array): string {
  const file = path.join(dir, name);
  fs.writeFileSync(file, bytes);
  return file;
}

/** Un élément EBML, sa taille toujours écrite sur huit octets — valide, et facile à écrire à la main. */
function el(id: number, payload: Uint8Array): Uint8Array {
  const idBytes: number[] = [];
  for (let v = id; v > 0; v = Math.floor(v / 256)) idBytes.unshift(v & 0xff);
  const size = new Uint8Array(8);
  size[0] = 0x01;
  let v = payload.length;
  for (let i = 7; i >= 1; i--) {
    size[i] = v & 0xff;
    v = Math.floor(v / 256);
  }
  const out = new Uint8Array(idBytes.length + 8 + payload.length);
  out.set(idBytes, 0);
  out.set(size, idBytes.length);
  out.set(payload, idBytes.length + 8);
  return out;
}
function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}
const u8 = (...bytes: number[]) => new Uint8Array(bytes);
const text = (s: string) => new TextEncoder().encode(s);

/** Un Matroska sans grappe : une piste vidéo, une piste texte n° 2, et ce qu'on veut à la place des Cues. */
function bareMatroska(tracksExtra: Uint8Array[], cues: Uint8Array | null): Uint8Array {
  const ebml = el(0x1a45dfa3, el(0x4282, text("matroska")));
  const info = el(0x1549a966, el(0x2ad7b1, u8(0x0f, 0x42, 0x40)));
  const video = el(0xae, concat([el(0xd7, u8(1)), el(0x83, u8(1)), el(0x86, text("V_MPEG4/ISO/AVC"))]));
  const sub = el(0xae, concat([el(0xd7, u8(2)), el(0x83, u8(17)), el(0x86, text("S_TEXT/UTF8")), el(0x22b59c, text("fre"))]));
  const tracks = el(0x1654ae6b, concat([video, sub, ...tracksExtra]));
  return concat([ebml, el(0x18538067, concat([info, tracks, ...(cues ? [cues] : [])]))]);
}

describe("les bornes de l'index des répliques (F25, F26)", () => {
  it("tient pour abîmé un élément Tracks de plus de mille pistes", async () => {
    // Une entrée de piste minimale (TrackNumber seul) : cinq octets dans un vrai fichier.
    const entries = Array.from({ length: 1100 }, (_, i) => el(0xae, el(0xd7, u8(3 + (i % 200)))));
    const source = await FileByteSource.open(write("pistes.mkv", bareMatroska(entries, null)));
    await expect(openMatroskaText(source)).rejects.toThrow(/abîmé.*pistes/);
    source.close();
  });

  it("tient pour abîmé un élément Tracks de plus de 16 Mio", async () => {
    const voidPadding = el(0xec, new Uint8Array(17 * 1024 * 1024));
    const source = await FileByteSource.open(write("pistes-lourdes.mkv", bareMatroska([voidPadding], null)));
    await expect(openMatroskaText(source)).rejects.toThrow(/abîmé.*Tracks/);
    source.close();
  });

  it("tient pour abîmé un index de plus d'un demi-million d'entrées pour les pistes texte", async () => {
    // Un seul CuePoint, et 500 001 positions de la piste texte — huit octets chacune dans un vrai fichier.
    const position = el(0xb7, concat([el(0xf7, u8(2)), el(0xf1, u8(0))]));
    const positions = new Uint8Array(position.length * 500_001);
    for (let i = 0; i < 500_001; i++) positions.set(position, i * position.length);
    const cues = el(0x1c53bb6b, el(0xbb, concat([el(0xb3, u8(0)), positions])));
    const source = await FileByteSource.open(write("index.mkv", bareMatroska([], cues)));
    await expect(openMatroskaText(source)).rejects.toThrow(/abîmé.*entrées d'index/);
    source.close();
  });

  const crowded = (unindexed: boolean): SubTrackSpec => ({
    number: 2,
    codec: "S_TEXT/UTF8",
    language: "fre",
    unindexed,
    // Un caractère par bloc, 100 001 blocs : la borne d'une piste, plus un.
    lines: Array.from({ length: 100_001 }, (_, i) => [i % 4, 1, String.fromCharCode(0x61 + (i % 26))] as [number, number, string]),
  });

  it("tient pour abîmée une piste sans index de plus de cent mille lignes, lue en entier", async () => {
    const file = write("sans-index.mkv", subtitleMatroska(4, [crowded(true)], 16));
    const source = await FileByteSource.open(file);
    const text = await openMatroskaText(source);
    await expect(readTextTracks(source, text, [2], () => FileByteSource.open(file, { chunkBytes: 1 << 20, maxChunks: 4 }))).rejects.toThrow(/abîmé.*lignes/);
    source.close();
  });

  it("tient pour abîmée une piste indexée de plus de cent mille lignes", async () => {
    const file = write("indexee.mkv", subtitleMatroska(4, [crowded(false)], 16));
    const source = await FileByteSource.open(file);
    const text = await openMatroskaText(source);
    expect(text.tracks[0].indexed).toBe(100_001);
    await expect(readTextTracks(source, text, [2], () => FileByteSource.open(file))).rejects.toThrow(/abîmé.*lignes/);
    source.close();
  });

  it("lit toujours une piste ordinaire en entier", async () => {
    const lines: [number, number, string][] = Array.from({ length: 3000 }, (_, i) => [i % 4, 1000, `Réplique ${i}`]);
    const file = write("ordinaire.mkv", subtitleMatroska(4, [{ number: 2, codec: "S_TEXT/UTF8", language: "fre", lines }], 16));
    const source = await FileByteSource.open(file);
    const text = await openMatroskaText(source);
    const result = await readTextTracks(source, text, [2], () => FileByteSource.open(file));
    expect(result.lines.get(2)).toHaveLength(3000);
    source.close();
  });
});
