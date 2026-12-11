import { describe, it, expect, afterEach } from "vitest";
import http from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { relaySalonsUpgrade, installSalonsRelay, salonsPassAccount, salonsRelayLoad, SALONS_RELAY_KEY, SALONS_MAX_PER_ACCOUNT } from "../../server-boot/salonsRelay.mjs";
import { signSalonsPass } from "@/lib/salons/pass";
import { PASS_TEST_VECTOR } from "../../salons/src/pass";

/**
 * Le relais des WebSockets des salons (`server-boot/salonsRelay.mjs`, DECISIONS.md §146) : une connexion montante
 * de `/api/salons/ws` part vers le service et les octets passent dans les deux sens ; toute autre connexion
 * montante reste à Next ; sans adresse publiée, ou depuis une autre origine, refusée.
 *
 * Le « service » ici répond la poignée de main à la main et renvoie ce qu'il reçoit — c'est le relais qu'on
 * éprouve, pas le protocole WebSocket.
 */
const closers: (() => void)[] = [];
afterEach(async () => {
  while (closers.length) closers.pop()!();
  (globalThis as Record<symbol, unknown>)[SALONS_RELAY_KEY] = null;
  // Les places se rendent à la fermeture des sockets : laisser la boucle d'événements les voir.
  await waitFor(() => salonsRelayLoad().relayed === 0);
});

/** La clé que l'application publie au relais avec l'adresse (`src/lib/salons/relay.ts`). */
const KEY = "k".repeat(40);
const passFor = (sub: string, exp = Date.now() + 60_000) => encodeURIComponent(signSalonsPass({ sub, name: sub, admin: false, exp }, KEY));
const publish = (url: string) => ((globalThis as Record<symbol, unknown>)[SALONS_RELAY_KEY] = { url, key: KEY });

async function waitFor(ok: () => boolean, ms = 2000) {
  const end = Date.now() + ms;
  while (!ok() && Date.now() < end) await new Promise((r) => setTimeout(r, 10));
}

/** Les octets reçus après la poignée de main, jusqu'à la fin : une trame de fermeture WebSocket, ici. */
function closeCodeOf(res: { socket?: Socket; rest?: Buffer }): Promise<number | null> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = res.rest?.length ? [res.rest] : [];
    const done = () => {
      const all = Buffer.concat(chunks);
      resolve(all.length >= 4 && all[0] === 0x88 ? all.readUInt16BE(2) : null);
    };
    res.socket!.on("data", (d: Buffer) => chunks.push(d));
    res.socket!.on("end", done);
    res.socket!.on("close", done);
  });
}

async function listen(server: http.Server): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closers.push(() => server.close());
  return (server.address() as AddressInfo).port;
}

/** Un faux service : accepte la poignée de main sur `/ws`, note le chemin demandé, renvoie en écho. */
async function fakeService() {
  const seen: string[] = [];
  const server = http.createServer();
  server.on("upgrade", (req, socket: Socket) => {
    seen.push(req.url ?? "");
    socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: abc\r\n\r\n");
    socket.on("data", (chunk: Buffer) => socket.write(Buffer.concat([Buffer.from("écho:"), chunk])));
  });
  return { port: await listen(server), seen };
}

/** Le serveur de l'application : le relais branché, et un écouteur « Next » qui note ce qui lui arrive. */
async function appServer() {
  const reachedNext: string[] = [];
  const server = http.createServer();
  installSalonsRelay(server);
  server.on("upgrade", (req, socket: Socket) => {
    reachedNext.push(req.url ?? "");
    socket.destroy();
  });
  return { port: await listen(server), reachedNext };
}

function connect(port: number, path: string, headers: Record<string, string> = {}) {
  return new Promise<{ status: number; socket?: Socket; head?: string; rest?: Buffer }>((resolve) => {
    const req = http.request({ port, host: "127.0.0.1", path, headers: { Connection: "Upgrade", Upgrade: "websocket", "Sec-WebSocket-Key": "x", "Sec-WebSocket-Version": "13", ...headers } });
    req.on("upgrade", (res, socket, rest) => {
      closers.push(() => socket.destroy());
      resolve({ status: res.statusCode ?? 0, socket, head: res.headers["sec-websocket-accept"] as string, rest });
    });
    req.on("response", (res) => resolve({ status: res.statusCode ?? 0 }));
    req.on("error", () => resolve({ status: -1 }));
    req.end();
  });
}

