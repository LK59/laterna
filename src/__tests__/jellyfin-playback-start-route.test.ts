import { describe, it, expect, vi, beforeEach } from "vitest";
import type { NextRequest } from "next/server";

const mockJellyfin = {
  getPlaybackInfo: vi.fn(),
  reportPlaybackStart: vi.fn(),
  getEpisodeTimestamps: vi.fn(),
  getItemNaming: vi.fn(),
  stopTranscode: vi.fn(async () => {}),
};
/**
 * Le catalogue Radarr, doublé plutôt que joint.
 *
 * Cette route y puise la langue de tournage du film, pour la mention « (VO) » du menu audio :
 * une lecture du cache déjà chargé, sans appel réseau — mais le vrai module ouvrirait la
 * configuration de Radarr au chargement, que ce test n'a pas à connaître.
 */
const mockFilms = vi.fn(async () => [] as { tmdbId: number; originalLanguage?: { id: number; name: string } }[]);
vi.mock("@/lib/server-cache", () => ({ cachedMovies: () => mockFilms() }));

vi.mock("@/lib/clients/jellyfin", () => ({ jellyfin: mockJellyfin }));
vi.mock("@/lib/auth", () => ({ SESSION_COOKIE: "cine_session" }));
const mockVerifySessionFull = vi.fn();
vi.mock("@/lib/session", () => ({ verifySessionFull: (...args: unknown[]) => mockVerifySessionFull(...args) }));
let playerEnabled = true;
vi.mock("@/lib/config", () => ({
  config: {
    get player() { return { enabled: playerEnabled }; },
    jellyfin: { url: "http://jf.test" },
    app: { sessionSecret: "secret-de-test-assez-long-pour-signer" },
  },
}));

// The route pre-warms Jellyfin's transcode by fetching the manifest itself; stubbed so no test
// reaches the network, and so the pre-warm can be asserted on directly.
const mockFetch = vi.fn(async (..._args: unknown[]) => ({ ok: true, text: async () => "#EXTM3U" }));

function fakeReq(body?: unknown, cookie = "t"): NextRequest {
  return {
    cookies: { get: (name: string) => (name === "cine_session" && cookie ? { value: cookie } : undefined) },
    json: async () => body ?? null,
    headers: new Headers(),
  } as unknown as NextRequest;
}

const validId = "a".repeat(32);

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", mockFetch);
  playerEnabled = true;
  mockJellyfin.reportPlaybackStart.mockResolvedValue(undefined);
  mockJellyfin.getEpisodeTimestamps.mockResolvedValue(null);
  mockJellyfin.getItemNaming.mockResolvedValue(null);
});

