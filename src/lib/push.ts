import { notificationPrefsDb, pushDb } from "@/lib/db";
import { taskLog } from "@/lib/taskLog";
import { isWebPushConfigured, sendWebPush, shouldRemovePushSubscription } from "@/lib/webPush";
import type { NotificationCategory } from "@/lib/notifications";
import { jellyfin } from "@/lib/clients/jellyfin";
import { localAdmin } from "@/lib/settings/setup";
import { localPushAccount, pushKeysFor, settleLocalPushAccount } from "@/lib/pushAccount";
import { logNotificationSent } from "@/lib/eventLogs";
import { LOCALES, type Locale } from "@/lib/i18n";

export interface PushPayload {
  title: string;
  body: string;
  icon?: string;
  badge?: string;
  tag?: string;
  url?: string;
  category?: NotificationCategory;
}

/**
 * Une notification écrite dans chaque langue (25/10/2026) : chaque appareil reçoit celle de son
 * interface (`lang` de l'abonnement), le français quand elle est inconnue — un abonnement d'avant ce
 * jour, jusqu'à ce que l'appareil le renvoie.
 */
export type LocalizedPush = (locale: Locale) => PushPayload;

/**
 * Le même message, lisible aussi par le système (28/10/2026) — la « notification déclarative » de
 * WebKit (Safari 18.4 et plus, iOS et Mac) : `web_push: 8030` et une `notification` toute rédigée,
 * qu'iOS affiche lui-même si notre service worker ne le fait pas à temps. Sans elle, un worker qui
 * échoue à réveiller ou à répondre perd la notification, et iOS peut retirer l'abonnement d'un site
 * dont les messages n'aboutissent pas.
 *
 * `mutable` : le service worker reçoit toujours l'événement et affiche la sienne — icône, badge,
 * vibration, clic, exactement comme avant ; la version du système n'est qu'un filet. Les champs
 * d'avant restent au premier niveau : un navigateur qui ne connaît pas la forme déclarative (Chrome,
 * Firefox, un iPhone plus ancien) et un worker resté sur l'ancien code les lisent comme toujours.
 *
 * `navigate` doit être une adresse complète : celle du site où l'appareil s'est abonné
 * (`pushOrigin`). Une adresse qui en sortirait ramène à son accueil — comme le clic du worker.
 */
export function declarativePush(message: PushPayload, origin: string, lang: string | null) {
  let navigate = `${origin}/`;
  try {
    const target = new URL(message.url ?? "/", origin);
    if (target.origin === origin) navigate = target.href;
  } catch {
    /* l'accueil */
  }
  return {
    ...message,
    web_push: 8030,
    mutable: true,
    notification: {
      title: message.title,
      body: message.body,
      navigate,
      ...(message.tag ? { tag: message.tag } : {}),
      ...(lang ? { lang } : {}),
      silent: false,
    },
  };
}

function payloadFor(payload: PushPayload | LocalizedPush, lang: string | null): PushPayload {
  if (typeof payload !== "function") return payload;
  return payload(LOCALES.includes(lang as Locale) ? (lang as Locale) : "fr");
}

/** La raison courte d'un échec d'envoi : le code HTTP du service (Apple, Google, Mozilla) s'il y en a un. */
function pushErrorText(err: unknown): string {
  const status = err && typeof err === "object" && "statusCode" in err ? (err as { statusCode?: unknown }).statusCode : undefined;
  if (typeof status === "number") return `HTTP ${status}`;
  const message = err instanceof Error ? err.message : String(err);
  return message.slice(0, 120);
}

