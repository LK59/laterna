// Le relais des salons du chalet (DECISIONS.md §146) : les connexions WebSocket de `/api/salons/ws`, prises
// avant Next et passées au service `laterna-salons` sur le réseau Docker.
//
// Pourquoi ici : les navigateurs ne parlent qu'à l'adresse de Laterna (même domaine, même HTTPS, même
// politique de sécurité — `connect-src 'self'`) ; le relais inverse laisse déjà passer les WebSockets jusqu'à
// ce conteneur ; et Next ne sait pas tenir une connexion permanente. Le service, lui, n'est publié nulle part.
//
// L'adresse du service et la clé des laissez-passer viennent de l'application elle-même (réglages → `.env` →
// défaut, relus à chaque demande de laissez-passer : `src/lib/salons/relay.ts`), publiées sous un symbole partagé
// — même processus, comme les autres états que l'application partage par `Symbol.for`. Rien de publié (fonction
// coupée, jamais demandée) : la connexion est refusée en 503.
//
// Ce relais refuse une connexion venue d'une autre origine, et **vérifie le laissez-passer avant de réserver
// quoi que ce soit** (audit du 10/12/2026, F12/F90) : il ne vérifiait rien, et le service accepte la poignée de
// main avant de fermer en 4401 — `ws` garde alors la socket 30 s si le client ne répond pas à la fermeture. Une
// dizaine de connexions anonymes par seconde, sans Origin ni laissez-passer, tenaient les 256 places et chaque
// joueur recevait 503. Désormais une connexion sans laissez-passer valable ne touche ni le service ni le budget :
// le relais répond lui-même la poignée de main et ferme en 4401, comme le service (jamais un 4xx que CrowdSec
// compterait, §146 ; le chalet redemande un laissez-passer une fois, puis se dit indisponible). Les places sont
// comptées dès la réservation (une rafale de poignées de main en cours dépassait le plafond) et par compte
// (`sub` du laissez-passer) : un seul compte du foyer ne peut plus tenir tout le budget.

import http from "node:http";
import { createHash, createHmac, timingSafeEqual } from "node:crypto";

export const SALONS_RELAY_KEY = Symbol.for("cine-app.salons.relay");
export const SALONS_SOCKET_PATH = "/api/salons/ws";
/** Connexions relayées en même temps, au plus (8 personnes par salon : il y a de la marge). */
export const SALONS_MAX_SOCKETS = 256;
/**
 * Connexions relayées en même temps pour un même compte. Le chalet n'en ouvre qu'une par onglet ; une coupure de
 * réseau peut en laisser une fantôme le temps du battement du service (30 s au plus) pendant que la nouvelle
 * s'ouvre : quatre laissent deux onglets ou deux appareils se reconnecter sans gêne. Le service applique le même
 * nombre à ses places (`MAX_PLACES_PER_ACCOUNT`, `salons/src/rooms.ts`).
 */
export const SALONS_MAX_PER_ACCOUNT = 4;
const CONNECT_TIMEOUT_MS = 5000;
/** Codes de fermeture du service (`salons/src/server.ts`), que le chalet sait lire. */
const CLOSE_PASS = 4401;
const CLOSE_RATE = 4429;

/** Places réservées (poignées de main en cours comprises), au total et par compte. */
let relayed = 0;
const perAccount = new Map();

/** @internal — pour les tests : les places tenues en ce moment. */
export function salonsRelayLoad() {
  return { relayed, accounts: Object.fromEntries(perAccount) };
}

/**
 * Le compte (`sub`) d'un laissez-passer valable et non expiré, sinon `null`. Le même format que
 * `salons/src/pass.ts` (qui reste l'autorité : il vérifie aussi le reste de la charge) — le vecteur partagé
 * `PASS_TEST_VECTOR` l'éprouve ici aussi (`salons-relay.test.ts`).
 */