describe("POST /api/jellyfin/playback/start", () => {
  it("returns 404 when the in-app player is disabled", async () => {
    playerEnabled = false;
    const { POST } = await import("@/app/api/jellyfin/playback/start/route");
    const res = await POST(fakeReq({}));
    expect(res.status).toBe(404);
  });

  it("asks for Jellyfin reauth when the session has no jfToken", async () => {
    mockVerifySessionFull.mockResolvedValue({ jfId: "jf-1" });
    const { POST } = await import("@/app/api/jellyfin/playback/start/route");
    const res = await POST(fakeReq({ itemId: validId }));
    expect(res.status).toBe(401);
    expect((await res.json()).code).toBe("jellyfin_reauth_required");
  });

  it("rejects a malformed itemId", async () => {
    mockVerifySessionFull.mockResolvedValue({ jfId: "jf-1", jfToken: "tok" });
    const { POST } = await import("@/app/api/jellyfin/playback/start/route");
    const res = await POST(fakeReq({ itemId: "not-hex!" }));
    expect(res.status).toBe(400);
  });

  it("re-roots Jellyfin's TranscodingUrl under our own stream proxy, matching the id generically", async () => {
    mockVerifySessionFull.mockResolvedValue({ jfId: "jf-1", jfToken: "tok" });
    mockJellyfin.getPlaybackInfo.mockResolvedValue({
      PlaySessionId: "play-1",
      MediaSources: [{
        Id: "src-1",
        // Jellyfin writes the id in dashed UUID form here, different from our bare-hex itemId.
        TranscodingUrl: "/videos/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee/master.m3u8?DeviceId=x",
        MediaStreams: [],
      }],
    });
    const { POST } = await import("@/app/api/jellyfin/playback/start/route");
    const res = await POST(fakeReq({ itemId: validId }));
    const body = await res.json();
    expect(body.manifestUrl).toBe(`/api/jellyfin/stream/${validId}/master.m3u8?DeviceId=x`);
  });

  it("renégocie aussitôt un AAC à PCE, ré-encodé en 5.1 standard — « Elle s'appelle Ruby », Fire TV", async () => {
    // Jellyfin copiait le son (`-codec:a copy`), hls.js le refusait, et quatre essais finissaient
    // en « pas de première image en 20 s » (10/10/2026).
    mockVerifySessionFull.mockResolvedValue({ u: "basile", jfId: "jf-1", jfToken: "tok" });
    const ruby = {
      PlaySessionId: "play-1",
      MediaSources: [{
        Id: "src-1",
        TranscodingUrl: "/videos/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee/master.m3u8?DeviceId=x",
        DefaultAudioStreamIndex: 3,
        MediaStreams: [
          { Type: "Video", Index: 0, Codec: "h264" },
          { Type: "Audio", Index: 3, Codec: "aac", Channels: 6 },
        ],
      }],
    };
    mockJellyfin.getPlaybackInfo.mockResolvedValue(ruby);
    const { POST } = await import("@/app/api/jellyfin/playback/start/route");
    const res = await POST(fakeReq({ itemId: validId, codecSupport: { video: { "mp4/h264": true }, audio: { aac: true } } }));
    expect(res.status).toBe(200);
    expect(mockJellyfin.getPlaybackInfo).toHaveBeenCalledTimes(2);
    const profiles = mockJellyfin.getPlaybackInfo.mock.calls.map((c) => (c[3] as { deviceProfile: { TranscodingProfiles: { MaxAudioChannels: string }[] } }).deviceProfile);
    expect(profiles[0].TranscodingProfiles[0].MaxAudioChannels).toBe("6");
    expect(profiles[1].TranscodingProfiles[0].MaxAudioChannels).toBe("5");
  });

  it("ne renégocie pas un AAC 5.1 ordinaire", async () => {
    mockVerifySessionFull.mockResolvedValue({ u: "basile", jfId: "jf-1", jfToken: "tok" });
    mockJellyfin.getPlaybackInfo.mockResolvedValue({
      PlaySessionId: "play-1",
      MediaSources: [{
        Id: "src-1",
        TranscodingUrl: "/videos/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee/master.m3u8?DeviceId=x",
        DefaultAudioStreamIndex: 1,
        MediaStreams: [{ Type: "Audio", Index: 1, Codec: "aac", Channels: 6, ChannelLayout: "5.1" }],
      }],
    });
    const { POST } = await import("@/app/api/jellyfin/playback/start/route");
    await POST(fakeReq({ itemId: validId }));
    expect(mockJellyfin.getPlaybackInfo).toHaveBeenCalledTimes(1);
  });

  it("le dernier échelon du client ré-encode le son d'emblée, sans seconde demande", async () => {
    mockVerifySessionFull.mockResolvedValue({ u: "basile", jfId: "jf-1", jfToken: "tok" });
    mockJellyfin.getPlaybackInfo.mockResolvedValue({
      PlaySessionId: "play-1",
      MediaSources: [{ Id: "src-1", TranscodingUrl: "/videos/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee/master.m3u8?DeviceId=x", MediaStreams: [] }],
    });
    const { POST } = await import("@/app/api/jellyfin/playback/start/route");
    await POST(fakeReq({ itemId: validId, forceAudioTranscode: true }));
    expect(mockJellyfin.getPlaybackInfo).toHaveBeenCalledTimes(1);
    const profile = (mockJellyfin.getPlaybackInfo.mock.calls[0][3] as { deviceProfile: { TranscodingProfiles: { MaxAudioChannels: string; AudioCodec: string }[] } }).deviceProfile;
    expect(profile.TranscodingProfiles[0]).toMatchObject({ MaxAudioChannels: "2", AudioCodec: "aac" });
  });

  it("donne une adresse absolue et signée à toute lecture, pas seulement à une diffusion demandée", async () => {
    // 24/09/2026 : un film ouvert sur le téléphone puis envoyé à la télé par le bouton AirPlay de
    // la vidéo — la télé recevait l'adresse relative, sans jeton, et 624 refus en une heure.
    mockVerifySessionFull.mockResolvedValue({ u: "yves", jfId: "jf-1", jfToken: "tok" });
    mockJellyfin.getPlaybackInfo.mockResolvedValue({
      PlaySessionId: "play-1",
      MediaSources: [{ Id: "src-1", TranscodingUrl: "/videos/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee/master.m3u8?DeviceId=x", MediaStreams: [] }],
    });
    const req = Object.assign(fakeReq({ itemId: validId }), {
      headers: new Headers({ "x-forwarded-proto": "https", "x-forwarded-host": "cine.example" }),
    }) as unknown as NextRequest;
    const { POST } = await import("@/app/api/jellyfin/playback/start/route");
    const body = await (await POST(req)).json();
    expect(body.castUrl).toMatch(new RegExp(`^https://cine\\.example/api/jellyfin/stream/${validId}/master\\.m3u8\\?DeviceId=x&`));
    const { CAST_TOKEN_PARAM, verifyCastToken } = await import("@/lib/castToken");
    const token = new URL(body.castUrl).searchParams.get(CAST_TOKEN_PARAM);
    expect(await verifyCastToken(token, validId)).toBe("yves");
  });

  it("joue quand même si l'adresse signée ne peut pas être faite", async () => {
    mockVerifySessionFull.mockResolvedValue({ u: "yves", jfId: "jf-1", jfToken: "tok" });
    mockJellyfin.getPlaybackInfo.mockResolvedValue({
      PlaySessionId: "play-1",
      MediaSources: [{ Id: "src-1", TranscodingUrl: "/videos/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee/master.m3u8", MediaStreams: [] }],
    });
    const { POST } = await import("@/app/api/jellyfin/playback/start/route");
    // Aucun en-tête : l'origine publique est introuvable.
    const res = await POST(fakeReq({ itemId: validId }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.castUrl).toBeNull();
    expect(body.manifestUrl).toBe(`/api/jellyfin/stream/${validId}/master.m3u8`);
  });

  it("une erreur de Jellyfin ne recopie pas sa parole à un compte ordinaire (revue R2-M1, F65)", async () => {
    mockVerifySessionFull.mockResolvedValue({ jfId: "jf-1", jfToken: "tok", role: "user" });
    const { HttpError, UpstreamUnreachableError } = await import("@/lib/http");
    mockJellyfin.getPlaybackInfo.mockRejectedValueOnce(new HttpError("500 Internal Server Error: http://jellyfin-interne:8096 trace", 500));
    const { POST } = await import("@/app/api/jellyfin/playback/start/route");
    let res = await POST(fakeReq({ itemId: validId }));
    expect(res.status).toBe(502);
    let body = await res.json();
    expect(body.error).not.toContain("jellyfin-interne");
    expect(body.error).toBe("Le service a répondu par une erreur (500)");
    // Injoignable : le code que l'écran du lecteur traduit (« la bibliothèque ne répond pas »).
    mockJellyfin.getPlaybackInfo.mockRejectedValueOnce(new UpstreamUnreachableError("jellyfin-interne:8096 ne répond pas (ECONNREFUSED)", "ECONNREFUSED"));
    res = await POST(fakeReq({ itemId: validId }));
    expect(res.status).toBe(502);
    body = await res.json();
    expect(body).toEqual({ error: "Service injoignable", code: "upstream_unreachable" });
    // Le 401 reste la reconnexion demandée.
    mockJellyfin.getPlaybackInfo.mockRejectedValueOnce(new HttpError("401", 401));
    res = await POST(fakeReq({ itemId: validId }));
    expect(res.status).toBe(401);
    expect((await res.json()).code).toBe("jellyfin_reauth_required");
  });

  it("returns 502 when Jellyfin returns no MediaSource/TranscodingUrl", async () => {
    mockVerifySessionFull.mockResolvedValue({ jfId: "jf-1", jfToken: "tok" });
    mockJellyfin.getPlaybackInfo.mockResolvedValue({ PlaySessionId: "s", MediaSources: [] });
    const { POST } = await import("@/app/api/jellyfin/playback/start/route");
    const res = await POST(fakeReq({ itemId: validId }));
    expect(res.status).toBe(502);
  });

  it("maps subtitle and audio tracks from MediaStreams", async () => {
    mockVerifySessionFull.mockResolvedValue({ jfId: "jf-1", jfToken: "tok" });
    mockJellyfin.getPlaybackInfo.mockResolvedValue({
      PlaySessionId: "s",
      MediaSources: [{
        Id: "src-1",
        TranscodingUrl: "/videos/x/master.m3u8",
        MediaStreams: [
          { Type: "Subtitle", Index: 2, Language: "fre", DisplayTitle: "French", IsDefault: true },
          { Type: "Subtitle", Index: 3, Language: "eng", IsExternal: true },
          { Type: "Audio", Index: 1, Language: "eng", DisplayTitle: "English" },
        ],
      }],
    });
    const { POST } = await import("@/app/api/jellyfin/playback/start/route");
    const res = await POST(fakeReq({ itemId: validId }));
    const body = await res.json();
    expect(body.subtitleTracks[0]).toMatchObject({ index: 2, language: "fre", isDefault: true });
    // Seul un fichier à côté est revalidé à chaque choix : il peut être remplacé (24/12/2026).
    expect(body.subtitleTracks.map((t: { url: string }) => t.url.includes("&external=1"))).toEqual([false, true]);
    expect(body.audioTracks[0]).toMatchObject({ index: 1, language: "eng" });
  });

  it("returns null introSkip/creditsStart when timestamps aren't available (movie or unanalyzed episode)", async () => {
    mockVerifySessionFull.mockResolvedValue({ jfId: "jf-1", jfToken: "tok" });
    mockJellyfin.getPlaybackInfo.mockResolvedValue({
      PlaySessionId: "s", MediaSources: [{ Id: "src-1", TranscodingUrl: "/videos/x/m.m3u8", MediaStreams: [] }],
    });
    mockJellyfin.getEpisodeTimestamps.mockResolvedValue(null);
    const { POST } = await import("@/app/api/jellyfin/playback/start/route");
    const res = await POST(fakeReq({ itemId: validId }));
    const body = await res.json();
    expect(body.introSkip).toBeNull();
    expect(body.creditsStart).toBeNull();
  });

  it("converts a 401 HttpError from Jellyfin into a reauth-required response", async () => {
    mockVerifySessionFull.mockResolvedValue({ jfId: "jf-1", jfToken: "tok" });
    const { HttpError } = await import("@/lib/http");
    mockJellyfin.getPlaybackInfo.mockRejectedValue(new HttpError("expired", 401));
    const { POST } = await import("@/app/api/jellyfin/playback/start/route");
    const res = await POST(fakeReq({ itemId: validId }));
    expect(res.status).toBe(401);
    expect((await res.json()).code).toBe("jellyfin_reauth_required");
  });

  it("does not fail playback when reportPlaybackStart itself fails (best-effort)", async () => {
    mockVerifySessionFull.mockResolvedValue({ jfId: "jf-1", jfToken: "tok" });
    mockJellyfin.getPlaybackInfo.mockResolvedValue({
      PlaySessionId: "s", MediaSources: [{ Id: "src-1", TranscodingUrl: "/videos/x/m.m3u8", MediaStreams: [] }],
    });
    mockJellyfin.reportPlaybackStart.mockRejectedValue(new Error("report failed"));
    const { POST } = await import("@/app/api/jellyfin/playback/start/route");
    const res = await POST(fakeReq({ itemId: validId }));
    expect(res.status).toBe(200);
  });

  it("builds a static stream URL and reports DirectPlay when SupportsDirectPlay is true", async () => {
    mockVerifySessionFull.mockResolvedValue({ jfId: "jf-1", jfToken: "tok" });
    mockJellyfin.getPlaybackInfo.mockResolvedValue({
      PlaySessionId: "s",
      MediaSources: [{
        Id: "src-1",
        Container: "mp4",
        SupportsDirectPlay: true,
        SupportsDirectStream: true,
        MediaStreams: [{ Type: "Video", Index: 0, Codec: "h264" }],
      }],
    });
    const { POST } = await import("@/app/api/jellyfin/playback/start/route");
    const res = await POST(fakeReq({ itemId: validId }));
    const body = await res.json();
    expect(body.isDirectPlay).toBe(true);
    expect(body.manifestUrl).toBe(`/api/jellyfin/stream/${validId}/stream.mp4?static=true&mediaSourceId=src-1`);
    expect(body.playbackInfo.playMethod).toBe("DirectPlay");
    expect(mockJellyfin.reportPlaybackStart).toHaveBeenCalledWith("jf-1", validId, "tok", "s", "src-1", "DirectPlay", "Laterna", { name: "Navigateur", id: null });
  });

  describe("un fichier servi tel quel, sur une autre piste que sa première (24/12/2026)", () => {
    const streams = [
      { Type: "Video", Index: 0, Codec: "h264" },
      { Type: "Audio", Index: 1, Codec: "aac", Channels: 2, Language: "fre", IsDefault: true },
      { Type: "Audio", Index: 2, Codec: "aac", Channels: 2, Language: "eng" },
    ];
    const directPlay = { PlaySessionId: "s1", MediaSources: [{ Id: "src-1", Container: "mp4", SupportsDirectPlay: true, DefaultAudioStreamIndex: 1, MediaStreams: streams }] };
    const remuxed = { PlaySessionId: "s2", MediaSources: [{ Id: "src-1", Container: "mp4", SupportsDirectPlay: false, DefaultAudioStreamIndex: 1, TranscodingUrl: `/videos/${validId}/master.m3u8?VideoCodec=h264&PlaySessionId=s2`, MediaStreams: streams }] };
    const codecSupport = { video: { "mp4/h264": true }, audio: { aac: true } };
    const start = async (body: Record<string, unknown>) => {
      mockVerifySessionFull.mockResolvedValue({ jfId: "jf-1", jfToken: "tok" });
      const { POST } = await import("@/app/api/jellyfin/playback/start/route");
      return (await POST(fakeReq({ itemId: validId, codecSupport, nativeHls: false, ...body }))).json();
    };
    const secondary = (call: number) =>
      (mockJellyfin.getPlaybackInfo.mock.calls[call][3].deviceProfile.CodecProfiles as { Conditions: { Property: string }[] }[]).some((p) => p.Conditions.some((c) => c.Property === "IsSecondaryAudio"));

    it("renégocie une fois : l'élément ne joue que la première piste d'un fichier", async () => {
      mockJellyfin.getPlaybackInfo.mockReset().mockResolvedValueOnce(directPlay).mockResolvedValueOnce(remuxed);
      const body = await start({ audioStreamIndex: 2 });
      expect([secondary(0), secondary(1)]).toEqual([false, true]);
      expect(mockJellyfin.getPlaybackInfo.mock.calls[1][3].audioStreamIndex).toBe(2);
      expect(body).toMatchObject({ isDirectPlay: false, playSessionId: "s2", audioStreamIndex: 2 });
    });

    it("la première piste, demandée ou par défaut : une seule demande, la lecture directe d'avant", async () => {
      for (const audioStreamIndex of [1, undefined]) {
        mockJellyfin.getPlaybackInfo.mockReset().mockResolvedValue(directPlay);
        const body = await start({ audioStreamIndex });
        expect(mockJellyfin.getPlaybackInfo).toHaveBeenCalledTimes(1);
        expect(body).toMatchObject({ isDirectPlay: true, audioStreamIndex: 1 });
      }
    });

    it("sans flux en réponse, la lecture directe tient", async () => {
      mockJellyfin.getPlaybackInfo.mockReset().mockResolvedValueOnce(directPlay).mockResolvedValueOnce({ PlaySessionId: "s2", MediaSources: [] });
      expect(await start({ audioStreamIndex: 2 })).toMatchObject({ isDirectPlay: true, playSessionId: "s1" });
    });
  });

  it("nomme la piste que Jellyfin sert quand aucune n'est demandée, pas la première du fichier (24/12/2026)", async () => {
    mockVerifySessionFull.mockResolvedValue({ jfId: "jf-1", jfToken: "tok" });
    mockJellyfin.getPlaybackInfo.mockResolvedValue({
      PlaySessionId: "s",
      MediaSources: [{
        Id: "src-1",
        DefaultAudioStreamIndex: 2,
        TranscodingUrl: `/videos/${validId}/master.m3u8?VideoCodec=h264`,
        MediaStreams: [
          { Type: "Video", Index: 0, Codec: "h264" },
          { Type: "Audio", Index: 1, Codec: "ac3", Language: "fre", IsDefault: true },
          { Type: "Audio", Index: 2, Codec: "eac3", Language: "eng" },
        ],
      }],
    });
    const { POST } = await import("@/app/api/jellyfin/playback/start/route");
    const body = await (await POST(fakeReq({ itemId: validId }))).json();
    expect(body.audioStreamIndex).toBe(2);
    expect(body.playbackInfo.audio).toMatchObject({ codec: "eac3", language: "eng" });
  });

  // Le banc saute à la fin des films : annoncée, sa séance marquait le film vu sur le compte qui le
  // lance. Le lecteur natif n'annonçait rien ; ce chemin annonçait tout (27/09/2026).
  it("n'annonce rien à Jellyfin pour une lecture du banc d'essai", async () => {
    mockVerifySessionFull.mockResolvedValue({ jfId: "jf-1", jfToken: "tok" });
    mockJellyfin.getPlaybackInfo.mockResolvedValue({
      PlaySessionId: "s",
      MediaSources: [{
        Id: "src-1",
        Container: "mp4",
        SupportsDirectPlay: true,
        SupportsDirectStream: true,
        MediaStreams: [{ Type: "Video", Index: 0, Codec: "h264" }],
      }],
    });
    const { POST } = await import("@/app/api/jellyfin/playback/start/route");
    const res = await POST(fakeReq({ itemId: validId, bench: true }));
    expect(res.status).toBe(200);
    expect(mockJellyfin.reportPlaybackStart).not.toHaveBeenCalled();
  });

  it("n'annonce rien non plus pour un préchauffage de la version allégée (§78) — le lecteur serveur l'annoncera s'il le reprend", async () => {
    mockVerifySessionFull.mockResolvedValue({ jfId: "jf-1", jfToken: "tok" });
    mockJellyfin.getPlaybackInfo.mockResolvedValue({
      PlaySessionId: "s",
      MediaSources: [{ Id: "src-1", Container: "mp4", SupportsDirectPlay: true, SupportsDirectStream: true, MediaStreams: [{ Type: "Video", Index: 0, Codec: "h264" }] }],
    });
    const { POST } = await import("@/app/api/jellyfin/playback/start/route");
    const res = await POST(fakeReq({ itemId: validId, prewarm: true, lighter: true, maxBitrate: 1_500_000 }));
    expect(res.status).toBe(200);
    expect(mockJellyfin.reportPlaybackStart).not.toHaveBeenCalled();
    // Le profil de la version allégée : SDR et une largeur maximale.
    const profile = JSON.stringify(mockJellyfin.getPlaybackInfo.mock.calls.at(-1));
    expect(profile).toContain('"Property":"Width"');
    expect(profile).toContain('"Value":"SDR"');
  });

  it("un préchauffage transcodé retient sa séance pour ce compte et l'appareil de son adresse : seule celle-là s'arrêtera (§78)", async () => {
    const { forgetPrewarmSessions, takePrewarmSession } = await import("@/lib/prewarmSessions");
    forgetPrewarmSessions();
    mockVerifySessionFull.mockResolvedValue({ jfId: "jf-1", jfToken: "tok" });
    mockJellyfin.getPlaybackInfo.mockResolvedValue({
      PlaySessionId: "ps-pre",
      MediaSources: [{ Id: "src-1", TranscodingUrl: "/videos/x/master.m3u8?DeviceId=dev-9&PlaySessionId=ps-pre&VideoCodec=hevc", MediaStreams: [{ Type: "Video", Index: 0, Codec: "hevc" }] }],
    });
    const { POST } = await import("@/app/api/jellyfin/playback/start/route");
    expect((await POST(fakeReq({ itemId: validId, prewarm: true, lighter: true, maxBitrate: 1_500_000, nativeHls: false }))).status).toBe(200);
    expect(takePrewarmSession("jf-2", "ps-pre", "dev-9")).toBe(false);
    expect(takePrewarmSession("jf-1", "ps-pre", "dev-9")).toBe(true);
    // Une lecture ordinaire ne retient rien.
    expect((await POST(fakeReq({ itemId: validId, nativeHls: false }))).status).toBe(200);
    expect(takePrewarmSession("jf-1", "ps-pre", "dev-9")).toBe(false);
  });

  it("arrête le transcodage précédent du même titre pour la même connexion, avant le nouveau — relances AirPlay empilées (29/11/2026)", async () => {
    const { forgetServerTranscodes } = await import("@/lib/serverTranscodes");
    forgetServerTranscodes();
    const answer = (ps: string) => ({
      PlaySessionId: ps,
      MediaSources: [{ Id: "src-1", TranscodingUrl: `/videos/x/master.m3u8?DeviceId=dev-1&PlaySessionId=${ps}`, MediaStreams: [] }],
    });
    const { POST } = await import("@/app/api/jellyfin/playback/start/route");
    mockVerifySessionFull.mockResolvedValue({ jfId: "jf-1", jfToken: "tok", jti: "conn-1" });
    mockJellyfin.getPlaybackInfo.mockResolvedValue(answer("ps-1"));
    expect((await POST(fakeReq({ itemId: validId, nativeHls: false }))).status).toBe(200);
    expect(mockJellyfin.stopTranscode).not.toHaveBeenCalled();
    // Un préchauffage tourne pendant la lecture : il n'arrête rien et ne remplace rien.
    mockJellyfin.getPlaybackInfo.mockResolvedValue(answer("ps-pre"));
    expect((await POST(fakeReq({ itemId: validId, prewarm: true, lighter: true, nativeHls: false }))).status).toBe(200);
    expect(mockJellyfin.stopTranscode).not.toHaveBeenCalled();
    // Un autre titre, une autre connexion, un autre compte : rien d'arrêté.
    mockJellyfin.getPlaybackInfo.mockResolvedValue(answer("ps-2"));
    expect((await POST(fakeReq({ itemId: "b".repeat(32), nativeHls: false }))).status).toBe(200);
    mockVerifySessionFull.mockResolvedValue({ jfId: "jf-1", jfToken: "tok", jti: "conn-2" });
    expect((await POST(fakeReq({ itemId: validId, nativeHls: false }))).status).toBe(200);
    mockVerifySessionFull.mockResolvedValue({ jfId: "jf-2", jfToken: "tok", jti: "conn-1" });
    expect((await POST(fakeReq({ itemId: validId, nativeHls: false }))).status).toBe(200);
    expect(mockJellyfin.stopTranscode).not.toHaveBeenCalled();
    // La même connexion relance le même titre : l'ancien transcodage est arrêté, sous son appareil.
    mockVerifySessionFull.mockResolvedValue({ jfId: "jf-1", jfToken: "tok", jti: "conn-1" });
    mockJellyfin.getPlaybackInfo.mockResolvedValue(answer("ps-3"));
    expect((await POST(fakeReq({ itemId: validId, nativeHls: false }))).status).toBe(200);
    expect(mockJellyfin.stopTranscode).toHaveBeenCalledTimes(1);
    expect(mockJellyfin.stopTranscode).toHaveBeenCalledWith("dev-1", "ps-1");
    // Un arrêt refusé par Jellyfin ne coûte pas la lecture.
    mockJellyfin.stopTranscode.mockRejectedValueOnce(new Error("ActiveEncodings 500"));
    mockJellyfin.getPlaybackInfo.mockResolvedValue(answer("ps-4"));
    expect((await POST(fakeReq({ itemId: validId, nativeHls: false }))).status).toBe(200);
    expect(mockJellyfin.stopTranscode).toHaveBeenLastCalledWith("dev-1", "ps-3");
  });

  it("une relance du même titre libère aussi la place de l'ancienne séance parmi les cinq du compte — sinon la sixième relance est refusée (29/11/2026)", async () => {
    const { forgetServerTranscodes } = await import("@/lib/serverTranscodes");
    const { admitTranscode, activeTranscodes, resetTranscodeBudget } = await import("@/lib/transcodeBudget");
    forgetServerTranscodes();
    resetTranscodeBudget();
    const { POST } = await import("@/app/api/jellyfin/playback/start/route");
    mockVerifySessionFull.mockResolvedValue({ jfId: "jf-budget", jfToken: "tok", jti: "conn-1" });
    // Huit relances de suite : chacune négociée, puis ouverte par le relais de flux comme le ferait le téléviseur.
    for (let i = 1; i <= 8; i++) {
      mockJellyfin.getPlaybackInfo.mockResolvedValue({
        PlaySessionId: `relance-${i}`,
        MediaSources: [{ Id: "src-1", TranscodingUrl: `/videos/x/master.m3u8?DeviceId=dev-1&PlaySessionId=relance-${i}`, MediaStreams: [] }],
      });
      expect((await POST(fakeReq({ itemId: validId, nativeHls: false }))).status).toBe(200);
      expect(admitTranscode("jf-budget", `relance-${i}`)).toBe(true);
    }
    // Une seule séance compte : la dernière.
    expect(activeTranscodes("jf-budget")).toBe(1);
    resetTranscodeBudget();
  });

  it("labels playMethod Transcode when the source's own video codec isn't in the accepted VideoCodec list — a real re-encode, regardless of the reason text", async () => {
    mockVerifySessionFull.mockResolvedValue({ jfId: "jf-1", jfToken: "tok" });
    mockJellyfin.getPlaybackInfo.mockResolvedValue({
      PlaySessionId: "s",
      MediaSources: [{
        Id: "src-1",
        TranscodingUrl: "/videos/x/master.m3u8?VideoCodec=h264&TranscodeReasons=AudioCodecNotSupported",
        MediaStreams: [{ Type: "Video", Index: 0, Codec: "hevc" }],
      }],
    });
    const { POST } = await import("@/app/api/jellyfin/playback/start/route");
    const res = await POST(fakeReq({ itemId: validId }));
    const body = await res.json();
    // hevc (the source's real codec) isn't in the accepted "h264" list -> a genuine re-encode,
    // even though the reason text alone (AudioCodecNotSupported) would suggest otherwise. This
    // is exactly the real-world case found live: two browsers negotiating the same file, same
    // kind of reason text, but one got a real video copy and the other a full re-encode.
    expect(body.playbackInfo.playMethod).toBe("Transcode");
    expect(mockJellyfin.reportPlaybackStart).toHaveBeenCalledWith("jf-1", validId, "tok", "s", "src-1", "Transcode", "Laterna", { name: "Navigateur", id: null });
  });

  it("excludes disableAudioCodecs from the negotiated DeviceProfile even when the browser claims support", async () => {
    mockVerifySessionFull.mockResolvedValue({ jfId: "jf-1", jfToken: "tok" });
    mockJellyfin.getPlaybackInfo.mockResolvedValue({
      PlaySessionId: "s",
      MediaSources: [{ Id: "src-1", TranscodingUrl: "/videos/x/master.m3u8?VideoCodec=hevc", MediaStreams: [] }],
    });
    const { POST } = await import("@/app/api/jellyfin/playback/start/route");
    await POST(
      fakeReq({
        itemId: validId,
        // The browser claims eac3 support (canPlayType overreports — the real-world case being
        // an iPhone whose native HLS pipeline rejects ec-3 despite a truthy canPlayType), and
        // the client's fallback ladder asks for it to be excluded after a failed attempt.
        codecSupport: { video: { "mp4/hevc": true }, audio: { aac: true, eac3: true } },
        disableAudioCodecs: ["eac3"],
      })
    );
    const profile = mockJellyfin.getPlaybackInfo.mock.calls[0][3].deviceProfile;
    expect(profile.TranscodingProfiles[0].AudioCodec).toBe("aac");
    expect(profile.DirectPlayProfiles[0].AudioCodec).toBe("aac");
  });

  it("la marche H.264 du client : ni HEVC ni HDR déclarés, 1080p au plus, même quand le navigateur dit lire le HEVC", async () => {
    mockVerifySessionFull.mockResolvedValue({ jfId: "jf-1", jfToken: "tok" });
    mockJellyfin.getPlaybackInfo.mockResolvedValue({
      PlaySessionId: "s",
      MediaSources: [{ Id: "src-1", TranscodingUrl: "/videos/x/master.m3u8?VideoCodec=h264", MediaStreams: [] }],
    });
    const { POST } = await import("@/app/api/jellyfin/playback/start/route");
    // Un Android qui annonce le HEVC 10 bits et ne le décode pas (19/10/2026).
    await POST(fakeReq({ itemId: validId, codecSupport: { video: { "mp4/h264": true, "mp4/hevc": true, "mp4/hevc10": true }, audio: { aac: true } }, videoH264Only: true, maxBitrate: 120_000_000 }));
    const profile = mockJellyfin.getPlaybackInfo.mock.calls[0][3].deviceProfile;
    expect(profile.TranscodingProfiles[0].VideoCodec).toBe("h264");
    expect(profile.DirectPlayProfiles[0].VideoCodec).toBe("h264");
    const h264 = profile.CodecProfiles.find((p: { Codec: string }) => p.Codec === "h264");
    expect(h264.Conditions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ Property: "VideoRangeType", Value: "SDR" }),
        expect.objectContaining({ Property: "Width", Value: "1920" }),
      ])
    );
  });

  it("labels playMethod DirectStream when the source's own video codec IS in the accepted VideoCodec list — a real copy, no re-encode", async () => {
    mockVerifySessionFull.mockResolvedValue({ jfId: "jf-1", jfToken: "tok" });
    mockJellyfin.getPlaybackInfo.mockResolvedValue({
      PlaySessionId: "s",
      MediaSources: [{
        Id: "src-1",
        TranscodingUrl: "/videos/x/master.m3u8?VideoCodec=h264,hevc&TranscodeReasons=AudioCodecNotSupported",
        MediaStreams: [{ Type: "Video", Index: 0, Codec: "hevc" }],
      }],
    });
    const { POST } = await import("@/app/api/jellyfin/playback/start/route");
    const res = await POST(fakeReq({ itemId: validId }));
    const body = await res.json();
    expect(body.playbackInfo.playMethod).toBe("DirectStream");
    expect(body.playbackInfo.transcodeReasons).toEqual(["AudioCodecNotSupported"]);
  });

  // Found live on a 10-bit HEVC file (`(500) jours ensemble`) negotiated for a device whose
  // mp4/hevc10 probe says no: VideoCodec still lists hevc — it's what the client accepts, not
  // what ffmpeg will produce — while the server says outright it will re-encode. The reason wins.
  it("labels playMethod Transcode when TranscodeReasons carries a video-level reason, even though the source codec IS in the accepted list", async () => {
    mockVerifySessionFull.mockResolvedValue({ jfId: "jf-1", jfToken: "tok" });
    mockJellyfin.getPlaybackInfo.mockResolvedValue({
      PlaySessionId: "s",
      MediaSources: [{
        Id: "src-1",
        TranscodingUrl:
          "/videos/x/master.m3u8?VideoCodec=h264,hevc&TranscodeReasons=ContainerNotSupported,VideoBitDepthNotSupported",
        MediaStreams: [{ Type: "Video", Index: 0, Codec: "hevc", BitDepth: 10 }],
      }],
    });
    const { POST } = await import("@/app/api/jellyfin/playback/start/route");
    const res = await POST(fakeReq({ itemId: validId }));
    const body = await res.json();
    expect(body.playbackInfo.playMethod).toBe("Transcode");
    expect(mockJellyfin.reportPlaybackStart).toHaveBeenCalledWith("jf-1", validId, "tok", "s", "src-1", "Transcode", "Laterna", { name: "Navigateur", id: null });
  });

  // The counterpart the closed list protects: a container remux with the video copied. Same file,
  // same accepted-codec list, only ContainerNotSupported — still a genuine DirectStream.
  it("keeps DirectStream when the only reason is a container one", async () => {
    mockVerifySessionFull.mockResolvedValue({ jfId: "jf-1", jfToken: "tok" });
    mockJellyfin.getPlaybackInfo.mockResolvedValue({
      PlaySessionId: "s",
      MediaSources: [{
        Id: "src-1",
        TranscodingUrl: "/videos/x/master.m3u8?VideoCodec=h264,hevc&TranscodeReasons=ContainerNotSupported",
        MediaStreams: [{ Type: "Video", Index: 0, Codec: "hevc", BitDepth: 10 }],
      }],
    });
    const { POST } = await import("@/app/api/jellyfin/playback/start/route");
    const res = await POST(fakeReq({ itemId: validId }));
    const body = await res.json();
    expect(body.playbackInfo.playMethod).toBe("DirectStream");
  });

  // The pre-warm exists to absorb ffmpeg's startup for Safari's native HLS pipeline, which gives
  // up on a slow first manifest. hls.js retries patiently and gains nothing from waiting here.
  function transcodingSource() {
    mockVerifySessionFull.mockResolvedValue({ jfId: "jf-1", jfToken: "tok" });
    mockJellyfin.getPlaybackInfo.mockResolvedValue({
      PlaySessionId: "play-1",
      MediaSources: [{ Id: "src-1", TranscodingUrl: "/videos/aaaa/master.m3u8?x=1", MediaStreams: [] }],
    });
  }

  it("pre-warms the transcode for a native-HLS client", async () => {
    transcodingSource();
    const { POST } = await import("@/app/api/jellyfin/playback/start/route");
    await POST(fakeReq({ itemId: validId, nativeHls: true }));
    expect(mockFetch).toHaveBeenCalledOnce();
    expect(String(mockFetch.mock.calls[0][0])).toContain("/videos/aaaa/master.m3u8");
  });

  it("still pre-warms when the client doesn't say (an older client)", async () => {
    transcodingSource();
    const { POST } = await import("@/app/api/jellyfin/playback/start/route");
    await POST(fakeReq({ itemId: validId }));
    expect(mockFetch).toHaveBeenCalledOnce();
  });

  it("panneau technique : le débit visé par Jellyfin, la plage de la source et ce que le maître préchauffé annonce — sans requête de plus", async () => {
    mockVerifySessionFull.mockResolvedValue({ jfId: "jf-1", jfToken: "tok" });
    mockJellyfin.getPlaybackInfo.mockResolvedValue({
      PlaySessionId: "play-1",
      MediaSources: [{
        Id: "src-1",
        TranscodingUrl: "/videos/aaaa/master.m3u8?VideoCodec=hevc,h264&VideoBitrate=1116000&AudioBitrate=384000&TranscodeReasons=ContainerBitrateExceedsLimit,VideoRangeTypeNotSupported",
        MediaStreams: [{ Type: "Video", Index: 0, Codec: "hevc", BitRate: 6_131_829, Width: 3840, VideoRangeType: "DOVIWithHDR10" }],
      }],
    });
    mockFetch.mockResolvedValueOnce({
      ok: true,
      text: async () => '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1500000,VIDEO-RANGE=SDR,CODECS="hvc1.2.4.L150.B0,mp4a.40.2",RESOLUTION=1280x533\nmain.m3u8\n',
    });
    const { POST } = await import("@/app/api/jellyfin/playback/start/route");
    const body = await (await POST(fakeReq({ itemId: validId, nativeHls: true, lighter: true, maxBitrate: 1_500_000 }))).json();
    expect(mockFetch).toHaveBeenCalledOnce();
    expect(body.playbackInfo).toMatchObject({
      playMethod: "Transcode",
      streamBitrate: 1_500_000,
      video: { bitRate: 6_131_829, rangeType: "DOVIWithHDR10" },
      served: { codecs: "hvc1.2.4.L150.B0,mp4a.40.2", videoRange: "SDR" },
    });
    // hls.js : pas de maître lu ici (il le lit lui-même), rien d'annoncé.
    mockJellyfin.getPlaybackInfo.mockClear();
    const hlsJs = await (await POST(fakeReq({ itemId: validId, nativeHls: false }))).json();
    expect(hlsJs.playbackInfo.served).toBeNull();
    expect(hlsJs.playbackInfo.streamBitrate).toBe(1_500_000);
  });

  // LECTEUR-9 (15/10/2026) : sans plafond (100 Mbit/s), Jellyfin recopie le plafond dans `VideoBitrate`.
  // « Le Grinch » (2,5 Mbit/s) était « diffusé à 100 Mb/s », et §77/§78 jugeaient le lien contre 100.
  it("débit visé : le plafond recopié par Jellyfin n'est pas un débit — le besoin retombe sur la source", async () => {
    mockVerifySessionFull.mockResolvedValue({ jfId: "jf-1", jfToken: "tok" });
    const grinch = (videoBitrate: number, sourceVideo: number) => ({
      PlaySessionId: "play-1",
      MediaSources: [{
        Id: "src-1",
        TranscodingUrl: `/videos/aaaa/master.m3u8?VideoCodec=h264&VideoBitrate=${videoBitrate}&AudioBitrate=236851&TranscodeReasons=VideoCodecNotSupported`,
        MediaStreams: [
          { Type: "Video", Index: 0, Codec: "hevc", BitRate: sourceVideo, Width: 1920 },
          { Type: "Audio", Index: 1, Codec: "eac3", BitRate: 640_000 },
        ],
      }],
    });
    const { POST } = await import("@/app/api/jellyfin/playback/start/route");
    // Le cas relevé : plafond 100 Mbit/s, source 2,5 → aucun débit visé (le besoin sera la source).
    mockJellyfin.getPlaybackInfo.mockResolvedValue(grinch(99_763_149, 1_900_000));
    let body = await (await POST(fakeReq({ itemId: validId, nativeHls: false, maxBitrate: 100_000_000 }))).json();
    expect(body.playbackInfo.playMethod).toBe("Transcode");
    expect(body.playbackInfo.streamBitrate).toBeNull();
    // Un plafond qui mord vraiment (classe 3g, source plus lourde) : la somme est ce que ffmpeg produit.
    mockJellyfin.getPlaybackInfo.mockResolvedValue(grinch(6_163_149, 18_000_000));
    body = await (await POST(fakeReq({ itemId: validId, nativeHls: false, maxBitrate: 6_400_000 }))).json();
    expect(body.playbackInfo.streamBitrate).toBe(6_400_000);
    // Une version allégée garde son palier, même au ras du plafond qu'elle a elle-même choisi.
    mockJellyfin.getPlaybackInfo.mockResolvedValue(grinch(1_263_149, 1_900_000));
    body = await (await POST(fakeReq({ itemId: validId, nativeHls: false, maxBitrate: 1_500_000, lighter: true }))).json();
    expect(body.playbackInfo.streamBitrate).toBe(1_500_000);
  });

  it("skips the pre-warm for an hls.js client, so the response isn't held behind ffmpeg", async () => {
    transcodingSource();
    const { POST } = await import("@/app/api/jellyfin/playback/start/route");
    const res = await POST(fakeReq({ itemId: validId, nativeHls: false }));
    expect(mockFetch).not.toHaveBeenCalled();
    expect(res.status).toBe(200);
  });
});