async function dispatchPush(subs: ReturnType<typeof pushDb.getAll>, input: PushPayload | LocalizedPush): Promise<void> {
  if (subs.length === 0) return;
  // Le journal garde la version française : il se lit ici, et une seule ligne par envoi.
  const payload = payloadFor(input, "fr");

  const userPrefs = new Map<string, Record<string, boolean>>();
  const uniqueUsers = [...new Set(subs.map((s) => s.userId))];
  for (const uid of uniqueUsers) {
    userPrefs.set(uid, notificationPrefsDb.getForUser(uid));
  }
  // Ce qu'il est advenu de l'envoi, par compte — pour le journal des notifications.
  // `error` : la raison du premier échec (code HTTP du service de notification, sinon le message), pour que le
  // journal dise pourquoi une notification n'est pas partie — l'alerte « non remise » n'en disait rien (10/11/2026).
  const outcome = new Map(uniqueUsers.map((user) => [user, { user, sent: 0, failed: 0, removed: 0, muted: false, error: undefined as string | undefined }]));

  await Promise.allSettled(
    subs.map(async (sub) => {
      const tally = outcome.get(sub.userId)!;
      try {
        if (payload.category && !userPrefs.get(sub.userId)?.[payload.category]) {
          tally.muted = true;
          return;
        }
        const own = payloadFor(input, sub.lang);
        const message = { ...own, icon: own.icon ?? "/icon-192.png", badge: "/badge-96.png" };
        await sendWebPush(
          { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
          sub.origin ? declarativePush(message, sub.origin, sub.lang) : message
        );
        tally.sent += 1;
      } catch (err: unknown) {
        if (shouldRemovePushSubscription(err)) {
          pushDb.remove(sub.endpoint);
          tally.removed += 1;
        } else {
          tally.failed += 1;
          tally.error ??= pushErrorText(err);
        }
      }
    })
  );
  logNotificationSent({ category: payload.category ?? null, title: payload.title, body: payload.body, recipients: [...outcome.values()] });
  const who = [...outcome.values()].map((o) => (o.muted && o.sent === 0 ? `${o.user} (coupée)` : o.failed > 0 ? `${o.user} (${o.sent} envoyée, ${o.failed} en échec)` : o.user));
  taskLog("notifications", `${payload.title} — ${payload.body}`, { pour: who });
}

export async function sendPushToAll(payload: PushPayload): Promise<void> {
  if (!isWebPushConfigured()) return;
  await dispatchPush(pushDb.getAll(), payload);
}

export async function sendPushToUser(userId: string, payload: PushPayload | LocalizedPush): Promise<void> {
  if (!isWebPushConfigured()) return;
  // Le nom nu du compte local atteint aussi ses abonnements rangés à part (`pushKeysFor`, P6).
  await dispatchPush(pushKeysFor(userId).flatMap((key) => pushDb.getByUser(key)), payload);
}

/** Plusieurs comptes nommés, chacun selon ses propres préférences. */
export async function sendPushToUsers(userIds: Iterable<string>, payload: PushPayload): Promise<void> {
  if (!isWebPushConfigured()) return;
  const wanted = new Set([...userIds].flatMap(pushKeysFor));
  if (wanted.size === 0) return;
  await dispatchPush(pushDb.getAll().filter((sub) => wanted.has(sub.userId)), payload);
}

/**
 * Les administrateurs seulement : les comptes que Jellyfin déclare administrateurs, plus le compte
 * local de secours.
 *
 * Ce qui touche à l'outillage — un torrent qui démarre, qui finit — partait à **tous** les abonnés
 * jusqu'au 21/09/2026, avec un lien vers la page qBittorrent qu'un spectateur ne peut pas ouvrir.
 * Un seul compte était abonné ce jour-là, donc personne d'autre ne l'avait encore reçu.
 */
export async function sendPushToAdmins(payload: PushPayload): Promise<void> {
  if (!isWebPushConfigured()) return;
  let users: Awaited<ReturnType<typeof jellyfin.getUsers>> | null = null;
  try {
    users = await jellyfin.getUsers();
  } catch {
    users = null;
  }
  const admins = (users ?? []).filter((u) => u.Policy?.IsAdministrator === true).map((u) => u.Name);
  await sendPushToUsers([...admins, ...(await localAdminRecipients(users))], payload);
}

/**
 * Les clés sous lesquelles le compte local de secours reçoit les annonces des administrateurs — s'il
 * existe.
 *
 * Ses abonnements sont rangés à part depuis P6 (`local:<nom>`, `pushAccount.ts`) : un compte Jellyfin ne
 * peut pas s'y trouver, l'envoi y part toujours. Restent ses lignes d'avant, sous le nom nu : on les
 * déplace dès qu'on sait qu'aucun compte Jellyfin ne porte ce nom (`settleLocalPushAccount`, une fois).
 * Tant que ce n'est pas tranché (Jellyfin injoignable), le nom nu reçoit encore — c'est là que le compte
 * local sert —, sauf homonymie avec un compte ordinaire connue (F76, 11/12/2026). `config.app.adminUser`
 * valait « admin » même sans compte local : un compte Jellyfin ordinaire nommé « admin » recevait alors
 * chaque annonce réservée aux administrateurs — torrents, signalements avec leur auteur, demandes de
 * livres. Le nom vient du compte local réel (`localAdmin`).
 */
let collisionSaid = false;
async function localAdminRecipients(users: { Name?: string; Policy?: { IsAdministrator?: boolean } }[] | null): Promise<string[]> {
  let local: string | null = null;
  try {
    local = localAdmin()?.user ?? null;
  } catch {
    local = null;
  }
  if (!local) return [];
  const settled = await settleLocalPushAccount(local, users);
  if (settled) return [localPushAccount(local)];
  const name = local.toLowerCase();
  const collides = (users ?? []).some((u) => u.Policy?.IsAdministrator !== true && u.Name?.toLowerCase() === name);
  if (collides) {
    if (!collisionSaid) {
      collisionSaid = true;
      taskLog("notifications", `compte local « ${local} » homonyme d'un compte Jellyfin ordinaire : annonces des administrateurs non envoyées à ce nom`);
    }
    return [localPushAccount(local)];
  }
  return [localPushAccount(local), local];
}