describe("le relais des salons", () => {
  it("relaie la poignée de main (requête comprise) et les octets dans les deux sens", async () => {
    const service = await fakeService();
    publish(`http://127.0.0.1:${service.port}`);
    const app = await appServer();
    const pass = passFor("compte-1");
    const res = await connect(app.port, `/api/salons/ws?pass=${pass}&resume=r`);
    expect(res.status).toBe(101);
    expect(res.head).toBe("abc");
    expect(service.seen).toEqual([`/ws?pass=${pass}&resume=r`]);
    const reply = await new Promise<string>((resolve) => {
      res.socket!.once("data", (d) => resolve(d.toString()));
      res.socket!.write("bonjour");
    });
    expect(reply).toBe("écho:bonjour");
    expect(app.reachedNext).toEqual([]);
  });

  it("les autres connexions montantes vont à Next, comme avant", async () => {
    const app = await appServer();
    await connect(app.port, "/_next/webpack-hmr");
    expect(app.reachedNext).toEqual(["/_next/webpack-hmr"]);
  });

  it("sans adresse publiée (fonction coupée) : 503 ; service injoignable : 502", async () => {
    const app = await appServer();
    expect((await connect(app.port, `/api/salons/ws?pass=${passFor("compte-1")}`)).status).toBe(503);
    publish("http://127.0.0.1:1");
    expect((await connect(app.port, `/api/salons/ws?pass=${passFor("compte-1")}`)).status).toBe(502);
    expect(app.reachedNext).toEqual([]);
  });

  it("depuis une autre origine : refusée sans contacter le service", async () => {
    const service = await fakeService();
    publish(`http://127.0.0.1:${service.port}`);
    const app = await appServer();
    const res = await connect(app.port, `/api/salons/ws?pass=${passFor("compte-1")}`, { Origin: "https://ailleurs.example", Host: "app.example" });
    expect(res.status).toBe(403);
    expect(service.seen).toEqual([]);
    const same = await connect(app.port, `/api/salons/ws?pass=${passFor("compte-1")}`, { Origin: "https://app.example", Host: "app.example" });
    expect(same.status).toBe(101);
  });

  it("n'avale pas un chemin voisin", () => {
    const fake = { url: "/api/salons/wsx", headers: {} } as unknown as http.IncomingMessage;
    expect(relaySalonsUpgrade(fake, {} as Socket, Buffer.alloc(0), { url: "http://x", key: KEY })).toBe(false);
  });

  // Audit du 10/12/2026, F12/F90 : sans laissez-passer, une connexion anonyme tenait une des 256 places du relais
  // (le service accepte la poignée de main avant de fermer, et `ws` attend 30 s la réponse à sa fermeture).
  it("sans laissez-passer valable : fermée en 4401 par le relais lui-même, sans contacter le service ni réserver de place", async () => {
    const service = await fakeService();
    publish(`http://127.0.0.1:${service.port}`);
    const app = await appServer();
    const forged = encodeURIComponent(signSalonsPass({ sub: "x", name: "x", admin: false, exp: Date.now() + 60_000 }, "autre-clé-".repeat(5)));
    for (const query of ["", "?pass=", "?pass=v1.a.b", `?pass=${forged}`, `?pass=${passFor("compte-1", Date.now() - 1)}`]) {
      const res = await connect(app.port, `/api/salons/ws${query}`);
      expect(res.status).toBe(101);
      expect(await closeCodeOf(res)).toBe(4401);
    }
    expect(service.seen).toEqual([]);
    expect(salonsRelayLoad().relayed).toBe(0);
  });

  it("au plus quatre connexions par compte : la suivante est fermée en 4429, un autre compte passe, une place rendue se reprend", async () => {
    const service = await fakeService();
    publish(`http://127.0.0.1:${service.port}`);
    const app = await appServer();
    const held = [];
    for (let i = 0; i < SALONS_MAX_PER_ACCOUNT; i++) {
      const res = await connect(app.port, `/api/salons/ws?pass=${passFor("compte-1")}`);
      expect(res.status).toBe(101);
      held.push(res);
    }
    expect(SALONS_MAX_PER_ACCOUNT).toBe(4);
    const extra = await connect(app.port, `/api/salons/ws?pass=${passFor("compte-1")}`);
    expect(await closeCodeOf(extra)).toBe(4429);
    expect(service.seen).toHaveLength(4);
    expect(salonsRelayLoad()).toEqual({ relayed: 4, accounts: { "compte-1": 4 } });

    const other = await connect(app.port, `/api/salons/ws?pass=${passFor("compte-2")}`);
    expect(other.status).toBe(101);
    expect(service.seen).toHaveLength(5);

    held[0].socket!.destroy();
    await waitFor(() => salonsRelayLoad().accounts["compte-1"] === 3);
    const again = await connect(app.port, `/api/salons/ws?pass=${passFor("compte-1")}`);
    expect(again.status).toBe(101);
    expect(service.seen).toHaveLength(6);
  });

  it("une poignée de main en cours tient sa place, et la rend si le navigateur part avant la réponse du service", async () => {
    const seen: string[] = [];
    const silent = http.createServer();
    const pending: Socket[] = [];
    silent.on("upgrade", (req, socket: Socket) => {
      seen.push(req.url ?? "");
      pending.push(socket); // ne répond jamais
    });
    const port = await listen(silent);
    closers.push(() => pending.forEach((s) => s.destroy()));
    publish(`http://127.0.0.1:${port}`);
    const app = await appServer();
    const req = http.request({ port: app.port, host: "127.0.0.1", path: `/api/salons/ws?pass=${passFor("compte-1")}`, headers: { Connection: "Upgrade", Upgrade: "websocket", "Sec-WebSocket-Key": "x", "Sec-WebSocket-Version": "13" } });
    req.on("error", () => {});
    req.end();
    await waitFor(() => seen.length === 1);
    expect(salonsRelayLoad().relayed).toBe(1);
    req.destroy();
    await waitFor(() => salonsRelayLoad().relayed === 0);
    expect(salonsRelayLoad()).toEqual({ relayed: 0, accounts: {} });
  });

  it("vérifie le laissez-passer au même format que le service (vecteur partagé)", () => {
    const { key, token, claims } = PASS_TEST_VECTOR;
    expect(salonsPassAccount(token, key, claims.exp - 1)).toBe("compte-1");
    expect(salonsPassAccount(token, key, claims.exp)).toBeNull();
    expect(salonsPassAccount(token, `${key}x`, claims.exp - 1)).toBeNull();
    expect(salonsPassAccount(token.slice(0, -2), key, claims.exp - 1)).toBeNull();
    expect(salonsPassAccount(token, "", claims.exp - 1)).toBeNull();
  });
});
