import type { NewsContent, NewsContentByLang, NewsLang } from "@/lib/news/content";
import { NEWS_LANGS } from "@/lib/news/content";

/**
 * Le registre des corrections livrées (20/10/2026, demande de Victor, DECISIONS.md §73).
 *
 * Chaque correction qu'un spectateur peut remarquer — pas l'administration, pas les outils, pas une
 * fonction nouvelle, et jamais un défaut introduit puis corrigé dans la même série de déploiements —
 * est notée ici, une fois, avec la version qui l'a livrée et la page de Nouveautés qui la couvre.
 * Au démarrage, `applyFixesLedger` (db.ts) ajoute chaque entrée encore absente à la liste
 * « Optimisations et corrections de bugs » de sa page, dans les quatre langues, sur toute
 * installation : la page ne change pas de rang, la fenêtre ne se rouvre pour personne — l'historique
 * se complète, c'est tout.
 *
 * Rétroactif : les entrées des 8.37 à 9.1.2 ont été relevées dans l'historique le 20/10/2026.
 * Actif : chaque déploiement qui corrige quelque chose de visible ajoute ici ses entrées, avec pour
 * page la dernière publiée (`page`).
 *
 * Ne jamais y parler des titres masqués, ni de la fabrication interne.
 */

export interface FixLedgerEntry {
  /** La page de Nouveautés qui la porte (« 9.1 »). Absente ou introuvable : celle que la version désigne. */
  page?: string;
  /**
   * Seulement sur la page nommée, jamais sur une autre : une correction d'une option propre à une
   * installation (les livres, page 10.7) n'a rien à faire dans la page 10.5 des autres. Absente, l'entrée
   * attend.
   */
  onlyOnPage?: boolean;
  /** La version qui a livré la correction. */
  version: string;
  /** Le groupe (« Lecture »), titré dans chaque langue — le même que celui de la page s'il existe. */
  group: Record<NewsLang, string>;
  items: Record<NewsLang, string>[];
}

