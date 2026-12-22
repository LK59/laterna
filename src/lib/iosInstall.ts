/**
 * iPhone, iPod ou iPad — l'iPad qui se dit Mac compris (Safari pour iPadOS demande le site de bureau
 * par défaut : seul `ontouchend` le trahit). Une seule détection pour l'installation et
 * les notifications.
 */
export function isAppleTouchDevice(): boolean {
  if (typeof window === "undefined" || typeof navigator === "undefined") return false;
  const ua = navigator.userAgent;
  return /iPad|iPhone|iPod/.test(ua) || (ua.includes("Macintosh") && typeof document !== "undefined" && "ontouchend" in document);
}

/**
 * Un onglet de Safari (ou d'un autre navigateur) sur iPhone ou iPad, hors de l'application
 * installée sur l'écran d'accueil.
 *
 * iOS n'offre les notifications qu'à l'application installée, et n'a pas d'invitation à installer :
 * il faut le dire. Écrit une fois pour la bannière « Installer » et pour l'interrupteur des
 * notifications du Compte (15/10/2026, passe de nuit, MOBILE-4) — qui disait « non supportées sur
 * ce navigateur » quand l'accueil, lui, renvoyait justement au Compte après l'installation.
 */
export function isIosSafariBrowserTab(): boolean {
  return isAppleTouchDevice() && !isInstalledApp();
}

/**
 * L'application installée (écran d'accueil, application Android, application de bureau), et non un
 * onglet : `display-mode: standalone`, ou `navigator.standalone` sur les iOS qui ne disent rien au
 * premier. Le navigateur tient ses abonnements aux notifications par contexte — régler les
 * notifications dans un onglet de Safari n'abonne pas l'application installée ensuite.
 */
export function isInstalledApp(): boolean {
  if (typeof window === "undefined") return false;
  return (
    (window.navigator as Navigator & { standalone?: boolean }).standalone === true ||
    (typeof window.matchMedia === "function" && window.matchMedia("(display-mode: standalone)").matches)
  );
}

/**
 * Peut-on, ici, **proposer** d'activer les notifications — bannière, étape d'accueil, bouton qui
 * demanderait la permission (DECISIONS.md §17) ? La seule réponse, lue par toutes les invitations.
 *
 * Sur iPhone et iPad, jamais hors de l'application installée : iOS ne donne les notifications web
 * qu'à l'application de l'écran d'accueil, et un abonnement pris dans un onglet (ou dans la vue
 * intégrée d'une autre application) n'appartient qu'à lui. Là, on renvoie à l'installation. Ailleurs
 * (Android, ordinateur), la seule condition est que le navigateur sache s'abonner (service worker,
 * `PushManager`) — comme avant.
 */
export function canOfferPush(): boolean {
  if (typeof window === "undefined") return false;
  if (isIosSafariBrowserTab()) return false;
  return "serviceWorker" in navigator && "PushManager" in window;
}