export function salonsPassAccount(token, key, now = Date.now()) {
  if (typeof token !== "string" || typeof key !== "string" || key.length === 0) return null;
  if (token.length > 1024 || !token.startsWith("v1.")) return null;
  const rest = token.slice(3);
  const dot = rest.indexOf(".");
  if (dot <= 0) return null;
  const payload = rest.slice(0, dot);
  const given = Buffer.from(rest.slice(dot + 1), "base64url");
  const expected = createHmac("sha256", key).update(`v1.${payload}`).digest();
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  let claims;
  try {
    claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (!claims || typeof claims !== "object") return null;
  if (typeof claims.sub !== "string" || claims.sub.length === 0 || claims.sub.length > 64) return null;
  if (typeof claims.exp !== "number" || !Number.isFinite(claims.exp) || claims.exp <= now) return null;
  return claims.sub;
}

/** Les en-têtes d'une poignée de main WebSocket que le service doit voir, et eux seuls. */
const FORWARDED = ["upgrade", "connection", "sec-websocket-key", "sec-websocket-version", "sec-websocket-extensions", "sec-websocket-protocol", "user-agent"];

function refuse(socket, status, text) {
  try {
    socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  } catch {
    /* déjà fermée */
  }
}

/**
 * Accepte la poignée de main puis ferme aussitôt avec un code à nous — ce que le service fait d'un laissez-passer
 * refusé, sans le déranger ni réserver de place. Sans clé WebSocket (pas un navigateur), un simple 400.
 */
function closeAfterHandshake(socket, key, code, reason) {
  if (typeof key !== "string" || key.length === 0) return refuse(socket, 400, "Bad Request");
  const accept = createHash("sha1").update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
  const text = Buffer.from(reason, "utf8").subarray(0, 120);
  // Trame de fermeture du serveur (non masquée) : FIN + opcode 8, longueur, code sur deux octets, raison.
  const frame = Buffer.concat([Buffer.from([0x88, 2 + text.length, code >> 8, code & 0xff]), text]);
  try {
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    socket.end(frame);
  } catch {
    /* déjà fermée */
  }
  // Un client qui ne referme pas de son côté ne garde pas la socket pour autant.
  setTimeout(() => socket.destroy(), 1000).unref?.();
}

/**
 * Prend une connexion montante si elle est pour les salons. Rend `true` quand elle est prise (relayée ou refusée),
 * `false` sinon — le serveur la passe alors à Next comme avant.
 */
export function relaySalonsUpgrade(req, socket, head, target = globalThis[SALONS_RELAY_KEY]) {
  const url = req.url ?? "";
  const query = url.indexOf("?");
  const path = query >= 0 ? url.slice(0, query) : url;
  if (path !== SALONS_SOCKET_PATH) return false;
  socket.on("error", () => socket.destroy());

  const origin = req.headers.origin;
  if (origin) {
    let sameHost = false;
    try {
      sameHost = new URL(origin).host === req.headers.host;
    } catch {
      sameHost = false;
    }
    if (!sameHost) {
      refuse(socket, 403, "Forbidden");
      return true;
    }
  }
  if (!target?.url || !target.key) {
    refuse(socket, 503, "Service Unavailable");
    return true;
  }
  let upstream;
  try {
    upstream = new URL(target.url);
  } catch {
    refuse(socket, 503, "Service Unavailable");
    return true;
  }
  // Le laissez-passer d'abord : sans lui, rien n'est réservé et le service n'est pas dérangé.
  const account = salonsPassAccount(new URLSearchParams(query >= 0 ? url.slice(query + 1) : "").get("pass") ?? "", target.key);
  if (!account) {
    closeAfterHandshake(socket, req.headers["sec-websocket-key"], CLOSE_PASS, "laissez-passer refuse");
    return true;
  }
  if (relayed >= SALONS_MAX_SOCKETS) {
    refuse(socket, 503, "Service Unavailable");
    return true;
  }
  if ((perAccount.get(account) ?? 0) >= SALONS_MAX_PER_ACCOUNT) {
    closeAfterHandshake(socket, req.headers["sec-websocket-key"], CLOSE_RATE, "trop de connexions pour ce compte");
    return true;
  }

  // La place est prise dès maintenant, poignée de main en cours comprise, et rendue une seule fois.
  relayed += 1;
  perAccount.set(account, (perAccount.get(account) ?? 0) + 1);
  let held = true;
  const release = () => {
    if (!held) return;
    held = false;
    relayed -= 1;
    const left = (perAccount.get(account) ?? 1) - 1;
    if (left > 0) perAccount.set(account, left);
    else perAccount.delete(account);
  };
  let upgraded = false;

  const headers = {};
  for (const name of FORWARDED) if (req.headers[name] !== undefined) headers[name] = req.headers[name];
  headers.host = upstream.host;
  const proxyReq = http.request({
    hostname: upstream.hostname,
    port: upstream.port || 80,
    path: `/ws${query >= 0 ? url.slice(query) : ""}`,
    method: "GET",
    headers,
    timeout: CONNECT_TIMEOUT_MS,
  });
  // Le navigateur parti pendant la poignée de main : la demande au service est abandonnée, la place rendue.
  // (Avant, la place n'était comptée qu'à l'acceptation ; une socket déjà fermée à ce moment-là ne la rendait plus.)
  const abandon = () => {
    if (upgraded) return;
    proxyReq.destroy();
    release();
    socket.destroy();
  };
  socket.once("end", abandon);
  socket.once("close", abandon);
  proxyReq.on("upgrade", (res, upstreamSocket, upstreamHead) => {
    upgraded = true;
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      release();
      socket.destroy();
      upstreamSocket.destroy();
    };
    if (socket.destroyed) return finish();
    // La réponse 101 du service, recopiée telle quelle (dont `Sec-WebSocket-Accept`).
    let response = `HTTP/1.1 101 ${res.statusMessage || "Switching Protocols"}\r\n`;
    for (let i = 0; i < res.rawHeaders.length; i += 2) response += `${res.rawHeaders[i]}: ${res.rawHeaders[i + 1]}\r\n`;
    socket.write(`${response}\r\n`);
    if (upstreamHead?.length) socket.write(upstreamHead);
    if (head?.length) upstreamSocket.write(head);
    socket.setNoDelay?.(true);
    upstreamSocket.setNoDelay?.(true);
    socket.pipe(upstreamSocket);
    upstreamSocket.pipe(socket);
    socket.on("close", finish);
    upstreamSocket.on("close", finish);
    socket.on("error", finish);
    upstreamSocket.on("error", finish);
    // Les sockets d'un serveur HTTP de Node restent à demi ouvertes : un navigateur parti (FIN) ne fermait la
    // nôtre — et ne rendait sa place — que si le service refermait aussi la sienne. Un navigateur parti : tout
    // est fermé. Le service parti : ce qu'il a dit (sa trame de fermeture, 4401/4429/4503) est d'abord remis au
    // navigateur, qui a deux secondes pour refermer de son côté.
    socket.on("end", finish);
    upstreamSocket.on("end", () => {
      socket.end();
      setTimeout(finish, 2000).unref?.();
    });
  });
  // Le service a répondu sans accepter (il n'aurait pas dû : un laissez-passer refusé est fermé après la poignée
  // de main, pas avant) ou n'a pas répondu : 502.
  proxyReq.on("response", (res) => {
    res.resume();
    release();
    refuse(socket, 502, "Bad Gateway");
  });
  proxyReq.on("timeout", () => proxyReq.destroy(new Error("délai dépassé")));
  proxyReq.on("error", () => {
    if (upgraded) return;
    release();
    refuse(socket, 502, "Bad Gateway");
  });
  proxyReq.end();
  return true;
}

/** Branche le relais sur un serveur : ses connexions montantes pour les salons ne vont jamais à Next. */
export function installSalonsRelay(server) {
  const emit = server.emit;
  server.emit = function (event, ...args) {
    if (event === "upgrade" && relaySalonsUpgrade(args[0], args[1], args[2])) return true;
    return emit.call(this, event, ...args);
  };
}