export const FIXES_LEDGER: FixLedgerEntry[] = [
  {
    page: "8.44",
    version: "8.37.0",
    group: { fr: "Lecture", en: "Playback", es: "Reproducción", de: "Wiedergabe" },
    items: [
      {
        fr: "Sur certains films, choisir une autre piste audio ne ramène plus à l'ancienne, et le lecteur ne se relance plus en boucle.",
        en: "On some films, choosing another audio track no longer reverts to the previous one, and the player no longer restarts in a loop.",
        es: "En algunas películas, elegir otra pista de audio ya no vuelve a la anterior, y el reproductor ya no se reinicia en bucle.",
        de: "Bei manchen Filmen springt die Wahl einer anderen Tonspur nicht mehr zur vorherigen zurück, und der Player startet nicht mehr in einer Schleife neu.",
      },
    ],
  },
  {
    page: "8.44",
    version: "8.37.0",
    group: { fr: "Accueil et fiches", en: "Home and title pages", es: "Inicio y fichas", de: "Startseite und Titelseiten" },
    items: [
      {
        fr: "« Ma liste » et « Vus » affichent les mêmes affiches que le reste du catalogue.",
        en: "“My list” and “Watched” show the same posters as the rest of the catalogue.",
        es: "«Mi lista» y «Vistos» muestran los mismos pósteres que el resto del catálogo.",
        de: "„Meine Liste“ und „Gesehen“ zeigen dieselben Poster wie der übrige Katalog.",
      },
      {
        fr: "Une affiche qui tarde à charger n'empêche plus les autres de s'afficher.",
        en: "A poster that is slow to load no longer holds up the others.",
        es: "Un póster que tarda en cargar ya no impide que se muestren los demás.",
        de: "Ein Poster, das langsam lädt, hält die anderen nicht mehr auf.",
      },
      {
        fr: "Après un film, les grandes images des fiches s'affichent de nouveau sans attendre.",
        en: "After a film, the large images on title pages show up again without waiting.",
        es: "Después de una película, las imágenes grandes de las fichas vuelven a aparecer sin esperar.",
        de: "Nach einem Film erscheinen die großen Bilder der Titelseiten wieder ohne Wartezeit.",
      },
    ],
  },
  {
    page: "8.44",
    version: "8.38.0",
    group: { fr: "Lecture", en: "Playback", es: "Reproducción", de: "Wiedergabe" },
    items: [
      {
        fr: "Un souci de son passager sur un film ne dégrade plus les films suivants sur le même appareil.",
        en: "A one-off sound problem on one film no longer downgrades the next films on the same device.",
        es: "Un problema de sonido puntual en una película ya no empeora las siguientes en el mismo dispositivo.",
        de: "Ein einmaliges Tonproblem bei einem Film verschlechtert nicht mehr die folgenden Filme auf demselben Gerät.",
      },
      {
        fr: "Sur Chrome et Firefox, le son de certains films est transmis tel quel, sans perte de qualité.",
        en: "On Chrome and Firefox, the sound of some films is passed through as is, with no loss of quality.",
        es: "En Chrome y Firefox, el sonido de algunas películas se transmite tal cual, sin pérdida de calidad.",
        de: "In Chrome und Firefox wird der Ton mancher Filme unverändert übertragen, ohne Qualitätsverlust.",
      },
    ],
  },
  {
    page: "8.48",
    version: "8.48.5",
    group: { fr: "Lecture", en: "Playback", es: "Reproducción", de: "Wiedergabe" },
    items: [
      {
        fr: "Après avoir déverrouillé le téléphone, la lecture ne se bloque plus quelques secondes en reprenant.",
        en: "After unlocking your phone, playback no longer stalls for a few seconds as it resumes.",
        es: "Tras desbloquear el teléfono, la reproducción ya no se detiene unos segundos al continuar.",
        de: "Nach dem Entsperren des Handys stockt die Wiedergabe beim Fortsetzen nicht mehr für einige Sekunden.",
      },
    ],
  },
  {
    page: "8.61",
    version: "8.49.0",
    group: { fr: "Lecture", en: "Playback", es: "Reproducción", de: "Wiedergabe" },
    items: [
      {
        fr: "Après un saut resté sans image, la lecture repart bien à l'endroit demandé, jamais à une position précédente.",
        en: "After a seek that showed no picture, playback now resumes where you asked, never at an earlier position.",
        es: "Tras un salto que se quedaba sin imagen, la reproducción vuelve al punto pedido, nunca a una posición anterior.",
        de: "Nach einem Sprung ohne Bild setzt die Wiedergabe an der gewünschten Stelle fort, nie an einer früheren Position.",
      },
      {
        fr: "Changer de piste audio pendant un passage en vidéo allégée ne fait plus entendre l'ancienne piste.",
        en: "Changing audio track while switching to a lighter video no longer leaves the old track playing.",
        es: "Cambiar de pista de audio durante el paso a un vídeo más ligero ya no deja sonando la pista anterior.",
        de: "Ein Wechsel der Tonspur während des Umschaltens auf ein leichteres Video lässt nicht mehr die alte Tonspur weiterlaufen.",
      },
      {
        fr: "Le choix « Originale » du menu Qualité s'applique aussi aux autres onglets déjà ouverts.",
        en: "Choosing “Original” in the Quality menu now also applies to other tabs already open.",
        es: "Elegir «Original» en el menú Calidad también se aplica a las otras pestañas ya abiertas.",
        de: "Die Wahl „Original“ im Menü Qualität gilt jetzt auch für bereits geöffnete andere Tabs.",
      },
      {
        fr: "Sans réseau, l'écran « Connexion perdue » apparaît au bout d'une minute au lieu de trois, sans autre message par-dessus.",
        en: "With no network, the “Connection lost” screen appears after one minute instead of three, with no other message on top.",
        es: "Sin red, la pantalla «Conexión perdida» aparece al cabo de un minuto en lugar de tres, sin otro mensaje encima.",
        de: "Ohne Netz erscheint der Bildschirm „Verbindung verloren“ nach einer statt nach drei Minuten, ohne eine andere Meldung darüber.",
      },
      {
        fr: "Une réponse réseau incomplète est redemandée au lieu d'être prise pour la fin du film.",
        en: "An incomplete network response is requested again instead of being taken for the end of the film.",
        es: "Una respuesta de red incompleta se vuelve a pedir en lugar de tomarse por el final de la película.",
        de: "Eine unvollständige Netzwerkantwort wird erneut angefordert, statt für das Ende des Films gehalten zu werden.",
      },
      {
        fr: "Si la bibliothèque ne répond pas au lancement d'un film, le lecteur le dit clairement.",
        en: "If the library does not respond when a film starts, the player now says so clearly.",
        es: "Si la biblioteca no responde al iniciar una película, el reproductor lo indica claramente.",
        de: "Antwortet die Mediathek beim Start eines Films nicht, sagt der Player das jetzt klar.",
      },
      {
        fr: "Votre position gardée pendant une coupure n'est plus effacée par un autre compte sur le même appareil.",
        en: "Your position kept through a dropout is no longer erased by another account on the same device.",
        es: "Tu posición conservada durante un corte ya no la borra otra cuenta en el mismo dispositivo.",
        de: "Ihre während eines Abbruchs gespeicherte Position wird nicht mehr von einem anderen Konto auf demselben Gerät gelöscht.",
      },
      {
        fr: "Un double appui sur « Épisode suivant » ne saute plus un épisode.",
        en: "Pressing “Next episode” twice no longer skips an episode.",
        es: "Pulsar dos veces «Episodio siguiente» ya no se salta un episodio.",
        de: "Zweimaliges Drücken auf „Nächste Folge“ überspringt keine Folge mehr.",
      },
      {
        fr: "Au clavier et à la télécommande : les flèches agissent sur la barre de lecture, Entrée ne déclenche plus la fiche cachée derrière le film, et Espace active bien « Réessayer » après une erreur.",
        en: "With a keyboard or remote: the arrows work on the progress bar, Enter no longer triggers the title page hidden behind the film, and Space now activates “Try again” after an error.",
        es: "Con teclado o mando: las flechas actúan sobre la barra de reproducción, Intro ya no activa la ficha oculta tras la película, y Espacio activa «Reintentar» tras un error.",
        de: "Mit Tastatur oder Fernbedienung: Die Pfeiltasten wirken auf die Fortschrittsleiste, Enter löst nicht mehr die hinter dem Film verborgene Titelseite aus, und die Leertaste aktiviert nach einem Fehler „Erneut versuchen“.",
      },
    ],
  },
  {
    page: "8.61",
    version: "8.49.0",
    group: { fr: "Navigation", en: "Browsing", es: "Navegación", de: "Stöbern" },
    items: [
      {
        fr: "Un titre arrivé pendant votre visite (notification « Disponible », Ma liste) s'ouvre au lieu d'être annoncé indisponible.",
        en: "A title that arrived during your visit (an “Available” notification, My list) now opens instead of being shown as unavailable.",
        es: "Un título que llega durante tu visita (notificación «Disponible», Mi lista) se abre en lugar de anunciarse como no disponible.",
        de: "Ein während Ihres Besuchs hinzugekommener Titel (Benachrichtigung „Verfügbar“, Meine Liste) öffnet sich, statt als nicht verfügbar gemeldet zu werden.",
      },
      {
        fr: "La recherche retrouve les titres qui contiennent un nombre, comme « 1917 » ou « Blade Runner 2049 ».",
        en: "Search now finds titles containing a number, such as “1917” or “Blade Runner 2049”.",
        es: "La búsqueda encuentra los títulos que contienen un número, como «1917» o «Blade Runner 2049».",
        de: "Die Suche findet jetzt Titel mit einer Zahl, etwa „1917“ oder „Blade Runner 2049“.",
      },
      {
        fr: "Un épisode commencé dont la durée est inconnue propose bien « Reprendre », et un épisode très court n'affiche plus un « 0 » seul.",
        en: "A started episode of unknown length now offers “Resume”, and a very short episode no longer shows a lone “0”.",
        es: "Un episodio empezado de duración desconocida ofrece «Reanudar», y un episodio muy corto ya no muestra un «0» solo.",
        de: "Eine begonnene Folge unbekannter Länge bietet jetzt „Fortsetzen“ an, und eine sehr kurze Folge zeigt keine einzelne „0“ mehr.",
      },
      {
        fr: "Échap referme la liste des épisodes d'une série, même pendant son chargement.",
        en: "Escape now closes a series' episode list, even while it is loading.",
        es: "Escape cierra la lista de episodios de una serie, incluso mientras se carga.",
        de: "Escape schließt die Folgenliste einer Serie, auch während sie noch lädt.",
      },
      {
        fr: "La fiche d'une personne qui ne se charge pas affiche un message au lieu d'une carte vide.",
        en: "A person's page that fails to load now shows a message instead of an empty card.",
        es: "La ficha de una persona que no carga muestra un mensaje en lugar de una tarjeta vacía.",
        de: "Lässt sich die Seite einer Person nicht laden, erscheint eine Meldung statt einer leeren Karte.",
      },
      {
        fr: "La fenêtre des Nouveautés ne disparaît plus d'elle-même, et n'apparaît plus au milieu de la toute première visite.",
        en: "The What's new window no longer vanishes on its own, nor pops up in the middle of your very first visit.",
        es: "La ventana de Novedades ya no desaparece sola ni aparece en plena primera visita.",
        de: "Das Fenster mit den Neuigkeiten verschwindet nicht mehr von selbst und erscheint nicht mehr mitten im allerersten Besuch.",
      },
    ],
  },
  {
    page: "8.61",
    version: "8.49.0",
    group: { fr: "Compte", en: "Account", es: "Cuenta", de: "Konto" },
    items: [
      {
        fr: "Sur un appareil partagé, se déconnecter efface bien votre rangée « Reprendre » de l'appareil.",
        en: "On a shared device, signing out now properly clears your “Continue watching” row from the device.",
        es: "En un dispositivo compartido, cerrar sesión borra bien tu fila «Continuar viendo» del dispositivo.",
        de: "Auf einem gemeinsam genutzten Gerät entfernt die Abmeldung Ihre Reihe „Weiterschauen“ jetzt zuverlässig vom Gerät.",
      },
    ],
  },
  {
    page: "8.61",
    version: "8.53.0",
    group: { fr: "Lecture", en: "Playback", es: "Reproducción", de: "Wiedergabe" },
    items: [
      {
        fr: "Pendant un film, l'application fait bien moins d'échanges en arrière-plan, ce qui ménage la batterie.",
        en: "During a film, the app now makes far fewer background requests, which spares the battery.",
        es: "Durante una película, la aplicación hace muchas menos peticiones en segundo plano, lo que ahorra batería.",
        de: "Während eines Films stellt die App deutlich weniger Anfragen im Hintergrund, was den Akku schont.",
      },
    ],
  },
  {
    page: "8.61",
    version: "8.60.3",
    group: { fr: "Lecture", en: "Playback", es: "Reproducción", de: "Wiedergabe" },
    items: [
      {
        fr: "« Passer le récap » n'apparaît plus à tort au tout début des épisodes.",
        en: "“Skip recap” no longer appears wrongly at the very start of episodes.",
        es: "«Saltar resumen» ya no aparece por error al principio de los episodios.",
        de: "„Rückblick überspringen“ erscheint nicht mehr fälschlich ganz am Anfang von Folgen.",
      },
    ],
  },
  {
    page: "8.64",
    version: "8.63.0",
    group: { fr: "Lecture", en: "Playback", es: "Reproducción", de: "Wiedergabe" },
    items: [
      {
        fr: "Après un incident de lecture, le film repart là où vous en étiez, et non à l'endroit où vous l'aviez ouvert.",
        en: "After a playback hiccup, the film picks up where you were, not where you first opened it.",
        es: "Tras un fallo de reproducción, la película sigue donde ibas, no donde la abriste.",
        de: "Nach einer Wiedergabestörung läuft der Film dort weiter, wo Sie waren, und nicht an der Stelle, an der Sie ihn geöffnet hatten.",
      },
    ],
  },
  {
    page: "8.64",
    version: "8.64.0",
    group: { fr: "Lecture", en: "Playback", es: "Reproducción", de: "Wiedergabe" },
    items: [
      {
        fr: "L'écran « session expirée » du lecteur a enfin un bouton pour quitter, et la reconnexion ramène à la fiche.",
        en: "The player's “session expired” screen finally has a way out, and signing back in returns you to the title.",
        es: "La pantalla «sesión caducada» del reproductor por fin tiene un botón para salir, y al volver a iniciar sesión regresas a la ficha.",
        de: "Der Bildschirm „Sitzung abgelaufen“ im Player hat endlich einen Ausgang, und nach der erneuten Anmeldung kehren Sie zur Detailseite zurück.",
      },
    ],
  },
  {
    page: "8.64",
    version: "8.64.0",
    group: { fr: "Navigation", en: "Navigation", es: "Navegación", de: "Navigation" },
    items: [
      {
        fr: "Une coupure réseau s'annonce dans votre langue au lieu de « Failed to fetch ».",
        en: "A dropped connection is now explained in plain words instead of “Failed to fetch”.",
        es: "Un corte de red se anuncia en tu idioma en lugar de «Failed to fetch».",
        de: "Ein Verbindungsabbruch wird in Ihrer Sprache gemeldet statt mit „Failed to fetch“.",
      },
      {
        fr: "À la connexion, seules les tentatives ratées comptent pour le blocage temporaire, et son message est traduit.",
        en: "When signing in, only failed attempts count towards the temporary lockout, and its message is translated.",
        es: "Al iniciar sesión, solo los intentos fallidos cuentan para el bloqueo temporal, y su mensaje está traducido.",
        de: "Bei der Anmeldung zählen nur fehlgeschlagene Versuche für die vorübergehende Sperre, und ihre Meldung ist übersetzt.",
      },
      {
        fr: "Dans la recherche, la puce « Tout » compte aussi les répliques trouvées.",
        en: "In search, the “All” chip now counts the quotes it finds too.",
        es: "En la búsqueda, el filtro «Todo» también cuenta las frases encontradas.",
        de: "In der Suche zählt der Filter „Alle“ jetzt auch die gefundenen Zitate.",
      },
      {
        fr: "Une fiche découverte affiche le bon logo dès sa première ouverture.",
        en: "A discovery page shows the right logo from the very first time it opens.",
        es: "Una ficha de descubrimiento muestra el logo correcto desde la primera vez que se abre.",
        de: "Eine Entdecken-Seite zeigt schon beim ersten Öffnen das richtige Logo.",
      },
      {
        fr: "« Signaler un problème » : le Retour du haut recule d'une étape, et la barre de progression part du début.",
        en: "“Report a problem”: the Back button at the top goes back one step, and the progress bar starts empty.",
        es: "«Informar de un problema»: el botón Atrás de arriba retrocede un paso y la barra de progreso empieza vacía.",
        de: "„Problem melden“: Die Zurück-Taste oben geht einen Schritt zurück, und der Fortschrittsbalken beginnt leer.",
      },
      {
        fr: "Clavier et lecteurs d'écran : la fenêtre « Bienvenue » prend le focus, et la barre de lecture, les puces de la bannière et les photos ont un nom.",
        en: "Keyboard and screen readers: the “Welcome” window takes focus, and the progress bar, banner dots and photos now have names.",
        es: "Teclado y lectores de pantalla: la ventana «Bienvenida» recibe el foco, y la barra de reproducción, los puntos del banner y las fotos tienen nombre.",
        de: "Tastatur und Bildschirmleser: Das Fenster „Willkommen“ erhält den Fokus, und Wiedergabeleiste, Banner-Punkte und Fotos sind benannt.",
      },
    ],
  },
  {
    page: "8.64",
    version: "8.64.0",
    group: { fr: "Téléphone et tablette", en: "Phone and tablet", es: "Móvil y tableta", de: "Handy und Tablet" },
    items: [
      {
        fr: "Sur un petit iPhone, le bouton « Continuer » de la fenêtre « Bienvenue » ne passe plus sous le bord de l'écran.",
        en: "On a small iPhone, the “Continue” button of the “Welcome” window no longer slips below the screen edge.",
        es: "En un iPhone pequeño, el botón «Continuar» de la ventana «Bienvenida» ya no queda bajo el borde de la pantalla.",
        de: "Auf einem kleinen iPhone verschwindet die Taste „Weiter“ im Fenster „Willkommen“ nicht mehr unter dem Bildschirmrand.",
      },
      {
        fr: "Sur iPhone dans Safari, Compte explique qu'il faut installer l'app pour recevoir les notifications.",
        en: "In Safari on iPhone, Account explains that the app must be installed to receive notifications.",
        es: "En Safari en iPhone, Cuenta explica que hay que instalar la app para recibir notificaciones.",
        de: "In Safari auf dem iPhone erklärt das Konto, dass die App installiert sein muss, um Benachrichtigungen zu erhalten.",
      },
    ],
  },
  {
    page: "8.64",
    version: "8.64.0",
    group: { fr: "Compte", en: "Account", es: "Cuenta", de: "Konto" },
    items: [
      {
        fr: "Les appareils connectés disent quand ils ont servi : « Vue il y a 5 min ».",
        en: "Signed-in devices say when they were last used: “Seen 5 min ago”.",
        es: "Los dispositivos conectados indican cuándo se usaron: «Visto hace 5 min».",
        de: "Angemeldete Geräte zeigen, wann sie zuletzt benutzt wurden: „Gesehen vor 5 Min.“",
      },
      {
        fr: "L'aide « HDR délavé » n'apparaît plus que sur les ordinateurs concernés.",
        en: "The “washed-out HDR” help now only appears on the computers it applies to.",
        es: "La ayuda «HDR deslavado» solo aparece en los ordenadores afectados.",
        de: "Die Hilfe „Blasses HDR“ erscheint nur noch auf den betroffenen Computern.",
      },
    ],
  },
  {
    page: "8.68",
    version: "8.65.0",
    group: { fr: "Navigation", en: "Navigation", es: "Navegación", de: "Navigation" },
    items: [
      {
        fr: "Le geste Retour ne repasse plus par chaque onglet de la barre visité.",
        en: "The Back gesture no longer steps through every tab you visited in the bar.",
        es: "El gesto Atrás ya no pasa por cada pestaña de la barra que visitaste.",
        de: "Die Zurück-Geste geht nicht mehr durch jeden besuchten Tab der Leiste.",
      },
      {
        fr: "Quand votre session a expiré, la page de connexion le dit et vous ramène ensuite à la fiche ouverte.",
        en: "When your session has expired, the sign-in page says so and then takes you back to the title you had open.",
        es: "Cuando tu sesión ha caducado, la página de inicio de sesión lo indica y luego te devuelve a la ficha abierta.",
        de: "Ist Ihre Sitzung abgelaufen, sagt die Anmeldeseite das und bringt Sie danach zur geöffneten Detailseite zurück.",
      },
      {
        fr: "La filmographie d'une personne commence par ses rôles marquants ; ses apparitions dans son propre rôle passent à la fin.",
        en: "A person's filmography starts with their notable roles; appearances as themselves come last.",
        es: "La filmografía de una persona empieza por sus papeles destacados; sus apariciones como sí misma van al final.",
        de: "Die Filmografie einer Person beginnt mit ihren wichtigsten Rollen; Auftritte als sie selbst stehen am Ende.",
      },
    ],
  },
  {
    page: "8.68",
    version: "8.65.0",
    group: { fr: "Téléphone et tablette", en: "Phone and tablet", es: "Móvil y tableta", de: "Handy und Tablet" },
    items: [
      {
        fr: "En données mobiles, l'app prépare à l'avance un seul film à reprendre à la fois, et aucun en mode économie de données.",
        en: "On mobile data, the app prepares only one title to resume at a time ahead of time, and none in data-saver mode.",
        es: "Con datos móviles, la app prepara por adelantado un solo título para reanudar a la vez, y ninguno en modo ahorro de datos.",
        de: "Mit mobilen Daten bereitet die App jeweils nur einen Titel zum Fortsetzen vor, im Datensparmodus keinen.",
      },
    ],
  },
  {
    page: "8.68",
    version: "8.65.2",
    group: { fr: "Rapidité", en: "Speed", es: "Rapidez", de: "Geschwindigkeit" },
    items: [
      {
        fr: "L'app s'ouvre plus vite, surtout sur iPhone, juste après une mise à jour ou après un moment sans visite.",
        en: "The app opens faster, especially on iPhone, right after an update or after a while without visits.",
        es: "La app se abre más rápido, sobre todo en iPhone, justo después de una actualización o tras un rato sin visitas.",
        de: "Die App öffnet sich schneller, besonders auf dem iPhone, direkt nach einem Update oder nach längerer Pause.",
      },
      {
        fr: "À la première ouverture d'une fiche, le logo arrive en même temps que l'image.",
        en: "The first time a title opens, its logo arrives together with the picture.",
        es: "La primera vez que se abre una ficha, el logo llega junto con la imagen.",
        de: "Beim ersten Öffnen einer Detailseite erscheint das Logo zusammen mit dem Bild.",
      },
    ],
  },
  {
    page: "8.68",
    version: "8.67.1",
    group: { fr: "Téléphone et tablette", en: "Phone and tablet", es: "Móvil y tableta", de: "Handy und Tablet" },
    items: [
      {
        fr: "Sur iPhone, un appui long sur un onglet de la barre ne sélectionne plus son libellé et ne fige plus la barre.",
        en: "On iPhone, a long press on a tab in the bar no longer selects its label or freezes the bar.",
        es: "En iPhone, una pulsación larga en una pestaña de la barra ya no selecciona su texto ni bloquea la barra.",
        de: "Auf dem iPhone markiert ein langes Drücken auf einen Tab der Leiste nicht mehr dessen Beschriftung und lässt die Leiste nicht mehr hängen.",
      },
    ],
  },
  {
    page: "9.0",
    version: "8.69.2",
    group: { fr: "Lecture", en: "Playback", es: "Reproducción", de: "Wiedergabe" },
    items: [
      {
        fr: "La barre de lecture est plus épaisse et plus facile à saisir ; les marques de chapitres n'y apparaissent plus qu'en la faisant glisser.",
        en: "The progress bar is thicker and easier to grab; chapter marks now only appear while you drag it.",
        es: "La barra de reproducción es más gruesa y fácil de agarrar; las marcas de capítulos solo aparecen al deslizarla.",
        de: "Die Fortschrittsleiste ist dicker und leichter zu greifen; Kapitelmarken erscheinen nur noch beim Ziehen.",
      },
    ],
  },
  {
    page: "9.0",
    version: "8.70.0",
    group: { fr: "Lecture", en: "Playback", es: "Reproducción", de: "Wiedergabe" },
    items: [
      {
        fr: "Au doigt, toucher la barre de lecture ne fait plus sauter le film : la glisser avance ou recule d'autant que le doigt, et une ombre douce la garde lisible sur les scènes claires.",
        en: "On touch screens, tapping the progress bar no longer jumps the film: dragging moves playback as far as your finger, and a soft shadow keeps the bar visible on bright scenes.",
        es: "En pantallas táctiles, tocar la barra ya no hace saltar la película: al deslizarla avanza o retrocede tanto como el dedo, y una sombra suave la mantiene visible en las escenas claras.",
        de: "Auf Touchscreens springt der Film beim Antippen der Fortschrittsleiste nicht mehr: Ziehen verschiebt die Wiedergabe genau so weit wie Ihr Finger, und ein sanfter Schatten hält die Leiste auf hellen Szenen sichtbar.",
      },
    ],
  },
  {
    page: "9.0",
    version: "8.71.2",
    group: { fr: "Navigation", en: "Navigation", es: "Navegación", de: "Navigation" },
    items: [
      {
        fr: "Sur ordinateur, la colonne des saisons de « Plus d'épisodes » prend la hauteur de ses saisons au lieu de s'étirer sur toute la page.",
        en: "On a computer, the seasons column in “More episodes” now fits its seasons instead of stretching down the whole page.",
        es: "En el ordenador, la columna de temporadas de «Más episodios» se ajusta a sus temporadas en lugar de estirarse por toda la página.",
        de: "Am Computer passt sich die Staffelspalte unter „Weitere Episoden“ ihren Staffeln an, statt sich über die ganze Seite zu strecken.",
      },
    ],
  },
  {
    page: "9.1",
    version: "9.1.1",
    group: { fr: "Lecture", en: "Playback", es: "Reproducción", de: "Wiedergabe" },
    items: [
      {
        fr: "Sur iPhone, un appui long sur l'image ou un sous-titre ne sélectionne plus toute la page, qui bloquait alors les boutons du lecteur.",
        en: "On iPhone, a long press on the picture or a subtitle no longer selects the whole page, which used to block the player's buttons.",
        es: "En iPhone, una pulsación larga sobre la imagen o un subtítulo ya no selecciona toda la página, que bloqueaba los botones del reproductor.",
        de: "Auf dem iPhone markiert langes Drücken auf das Bild oder einen Untertitel nicht mehr die ganze Seite, was die Tasten des Players blockierte.",
      },
    ],
  },
  {
    page: "9.1",
    version: "9.1.2",
    group: { fr: "Lecture", en: "Playback", es: "Reproducción", de: "Wiedergabe" },
    items: [
      {
        fr: "Quand un film a du mal à démarrer sur iPad, il repart là où il devait commencer au lieu de sauter douze secondes plus loin.",
        en: "When a film struggles to start on iPad, it now resumes where it was meant to begin instead of jumping twelve seconds ahead.",
        es: "Cuando una película tarda en arrancar en el iPad, se reanuda donde debía empezar en lugar de saltar doce segundos más adelante.",
        de: "Wenn ein Film auf dem iPad schwer startet, beginnt er dort, wo er beginnen sollte, statt zwölf Sekunden weiterzuspringen.",
      },
    ],
  },
  // Actif, à partir d'ici : une entrée par déploiement qui corrige quelque chose de visible.
  {
    page: "9.1",
    version: "9.3.2",
    group: { fr: "Sécurité", en: "Security", es: "Seguridad", de: "Sicherheit" },
    items: [
      {
        fr: "La sécurité de la lecture a été renforcée.",
        en: "Playback security has been strengthened.",
        es: "Se ha reforzado la seguridad de la reproducción.",
        de: "Die Sicherheit der Wiedergabe wurde verstärkt.",
      },
    ],
  },
  {
    page: "9.1",
    version: "9.3.4",
    group: { fr: "Sécurité", en: "Security", es: "Seguridad", de: "Sicherheit" },
    items: [
      {
        fr: "Sur un appareil partagé, une session terminée ne laisse plus les notifications ni les données du compte précédent.",
        en: "On a shared device, an ended session no longer leaves the previous account's notifications or data behind.",
        es: "En un dispositivo compartido, una sesión terminada ya no deja las notificaciones ni los datos de la cuenta anterior.",
        de: "Auf einem gemeinsam genutzten Gerät hinterlässt eine beendete Sitzung keine Benachrichtigungen oder Daten des vorherigen Kontos mehr.",
      },
    ],
  },
  {
    page: "9.1",
    version: "9.3.6",
    group: { fr: "Navigation", en: "Navigation", es: "Navegación", de: "Navigation" },
    items: [
      {
        fr: "« Tous les films », « Toutes les séries » et les téléchargements s'ouvrent plus légèrement, et les boutons répondent sans traîner sous le doigt.",
        en: "“All movies”, “All series” and downloads open more lightly, and buttons respond without lagging under your finger.",
        es: "«Todas las películas», «Todas las series» y las descargas se abren con más fluidez, y los botones responden sin retraso bajo el dedo.",
        de: "„Alle Filme“, „Alle Serien“ und die Downloads öffnen sich flüssiger, und die Schaltflächen reagieren ohne Verzögerung unter dem Finger.",
      },
    ],
  },
  {
    page: "9.1",
    version: "9.3.8",
    group: { fr: "Lecture", en: "Playback", es: "Reproducción", de: "Wiedergabe" },
    items: [
      {
        fr: "En revenant sur l'application après une longue mise en veille, un film reprend dans le lecteur habituel au lieu de basculer sur la version transcodée.",
        en: "When coming back to the app after a long sleep, a film resumes in the usual player instead of switching to the transcoded version.",
        es: "Al volver a la aplicación tras un largo reposo, la película se reanuda en el reproductor habitual en lugar de pasar a la versión transcodificada.",
        de: "Bei der Rückkehr in die App nach längerem Ruhezustand wird ein Film im gewohnten Player fortgesetzt, statt zur transkodierten Version zu wechseln.",
      },
    ],
  },
  {
    page: "9.1",
    version: "9.3.11",
    group: { fr: "Lecture", en: "Playback", es: "Reproducción", de: "Wiedergabe" },
    items: [
      {
        fr: "Le logo du titre s'affiche aussi dans le lecteur des téléviseurs, d'AirPlay et des fichiers transcodés.",
        en: "The title logo now also shows in the player used for TVs, AirPlay and transcoded files.",
        es: "El logotipo del título también aparece en el reproductor de los televisores, de AirPlay y de los archivos transcodificados.",
        de: "Das Titellogo erscheint jetzt auch im Player für Fernseher, AirPlay und transkodierte Dateien.",
      },
      {
        fr: "Après plus de dix minutes de pause, la lecture reprend cinq secondes plus tôt dans tous les cas, pour se remettre dans la scène.",
        en: "After a pause of more than ten minutes, playback now always resumes five seconds earlier, to get back into the scene.",
        es: "Tras más de diez minutos de pausa, la reproducción se reanuda siempre cinco segundos antes, para volver a la escena.",
        de: "Nach mehr als zehn Minuten Pause setzt die Wiedergabe jetzt immer fünf Sekunden früher ein, um wieder in die Szene zu finden.",
      },
      {
        fr: "Au clavier, les touches Début, Fin et Page précédente / suivante déplacent bien la lecture sur la barre de progression.",
        en: "On a keyboard, the Home, End and Page Up / Page Down keys now move playback on the progress bar.",
        es: "Con el teclado, las teclas Inicio, Fin y Re Pág / Av Pág ahora mueven la reproducción en la barra de progreso.",
        de: "Auf der Tastatur verschieben Pos1, Ende und Bild auf / Bild ab jetzt die Wiedergabe auf der Fortschrittsleiste.",
      },
    ],
  },
  {
    page: "9.1",
    version: "9.3.12",
    group: { fr: "Lecture", en: "Playback", es: "Reproducción", de: "Wiedergabe" },
    items: [
      {
        fr: "Changer de sous-titres pendant qu'un fichier de sous-titres charge n'affiche plus d'avertissement pour un sous-titre qu'on n'a plus choisi.",
        en: "Changing subtitles while a subtitle file is loading no longer shows a warning about a subtitle you no longer chose.",
        es: "Cambiar de subtítulos mientras se carga un archivo de subtítulos ya no muestra un aviso sobre un subtítulo que ya no está elegido.",
        de: "Ein Untertitelwechsel, während eine Untertiteldatei lädt, zeigt keine Warnung mehr für einen nicht mehr gewählten Untertitel.",
      },
      {
        fr: "Les menus « Dialogues » et « Qualité » du lecteur ont désormais un titre, comme les autres.",
        en: "The player's \"Dialogue\" and \"Quality\" menus now have a title, like the others.",
        es: "Los menús «Diálogos» y «Calidad» del reproductor ahora tienen título, como los demás.",
        de: "Die Menüs „Dialoge“ und „Qualität“ des Players haben jetzt wie die anderen einen Titel.",
      },
    ],
  },
  {
    version: "10.0.0",
    page: "10.0",
    group: { fr: "Lecture", en: "Playback", es: "Reproducción", de: "Wiedergabe" },
    items: [
      {
        fr: "Fermer le lecteur pendant qu'un saut se charge garde la position visée : « Reprendre » repart au bon endroit.",
        en: "Closing the player while a jump is loading keeps the position you aimed for: \"Resume\" starts at the right place.",
        es: "Cerrar el reproductor mientras se carga un salto conserva la posición elegida: «Reanudar» empieza en el lugar correcto.",
        de: "Wird der Player geschlossen, während ein Sprung lädt, bleibt die gewählte Position erhalten: „Fortsetzen“ beginnt an der richtigen Stelle.",
      },
      {
        fr: "Fermer deux fois de suite le lecteur des téléchargements (double appui, Retour puis croix) ne le ferme plus qu'une fois.",
        en: "Closing the downloads player twice in a row (double tap, Back then the cross) now closes it only once.",
        es: "Cerrar dos veces seguidas el reproductor de descargas (doble toque, Atrás y luego la cruz) ya solo lo cierra una vez.",
        de: "Den Player für Downloads zweimal hintereinander zu schließen (Doppeltippen, Zurück und dann das Kreuz) schließt ihn nur noch einmal.",
      },
    ],
  },
  {
    version: "10.0.0",
    page: "10.0",
    group: { fr: "Accueil et fiches", en: "Home and title pages", es: "Inicio y fichas", de: "Startseite und Titelseiten" },
    items: [
      {
        fr: "Échap dans « Télécharger » ou la gestion d'un téléchargement ne ferme que cette fenêtre, et les flèches restent dedans.",
        en: "Escape in \"Download\" or a download's options closes only that window, and the arrow keys stay inside it.",
        es: "Escape en «Descargar» o en las opciones de una descarga solo cierra esa ventana, y las flechas se quedan dentro.",
        de: "Escape in „Herunterladen“ oder den Optionen eines Downloads schließt nur dieses Fenster, und die Pfeiltasten bleiben darin.",
      },
      {
        fr: "« Lire le fichier téléchargé » reprend au bon endroit même quand le serveur ne répond pas.",
        en: "\"Play the downloaded file\" resumes at the right place even when the server does not answer.",
        es: "«Reproducir el archivo descargado» se reanuda en el lugar correcto aunque el servidor no responda.",
        de: "„Heruntergeladene Datei abspielen“ setzt an der richtigen Stelle fort, auch wenn der Server nicht antwortet.",
      },
      {
        fr: "« À voir » et « Vu » ont la même forme sur toutes les fiches, et « Vu » éteint dit « Marquer comme vu ».",
        en: "\"Watchlist\" and \"Watched\" look the same on every title page, and an unset \"Watched\" says \"Mark as watched\".",
        es: "«Por ver» y «Visto» tienen la misma forma en todas las fichas, y «Visto» apagado dice «Marcar como visto».",
        de: "„Merkliste“ und „Gesehen“ sehen auf allen Titelseiten gleich aus, und ein ausgeschaltetes „Gesehen“ heißt „Als gesehen markieren“.",
      },
      {
        fr: "Un film inconnu de la base de films ne propose plus « À voir », qui renvoyait une erreur.",
        en: "A film unknown to the film database no longer offers \"Watchlist\", which returned an error.",
        es: "Una película desconocida para la base de películas ya no ofrece «Por ver», que devolvía un error.",
        de: "Ein Film, den die Filmdatenbank nicht kennt, bietet „Merkliste“ nicht mehr an, das einen Fehler zurückgab.",
      },
      {
        fr: "Le bouton Lire d'une série ne lance plus un épisode dont le fichier a disparu.",
        en: "A series' Play button no longer starts an episode whose file has gone missing.",
        es: "El botón Reproducir de una serie ya no inicia un episodio cuyo archivo ha desaparecido.",
        de: "Die Abspieltaste einer Serie startet keine Folge mehr, deren Datei verschwunden ist.",
      },
    ],
  },
  {
    version: "10.0.0",
    page: "10.0",
    group: { fr: "Téléphone et tablette", en: "Phone and tablet", es: "Móvil y tableta", de: "Handy und Tablet" },
    items: [
      {
        fr: "La touche Retour arrière d'un clavier ferme aussi la fiche d'un titre.",
        en: "A keyboard's Backspace key also closes a title page.",
        es: "La tecla Retroceso de un teclado también cierra la ficha de un título.",
        de: "Die Rücktaste einer Tastatur schließt auch die Titelseite.",
      },
    ],
  },
  {
    version: "10.0.1",
    page: "10.0",
    group: { fr: "Téléphone et tablette", en: "Phone and tablet", es: "Móvil y tableta", de: "Handy und Tablet" },
    items: [
      {
        fr: "Sur iPhone et iPad, le changement d'adresse explique d'abord comment installer Laterna ; les notifications se proposent ensuite, dans l'app installée.",
        en: "On iPhone and iPad, the address change first explains how to install Laterna; notifications are offered afterwards, in the installed app.",
        es: "En iPhone y iPad, el cambio de dirección explica primero cómo instalar Laterna; las notificaciones se ofrecen después, en la app instalada.",
        de: "Auf iPhone und iPad erklärt der Adresswechsel zuerst, wie Laterna installiert wird; Mitteilungen werden danach in der installierten App angeboten.",
      },
    ],
  },
  {
    version: "10.0.5",
    page: "10.0",
    group: { fr: "Lecture", en: "Playback", es: "Reproducción", de: "Wiedergabe" },
    items: [
      {
        fr: "Des fichiers dont les pistes avaient été rangées en fin de fichier s'ouvrent de nouveau dans le lecteur de l'app.",
        en: "Files whose tracks had been moved to the end of the file open again in the app's player.",
        es: "Los archivos cuyas pistas se habían colocado al final del archivo vuelven a abrirse en el reproductor de la app.",
        de: "Dateien, deren Spuren ans Dateiende verschoben worden waren, öffnen sich wieder im Player der App.",
      },
    ],
  },
  {
    version: "10.1.4",
    page: "10.0",
    group: { fr: "Lecture", en: "Playback", es: "Reproducción", de: "Wiedergabe" },
    items: [
      {
        fr: "Les sous-titres choisis sur le téléphone s'affichent sur la télévision quand on diffuse avec AirPlay.",
        en: "Subtitles chosen on the phone now show on the TV when casting with AirPlay.",
        es: "Los subtítulos elegidos en el teléfono se muestran en el televisor al emitir con AirPlay.",
        de: "Auf dem Telefon gewählte Untertitel erscheinen beim Übertragen per AirPlay auf dem Fernseher.",
      },
    ],
  },
  {
    version: "10.1.5",
    page: "10.0",
    group: { fr: "Lecture", en: "Playback", es: "Reproducción", de: "Wiedergabe" },
    items: [
      {
        fr: "Avant une diffusion AirPlay avec sous-titres, un message explique l'attente pendant leur préparation pour la télévision.",
        en: "Before an AirPlay cast with subtitles, a message now explains the wait while they are prepared for the TV.",
        es: "Antes de emitir con AirPlay con subtítulos, un mensaje explica la espera mientras se preparan para el televisor.",
        de: "Vor einer AirPlay-Übertragung mit Untertiteln erklärt eine Meldung die Wartezeit, während sie für den Fernseher vorbereitet werden.",
      },
      {
        fr: "Fermer le lecteur avant la première image arrête bien le chargement de la vidéo.",
        en: "Closing the player before the first picture now really stops the video from loading.",
        es: "Cerrar el reproductor antes de la primera imagen detiene de verdad la carga del vídeo.",
        de: "Wird der Player vor dem ersten Bild geschlossen, wird das Laden des Videos jetzt wirklich beendet.",
      },
    ],
  },
  {
    version: "10.1.6",
    page: "10.5",
    group: { fr: "Lecture", en: "Playback", es: "Reproducción", de: "Wiedergabe" },
    items: [
      {
        fr: "Sur iPhone, iPad et Mac, un film repris par le serveur démarre directement à sa position.",
        en: "On iPhone, iPad and Mac, a film resumed through the server starts straight at its position.",
        es: "En iPhone, iPad y Mac, una película reanudada a través del servidor arranca directamente en su posición.",
        de: "Auf iPhone, iPad und Mac startet ein über den Server fortgesetzter Film direkt an seiner Position.",
      },
    ],
  },
  {
    version: "10.3.0",
    page: "10.0",
    group: { fr: "Lecture", en: "Playback", es: "Reproducción", de: "Wiedergabe" },
    items: [
      {
        fr: "Un épisode lancé depuis le début ne reste plus figé sur sa première image : la lecture attend que l'image soit prête pour partir.",
        en: "An episode started from the beginning no longer freezes on its first picture: playback now waits for the picture to be ready before starting.",
        es: "Un episodio iniciado desde el principio ya no se queda congelado en su primera imagen: la reproducción espera a que la imagen esté lista para arrancar.",
        de: "Eine von Anfang an gestartete Folge bleibt nicht mehr auf ihrem ersten Bild stehen: Die Wiedergabe wartet, bis das Bild bereit ist.",
      },
    ],
  },
  {
    version: "10.5.0",
    page: "10.0",
    group: { fr: "Rapidité", en: "Speed", es: "Rapidez", de: "Geschwindigkeit" },
    items: [
      {
        fr: "Sur iPhone, iPad et Mac, Laterna ne retélécharge plus à chaque ouverture les images et le catalogue déjà reçus : l'accueil s'affiche plus vite, surtout sur une connexion lente.",
        en: "On iPhone, iPad and Mac, Laterna no longer downloads the images and catalogue it already has at every launch: the home screen shows up faster, especially on a slow connection.",
        es: "En iPhone, iPad y Mac, Laterna ya no vuelve a descargar en cada apertura las imágenes y el catálogo que ya tiene: la pantalla de inicio aparece antes, sobre todo con una conexión lenta.",
        de: "Auf iPhone, iPad und Mac lädt Laterna bereits erhaltene Bilder und den Katalog nicht mehr bei jedem Start neu: Der Startbildschirm erscheint schneller, besonders bei langsamer Verbindung.",
      },
      {
        fr: "Les logos et l'affiche de la bannière sont bien plus légers : ils apparaissent plus tôt sur une connexion lente.",
        en: "The banner's logos and poster are much lighter: they appear sooner on a slow connection.",
        es: "Los logotipos y el póster del banner pesan mucho menos: aparecen antes con una conexión lenta.",
        de: "Die Logos und das Plakat des Banners sind deutlich kleiner: Sie erscheinen bei langsamer Verbindung früher.",
      },
    ],
  },
  {
    version: "10.5.1",
    page: "10.0",
    group: { fr: "Lecture", en: "Playback", es: "Reproducción", de: "Wiedergabe" },
    items: [
      {
        fr: "Une diffusion Chromecast que le téléviseur accepte sans jamais démarrer est relancée avec un son qu'il sait lire, puis l'échec est dit au lieu d'un chargement sans fin.",
        en: "A Chromecast cast that the TV accepts but never starts is relaunched with sound it can play, and a failure is then shown instead of endless loading.",
        es: "Una emisión Chromecast que el televisor acepta pero nunca inicia se relanza con un sonido que puede reproducir, y si falla se indica en lugar de cargar sin fin.",
        de: "Eine Chromecast-Übertragung, die der Fernseher annimmt, aber nie startet, wird mit einem Ton neu gestartet, den er abspielen kann; danach wird ein Fehler angezeigt statt endlos zu laden.",
      },
    ],
  },
  {
    version: "10.5.2",
    page: "10.0",
    group: { fr: "Lecture", en: "Playback", es: "Reproducción", de: "Wiedergabe" },
    items: [
      {
        fr: "Pendant une diffusion Chromecast, les listes de pistes audio et de sous-titres sont de nouveau lisibles.",
        en: "During a Chromecast cast, the audio and subtitle track lists are readable again.",
        es: "Durante una emisión Chromecast, las listas de pistas de audio y subtítulos vuelven a ser legibles.",
        de: "Während einer Chromecast-Übertragung sind die Listen der Ton- und Untertitelspuren wieder lesbar.",
      },
    ],
  },
  {
    version: "10.5.6",
    page: "10.5",
    group: { fr: "Rapidité", en: "Speed", es: "Rapidez", de: "Geschwindigkeit" },
    items: [
      {
        fr: "Un film ou un épisode jamais commencé démarre plus vite : sa fiche prépare le début du fichier pendant que vous la lisez.",
        en: "A film or episode you have never started begins sooner: its page prepares the start of the file while you read it.",
        es: "Una película o un episodio que nunca ha empezado arranca antes: su ficha prepara el inicio del archivo mientras la lee.",
        de: "Ein Film oder eine Folge, die Sie noch nie begonnen haben, startet schneller: Die Seite bereitet den Anfang der Datei vor, während Sie sie lesen.",
      },
    ],
  },
  {
    version: "10.6.0",
    page: "10.5",
    group: { fr: "Lecture", en: "Playback", es: "Reproducción", de: "Wiedergabe" },
    items: [
      {
        fr: "Sur ordinateur et sur Android, un bouton « Image dans l'image » garde le film à l'écran pendant que vous faites autre chose. « Réduire » prend une flèche vers le bas.",
        en: "On computers and Android, a “Picture in Picture” button keeps the film on screen while you do something else. “Minimize” now shows a down arrow.",
        es: "En ordenador y en Android, un botón «Imagen en imagen» mantiene la película en pantalla mientras hace otra cosa. «Minimizar» pasa a una flecha hacia abajo.",
        de: "Auf dem Computer und unter Android hält eine Schaltfläche „Bild-in-Bild“ den Film sichtbar, während Sie etwas anderes tun. „Verkleinern“ zeigt jetzt einen Pfeil nach unten.",
      },
      {
        fr: "Revenir de 10 secondes juste après un saut repart aussitôt, sans recharger.",
        en: "Going back 10 seconds right after a jump now resumes at once, without reloading.",
        es: "Retroceder 10 segundos justo después de un salto reanuda al instante, sin recargar.",
        de: "Unmittelbar nach einem Sprung 10 Sekunden zurückzuspringen, geht jetzt sofort weiter, ohne neu zu laden.",
      },
    ],
  },
  {
    version: "10.6.0",
    page: "10.5",
    group: { fr: "Notifications", en: "Notifications", es: "Notificaciones", de: "Benachrichtigungen" },
    items: [
      {
        fr: "Sur iPhone et iPad, les notifications arrivent de façon plus sûre, même quand l'app n'a pas pu se réveiller à temps.",
        en: "On iPhone and iPad, notifications arrive more reliably, even when the app could not wake up in time.",
        es: "En iPhone y iPad, las notificaciones llegan de forma más fiable, incluso cuando la app no ha podido activarse a tiempo.",
        de: "Auf iPhone und iPad kommen Benachrichtigungen zuverlässiger an, auch wenn die App nicht rechtzeitig aktiv werden konnte.",
      },
    ],
  },
  {
    version: "10.10.6",
    page: "10.7",
    onlyOnPage: true,
    group: { fr: "Livres", en: "Books", es: "Libros", de: "Bücher" },
    items: [
      {
        fr: "Un coup d'œil à la dernière page ne marque plus le livre comme terminé : il reprend à votre page et reste dans « Continuer la lecture ».",
        en: "A glance at the last page no longer marks the book as finished: it resumes where you are and stays in “Continue reading”.",
        es: "Echar un vistazo a la última página ya no marca el libro como terminado: se reanuda donde va y sigue en «Seguir leyendo».",
        de: "Ein Blick auf die letzte Seite markiert das Buch nicht mehr als beendet: Es geht dort weiter, wo Sie sind, und bleibt unter „Weiterlesen“.",
      },
      {
        fr: "La page lue est gardée même quand l'horloge de l'appareil n'est pas à l'heure, et ce qui a été lu hors ligne n'est plus perdu si la connexion a expiré entre-temps.",
        en: "Your page is kept even when the device's clock is off, and what you read offline is no longer lost if you were signed out in the meantime.",
        es: "La página leída se guarda aunque el reloj del dispositivo no esté en hora, y lo leído sin conexión ya no se pierde si la sesión caducó entretanto.",
        de: "Die gelesene Seite bleibt erhalten, auch wenn die Uhr des Geräts falsch geht, und offline Gelesenes geht nicht mehr verloren, wenn die Anmeldung inzwischen abgelaufen ist.",
      },
      {
        fr: "Les livres téléchargés restent accessibles après une déconnexion puis une reconnexion, et s'ouvrent sans attendre le réseau.",
        en: "Downloaded books stay available after signing out and back in, and open without waiting for the network.",
        es: "Los libros descargados siguen disponibles tras cerrar y volver a abrir sesión, y se abren sin esperar a la red.",
        de: "Heruntergeladene Bücher bleiben nach Ab- und erneuter Anmeldung verfügbar und öffnen sich, ohne auf das Netz zu warten.",
      },
      {
        fr: "Ouvrir un livre puis le refermer sans tourner de page ne le met plus dans « Continuer la lecture », et un double appui sur « Lire » ne bloque plus l'écran.",
        en: "Opening a book and closing it without turning a page no longer adds it to “Continue reading”, and tapping “Read” twice no longer freezes the screen.",
        es: "Abrir un libro y cerrarlo sin pasar página ya no lo añade a «Seguir leyendo», y pulsar dos veces «Leer» ya no bloquea la pantalla.",
        de: "Ein Buch zu öffnen und ohne Umblättern zu schließen, fügt es nicht mehr zu „Weiterlesen“ hinzu, und zweimal auf „Lesen“ zu tippen blockiert den Bildschirm nicht mehr.",
      },
      {
        fr: "La table des matières mène au bon chapitre dans tous les livres, et la fiche d'un livre retrouve son fond aux couleurs de la couverture.",
        en: "The table of contents now takes you to the right chapter in every book, and a book's page has its cover-coloured background again.",
        es: "El índice lleva al capítulo correcto en todos los libros, y la ficha de un libro recupera su fondo con los colores de la portada.",
        de: "Das Inhaltsverzeichnis führt in jedem Buch zum richtigen Kapitel, und die Seite eines Buchs hat wieder ihren Hintergrund in den Farben des Umschlags.",
      },
    ],
  },
  {
    version: "10.10.7",
    page: "10.7",
    onlyOnPage: true,
    group: { fr: "Livres", en: "Books", es: "Libros", de: "Bücher" },
    items: [
      {
        fr: "En mode défilement, la molette fait défiler le texte même quand les réglages de lecture sont ouverts.",
        en: "In scrolling mode, the mouse wheel scrolls the text even while the reading settings are open.",
        es: "En el modo de desplazamiento, la rueda del ratón desplaza el texto aunque los ajustes de lectura estén abiertos.",
        de: "Im Bildlaufmodus scrollt das Mausrad den Text auch dann, wenn die Leseeinstellungen geöffnet sind.",
      },
    ],
  },
  {
    version: "10.11.1",
    page: "10.7",
    onlyOnPage: true,
    group: { fr: "Livres", en: "Books", es: "Libros", de: "Bücher" },
    items: [
      {
        fr: "Un livre entre dans « Continuer la lecture » dès la deuxième page, et non plus après quelques pour cent.",
        en: "A book now appears in “Continue reading” from the second page, rather than after a few percent.",
        es: "Un libro entra en «Seguir leyendo» desde la segunda página, y no tras unos pocos por ciento.",
        de: "Ein Buch erscheint ab der zweiten Seite unter „Weiterlesen“, nicht erst nach einigen Prozent.",
      },
      {
        fr: "Sur la fiche d'un livre, « Ajouter à ma liste » et « Télécharger » ont la même forme que les boutons des films, et l'accueil des livres recouvre tout l'écran.",
        en: "On a book's page, “Add to my list” and “Download” now look like the film buttons, and the Books home covers the whole screen.",
        es: "En la ficha de un libro, «Añadir a mi lista» y «Descargar» tienen la misma forma que los botones de las películas, y el inicio de Libros cubre toda la pantalla.",
        de: "Auf der Seite eines Buchs sehen „Zu meiner Liste“ und „Herunterladen“ jetzt wie die Schaltflächen der Filme aus, und die Bücher-Startseite füllt den ganzen Bildschirm.",
      },
    ],
  },
  {
    version: "10.12.0",
    page: "10.7",
    onlyOnPage: true,
    group: { fr: "Livres", en: "Books", es: "Libros", de: "Bücher" },
    items: [
      {
        fr: "Sur la fiche d'un livre, « Marquer comme lu » et « Marquer comme non lu », comme pour les films : un livre lu ailleurs, ou à relire depuis le début.",
        en: "On a book's page, “Mark as read” and “Mark as unread”, as for films: for a book read elsewhere, or to start again from the beginning.",
        es: "En la ficha de un libro, «Marcar como leído» y «Marcar como no leído», como en las películas: para un libro leído en otra parte, o para releerlo desde el principio.",
        de: "Auf der Seite eines Buchs „Als gelesen markieren“ und „Als ungelesen markieren“, wie bei Filmen: für ein anderswo gelesenes Buch oder um von vorn zu beginnen.",
      },
    ],
  },
  {
    version: "10.12.1",
    page: "10.7",
    onlyOnPage: true,
    group: { fr: "Livres", en: "Books", es: "Libros", de: "Bücher" },
    items: [
      {
        fr: "Sur ordinateur, la fiche d'un livre floute et assombrit l'arrière-plan d'un seul geste, et non plus en deux temps.",
        en: "On computers, a book's page now blurs and dims the background in one smooth step instead of two.",
        es: "En el ordenador, la ficha de un libro difumina y oscurece el fondo de una sola vez, y no en dos tiempos.",
        de: "Am Computer macht die Seite eines Buchs den Hintergrund jetzt in einem Zug unscharf und dunkler, nicht mehr in zwei Schritten.",
      },
    ],
  },
  {
    version: "10.12.3",
    page: "10.7",
    onlyOnPage: true,
    group: { fr: "Livres", en: "Books", es: "Libros", de: "Bücher" },
    items: [
      {
        fr: "Un livre terminé ou marqué lu reste dans votre liste « À lire », comme un film vu reste dans « À voir ».",
        en: "A finished book, or one marked as read, now stays in your “To read” list, just as a watched film stays in “To watch”.",
        es: "Un libro terminado o marcado como leído se queda en su lista «Por leer», como una película vista se queda en «Por ver».",
        de: "Ein beendetes oder als gelesen markiertes Buch bleibt in Ihrer Liste „Zu lesen“, so wie ein gesehener Film in „Zu sehen“ bleibt.",
      },
    ],
  },
  {
    version: "10.12.4",
    page: "10.7",
    onlyOnPage: true,
    group: { fr: "Livres", en: "Books", es: "Libros", de: "Bücher" },
    items: [
      {
        fr: "Parcourir beaucoup de livres sans couverture ne peut plus couper l'accès à l'application pendant quelques heures.",
        en: "Browsing many books without a cover can no longer cut off access to the app for a few hours.",
        es: "Recorrer muchos libros sin portada ya no puede cortar el acceso a la aplicación durante unas horas.",
        de: "Das Durchsehen vieler Bücher ohne Umschlag kann den Zugang zur App nicht mehr für einige Stunden sperren.",
      },
    ],
  },
  {
    version: "10.12.5",
    page: "10.7",
    onlyOnPage: true,
    group: { fr: "Livres", en: "Books", es: "Libros", de: "Bücher" },
    items: [
      {
        fr: "Les séries dont le nom contient une apostrophe s'affichent en entier (« Les ailes d'Alexanne » au lieu de « Ailes d »).",
        en: "Series whose name contains an apostrophe now show in full (“Les ailes d'Alexanne” instead of “Ailes d”).",
        es: "Las series cuyo nombre lleva un apóstrofo se muestran completas («Les ailes d'Alexanne» en lugar de «Ailes d»).",
        de: "Reihen mit einem Apostroph im Namen werden vollständig angezeigt („Les ailes d'Alexanne“ statt „Ailes d“).",
      },
    ],
  },
  {
    version: "10.12.5",
    page: "10.5",
    group: { fr: "Interface", en: "Interface", es: "Interfaz", de: "Oberfläche" },
    items: [
      {
        fr: "Sur iPhone, le texte des menus de « Voir tout » n'est plus coupé en haut et en bas.",
        en: "On iPhone, the text of the “See all” menus is no longer cut off at the top and bottom.",
        es: "En iPhone, el texto de los menús de «Ver todo» ya no aparece cortado por arriba y por abajo.",
        de: "Auf dem iPhone wird der Text der Menüs unter „Alle anzeigen“ oben und unten nicht mehr abgeschnitten.",
      },
    ],
  },
  {
    version: "10.12.7",
    page: "10.7",
    onlyOnPage: true,
    group: { fr: "Livres", en: "Books", es: "Libros", de: "Bücher" },
    items: [
      {
        fr: "En mode défilement, un toucher fait apparaître ou disparaître les barres, un glissement fait défiler avec de l'élan, et le chapitre suivant s'ouvre en continuant au bout — même depuis la couverture.",
        en: "In scrolling mode, a tap shows or hides the bars, a swipe scrolls with momentum, and the next chapter opens as you keep going at the end — even from the cover.",
        es: "En el modo de desplazamiento, un toque muestra u oculta las barras, un deslizamiento desplaza con inercia y el capítulo siguiente se abre al seguir al final, incluso desde la portada.",
        de: "Im Bildlaufmodus blendet ein Tippen die Leisten ein oder aus, ein Wischen scrollt mit Schwung, und am Ende öffnet sich beim Weiterwischen das nächste Kapitel — auch vom Umschlag aus.",
      },
    ],
  },
  {
    version: "10.12.9",
    page: "10.5",
    group: { fr: "Compte", en: "Account", es: "Cuenta", de: "Konto" },
    items: [
      {
        fr: "Un lien sur une autre page ne peut plus marquer un titre comme vu sur le compte connecté.",
        en: "A link on another page can no longer mark a title as watched on the signed-in account.",
        es: "Un enlace en otra página ya no puede marcar un título como visto en la cuenta conectada.",
        de: "Ein Link auf einer anderen Seite kann einen Titel nicht mehr im angemeldeten Konto als gesehen markieren.",
      },
      {
        fr: "Après un changement de mot de passe, une session encore ouverte sur un autre appareil est fermée plus vite.",
        en: "After a password change, a session still open on another device is closed sooner.",
        es: "Tras un cambio de contraseña, una sesión aún abierta en otro dispositivo se cierra antes.",
        de: "Nach einer Passwortänderung wird eine noch offene Sitzung auf einem anderen Gerät schneller geschlossen.",
      },
    ],
  },
  {
    version: "10.12.10",
    page: "10.7",
    onlyOnPage: true,
    group: { fr: "Livres", en: "Books", es: "Libros", de: "Bücher" },
    items: [
      {
        fr: "Un livre dont le fichier est abîmé n'apparaît plus dans les rangées ni dans la recherche, au lieu de s'ouvrir sur une erreur ; il revient de lui-même si le fichier est remplacé.",
        en: "A book whose file is damaged no longer appears in rows or search, instead of opening on an error; it comes back by itself if the file is replaced.",
        es: "Un libro cuyo archivo está dañado ya no aparece en las filas ni en la búsqueda, en lugar de abrirse con un error; vuelve por sí solo si se sustituye el archivo.",
        de: "Ein Buch mit beschädigter Datei erscheint nicht mehr in den Reihen und in der Suche, statt mit einem Fehler zu öffnen; wird die Datei ersetzt, kehrt es von selbst zurück.",
      },
    ],
  },
  {
    version: "10.12.11",
    page: "10.5",
    group: { fr: "Compte", en: "Account", es: "Cuenta", de: "Konto" },
    items: [
      {
        fr: "Les réglages des sous-titres sont plus clairs : « Automatique » remplace « Selon le fichier », et « Seulement les dialogues en langue étrangère » remplace « Seulement les passages traduits ».",
        en: "Subtitle settings are clearer: « Automatic » replaces « As the file says », and « Only foreign-language lines » replaces « Only translated passages ».",
        es: "Los ajustes de subtítulos son más claros: « Automático » sustituye a « Según el archivo » y « Solo los diálogos en otro idioma » a « Solo los pasajes traducidos ».",
        de: "Die Untertitel-Einstellungen sind klarer: « Automatisch » ersetzt « Wie in der Datei », « Nur fremdsprachige Dialoge » ersetzt « Nur übersetzte Passagen ».",
      },
    ],
  },
  {
    version: "10.13.6",
    page: "10.5",
    group: { fr: "Accueil", en: "Home", es: "Inicio", de: "Startseite" },
    items: [
      {
        fr: "Un film demandé qui devient disponible des semaines plus tard remonte désormais dans « Récemment ajoutés » et marqué « Nouveau », comme un épisode qui arrive.",
        en: "A requested film that becomes available weeks later now shows up in « Recently added » and is marked « New », like an arriving episode.",
        es: "Una película pedida que pasa a estar disponible semanas después aparece ahora en « Añadidos recientemente » y marcada « Nuevo », como un episodio que llega.",
        de: "Ein angefragter Film, der Wochen später verfügbar wird, erscheint jetzt unter « Kürzlich hinzugefügt » und ist als « Neu » markiert, wie eine neue Folge.",
      },
    ],
  },  {
    version: "10.13.8",
    page: "10.7",
    onlyOnPage: true,
    group: { fr: "Livres", en: "Books", es: "Libros", de: "Bücher" },
    items: [
      {
        fr: "La recherche a une puce « Livres » quand elle trouve des livres : un toucher les montre seuls, sans faire défiler tous les films.",
        en: "Search has a « Books » chip when it finds books: one tap shows them alone, without scrolling past every film.",
        es: "La búsqueda tiene una etiqueta « Libros » cuando encuentra libros: un toque los muestra solos, sin desplazarse por todas las películas.",
        de: "Die Suche hat einen Filter « Bücher », wenn sie Bücher findet: Ein Tippen zeigt nur sie, ohne an allen Filmen vorbeizuscrollen.",
      },
    ],
  },  {
    version: "10.13.9",
    page: "10.5",
    group: { fr: "Liens de partage", en: "Share links", es: "Enlaces compartidos", de: "Freigabelinks" },
    items: [
      {
        fr: "Un lien de partage fini dont le compte a été supprimé à la main n'ajoute plus une erreur au journal chaque minute : il est simplement noté comme effacé.",
        en: "An ended share link whose account was deleted by hand no longer adds an error to the log every minute: it is simply marked as deleted.",
        es: "Un enlace compartido terminado cuya cuenta se borró a mano ya no añade un error al registro cada minuto: simplemente se marca como borrado.",
        de: "Ein beendeter Freigabelink, dessen Konto von Hand gelöscht wurde, schreibt nicht mehr jede Minute einen Fehler ins Protokoll: Er wird einfach als gelöscht vermerkt.",
      },
    ],
  },  {
    version: "10.13.21",
    page: "10.5",
    group: { fr: "Lecture", en: "Playback", es: "Reproducción", de: "Wiedergabe" },
    items: [
      {
        fr: "Les films au son Dolby TrueHD sont décodés en arrière-plan : les commandes et l'image restent plus fluides, surtout sur iPhone.",
        en: "Films with Dolby TrueHD sound are decoded in the background: the controls and the picture stay smoother, especially on iPhone.",
        es: "Las películas con sonido Dolby TrueHD se decodifican en segundo plano: los controles y la imagen van más fluidos, sobre todo en iPhone.",
        de: "Filme mit Dolby-TrueHD-Ton werden im Hintergrund dekodiert: Bedienelemente und Bild bleiben flüssiger, besonders auf dem iPhone.",
      },
    ],
  },
  {
    version: "10.13.22",
    page: "10.5",
    group: { fr: "Interface", en: "Interface", es: "Interfaz", de: "Oberfläche" },
    items: [
      {
        fr: "Au lancement, l'accueil apparaît d'emblée dans sa forme, avec la bonne barre de navigation, puis se remplit — au lieu d'un écran d'attente suivi de plusieurs à-coups.",
        en: "At launch, the home screen appears in its final shape right away, with the right navigation bar, then fills in — instead of a loading screen followed by several jolts.",
        es: "Al abrir la app, la pantalla de inicio aparece de entrada con su forma y la barra de navegación correcta, y luego se completa, en lugar de una pantalla de espera seguida de varios saltos.",
        de: "Beim Start erscheint die Startseite sofort in ihrer Form, mit der richtigen Navigationsleiste, und füllt sich dann – statt eines Ladebildschirms mit mehreren Rucklern.",
      },
    ],
  },
  {
    version: "10.13.23",
    page: "10.5",
    group: { fr: "Interface", en: "Interface", es: "Interfaz", de: "Oberfläche" },
    items: [
      {
        fr: "Une fiche refermée d'un geste vif rentre d'un seul tenant dans son affiche : plus de texte ni de boutons qui traînent un instant après elle.",
        en: "A sheet closed with a quick swipe now returns to its poster in one piece: no more text or buttons lingering for a moment behind it.",
        es: "Una ficha cerrada con un gesto rápido vuelve de una pieza a su póster: ya no quedan textos ni botones rezagados un instante.",
        de: "Eine mit schneller Geste geschlossene Karte kehrt in einem Stück zu ihrem Poster zurück: Keine Texte oder Schaltflächen bleiben mehr kurz zurück.",
      },
      {
        fr: "Tirer une fiche vers le bas par son image la fait suivre le doigt dès le premier mouvement, sans à-coup ni bande noire.",
        en: "Pulling a sheet down by its picture now makes it follow your finger from the very first movement, without a jolt or a black band.",
        es: "Al deslizar una ficha hacia abajo desde su imagen, ahora sigue el dedo desde el primer movimiento, sin saltos ni franja negra.",
        de: "Wird eine Karte an ihrem Bild nach unten gezogen, folgt sie dem Finger jetzt ab der ersten Bewegung – ohne Ruck und ohne schwarzen Streifen.",
      },
    ],
  },
  {
    version: "10.13.24",
    page: "10.5",
    group: { fr: "Interface", en: "Interface", es: "Interfaz", de: "Oberfläche" },
    items: [
      {
        fr: "Une fiche tirée vers le bas suit le doigt de façon plus fluide, et en se refermant son texte rentre dans l'affiche avec elle.",
        en: "A sheet pulled down now follows your finger more smoothly, and as it closes its text goes back into the poster with it.",
        es: "Una ficha arrastrada hacia abajo sigue el dedo con más fluidez y, al cerrarse, su texto vuelve al póster con ella.",
        de: "Eine nach unten gezogene Karte folgt dem Finger jetzt flüssiger, und beim Schließen kehrt ihr Text mit ihr ins Poster zurück.",
      },
    ],
  },
  {
    version: "10.13.25",
    page: "10.5",
    group: { fr: "Interface", en: "Interface", es: "Interfaz", de: "Oberfläche" },
    items: [
      {
        fr: "Une fiche attrapée juste après son ouverture descend d'un seul bloc : son image ne reste plus figée en haut de l'écran.",
        en: "A sheet grabbed right after it opens now moves down in one piece: its picture no longer stays stuck at the top of the screen.",
        es: "Una ficha agarrada justo después de abrirse baja de una pieza: su imagen ya no se queda fija en la parte superior de la pantalla.",
        de: "Eine direkt nach dem Öffnen gegriffene Karte bewegt sich jetzt in einem Stück: Ihr Bild bleibt nicht mehr oben am Bildschirm hängen.",
      },
    ],
  },
  {
    version: "10.13.28",
    page: "10.5",
    group: { fr: "Interface", en: "Interface", es: "Interfaz", de: "Oberfläche" },
    items: [
      {
        fr: "Au retour dans l'app après une mise à jour, la nouvelle version se charge directement, sans que les rangées bougent d'abord sur l'ancienne.",
        en: "When you return to the app after an update, the new version now loads straight away, without the rows first shifting on the old one.",
        es: "Al volver a la app tras una actualización, la nueva versión se carga directamente, sin que las filas se muevan antes en la anterior.",
        de: "Bei der Rückkehr in die App nach einem Update lädt die neue Version jetzt direkt, ohne dass sich die Reihen vorher in der alten verschieben.",
      },
    ],
  },
  {
    version: "10.13.29",
    page: "10.5",
    group: { fr: "Interface", en: "Interface", es: "Interfaz", de: "Oberfläche" },
    items: [
      {
        fr: "Une fiche lâchée vers le bas part aussitôt, sans marquer d'arrêt sous le doigt.",
        en: "A sheet released downward now leaves at once, without pausing under your finger.",
        es: "Una ficha soltada hacia abajo se va al instante, sin detenerse bajo el dedo.",
        de: "Eine nach unten losgelassene Karte gleitet jetzt sofort weg, ohne unter dem Finger anzuhalten.",
      },
      {
        fr: "Un titre qui n'est pas dans la bibliothèque s'ouvre aussitôt depuis son affiche, au lieu d'un écran noir d'attente.",
        en: "A title that is not in the library now opens straight from its poster, instead of a black waiting screen.",
        es: "Un título que no está en la biblioteca se abre al instante desde su póster, en lugar de una pantalla negra de espera.",
        de: "Ein Titel, der nicht in der Bibliothek ist, öffnet sich jetzt sofort aus seinem Poster statt über einen schwarzen Wartebildschirm.",
      },
    ],
  },  {
    version: "10.21.1",
    page: "10.13",
    group: { fr: "Lecture", en: "Playback", es: "Reproducción", de: "Wiedergabe" },
    items: [
      {
        fr: "Corrige un problème où, sur Android, la lecture pouvait basculer sur une version transcodée dans les toutes dernières secondes d'un film.",
        en: "Fixes an issue where, on Android, playback could switch to a transcoded version in the very last seconds of a film.",
        es: "Corrige un problema por el que, en Android, la reproducción podía pasar a una versión transcodificada en los últimos segundos de una película.",
        de: "Behebt ein Problem, bei dem die Wiedergabe auf Android in den letzten Sekunden eines Films auf eine transkodierte Version wechseln konnte.",
      },
    ],
  },
  {
    version: "10.23.4",
    page: "10.13",
    group: { fr: "Lecture", en: "Playback", es: "Reproducción", de: "Wiedergabe" },
    items: [
      {
        fr: "Corrige un problème où « Le chargement prend trop de temps » pouvait s'afficher au retour dans l'app, quand on l'avait quittée pendant le lancement d'une vidéo.",
        en: "Fixes an issue where “This is taking too long” could appear when coming back to the app after leaving it while a video was starting.",
        es: "Corrige un problema por el que « Esto está tardando demasiado » podía aparecer al volver a la app tras salir de ella mientras se iniciaba un vídeo.",
        de: "Behebt ein Problem, bei dem „Das dauert zu lange“ erscheinen konnte, wenn Sie zur App zurückkehrten, nachdem Sie sie während des Starts eines Videos verlassen hatten.",
      },
    ],
  },
  {
    version: "10.39.2",
    // La page de lancement « 10.39 » n'existe qu'en base (brouillon renommé) : la dernière page du code.
    page: "10.37",
    group: { fr: "Lecture", en: "Playback", es: "Reproducción", de: "Wiedergabe" },
    items: [
      {
        fr: "Les films dont le son ne commence qu'après quelques secondes d'image se lancent de nouveau dès le début, sur iPhone comme ailleurs.",
        en: "Films whose sound only begins a few seconds after the picture start from the very beginning again, on iPhone and elsewhere.",
        es: "Las películas cuyo sonido empieza unos segundos después de la imagen vuelven a iniciarse desde el principio, en iPhone y en los demás dispositivos.",
        de: "Filme, deren Ton erst einige Sekunden nach dem Bild beginnt, starten wieder ganz von vorn – auf dem iPhone wie überall.",
      },
    ],
  },
  {
    version: "10.39.5",
    page: "10.37",
    group: { fr: "Lecture", en: "Playback", es: "Reproducción", de: "Wiedergabe" },
    items: [
      {
        fr: "Sur iPhone, un film repris après un passage dans une autre app continue là où il en était, sans sauter de passage ni changer de lecteur.",
        en: "On iPhone, a film resumed after switching to another app carries on where it was, without skipping a passage or changing player.",
        es: "En iPhone, una película retomada tras pasar por otra app continúa donde estaba, sin saltarse ningún fragmento ni cambiar de reproductor.",
        de: "Auf dem iPhone läuft ein Film nach einem Abstecher in eine andere App dort weiter, wo er war – ohne übersprungene Stelle und ohne Wechsel des Players.",
      },
    ],
  },
  {
    version: "10.42.1",
    page: "10.40",
    group: { fr: "Lecture", en: "Playback", es: "Reproducción", de: "Wiedergabe" },
    items: [
      {
        fr: "Sur iPhone en paysage, la fiche d'un acteur touché dans « À l'écran » s'ouvre de nouveau au lieu de rester invisible.",
        en: "On iPhone in landscape, tapping an actor in “On screen” opens their page again instead of leaving it invisible.",
        es: "En iPhone en horizontal, la ficha de un actor tocado en «En pantalla» vuelve a abrirse en lugar de quedar invisible.",
        de: "Auf dem iPhone im Querformat öffnet sich die Seite eines in „Im Bild“ angetippten Schauspielers wieder, statt unsichtbar zu bleiben.",
      },
    ],
  },
  {
    version: "10.42.3",
    page: "10.40",
    group: { fr: "Lecture", en: "Playback", es: "Reproducción", de: "Wiedergabe" },
    items: [
      {
        fr: "Les sous-titres ne se replient plus sur trois lignes étroites au milieu de l'image : une réplique garde la largeur de l'écran.",
        en: "Subtitles no longer fold into three narrow lines in the middle of the picture: a line keeps the width of the screen.",
        es: "Los subtítulos ya no se pliegan en tres líneas estrechas en medio de la imagen: cada frase conserva el ancho de la pantalla.",
        de: "Untertitel werden nicht mehr in drei schmale Zeilen mitten im Bild umbrochen: Ein Satz behält die Breite des Bildschirms.",
      },
    ],
  },
  {
    version: "10.42.5",
    page: "10.40",
    group: { fr: "Lecture", en: "Playback", es: "Reproducción", de: "Wiedergabe" },
    items: [
      {
        fr: "Plus de rectangle voilé autour des acteurs de la rangée « À l'écran » sur les images claires.",
        en: "No more hazy rectangle around the actors in the “On screen” row over bright pictures.",
        es: "Ya no aparece un rectángulo velado alrededor de los actores de la fila «En pantalla» sobre imágenes claras.",
        de: "Kein verschleiertes Rechteck mehr um die Schauspieler der Reihe „Im Bild“ bei hellen Bildern.",
      },
    ],
  },
  {
    version: "10.43.0",
    page: "10.43",
    group: { fr: "Fiches", en: "Title pages", es: "Fichas", de: "Titelseiten" },
    items: [
      {
        fr: "Sur ordinateur, le résumé d'une fiche s'arrête sur une ligne entière au lieu d'être coupé à mi-hauteur.",
        en: "On a computer, a title's summary now stops on a whole line instead of being cut halfway through one.",
        es: "En el ordenador, el resumen de una ficha termina en una línea completa en lugar de cortarse a media altura.",
        de: "Am Computer endet die Zusammenfassung einer Titelseite auf einer ganzen Zeile, statt mitten in einer Zeile abgeschnitten zu werden.",
      },
      {
        fr: "Sur ordinateur, la fiche d'une série indique aussi son nombre de saisons.",
        en: "On a computer, a series page also shows its number of seasons.",
        es: "En el ordenador, la ficha de una serie también indica su número de temporadas.",
        de: "Am Computer zeigt die Seite einer Serie auch die Anzahl ihrer Staffeln.",
      },
      {
        fr: "Les durées s'écrivent à la française partout dans l'app : « 2 h 47 », « 50 min ».",
        en: "In French, durations now follow French typography throughout the app (“2 h 47”, “50 min”).",
        es: "En francés, las duraciones siguen ahora la tipografía francesa en toda la app («2 h 47», «50 min»).",
        de: "Auf Französisch folgen Zeitangaben jetzt überall in der App der französischen Typografie („2 h 47“, „50 min“).",
      },
    ],
  },  {
    version: "10.44.0",
    page: "10.43",
    group: { fr: "Lecture", en: "Playback", es: "Reproducción", de: "Wiedergabe" },
    items: [
      {
        fr: "Changer de langue audio ne fait plus disparaître les sous-titres, sur iPhone comme ailleurs.",
        en: "Changing the audio language no longer turns subtitles off, on iPhone and elsewhere.",
        es: "Cambiar el idioma del audio ya no apaga los subtítulos, en iPhone y en los demás dispositivos.",
        de: "Ein Wechsel der Tonsprache schaltet die Untertitel nicht mehr aus – auf dem iPhone wie überall.",
      },
      {
        fr: "Sur certains appareils Android, changer de langue audio n'interrompt plus le film.",
        en: "On some Android devices, changing the audio language no longer stops the film.",
        es: "En algunos dispositivos Android, cambiar el idioma del audio ya no interrumpe la película.",
        de: "Auf manchen Android-Geräten unterbricht ein Wechsel der Tonsprache den Film nicht mehr.",
      },
    ],
  },
  {
    version: "10.44.0",
    page: "10.43",
    group: { fr: "Navigation", en: "Navigation", es: "Navegación", de: "Navigation" },
    items: [
      {
        fr: "Un compte aux contenus filtrés ne voit plus « bibliothèque vide » à la place de son accueil.",
        en: "An account with filtered content no longer sees “library empty” instead of its home screen.",
        es: "Una cuenta con contenido filtrado ya no ve «biblioteca vacía» en lugar de su inicio.",
        de: "Ein Konto mit gefilterten Inhalten sieht statt seiner Startseite nicht mehr „Bibliothek leer“.",
      },
      {
        fr: "Au clavier ou à la télécommande, le retour d'un épisode lancé depuis « Plus d'épisodes » garde la main sur cette liste.",
        en: "With a keyboard or remote, coming back from an episode started in “More episodes” keeps you in that list.",
        es: "Con teclado o mando, al volver de un episodio iniciado desde «Más episodios» sigue en esa lista.",
        de: "Mit Tastatur oder Fernbedienung bleiben Sie nach einer aus „Weitere Folgen“ gestarteten Folge in dieser Liste.",
      },
      {
        fr: "« Plus d'épisodes » ouvert depuis un titre similaire répond de nouveau aux flèches.",
        en: "“More episodes” opened from a similar title responds to the arrow keys again.",
        es: "«Más episodios» abierto desde un título similar vuelve a responder a las flechas.",
        de: "„Weitere Folgen“, aus einem ähnlichen Titel geöffnet, reagiert wieder auf die Pfeiltasten.",
      },
      {
        fr: "Un geste fait pendant la fermeture de « Plus d'épisodes » ne lance plus un épisode qui se referme aussitôt.",
        en: "A gesture made while “More episodes” is closing no longer starts an episode that closes right away.",
        es: "Un gesto hecho mientras se cierra «Más episodios» ya no inicia un episodio que se cierra al instante.",
        de: "Eine Geste während des Schließens von „Weitere Folgen“ startet keine Folge mehr, die sich sofort wieder schließt.",
      },
      {
        fr: "Les épisodes spéciaux téléchargés s'appellent « Épisodes spéciaux », plus « Saison 0 ».",
        en: "Downloaded special episodes are called “Specials”, no longer “Season 0”.",
        es: "Los episodios especiales descargados se llaman «Especiales», ya no «Temporada 0».",
        de: "Heruntergeladene Specials heißen „Specials“, nicht mehr „Staffel 0“.",
      },
      {
        fr: "Dans les Nouveautés, « Voir plus » sous une version ancienne ouvre bien ses propres corrections.",
        en: "In What’s New, “See more” under an older version opens that version's own fixes.",
        es: "En Novedades, «Ver más» bajo una versión anterior abre sus propias correcciones.",
        de: "In den Neuigkeiten öffnet „Mehr anzeigen“ unter einer älteren Version deren eigene Korrekturen.",
      },
    ],
  },
  {
    version: "10.44.0",
    page: "10.43",
    group: { fr: "Demandes et notifications", en: "Requests and notifications", es: "Solicitudes y notificaciones", de: "Anfragen und Benachrichtigungen" },
    items: [
      {
        fr: "La notification « Nouvel épisode » n'arrive plus qu'une fois, même quand le fichier est remplacé par une meilleure version.",
        en: "The “New episode” notification now arrives only once, even when the file is replaced by a better version.",
        es: "La notificación «Nuevo episodio» llega una sola vez, aunque el archivo se sustituya por una versión mejor.",
        de: "Die Benachrichtigung „Neue Folge“ kommt nur noch einmal, auch wenn die Datei durch eine bessere Version ersetzt wird.",
      },
      {
        fr: "« Mes demandes » montre de nouveau toutes vos demandes en cours, même anciennes.",
        en: "“My requests” shows all your pending requests again, even old ones.",
        es: "«Mis solicitudes» vuelve a mostrar todas sus solicitudes en curso, incluso las antiguas.",
        de: "„Meine Anfragen“ zeigt wieder alle laufenden Anfragen, auch ältere.",
      },
      {
        fr: "Les liens de partage voient moins d'informations sur le fonctionnement de l'app.",
        en: "Share links see less information about how the app is set up.",
        es: "Los enlaces para compartir ven menos información sobre el funcionamiento de la app.",
        de: "Freigabelinks sehen weniger Informationen über die Einrichtung der App.",
      },
    ],
  },  {
    version: "10.44.1",
    page: "10.43",
    group: { fr: "Lecture", en: "Playback", es: "Reproducción", de: "Wiedergabe" },
    items: [
      {
        fr: "Sur certains appareils Android, l'épisode suivant ne s'interrompt plus quand le précédent a dû changer de format d'image.",
        en: "On some Android devices, the next episode no longer stops when the previous one had to switch picture format.",
        es: "En algunos dispositivos Android, el siguiente episodio ya no se interrumpe cuando el anterior tuvo que cambiar de formato de imagen.",
        de: "Auf manchen Android-Geräten bricht die nächste Folge nicht mehr ab, wenn die vorige das Bildformat wechseln musste.",
      },
    ],
  },
  {
    version: "10.50.5",
    page: "10.43",
    group: { fr: "Lecture", en: "Playback", es: "Reproducción", de: "Wiedergabe" },
    items: [
      {
        fr: "Quand une image abîmée dans un fichier interrompt la lecture, le film reprend juste après elle au lieu de sauter 12 secondes.",
        en: "When a damaged picture in a file interrupts playback, the film now resumes right after it instead of skipping 12 seconds.",
        es: "Cuando una imagen dañada en un archivo interrumpe la reproducción, la película se reanuda justo después en lugar de saltar 12 segundos.",
        de: "Wenn ein beschädigtes Bild in einer Datei die Wiedergabe unterbricht, läuft der Film direkt danach weiter, statt 12 Sekunden zu überspringen.",
      },
    ],
  },
  {
    version: "10.54.0",
    page: "10.43",
    group: { fr: "Lecture", en: "Playback", es: "Reproducción", de: "Wiedergabe" },
    items: [
      {
        fr: "Sur iPhone et iPad, le film repart plus vite après une courte pause : le son ne met plus un instant à revenir.",
        en: "On iPhone and iPad, the film resumes faster after a short pause: the sound no longer takes a moment to come back.",
        es: "En iPhone y iPad, la película se reanuda más rápido tras una pausa corta: el sonido ya no tarda un instante en volver.",
        de: "Auf iPhone und iPad läuft der Film nach einer kurzen Pause schneller weiter: Der Ton braucht keinen Moment mehr, um zurückzukommen.",
      },
    ],
  },
  {
    version: "10.56.0",
    page: "10.43",
    group: { fr: "Lecture", en: "Playback", es: "Reproducción", de: "Wiedergabe" },
    items: [
      {
        fr: "Les épisodes de « Des gens bien » jouent de nouveau dans Chrome au lieu de finir sur un écran d'erreur.",
        en: "The episodes of “Des gens bien” play in Chrome again instead of ending on an error screen.",
        es: "Los episodios de «Des gens bien» vuelven a reproducirse en Chrome en lugar de terminar en una pantalla de error.",
        de: "Die Folgen von „Des gens bien“ laufen in Chrome wieder, statt mit einer Fehlermeldung zu enden.",
      },
      {
        fr: "Fermer le lecteur juste après avoir appuyé sur Lire ne lance plus la lecture en arrière-plan.",
        en: "Closing the player right after pressing Play no longer starts playback in the background.",
        es: "Cerrar el reproductor justo después de pulsar Reproducir ya no inicia la reproducción en segundo plano.",
        de: "Wenn Sie den Player direkt nach „Abspielen“ schließen, startet die Wiedergabe nicht mehr im Hintergrund.",
      },
      {
        fr: "Sur iPhone et iPad, l'épisode suivant s'ouvre normalement après un changement de piste son.",
        en: "On iPhone and iPad, the next episode opens normally after an audio track change.",
        es: "En iPhone y iPad, el siguiente episodio se abre con normalidad tras un cambio de pista de audio.",
        de: "Auf iPhone und iPad öffnet sich die nächste Folge nach einem Wechsel der Tonspur wieder normal.",
      },
      {
        fr: "Quand l'image se bloque plusieurs fois au même endroit, le lecteur passe plus vite à la suite au lieu de réessayer sans fin.",
        en: "When the picture freezes several times at the same spot, the player now moves on faster instead of retrying endlessly.",
        es: "Cuando la imagen se congela varias veces en el mismo punto, el reproductor avanza antes en lugar de reintentar sin fin.",
        de: "Wenn das Bild mehrmals an derselben Stelle hängen bleibt, geht der Player schneller weiter, statt endlos neu zu versuchen.",
      },
      {
        fr: "Un film dont le son doit être converti s'ouvre de nouveau quand le premier essai de conversion échoue.",
        en: "A film whose sound has to be converted opens again when the first conversion attempt fails.",
        es: "Una película cuyo sonido debe convertirse vuelve a abrirse cuando falla el primer intento de conversión.",
        de: "Ein Film, dessen Ton umgewandelt werden muss, öffnet sich wieder, wenn der erste Umwandlungsversuch scheitert.",
      },
      {
        fr: "Un fichier remplacé dans la bibliothèque n'affiche plus « Connexion perdue » sur une connexion qui marche.",
        en: "A file replaced in the library no longer shows “Connection lost” on a working connection.",
        es: "Un archivo reemplazado en la biblioteca ya no muestra «Conexión perdida» con una conexión que funciona.",
        de: "Eine in der Mediathek ersetzte Datei zeigt bei funktionierender Verbindung nicht mehr „Verbindung verloren“.",
      },
      {
        fr: "Les sous-titres n'affichent plus « &amp; » à la place de « & ».",
        en: "Subtitles no longer show “&amp;” instead of “&”.",
        es: "Los subtítulos ya no muestran «&amp;» en lugar de «&».",
        de: "Untertitel zeigen nicht mehr „&amp;“ statt „&“.",
      },
      {
        fr: "Quand la lecture échoue pour de bon, le message dit la vraie raison au lieu de « prend trop de temps ».",
        en: "When playback fails for good, the message now gives the real reason instead of “taking too long”.",
        es: "Cuando la reproducción falla definitivamente, el mensaje da el motivo real en lugar de «tarda demasiado».",
        de: "Wenn die Wiedergabe endgültig scheitert, nennt die Meldung den wahren Grund statt „dauert zu lange“.",
      },
    ],
  },
  {
    version: "10.56.0",
    page: "10.43",
    group: { fr: "Accueil et fiches", en: "Home and title pages", es: "Inicio y fichas", de: "Startseite und Titelseiten" },
    items: [
      {
        fr: "La rangée d'une saga ne commence plus par un film annoncé sans date.",
        en: "A saga's row no longer starts with an announced film that has no date yet.",
        es: "La fila de una saga ya no empieza por una película anunciada sin fecha.",
        de: "Die Reihe einer Filmreihe beginnt nicht mehr mit einem angekündigten Film ohne Datum.",
      },
      {
        fr: "Sur ordinateur, la légende des flèches ne chevauche plus les onglets Films, Séries et Livres dans une fenêtre étroite.",
        en: "On a computer, the arrow-key hint no longer overlaps the Films, Series and Books tabs in a narrow window.",
        es: "En el ordenador, la leyenda de las flechas ya no se superpone a las pestañas Películas, Series y Libros en una ventana estrecha.",
        de: "Am Computer überlappt der Pfeiltasten-Hinweis in einem schmalen Fenster nicht mehr die Reiter Filme, Serien und Bücher.",
      },
      {
        fr: "Sur ordinateur, cliquer sur Recherche place le curseur dans le champ : on peut taper tout de suite.",
        en: "On a computer, clicking Search puts the cursor in the field: you can type right away.",
        es: "En el ordenador, al hacer clic en Buscar el cursor se coloca en el campo: se puede escribir enseguida.",
        de: "Am Computer setzt ein Klick auf „Suche“ den Cursor ins Feld: Sie können sofort tippen.",
      },
    ],
  },
  {
    version: "10.56.0",
    page: "10.43",
    group: { fr: "Téléphone et tablette", en: "Phone and tablet", es: "Móvil y tableta", de: "Handy und Tablet" },
    items: [
      {
        fr: "Sur iPhone et iPad, le champ de recherche n'a plus deux croix.",
        en: "On iPhone and iPad, the search field no longer has two clear buttons.",
        es: "En iPhone y iPad, el campo de búsqueda ya no tiene dos cruces.",
        de: "Auf iPhone und iPad hat das Suchfeld nicht mehr zwei Kreuze.",
      },
      {
        fr: "Sur iPhone, le menu de tri de Ma liste n'est plus coupé à mi-hauteur.",
        en: "On iPhone, the sort menu in My list is no longer cut off halfway.",
        es: "En iPhone, el menú de orden de Mi lista ya no aparece cortado por la mitad.",
        de: "Auf dem iPhone ist das Sortiermenü in „Meine Liste“ nicht mehr halb abgeschnitten.",
      },
    ],
  },
  {
    version: "10.56.0",
    page: "10.43",
    group: { fr: "Rapidité", en: "Speed", es: "Rapidez", de: "Geschwindigkeit" },
    items: [
      {
        fr: "Les fiches des séries s'ouvrent plus vite : elles ne téléchargent plus des informations qui ne s'affichent pas.",
        en: "Series pages open faster: they no longer download information that isn't shown.",
        es: "Las fichas de las series se abren más rápido: ya no descargan información que no se muestra.",
        de: "Serienseiten öffnen sich schneller: Sie laden keine Informationen mehr, die nicht angezeigt werden.",
      },
      {
        fr: "L'accueil n'attend plus TMDB quand une image ou une note doit être rafraîchie.",
        en: "The home screen no longer waits for TMDB when an image or a rating needs refreshing.",
        es: "El inicio ya no espera a TMDB cuando hay que actualizar una imagen o una nota.",
        de: "Die Startseite wartet nicht mehr auf TMDB, wenn ein Bild oder eine Bewertung aktualisiert werden muss.",
      },
    ],
  },
  {
    version: "10.57.0",
    page: "10.43",
    group: { fr: "Téléphone et tablette", en: "Phone and tablet", es: "Móvil y tableta", de: "Handy und Tablet" },
    items: [
      {
        fr: "Pendant la saisie, la barre du bas s'efface au lieu de rester au-dessus du clavier.",
        en: "While typing, the bottom bar steps aside instead of staying above the keyboard.",
        es: "Mientras escribe, la barra inferior se aparta en lugar de quedarse encima del teclado.",
        de: "Beim Tippen weicht die untere Leiste aus, statt über der Tastatur zu bleiben.",
      },
    ],
  },
  {
    version: "10.57.0",
    page: "10.43",
    group: { fr: "Accueil et fiches", en: "Home and title pages", es: "Inicio y fichas", de: "Startseite und Titelseiten" },
    items: [
      {
        fr: "Les rôles des acteurs (voix, non crédité, dans son propre rôle…) s'affichent dans votre langue.",
        en: "Actors' roles (voice, uncredited, as themselves…) are shown in your language.",
        es: "Los papeles de los actores (voz, sin acreditar, como sí mismo…) se muestran en su idioma.",
        de: "Die Rollen der Schauspieler (Stimme, ohne Nennung, als sie selbst …) werden in Ihrer Sprache angezeigt.",
      },
    ],
  },  {
    version: "10.65.3",
    page: "10.60",
    group: { fr: "Séries", en: "Series", es: "Series", de: "Serien" },
    items: [
      {
        fr: "Quand un fichier contient plusieurs épisodes, la liste affiche « 1–4 » et un titre par ligne, au lieu de « 1, 5, 9… » et des titres collés.",
        en: "When one file holds several episodes, the list shows “1–4” and one title per line, instead of “1, 5, 9…” and titles run together.",
        es: "Cuando un archivo contiene varios episodios, la lista muestra «1–4» y un título por línea, en lugar de «1, 5, 9…» y títulos pegados.",
        de: "Enthält eine Datei mehrere Folgen, zeigt die Liste „1–4“ und einen Titel pro Zeile statt „1, 5, 9 …“ und aneinanderklebender Titel.",
      },
    ],
  },  {
    version: "10.68.0",
    page: "10.60",
    group: { fr: "Lecture", en: "Playback", es: "Reproducción", de: "Wiedergabe" },
    items: [
      {
        fr: "Reprendre un film en cours démarre nettement plus vite, surtout sur les gros fichiers : l'image arrive souvent deux fois plus tôt.",
        en: "Resuming a film you started now begins much faster, especially with large files: the picture often arrives twice as soon.",
        es: "Retomar una película empezada arranca mucho más rápido, sobre todo con archivos grandes: la imagen suele llegar el doble de pronto.",
        de: "Das Fortsetzen eines begonnenen Films startet deutlich schneller, vor allem bei großen Dateien: Das Bild erscheint oft doppelt so früh.",
      },
    ],
  },
  {
    version: "10.68.1",
    page: "10.60",
    group: { fr: "Téléchargements", en: "Downloads", es: "Descargas", de: "Downloads" },
    items: [
      {
        fr: "Un téléchargement ouvert juste après en avoir fermé un autre ne s'arrête plus sur « Lecture impossible » : le lecteur réessaie de lui-même.",
        en: "A download opened right after closing another no longer stops on “Playback failed”: the player tries again on its own.",
        es: "Una descarga abierta justo después de cerrar otra ya no se queda en «Reproducción imposible»: el reproductor lo vuelve a intentar solo.",
        de: "Ein Download, der direkt nach dem Schließen eines anderen geöffnet wird, bleibt nicht mehr bei „Wiedergabe nicht möglich“ stehen: Der Player versucht es selbst erneut.",
      },
    ],
  },  {
    version: "10.68.2",
    page: "10.60",
    group: { fr: "Lecture", en: "Playback", es: "Reproducción", de: "Wiedergabe" },
    items: [
      {
        fr: "Chromecast : relancer la diffusion juste après l'avoir arrêtée ne bloque plus sur une erreur, et « Réessayer » rouvre la liste des téléviseurs au lieu d'échouer encore.",
        en: "Chromecast: casting again right after stopping no longer gets stuck on an error, and “Try again” reopens the list of TVs instead of failing again.",
        es: "Chromecast: volver a enviar justo después de detener la transmisión ya no se queda en un error, y «Reintentar» vuelve a abrir la lista de televisores en lugar de fallar otra vez.",
        de: "Chromecast: Erneutes Streamen direkt nach dem Beenden bleibt nicht mehr bei einem Fehler hängen, und „Erneut versuchen“ öffnet wieder die Liste der Fernseher, statt erneut zu scheitern.",
      },
      {
        fr: "Chromecast : un téléviseur qui a eu besoin d'un autre format de son le reçoit d'emblée la fois suivante, sans les 25 secondes d'écran noir au début de chaque épisode.",
        en: "Chromecast: a TV that needed a different audio format gets it straight away the next time, without 25 seconds of black screen at the start of every episode.",
        es: "Chromecast: un televisor que necesitó otro formato de sonido lo recibe directamente la vez siguiente, sin los 25 segundos de pantalla negra al principio de cada episodio.",
        de: "Chromecast: Ein Fernseher, der ein anderes Tonformat brauchte, erhält es beim nächsten Mal sofort, ohne 25 Sekunden schwarzen Bildschirm zu Beginn jeder Folge.",
      },
      {
        fr: "AirPlay et diffusion : relancer plusieurs fois un film 4K ne finit plus par tout bloquer — la préparation précédente est arrêtée avant la nouvelle.",
        en: "AirPlay and casting: restarting a 4K film several times no longer ends up blocking everything — the previous preparation is stopped before the new one.",
        es: "AirPlay y transmisión: relanzar varias veces una película 4K ya no acaba bloqueándolo todo: la preparación anterior se detiene antes de la nueva.",
        de: "AirPlay und Streaming: Einen 4K-Film mehrmals neu zu starten, blockiert nicht mehr alles – die vorherige Vorbereitung wird vor der neuen beendet.",
      },
    ],
  },
  {
    version: "10.68.3",
    page: "10.60",
    group: { fr: "Lecture", en: "Playback", es: "Reproducción", de: "Wiedergabe" },
    items: [
      {
        fr: "AirPlay et diffusion : après plusieurs relances rapprochées d'un même film, la lecture n'est plus refusée pendant quelques minutes.",
        en: "AirPlay and casting: after restarting the same film several times in a row, playback is no longer refused for a few minutes.",
        es: "AirPlay y transmisión: tras relanzar la misma película varias veces seguidas, la reproducción ya no se rechaza durante unos minutos.",
        de: "AirPlay und Streaming: Nach mehreren schnellen Neustarts desselben Films wird die Wiedergabe nicht mehr für einige Minuten verweigert.",
      },
    ],
  },
  {
    version: "10.68.4",
    page: "10.60",
    group: { fr: "Lecture", en: "Playback", es: "Reproducción", de: "Wiedergabe" },
    items: [
      {
        fr: "Un fichier vidéo abîmé ne peut plus faire télécharger d'un coup une quantité démesurée de données, au risque de fermer la page sur iPhone.",
        en: "A damaged video file can no longer make the app download an outsized amount of data at once, which could close the page on iPhone.",
        es: "Un archivo de vídeo dañado ya no puede hacer descargar de golpe una cantidad desmesurada de datos, lo que podía cerrar la página en iPhone.",
        de: "Eine beschädigte Videodatei kann nicht mehr auf einmal eine übermäßige Datenmenge herunterladen lassen, was auf dem iPhone die Seite schließen konnte.",
      },
    ],
  },
  {
    version: "10.69.1",
    page: "10.60",
    group: { fr: "Lecture", en: "Playback", es: "Reproducción", de: "Wiedergabe" },
    items: [
      {
        fr: "AirPlay sur iPhone et iPad : « Relancer la diffusion » après une interruption reprend vraiment, à l'endroit atteint, au lieu d'échouer aussitôt.",
        en: "AirPlay on iPhone and iPad: “Restart the cast” after an interruption really resumes, where you left off, instead of failing straight away.",
        es: "AirPlay en iPhone y iPad: «Reiniciar la emisión» tras una interrupción reanuda de verdad, donde se quedó, en lugar de fallar enseguida.",
        de: "AirPlay auf iPhone und iPad: „Übertragung neu starten“ nach einer Unterbrechung setzt jetzt wirklich an der erreichten Stelle fort, statt sofort zu scheitern.",
      },
    ],
  },
  {
    version: "10.69.4",
    page: "10.60",
    group: { fr: "Lecture", en: "Playback", es: "Reproducción", de: "Wiedergabe" },
    items: [
      {
        fr: "Dans un fichier vidéo à l'index abîmé, un saut ne met plus fin au film comme s'il était terminé.",
        en: "In a video file with a damaged index, a seek no longer ends the film as if it were over.",
        es: "En un archivo de vídeo con el índice dañado, un salto ya no termina la película como si hubiera acabado.",
        de: "In einer Videodatei mit beschädigtem Index beendet ein Sprung den Film nicht mehr, als wäre er zu Ende.",
      },
    ],
  },
  {
    version: "10.69.5",
    page: "10.60",
    group: { fr: "Sécurité", en: "Security", es: "Seguridad", de: "Sicherheit" },
    items: [
      {
        fr: "Un compte désactivé est déconnecté partout, même d'un onglet resté ouvert, et n'apparaît plus en lecture dans l'Activité.",
        en: "A disabled account is signed out everywhere, even from a tab left open, and no longer shows as playing in Activity.",
        es: "Una cuenta desactivada se cierra en todas partes, incluso en una pestaña que quedó abierta, y ya no aparece reproduciendo en Actividad.",
        de: "Ein deaktiviertes Konto wird überall abgemeldet, auch in einem offen gebliebenen Tab, und erscheint in der Aktivität nicht mehr als wiedergebend.",
      },
    ],
  },
  // 10.70.0 : la remédiation de l'audit de sécurité du 10/12/2026 (DECISIONS §203), dite en termes généraux.
  {
    version: "10.70.0",
    page: "10.60",
    group: { fr: "Sécurité", en: "Security", es: "Seguridad", de: "Sicherheit" },
    items: [
      {
        fr: "La sécurité de l'application a été renforcée en profondeur : comptes, connexions, liens de partage, téléchargements et lecture.",
        en: "The app's security has been strengthened throughout: accounts, sign-in, share links, downloads and playback.",
        es: "Se ha reforzado a fondo la seguridad de la aplicación: cuentas, inicio de sesión, enlaces compartidos, descargas y reproducción.",
        de: "Die Sicherheit der App wurde umfassend verstärkt: Konten, Anmeldung, Freigabelinks, Downloads und Wiedergabe.",
      },
      {
        fr: "Quand un service est momentanément indisponible, l'application affiche un message clair dans votre langue.",
        en: "When a service is briefly unavailable, the app shows a clear message in your language.",
        es: "Cuando un servicio no está disponible por un momento, la aplicación muestra un mensaje claro en su idioma.",
        de: "Wenn ein Dienst kurzzeitig nicht verfügbar ist, zeigt die App eine verständliche Meldung in Ihrer Sprache an.",
      },
    ],
  },
  {
    version: "10.70.0",
    page: "10.60",
    group: { fr: "Compte", en: "Account", es: "Cuenta", de: "Konto" },
    items: [
      {
        fr: "Après un changement de mot de passe, l'application indique combien d'autres appareils ont été déconnectés.",
        en: "After a password change, the app tells you how many other devices were signed out.",
        es: "Tras cambiar la contraseña, la aplicación indica cuántos otros dispositivos se han desconectado.",
        de: "Nach einer Passwortänderung zeigt die App an, wie viele andere Geräte abgemeldet wurden.",
      },
    ],
  },
  {
    version: "10.70.0",
    page: "10.60",
    group: { fr: "Téléchargements", en: "Downloads", es: "Descargas", de: "Downloads" },
    items: [
      {
        fr: "Quand un nouveau téléchargement ne peut pas démarrer parce que des téléchargements prêts attendent encore d'arriver sur l'appareil, le message le dit clairement.",
        en: "When a new download can't start because ready downloads are still waiting to reach the device, the message says so clearly.",
        es: "Cuando una nueva descarga no puede empezar porque hay descargas listas que aún esperan llegar al dispositivo, el mensaje lo dice con claridad.",
        de: "Wenn ein neuer Download nicht starten kann, weil fertige Downloads noch darauf warten, auf das Gerät zu gelangen, sagt die Meldung das jetzt deutlich.",
      },
    ],
  },
  {
    version: "10.70.0",
    page: "10.60",
    group: { fr: "Recherche", en: "Search", es: "Búsqueda", de: "Suche" },
    items: [
      {
        fr: "Après beaucoup de recherches de répliques d'affilée, un message demande de patienter un instant au lieu d'annoncer un échec.",
        en: "After many dialogue searches in a row, a message asks you to wait a moment instead of reporting a failure.",
        es: "Tras muchas búsquedas de diálogos seguidas, un mensaje pide esperar un momento en lugar de anunciar un error.",
        de: "Nach vielen Dialogsuchen in kurzer Zeit bittet eine Meldung, einen Moment zu warten, statt einen Fehler zu melden.",
      },
    ],
  },
  // 10.70.5 : l'en-tête retiré des trames par un vieux multiplexeur (`MatroskaTrack.strippedHeader`).
  {
    version: "10.70.5",
    page: "10.60",
    group: { fr: "Lecture", en: "Playback", es: "Reproducción", de: "Wiedergabe" },
    items: [
      {
        fr: "Certains fichiers anciens, lus sans aucun son ou avec une image abîmée, se lisent normalement.",
        en: "Some older files that played with no sound or a damaged picture now play normally.",
        es: "Algunos archivos antiguos que se reproducían sin sonido o con la imagen dañada se reproducen con normalidad.",
        de: "Einige ältere Dateien, die ohne Ton oder mit beschädigtem Bild liefen, werden jetzt normal wiedergegeben.",
      },
    ],
  },
  // 10.70.6 : l'audit de sécurité du 22/12/2026, dit en termes généraux.
  {
    version: "10.70.6",
    page: "10.60",
    group: { fr: "Sécurité", en: "Security", es: "Seguridad", de: "Sicherheit" },
    items: [
      {
        fr: "Le changement de mot de passe est mieux protégé contre les essais répétés.",
        en: "Changing your password is better protected against repeated attempts.",
        es: "El cambio de contraseña está mejor protegido contra los intentos repetidos.",
        de: "Die Passwortänderung ist besser gegen wiederholte Versuche geschützt.",
      },
    ],
  },
  // 10.71.0 : le défilement guidé coupé par défaut (DECISIONS.md §50).
  {
    version: "10.71.0",
    page: "10.60",
    group: { fr: "Accueil et fiches", en: "Home and title pages", es: "Inicio y fichas", de: "Startseite und Titelseiten" },
    items: [
      {
        fr: "Sur ordinateur, l'accueil et les fiches défilent librement. Le défilement guidé se réactive dans Compte → Interface.",
        en: "On a computer, the home screen and title pages scroll freely. Guided scrolling can be turned back on in Account → Interface.",
        es: "En el ordenador, el inicio y las fichas se desplazan libremente. El desplazamiento guiado se reactiva en Cuenta → Interfaz.",
        de: "Am Computer scrollen Startseite und Titelseiten frei. Das geführte Scrollen lässt sich unter Konto → Oberfläche wieder einschalten.",
      },
    ],
  },
  // 10.71.1 : finitions de l'accueil du bureau et de « Ma liste » (DECISIONS.md §50).
  {
    version: "10.71.1",
    page: "10.60",
    group: { fr: "Interface", en: "Interface", es: "Interfaz", de: "Oberfläche" },
    items: [
      {
        fr: "Sur ordinateur, les affiches s'estompent sous la bannière, les titres des rangées sont plus lisibles, et l'aide des touches ne s'affiche que lorsque vous utilisez le clavier.",
        en: "On a computer, posters fade out under the banner, row titles are easier to read, and the key hints only appear while you use the keyboard.",
        es: "En el ordenador, los pósteres se difuminan bajo el banner, los títulos de las filas se leen mejor y la ayuda de teclas solo aparece cuando usa el teclado.",
        de: "Am Computer blenden die Poster unter dem Banner sanft aus, die Reihentitel sind besser lesbar, und die Tastenhilfe erscheint nur, wenn Sie die Tastatur benutzen.",
      },
      {
        fr: "Sur téléphone, les onglets de « Ma liste » ne sont plus coupés au bord de l'écran.",
        en: "On a phone, the “My list” tabs are no longer cut off at the edge of the screen.",
        es: "En el móvil, las pestañas de «Mi lista» ya no se cortan en el borde de la pantalla.",
        de: "Auf dem Handy werden die Tabs von „Meine Liste“ nicht mehr am Bildschirmrand abgeschnitten.",
      },
    ],
  },
  // 10.71.2 : la page de connexion allégée, le code de passage retiré (DECISIONS.md §119).
  {
    version: "10.71.2",
    page: "10.60",
    group: { fr: "Interface", en: "Interface", es: "Interfaz", de: "Oberfläche" },
    items: [
      {
        fr: "La page de connexion est plus sobre : les liens secondaires n'ont plus de cadre.",
        en: "The sign-in page is simpler: the secondary links no longer have a frame.",
        es: "La página de inicio de sesión es más sobria: los enlaces secundarios ya no tienen marco.",
        de: "Die Anmeldeseite ist schlichter: Die Nebenlinks haben keinen Rahmen mehr.",
      },
    ],
  },
  // 10.71.3 : la connexion administrateur cachée tant que Jellyfin répond (DECISIONS.md §205).
  {
    version: "10.71.3",
    page: "10.60",
    group: { fr: "Interface", en: "Interface", es: "Interfaz", de: "Oberfläche" },
    items: [
      {
        fr: "La connexion administrateur n'apparaît plus sur la page de connexion, sauf si le serveur vidéo est en panne.",
        en: "Administrator sign-in no longer appears on the sign-in page, unless the media server is down.",
        es: "El acceso de administrador ya no aparece en la página de inicio de sesión, salvo si el servidor de vídeo falla.",
        de: "Die Administrator-Anmeldung erscheint nicht mehr auf der Anmeldeseite, außer wenn der Medienserver ausfällt.",
      },
    ],
  },
  // 10.72.0 : la chasse aux bugs du 24/12/2026, la part des livres — le reste est dans la page 10.72 (`page1072.ts`).
  {
    version: "10.72.0",
    page: "10.7",
    onlyOnPage: true,
    group: { fr: "Livres", en: "Books", es: "Libros", de: "Bücher" },
    items: [
      {
        fr: "En défilement continu, tirer au-delà du début ou de la fin d'un livre ne bloque plus la lecture.",
        en: "In continuous scrolling, pulling past the start or end of a book no longer freezes the reader.",
        es: "En desplazamiento continuo, tirar más allá del principio o del final de un libro ya no bloquea la lectura.",
        de: "Beim fortlaufenden Scrollen bleibt das Buch nicht mehr hängen, wenn Sie über den Anfang oder das Ende hinausziehen.",
      },
      {
        fr: "Un livre marqué comme non lu rouvre bien au début, sur tous vos appareils.",
        en: "A book marked as unread now reopens at the beginning on all your devices.",
        es: "Un libro marcado como no leído vuelve a abrirse por el principio en todos sus dispositivos.",
        de: "Ein als ungelesen markiertes Buch öffnet sich auf allen Ihren Geräten wieder am Anfang.",
      },
      {
        fr: "Un signet retiré ne revient plus, et un signet reposé n'est plus effacé après une coupure de réseau.",
        en: "A removed bookmark no longer comes back, and one you add again is no longer erased after a network drop.",
        es: "Un marcador eliminado ya no reaparece, y uno que vuelve a poner ya no se borra tras un corte de red.",
        de: "Ein entferntes Lesezeichen kehrt nicht mehr zurück, und ein neu gesetztes geht nach einer Netzunterbrechung nicht mehr verloren.",
      },
      {
        fr: "Vous pouvez ouvrir un livre pendant son téléchargement.",
        en: "You can open a book while it is still downloading.",
        es: "Puede abrir un libro mientras se está descargando.",
        de: "Sie können ein Buch öffnen, während es noch heruntergeladen wird.",
      },
      {
        fr: "Après un clic sur la barre de position, les touches du clavier tournent une seule page à la fois.",
        en: "After clicking the position bar, the keyboard turns one page at a time again.",
        es: "Tras hacer clic en la barra de posición, el teclado vuelve a pasar una sola página cada vez.",
        de: "Nach einem Klick auf die Positionsleiste blättert die Tastatur wieder nur eine Seite weiter.",
      },
      {
        fr: "Dans la catégorie Livres, les flèches du clavier n'agissent plus sur les couvertures cachées derrière la recherche ou une fiche.",
        en: "In the Books category, the arrow keys no longer act on covers hidden behind the search or a title page.",
        es: "En la categoría Libros, las flechas del teclado ya no actúan sobre las portadas ocultas tras la búsqueda o una ficha.",
        de: "In der Kategorie Bücher wirken die Pfeiltasten nicht mehr auf Cover, die hinter der Suche oder einer Detailseite verborgen sind.",
      },
      {
        fr: "Un livre est marqué comme terminé quand vous arrivez vraiment à la fin, y compris pour les albums en double page.",
        en: "A book is marked as finished when you actually reach the end, including double-page picture books.",
        es: "Un libro se marca como terminado cuando llega realmente al final, también en los álbumes a doble página.",
        de: "Ein Buch gilt erst als beendet, wenn Sie wirklich am Ende angekommen sind, auch bei doppelseitigen Bildbänden.",
      },
      {
        fr: "Chercher « coeur » dans un livre trouve aussi « cœur », et inversement.",
        en: "Searching a book for \"coeur\" also finds \"cœur\", and the other way round.",
        es: "Al buscar «coeur» en un libro también se encuentra «cœur», y viceversa.",
        de: "Die Suche nach „coeur“ in einem Buch findet auch „cœur“ und umgekehrt.",
      },
      {
        fr: "Sur un appareil partagé, chacun retrouve sa propre page et ses propres signets.",
        en: "On a shared device, each person gets their own page and bookmarks back.",
        es: "En un dispositivo compartido, cada persona recupera su propia página y sus marcadores.",
        de: "Auf einem gemeinsam genutzten Gerät findet jede Person ihre eigene Seite und ihre eigenen Lesezeichen wieder.",
      },
      {
        fr: "Les fiches des livres sont plus complètes : séries, auteurs et résumés s'affichent correctement, même pour les livres ajoutés récemment.",
        en: "Book pages are more complete: series, authors and summaries show correctly, even for recently added books.",
        es: "Las fichas de los libros son más completas: series, autores y resúmenes se muestran bien, incluso en los libros añadidos hace poco.",
        de: "Die Buchseiten sind vollständiger: Reihen, Autoren und Zusammenfassungen werden richtig angezeigt, auch bei kürzlich hinzugefügten Büchern.",
      },
    ],
  },
  // 10.72.1 : la source que WebKit reprend puis rouvre (DECISIONS.md §206).
  {
    version: "10.72.1",
    page: "10.72",
    group: { fr: "Lecture", en: "Playback", es: "Reproducción", de: "Wiedergabe" },
    items: [
      {
        fr: "Sur iPhone, iPad et Mac, quand Safari interrompt une vidéo de lui-même, le film reprend au bon endroit en gardant sa qualité, y compris après plusieurs sauts rapprochés.",
        en: "On iPhone, iPad and Mac, when Safari interrupts a video by itself, the film picks up at the right place and keeps its quality, even after several quick skips.",
        es: "En iPhone, iPad y Mac, cuando Safari interrumpe un vídeo por su cuenta, la película se reanuda en el punto correcto sin perder calidad, incluso tras varios saltos seguidos.",
        de: "Wenn Safari auf iPhone, iPad oder Mac ein Video von selbst unterbricht, läuft der Film an der richtigen Stelle und in gleicher Qualität weiter, auch nach mehreren schnellen Sprüngen.",
      },
    ],
  },
  {
    page: "10.73",
    version: "10.73.1",
    group: { fr: "Fiches", en: "Title pages", es: "Fichas", de: "Titelseiten" },
    items: [
      {
        fr: "La fenêtre « Détails » s'ouvre et se referme sans à-coup.",
        en: "The “Details” window opens and closes smoothly.",
        es: "La ventana «Detalles» se abre y se cierra sin tirones.",
        de: "Das Fenster „Details“ öffnet und schließt sich ohne Ruckeln.",
      },
    ],
  },
  {
    page: "10.73",
    version: "10.73.2",
    group: { fr: "Lecture", en: "Playback", es: "Reproducción", de: "Wiedergabe" },
    items: [
      {
        fr: "Le sous-titre choisi reste affiché quand la vidéo passe en version allégée ou part vers un téléviseur en AirPlay.",
        en: "The subtitles you chose stay on when the video switches to the lighter version or goes to a TV over AirPlay.",
        es: "Los subtítulos elegidos se mantienen cuando el vídeo pasa a la versión ligera o se envía a un televisor por AirPlay.",
        de: "Die gewählten Untertitel bleiben eingeblendet, wenn das Video zur leichteren Version wechselt oder per AirPlay an einen Fernseher geht.",
      },
    ],
  },
  {
    page: "10.73",
    version: "10.75.0",
    group: { fr: "Lecture", en: "Playback", es: "Reproducción", de: "Wiedergabe" },
    items: [
      {
        fr: "Sur iPhone, iPad et Safari, le passage en version allégée sur une connexion trop lente est plus rapide, et le film continue tant que cette version n'est pas prête.",
        en: "On iPhone, iPad and Safari, switching to the lighter version on a slow connection is faster, and the film keeps playing until that version is ready.",
        es: "En iPhone, iPad y Safari, el paso a la versión ligera con una conexión lenta es más rápido, y la película sigue hasta que esa versión está lista.",
        de: "Auf iPhone, iPad und in Safari geht der Wechsel zur leichteren Version bei langsamer Verbindung schneller, und der Film läuft weiter, bis diese Version bereit ist.",
      },
    ],
  },
  {
    page: "10.73",
    version: "10.75.1",
    group: { fr: "Lecture", en: "Playback", es: "Reproducción", de: "Wiedergabe" },
    items: [
      {
        fr: "Sur iPhone, iPad et Safari, une connexion très faible dès l'ouverture d'un film passe plus vite à la version allégée.",
        en: "On iPhone, iPad and Safari, a very weak connection at the start of a film switches to the lighter version sooner.",
        es: "En iPhone, iPad y Safari, una conexión muy débil al abrir una película pasa antes a la versión ligera.",
        de: "Auf iPhone, iPad und in Safari wechselt eine sehr schwache Verbindung beim Start eines Films schneller zur leichteren Version.",
      },
    ],
  },
  {
    page: "10.73",
    version: "10.76.0",
    group: { fr: "Lecture", en: "Playback", es: "Reproducción", de: "Wiedergabe" },
    items: [
      {
        fr: "Sur une connexion trop lente, la version allégée se prépare dès le premier arrêt de l'image et arrive plus tôt. Si le film reprend de l'avance, il reste en qualité d'origine.",
        en: "On a connection that is too slow, the lighter version is prepared from the first time the picture stops and arrives sooner. If the film catches up, it stays in original quality.",
        es: "Con una conexión demasiado lenta, la versión ligera se prepara desde la primera parada de la imagen y llega antes. Si la película recupera ventaja, sigue en calidad original.",
        de: "Bei zu langsamer Verbindung wird die leichtere Version schon beim ersten Stocken des Bildes vorbereitet und kommt früher. Holt der Film wieder auf, bleibt er in Originalqualität.",
      },
    ],
  },
  {
    page: "10.73",
    version: "10.77.0",
    group: { fr: "Lecture", en: "Playback", es: "Reproducción", de: "Wiedergabe" },
    items: [
      {
        fr: "Les sous-titres en images des Blu-ray et des DVD s'affichent dans le lecteur. Ils portent la mention « images » dans le menu.",
        en: "Image subtitles from Blu-rays and DVDs now show in the player. They are marked “images” in the menu.",
        es: "Los subtítulos en imágenes de los Blu-ray y DVD se muestran en el reproductor. Llevan la mención «imágenes» en el menú.",
        de: "Bild-Untertitel von Blu-rays und DVDs werden im Player angezeigt. Im Menü tragen sie den Hinweis „Bilder“.",
      },
    ],
  },
  {
    page: "10.73",
    version: "10.80.2",
    group: { fr: "Lecture", en: "Playback", es: "Reproducción", de: "Wiedergabe" },
    items: [
      {
        fr: "Un film au son DTS ou TrueHD ne refuse plus de s'ouvrir quand la connexion met du temps à livrer son début.",
        en: "A film with DTS or TrueHD sound no longer refuses to open when the connection is slow to deliver its beginning.",
        es: "Una película con sonido DTS o TrueHD ya no se niega a abrirse cuando la conexión tarda en entregar su comienzo.",
        de: "Ein Film mit DTS- oder TrueHD-Ton lässt sich auch dann öffnen, wenn die Verbindung den Anfang nur langsam liefert.",
      },
    ],
  },
  {
    page: "10.82",
    version: "10.82",
    group: { fr: "Lecture", en: "Playback", es: "Reproducción", de: "Wiedergabe" },
    items: [
      {
        fr: "Sur certains films, un sous-titre choisi pendant une version allégée ne s'affichait pas. Il apparaît maintenant, au bon moment.",
        en: "On some films, a subtitle chosen during a lighter version did not show. It now appears, at the right moment.",
        es: "En algunas películas, un subtítulo elegido durante una versión aligerada no se mostraba. Ahora aparece, en el momento justo.",
        de: "Bei manchen Filmen wurde ein Untertitel, der während einer leichteren Version gewählt wurde, nicht angezeigt. Er erscheint jetzt, im richtigen Moment.",
      },
    ],
  },
  {
    page: "10.82",
    version: "10.82.1",
    group: { fr: "Lecture", en: "Playback", es: "Reproducción", de: "Wiedergabe" },
    items: [
      {
        fr: "Quand le serveur convertit un film et que la connexion ne suit pas, la version allégée arrive aussi si le film converti pèse plus lourd que prévu. Il restait à saccader.",
        en: "When the server converts a film and the connection cannot keep up, the lighter version now also comes if the converted film is heavier than expected. It used to keep stuttering.",
        es: "Cuando el servidor convierte una película y la conexión no basta, la versión aligerada llega también si la película convertida pesa más de lo previsto. Antes seguía a tirones.",
        de: "Wenn der Server einen Film umwandelt und die Verbindung nicht ausreicht, kommt die leichtere Version jetzt auch, wenn der umgewandelte Film größer ist als erwartet. Bisher ruckelte er weiter.",
      },
    ],
  },
  {
    page: "10.83",
    version: "10.83.1",
    group: { fr: "Lecture", en: "Playback", es: "Reproducción", de: "Wiedergabe" },
    items: [
      {
        fr: "En AirPlay, quand un téléviseur refuse un film, « Relancer la diffusion » lui envoie une version plus simple, en Full HD, et garde le sous-titre choisi.",
        en: "With AirPlay, when a TV refuses a film, “Restart the cast” sends it a simpler Full HD version and keeps the chosen subtitle.",
        es: "Con AirPlay, cuando un televisor rechaza una película, «Reiniciar la emisión» le envía una versión más sencilla en Full HD y conserva el subtítulo elegido.",
        de: "Wenn ein Fernseher einen Film über AirPlay ablehnt, sendet „Übertragung neu starten“ ihm eine einfachere Full-HD-Version und behält den gewählten Untertitel bei.",
      },
    ],
  },
  {
    page: "10.83",
    version: "10.83.2",
    group: { fr: "Accueil et fiches", en: "Home and title pages", es: "Inicio y fichas", de: "Startseite und Titelseiten" },
    items: [
      {
        fr: "Sur l'écran « Erreur inattendue », « Réessayer » recharge vraiment la page.",
        en: "On the “Unexpected error” screen, “Try again” now actually reloads the page.",
        es: "En la pantalla de error inesperado, «Reintentar» ahora sí vuelve a cargar la página.",
        de: "Auf dem Bildschirm „Unerwarteter Fehler“ lädt „Erneut versuchen“ die Seite jetzt wirklich neu.",
      },
    ],
  },
  {
    page: "10.83",
    version: "10.83.4",
    group: { fr: "Lecture", en: "Playback", es: "Reproducción", de: "Wiedergabe" },
    items: [
      {
        fr: "Quand le navigateur n'arrive pas à garder l'image d'un film, une version convertie prend le relais en quelques secondes, au lieu d'un chargement sans fin. Vu surtout sur Firefox pour Mac.",
        en: "When the browser cannot hold on to a film's picture, a converted version takes over within seconds instead of loading forever. Mostly seen on Firefox for Mac.",
        es: "Cuando el navegador no consigue conservar la imagen de una película, una versión convertida toma el relevo en unos segundos, en lugar de cargar sin fin. Ocurría sobre todo en Firefox para Mac.",
        de: "Wenn der Browser das Bild eines Films nicht behalten kann, übernimmt innerhalb von Sekunden eine umgewandelte Version, statt endlos zu laden. Betraf vor allem Firefox für Mac.",
      },
    ],
  },
  {
    page: "10.84",
    version: "10.84",
    group: { fr: "Demandes", en: "Requests", es: "Peticiones", de: "Anfragen" },
    items: [
      {
        fr: "Annuler une demande de saisons arrête aussi leur recherche, sauf si quelqu'un d'autre les attend ou qu'un épisode est déjà arrivé.",
        en: "Cancelling a request for seasons also stops the search for them, unless someone else is waiting for them or an episode has already arrived.",
        es: "Cancelar una petición de temporadas también detiene su búsqueda, salvo que otra persona las espere o ya haya llegado un episodio.",
        de: "Wer eine Staffelanfrage zurückzieht, stoppt auch die Suche danach, außer jemand anderes wartet darauf oder eine Folge ist bereits da.",
      },
      {
        fr: "Une demande suit toujours les droits et le quota de votre compte, même après une longue période sans vous reconnecter.",
        en: "A request always follows your account's own rights and quota, even if you have not signed in again for a long time.",
        es: "Una petición respeta siempre los permisos y la cuota de su cuenta, aunque lleve mucho tiempo sin volver a iniciar sesión.",
        de: "Eine Anfrage richtet sich immer nach den Rechten und dem Kontingent Ihres Kontos, auch wenn Sie sich lange nicht neu angemeldet haben.",
      },
    ],
  },
  {
    page: "10.84",
    version: "10.85",
    group: { fr: "Recherche", en: "Search", es: "Búsqueda", de: "Suche" },
    items: [
      {
        fr: "La recherche par description retrouve mieux un titre dont vous ne vous souvenez qu'à peu près : un mot faux, oublié ou mal écrit n'empêche plus de tomber sur le bon film.",
        en: "Search by description is better at finding a title you only half remember: a wrong, missing or misspelled word no longer keeps you from the right film.",
        es: "La búsqueda por descripción encuentra mejor un título que recuerda solo a medias: una palabra equivocada, olvidada o mal escrita ya no impide dar con la película.",
        de: "Die Suche nach Beschreibung findet Titel besser, an die Sie sich nur ungefähr erinnern: Ein falsches, fehlendes oder falsch geschriebenes Wort steht dem richtigen Film nicht mehr im Weg.",
      },
    ],
  },
  {
    page: "10.84",
    version: "10.85",
    group: { fr: "Accueil et fiches", en: "Home and title pages", es: "Inicio y fichas", de: "Startseite und Titelseiten" },
    items: [
      {
        fr: "La première ouverture de Recherche, Ma liste ou Compte ne passe plus par un écran noir.",
        en: "Opening Search, My list or Account for the first time no longer goes through a black screen.",
        es: "Abrir por primera vez Buscar, Mi lista o Cuenta ya no pasa por una pantalla negra.",
        de: "Das erste Öffnen von Suche, Meine Liste oder Konto führt nicht mehr über einen schwarzen Bildschirm.",
      },
      {
        fr: "La fiche d'un titre absent de la bibliothèque montre sa note IMDb, et ses genres dans votre langue.",
        en: "The page of a title that is not in the library shows its IMDb rating, and its genres in your language.",
        es: "La ficha de un título que no está en la biblioteca muestra su nota de IMDb y sus géneros en su idioma.",
        de: "Die Seite eines Titels, der nicht in der Bibliothek ist, zeigt seine IMDb-Bewertung und die Genres in Ihrer Sprache.",
      },
    ],
  },
  {
    page: "10.84",
    version: "10.85",
    group: { fr: "Téléphone et tablette", en: "Phone and tablet", es: "Móvil y tableta", de: "Handy und Tablet" },
    items: [
      {
        fr: "La bannière d'accueil n'écrit plus deux fois le titre du film, et le bouton « Reprendre » n'est plus coupé.",
        en: "The home banner no longer shows the film's title twice, and the “Resume” button is no longer cut off.",
        es: "El banner de inicio ya no muestra dos veces el título de la película, y el botón «Reanudar» ya no aparece cortado.",
        de: "Das Startbanner zeigt den Filmtitel nicht mehr doppelt, und die Schaltfläche zum Fortsetzen ist nicht mehr abgeschnitten.",
      },
      {
        fr: "Dans la liste des épisodes, le bouton de lecture est au centre de l'image et le résumé prend toute la largeur ; les rangées des fiches vont jusqu'au bord de l'écran.",
        en: "In the episode list, the play button sits in the middle of the picture and the summary uses the full width; rows on title pages now run to the edge of the screen.",
        es: "En la lista de episodios, el botón de reproducción está en el centro de la imagen y el resumen ocupa todo el ancho; las filas de las fichas llegan hasta el borde de la pantalla.",
        de: "In der Folgenliste sitzt die Wiedergabetaste in der Bildmitte und die Zusammenfassung nutzt die volle Breite; die Reihen der Titelseiten reichen bis zum Bildschirmrand.",
      },
    ],
  },
  {
    page: "10.84",
    version: "10.85.1",
    group: { fr: "Lecture", en: "Playback", es: "Reproducción", de: "Wiedergabe" },
    items: [
      {
        fr: "Après un saut au milieu d'une phrase, ou en reprenant un film, le sous-titre en cours s'affiche tout de suite au lieu d'attendre la phrase suivante.",
        en: "After skipping into the middle of a sentence, or resuming a film, the current subtitle shows right away instead of waiting for the next one.",
        es: "Al saltar a mitad de una frase, o al reanudar una película, el subtítulo en curso aparece enseguida en lugar de esperar a la frase siguiente.",
        de: "Nach einem Sprung mitten in einen Satz oder beim Fortsetzen eines Films erscheint der laufende Untertitel sofort, statt erst beim nächsten Satz.",
      },
    ],
  },
  {
    page: "10.84",
    version: "10.85.2",
    group: { fr: "Téléchargements", en: "Downloads", es: "Descargas", de: "Downloads" },
    items: [
      {
        fr: "Administrateur : la page Tri peut supprimer un film ou une série même si qBittorrent n'est pas installé.",
        en: "Administrators: the cleanup page can remove a film or series even when qBittorrent isn't installed.",
        es: "Administradores: la página de limpieza puede eliminar una película o una serie aunque qBittorrent no esté instalado.",
        de: "Administratoren: Die Aufräumseite kann einen Film oder eine Serie auch ohne installiertes qBittorrent entfernen.",
      },
    ],
  },
  {
    page: "10.84",
    version: "10.86.0",
    group: { fr: "Téléchargements", en: "Downloads", es: "Descargas", de: "Downloads" },
    items: [
      {
        fr: "Administrateur : la page Tri peut supprimer seulement certaines saisons d'une série, avec leur taille et qui les a vues.",
        en: "Administrators: the cleanup page can remove only some seasons of a series, showing their size and who watched them.",
        es: "Administradores: la página de limpieza puede eliminar solo algunas temporadas de una serie, con su tamaño y quién las ha visto.",
        de: "Administratoren: Die Aufräumseite kann einzelne Staffeln einer Serie entfernen und zeigt ihre Größe und wer sie gesehen hat.",
      },
    ],
  },
  {
    page: "10.84",
    version: "10.87.0",
    group: { fr: "Accueil et fiches", en: "Home and title pages", es: "Inicio y fichas", de: "Startseite und Titelseiten" },
    items: [
      {
        fr: "Sur ordinateur, en revenant à l'accueil, la bannière reprend son défilement au lieu de rester sur la dernière affiche survolée.",
        en: "On a computer, coming back to the home page brings back the rotating banner instead of the last poster you hovered over.",
        es: "En el ordenador, al volver al inicio, el banner retoma su rotación en lugar de quedarse en el último póster por el que pasó el ratón.",
        de: "Am Computer läuft das Banner bei der Rückkehr zur Startseite weiter, statt beim zuletzt überfahrenen Poster stehen zu bleiben.",
      },
    ],
  },
  {
    page: "10.84",
    version: "10.87.0",
    group: { fr: "Réglages", en: "Settings", es: "Ajustes", de: "Einstellungen" },
    items: [
      {
        fr: "Administrateur : un réglage ouvre les bandes-annonces en version originale pour tous les comptes. Il est coupé par défaut.",
        en: "Administrators: a setting opens trailers in the original version for every account. It is off by default.",
        es: "Administradores: un ajuste abre los tráileres en versión original para todas las cuentas. Está desactivado por defecto.",
        de: "Administratoren: Eine Einstellung öffnet Trailer für alle Konten in der Originalfassung. Sie ist standardmäßig ausgeschaltet.",
      },
      {
        fr: "Administrateur : OpenRouter s'ajoute aux fournisseurs d'IA, et la liste des modèles et de leurs prix est à jour.",
        en: "Administrators: OpenRouter joins the AI providers, and the list of models and prices is up to date.",
        es: "Administradores: OpenRouter se suma a los proveedores de IA, y la lista de modelos y precios está al día.",
        de: "Administratoren: OpenRouter kommt als KI-Anbieter hinzu, und die Liste der Modelle und Preise ist aktuell.",
      },
    ],
  },
];