/**
 * Les pistes voyagent en **faits**, plus en étiquettes déjà écrites.
 *
 * Cette route composait le libellé du menu depuis le `DisplayTitle` de Jellyfin — « French -
 * Dolby Digital - 5.1 - Par défaut ». Le lecteur natif écrit « Français — 5.1 ». Deux
 * vocabulaires pour les mêmes pistes, et le second s'affichait précisément quand on venait de
 * basculer depuis le premier. L'étiquette se construit désormais côté navigateur, qui seul sait
 * dans quelle langue l'interface est réglée.
 */
describe("ce que la route dit des pistes", () => {
  /** Une source minimale qui porte une piste de chaque sorte. */
  async function corps() {
    mockJellyfin.getPlaybackInfo.mockResolvedValue({
      PlaySessionId: "s",
      MediaSources: [
        {
          Id: "src",
          SupportsDirectPlay: true,
          MediaStreams: [
            { Type: "Audio", Index: 1, Language: "fra", Title: "VFF", Codec: "eac3", Channels: 6, Profile: null, IsDefault: true },
            { Type: "Subtitle", Index: 2, Language: "fra", Title: "Forcés", IsForced: true, IsHearingImpaired: false, IsExternal: false, IsDefault: false },
          ],
        },
      ],
    });
    const { POST } = await import("@/app/api/jellyfin/playback/start/route");
    return (await POST(fakeReq({ itemId: validId }))).json();
  }

  it("envoie les faits du fichier, et aucune étiquette", async () => {
    const body = await corps();
    const audio = body.audioTracks?.[0];
    expect(audio).toBeDefined();
    expect(audio).not.toHaveProperty("label");
    for (const champ of ["index", "language", "title", "codec", "channels", "profile", "isDefault"]) {
      expect(audio, champ).toHaveProperty(champ);
    }
  });

  it("dit d'un sous-titre s'il est forcé, pour malentendants, ou posé à côté du film", async () => {
    const body = await corps();
    const st = body.subtitleTracks?.[0];
    if (!st) return;
    expect(st).not.toHaveProperty("label");
    for (const champ of ["isForced", "isHearingImpaired", "isExternal", "url"]) {
      expect(st, champ).toHaveProperty(champ);
    }
  });
});