/** « 8.64.1 » > « 8.64 » : comparées nombre par nombre, une partie absente valant 0. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map((n) => Number(n) || 0);
  const pb = b.split(".").map((n) => Number(n) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/**
 * La page d'une entrée parmi les pages publiées : celle qu'elle nomme ; sinon la première dont la
 * version couvre la sienne ; sinon la dernière publiée. `null` sans aucune page — l'entrée attend.
 */
export function ledgerTarget<P extends { version: string; seq: number }>(entry: FixLedgerEntry, pages: readonly P[]): P | null {
  if (pages.length === 0) return null;
  const named = entry.page ? pages.find((p) => p.version === entry.page) : undefined;
  if (named) return named;
  if (entry.onlyOnPage) return null;
  const covering = pages.filter((p) => compareVersions(entry.version, p.version) <= 0).sort((a, b) => compareVersions(a.version, b.version))[0];
  return covering ?? [...pages].sort((a, b) => b.seq - a.seq)[0];
}

/** Une langue de la page, l'entrée ajoutée à son groupe (créé à la fin s'il manque) — sans doublon. */
function mergeInto(content: NewsContent, group: string, items: readonly string[]): NewsContent {
  const fixes = content.fixes.map((g) => ({ title: g.title, items: [...g.items] }));
  let target = fixes.find((g) => g.title === group);
  if (!target) {
    target = { title: group, items: [] };
    fixes.push(target);
  }
  for (const item of items) if (!target.items.includes(item)) target.items.push(item);
  return { ...content, fixes };
}