/**
 * `TranscodingUrl` porte le jeton de la personne (`ApiKey=`) : il ne doit sortir ni dans l'adresse
 * donnée à la page, ni dans celle donnée au téléviseur (25/09/2026, journal du relais inverse).
 */
describe("POST /api/jellyfin/playback/start — jeton de Jellyfin", () => {
  it("retire ApiKey de manifestUrl et de castUrl, et garde le reste", async () => {
    mockVerifySessionFull.mockResolvedValue({ u: "yves", jfId: "jf-1", jfToken: "tok" });
    mockJellyfin.getPlaybackInfo.mockResolvedValue({
      PlaySessionId: "play-1",
      MediaSources: [{
        Id: "src-1",
        TranscodingUrl: "/videos/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee/master.m3u8?DeviceId=x&ApiKey=jeton-secret&PlaySessionId=play-1",
        MediaStreams: [],
      }],
    });
    const req = Object.assign(fakeReq({ itemId: validId }), {
      headers: new Headers({ "x-forwarded-proto": "https", "x-forwarded-host": "cine.example" }),
    }) as unknown as NextRequest;
    const { POST } = await import("@/app/api/jellyfin/playback/start/route");
    const body = await (await POST(req)).json();
    expect(body.manifestUrl).toBe(`/api/jellyfin/stream/${validId}/master.m3u8?DeviceId=x&PlaySessionId=play-1`);
    expect(body.castUrl).not.toContain("jeton-secret");
    expect(body.castUrl).toMatch(/\/master\.m3u8\?DeviceId=x&PlaySessionId=play-1&/);
  });
});