/** Le contenu d'une page, l'entrée ajoutée dans chaque langue qu'elle a ; une langue absente retombe sur le français. */
export function withLedgerEntry(content: NewsContentByLang, entry: FixLedgerEntry): NewsContentByLang {
  const next: NewsContentByLang = { ...content, fr: mergeInto(content.fr, entry.group.fr, entry.items.map((i) => i.fr)) };
  for (const lang of NEWS_LANGS) {
    if (lang === "fr") continue;
    const own = content[lang];
    if (own) next[lang] = mergeInto(own, entry.group[lang], entry.items.map((i) => i[lang]));
  }
  return next;
}

/**
 * Les lignes versées puis retirées : une correction annoncée qui ne corrigeait rien. Le registre
 * n'ajoute qu'une fois et ne réécrit jamais ; ces lignes-là sont ôtées une fois des pages publiées
 * (`retireLedgerItems`, db.ts), dans chaque langue, et leur groupe avec elles s'il reste vide.
 *
 * 10.13.10 : « l'app de l'écran d'accueil ne reste plus coupée aux deux tiers » — trois réparations
 * mesurées sans effet sur le défaut d'iOS 26, retirées en 10.13.14 (`viewportWatch.ts`).
 */
export const RETIRED_LEDGER_ITEMS: { marker: string; items: Record<NewsLang, string>[] }[] = [
  {
    marker: "news-fix-retired:10.13.10:ios-keyboard-height",
    items: [
      {
        fr: "Sur iPhone et iPad, l'app de l'écran d'accueil ne reste plus coupée aux deux tiers quand on y revient depuis une app où le clavier était ouvert.",
        en: "On iPhone and iPad, the Home Screen app no longer stays cut off two thirds of the way down when you come back to it from an app where the keyboard was open.",
        es: "En iPhone y iPad, la app de la pantalla de inicio ya no se queda cortada a dos tercios al volver a ella desde una app con el teclado abierto.",
        de: "Auf iPhone und iPad bleibt die App vom Home-Bildschirm nicht mehr bei zwei Dritteln abgeschnitten, wenn Sie aus einer App mit geöffneter Tastatur zurückkehren.",
      },
    ],
  },
];

/** Le contenu d'une page sans ces lignes, dans chaque langue ; un groupe vidé disparaît. */
export function withoutLedgerItems(content: NewsContentByLang, items: readonly Record<NewsLang, string>[]): NewsContentByLang {
  const next: NewsContentByLang = { ...content };
  for (const lang of NEWS_LANGS) {
    const own = content[lang];
    if (!own) continue;
    const gone = new Set(items.map((i) => i[lang]));
    const fixes = own.fixes.map((g) => ({ title: g.title, items: g.items.filter((t) => !gone.has(t)) })).filter((g) => g.items.length > 0);
    next[lang] = { ...own, fixes };
  }
  return next;
}

/** Le marqueur d'une entrée dans `migrations_done` : sa page, sa version, et ce qu'elle dit. */
export function ledgerMarker(entry: FixLedgerEntry, hash: (s: string) => string): string {
  return `news-fix:${entry.page ?? ""}:${entry.version}:${hash([entry.group.fr, ...entry.items.map((i) => i.fr)].join("\n"))}`;
}
