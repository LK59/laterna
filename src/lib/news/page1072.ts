import type { NewsContentByLang } from "./content";

/**
 * La page « 10.72 » — les corrections de la grande chasse aux bugs du 24/12/2026.
 *
 * **Discrète** (`seedQuietNewsPage`, §73), comme les 10.5 à 10.59 : publiée sur toute installation, consultable
 * dans Compte → Nouveautés, sans que la fenêtre s'ouvre pour personne. Que des corrections, sans rien de nouveau :
 * aucune section. Seulement ce qu'un spectateur peut remarquer, sans réglage ; les livres, une option, sont au
 * registre (`fixesLedger.ts`, page 10.7).
 */
export const NEWS_1072_VERSION = "10.72";
/** Le marqueur dans `migrations_done` : posé une fois, la page n'est plus jamais réécrite. */
export const NEWS_1072_SEED = "news-seed-10.72-discrete";

export const NEWS_1072_CONTENT: NewsContentByLang = {
  fr: {
    sections: [],
    fixesSummary: "Une grande chasse aux bugs : plus de 300 corrections dans toute l'application.",
    fixes: [
      {
        title: "Lecture",
        items: [
          "Après une coupure de réseau au lancement, le film reprend là où vous en étiez au lieu de repartir du début.",
          "Un film en pause reste en pause après plusieurs verrouillages du téléphone ou un retour depuis la télé.",
          "Le son ne continue plus derrière un message d'erreur.",
          "Quand le son d'un film s'arrête avant l'image, la lecture va maintenant jusqu'au bout au lieu de se figer.",
          "Un film ne s'ouvre plus sur la piste de commentaires ou l'audiodescription quand vous n'avez pas choisi de langue.",
          "« Réessayer » ou un changement de langue reprend au bon endroit, même juste après un saut ou un changement d'épisode.",
          "Si le réseau tombe au lancement d'un film, un message et un bouton « Réessayer » s'affichent au lieu d'un chargement sans fin.",
          "Le son de certains films reste net et bien calé sur l'image, même après une coupure dans la piste ou un saut.",
          "Certains films à cadence variable ne sautent plus d'images.",
          "Des films issus de DVD, qui pouvaient apparaître écrasés, s'affichent aux bonnes proportions.",
          "Changer souvent d'application pendant un film ne fige plus la lecture au retour.",
          "Un film avancé sur un autre appareil reprend au bon endroit, même si sa fiche était restée ouverte ici.",
          "La vitesse de lecture choisie est gardée quand vous changez de langue ou passez à l'épisode suivant.",
          "Le plein écran reste actif quand l'épisode suivant s'enchaîne.",
          "Sur une connexion lente, le passage en qualité allégée est plus juste et plus rapide.",
          "Après avoir baissé le volume à zéro, le bouton haut-parleur remet le son.",
          "Un clic droit sur la barre de lecture ne déplace plus le film, et un saut juste après plusieurs ±10 s arrive bien où vous l'avez demandé.",
          "À la fin d'un épisode, « Regarder le générique » et la croix de la carte « Épisode suivant » fonctionnent.",
        ],
      },
      {
        title: "Diffusion",
        items: [
          "Chromecast : l'épisode suivant commence bien au début, et n'est plus enregistré à la position de fin du précédent pendant son chargement.",
          "Chromecast : la minuterie de veille choisie avant la diffusion met bien le téléviseur en pause, et « Fin de l'épisode » empêche l'épisode suivant de partir.",
          "Chromecast : la barre de position suit votre doigt, et le téléviseur ne saute qu'une fois, quand vous la relâchez.",
          "Chromecast : le sous-titre choisi pendant le chargement s'affiche bien, et « Réessayer » le conserve.",
          "Vos sous-titres vous suivent quand vous envoyez un film vers un Chromecast.",
        ],
      },
      {
        title: "Sous-titres",
        items: [
          "Les sous-titres choisis restent affichés quand la lecture change de langue ou de qualité en cours de film.",
          "Sur les gros fichiers, un sous-titre choisi pour la première fois a maintenant le temps de se charger, à l'écran comme dans les téléchargements.",
          "Aucun sous-titre ne s'affiche plus dans l'image si vous n'en avez pas choisi.",
          "Les sous-titres de certains animés n'affichent plus de suites de chiffres à la place des répliques.",
          "Quand un sous-titre est remplacé par un meilleur, l'ancien ne reste plus affiché pendant une heure.",
          "Deux pistes semblables portent maintenant un numéro dans le menu.",
        ],
      },
      {
        title: "Hors ligne",
        items: [
          "Un film ou un épisode terminé sans réseau est bien marqué comme vu dès que la connexion revient.",
          "Reprendre un téléchargement en cours à un passage pas encore prêt affiche un message clair, sans perdre votre position.",
          "La lecture d'un téléchargement en cours repart d'elle-même après une coupure du réseau.",
          "Un épisode téléchargé ne s'efface plus pendant que vous le regardez encore.",
          "Quand l'appareil n'a plus de place, le téléchargement se met en pause et vous le dit, au lieu de consommer vos données pour rien.",
          "Une courte panne ne fait plus échouer les téléchargements en attente : ils reprennent d'eux-mêmes.",
          "« Réessayer » ne fait plus disparaître un téléchargement quand la demande n'aboutit pas : il reste dans la liste et la raison s'affiche.",
          "Un film téléchargé se termine normalement au lieu de rester en attente sur la dernière image.",
          "La minuterie de veille fonctionne aussi pour les films et épisodes téléchargés.",
          "Les téléchargements choisissent la bonne piste audio de votre langue, et plus une audiodescription ou un commentaire.",
        ],
      },
      {
        title: "Accueil et fiches",
        items: [
          "Un titre marqué « vu » le reste, même avec un très long historique.",
          "« Reprendre » montre bien vos films commencés, même quand beaucoup d'épisodes sont en cours.",
          "La fiche d'une série affiche ses épisodes plus vite quand un service répond mal, et ne prétend plus qu'il n'y en a aucun pendant une panne.",
          "Un remake tout juste ajouté n'est plus confondu avec l'ancien film du même nom.",
          "La fiche d'un réalisateur montre enfin les films qu'il a réalisés.",
          "La biographie d'une personne n'est plus celle d'un homonyme.",
          "Un titre retiré de la bibliothèque peut de nouveau être demandé depuis sa fiche.",
          "Au clavier ou à la télécommande, les flèches ne se bloquent plus dans une fiche, et le retour ramène sur l'affiche d'où vous veniez.",
          "Au téléphone, un second doigt posé par mégarde ne bloque plus la bannière et ne fait plus sauter une fiche.",
          "« Ma liste » dit toujours vrai : après un retrait en fin de film, hors connexion, ou pour remettre un titre que vous veniez d'enlever.",
        ],
      },
      {
        title: "Recherche",
        items: [
          "Taper un titre en entier le trouve toujours, même s'il contient « show », « famille », « guerre » ou un « œ ».",
          "Chercher « horreur », « thriller » ou « romance » n'affiche plus de séries sans rapport.",
          "Quand la recherche échoue, elle le dit au lieu d'annoncer « aucun résultat ».",
        ],
      },
      {
        title: "Notifications",
        items: [
          "« Disponible maintenant » n'est plus renvoyé chaque mois pour un titre resté dans « À voir ».",
          "Un film ou un épisode déjà présent n'est plus annoncé comme nouveau quand une meilleure version le remplace.",
          "Certains nouveaux épisodes de vos séries en cours, qui arrivaient sans notification, sont maintenant annoncés.",
        ],
      },
      {
        title: "Compte",
        items: [
          "Votre langue ne repasse plus en français au bout d'une semaine : titres, résumés et recherche restent dans la langue choisie.",
          "Changer de mot de passe exige désormais que les deux saisies soient identiques, et la liste de vos appareils connectés se met à jour aussitôt.",
          "« Se déconnecter » ne laisse plus la page figée quand le réseau ne répond pas.",
        ],
      },
    ],
  },
  en: {
    sections: [],
    fixesSummary: "A big bug hunt: more than 300 fixes across the whole app.",
    fixes: [
      {
        title: "Playback",
        items: [
          "After a network cut at launch, the film resumes where you left off instead of starting over.",
          "A paused film stays paused after locking your phone several times or coming back from the TV.",
          "Sound no longer keeps playing behind an error message.",
          "When a film's sound ends before its picture, playback now runs to the end instead of freezing.",
          "A film no longer opens on the commentary or audio description track when you have not chosen a language.",
          "Retrying or changing language resumes at the right place, even just after a jump or a change of episode.",
          "If the network drops while a film is starting, you now get a message and a Retry button instead of endless loading.",
          "The sound of some films stays clean and in sync with the picture, even after a gap in the track or a jump.",
          "Some films with a variable frame rate no longer skip frames.",
          "Films from DVDs that could look squashed are now shown in the right proportions.",
          "Switching apps often during a film no longer freezes playback when you come back.",
          "A film you continued on another device now resumes at the right place, even if its page was still open here.",
          "The playback speed you choose is kept when you change language or move on to the next episode.",
          "Full screen stays on when the next episode starts.",
          "On a slow connection, switching to a lighter quality is more accurate and faster.",
          "After dragging the volume down to zero, the speaker button brings the sound back.",
          "Right-clicking the progress bar no longer moves the film, and a jump right after several ±10 s skips now lands where you asked.",
          "At the end of an episode, “Watch credits” and the close button on the “Next episode” card now work.",
        ],
      },
      {
        title: "Casting",
        items: [
          "Chromecast: the next episode now starts from the beginning, and is no longer saved at the previous episode's end position while it loads.",
          "Chromecast: a sleep timer set before casting now pauses the TV, and “End of episode” stops the next episode from starting.",
          "Chromecast: the position bar follows your finger, and the TV jumps only once, when you let go.",
          "Chromecast: subtitles chosen while the video is loading now appear, and “Try again” keeps them.",
          "Your subtitles follow you when you send a film to a Chromecast.",
        ],
      },
      {
        title: "Subtitles",
        items: [
          "The subtitles you chose stay on when playback changes language or quality during a film.",
          "On large files, subtitles picked for the first time now get enough time to load, both on screen and in downloads.",
          "Subtitles no longer appear in the picture unless you have chosen them.",
          "Subtitles on some anime no longer show strings of numbers instead of the dialogue.",
          "When a subtitle is replaced with a better one, the old one no longer lingers for an hour.",
          "Two similar tracks are now numbered in the menu.",
        ],
      },
      {
        title: "Offline",
        items: [
          "A film or episode finished without a network is now marked as watched once you are back online.",
          "Resuming an unfinished download at a part that isn't ready yet shows a clear message and keeps your place.",
          "Playing an unfinished download now picks up by itself after a network drop.",
          "A downloaded episode is no longer deleted while you're still watching it.",
          "When your device runs out of space, the download pauses and tells you, instead of using up your data for nothing.",
          "A short outage no longer makes waiting downloads fail: they pick up again on their own.",
          "“Try again” no longer makes a download disappear when the request fails: it stays in the list and the reason is shown.",
          "A downloaded film now ends properly instead of waiting on its last frame.",
          "The sleep timer now works for downloaded films and episodes too.",
          "Downloads now pick the right audio track in your language, not an audio description or a commentary.",
        ],
      },
      {
        title: "Home and title pages",
        items: [
          "A title marked as watched stays that way, even with a very long history.",
          "“Continue watching” shows the films you started, even when many episodes are in progress.",
          "A series page shows its episodes sooner when a service is slow, and no longer claims there are none during an outage.",
          "A newly added remake is no longer mistaken for the older film of the same name.",
          "A director's page now shows the films they directed.",
          "A person's biography is no longer that of someone else with the same name.",
          "A title that was removed from the library can be requested again from its page.",
          "With a keyboard or remote, the arrows no longer get stuck on a title page, and going back returns you to the poster you came from.",
          "On a phone, accidentally touching with a second finger no longer freezes the banner or makes a title page jump.",
          "“My list” is now always accurate: after removing a title at the end of a film, when offline, or when adding back a title you just removed.",
        ],
      },
      {
        title: "Search",
        items: [
          "Typing a full title now always finds it, even when it contains words like “show”, “family” or “war”.",
          "Searching for “horror”, “thriller” or “romance” no longer brings up unrelated series.",
          "When a search fails, it now says so instead of claiming there are no results.",
        ],
      },
      {
        title: "Notifications",
        items: [
          "“Available now” is no longer sent again every month for a title still on your watchlist.",
          "A film or episode you already had is no longer announced as new when a better version replaces it.",
          "Some new episodes of the series you are watching used to arrive without a notification: they are now announced.",
        ],
      },
      {
        title: "Account",
        items: [
          "Your language no longer switches back to French after a week: titles, summaries and search stay in the language you chose.",
          "Changing your password now requires both entries to match, and your list of connected devices updates right away.",
          "Signing out no longer leaves the page frozen when the network isn't responding.",
        ],
      },
    ],
  },
  es: {
    sections: [],
    fixesSummary: "Una gran caza de errores: más de 300 correcciones en toda la aplicación.",
    fixes: [
      {
        title: "Reproducción",
        items: [
          "Tras un corte de red al iniciar, la película continúa donde la dejó en lugar de volver al principio.",
          "Una película en pausa sigue en pausa tras bloquear el teléfono varias veces o al volver desde el televisor.",
          "El sonido ya no sigue detrás de un mensaje de error.",
          "Cuando el sonido de una película termina antes que la imagen, la reproducción llega ahora hasta el final en vez de congelarse.",
          "Una película ya no se abre con la pista de comentarios o la audiodescripción cuando no ha elegido un idioma.",
          "Reintentar o cambiar de idioma reanuda en el punto correcto, incluso justo después de un salto o de un cambio de episodio.",
          "Si la red se corta al iniciar una película, aparecen un mensaje y un botón para reintentar en lugar de una carga sin fin.",
          "El sonido de algunas películas se mantiene limpio y sincronizado con la imagen, incluso tras un corte en la pista o un salto.",
          "Algunas películas con velocidad de imagen variable ya no se saltan imágenes.",
          "Las películas procedentes de DVD que podían verse aplastadas se muestran con las proporciones correctas.",
          "Cambiar a menudo de aplicación durante una película ya no congela la reproducción al volver.",
          "Una película que ha seguido viendo en otro dispositivo se reanuda en el punto correcto, aunque su ficha siguiera abierta aquí.",
          "La velocidad de reproducción elegida se conserva al cambiar de idioma o pasar al episodio siguiente.",
          "La pantalla completa se mantiene cuando empieza el siguiente episodio.",
          "Con una conexión lenta, el paso a una calidad más ligera es más acertado y más rápido.",
          "Tras bajar el volumen a cero, el botón del altavoz devuelve el sonido.",
          "Un clic derecho en la barra de reproducción ya no mueve la película, y un salto justo después de varios ±10 s llega adonde lo ha pedido.",
          "Al final de un episodio, «Ver los créditos» y la cruz de la tarjeta «Episodio siguiente» funcionan.",
        ],
      },
      {
        title: "Transmisión",
        items: [
          "Chromecast: el episodio siguiente empieza desde el principio y ya no se guarda con la posición final del anterior mientras se carga.",
          "Chromecast: el temporizador de apagado elegido antes de transmitir ahora pausa el televisor, y «Fin del episodio» impide que empiece el siguiente.",
          "Chromecast: la barra de posición sigue su dedo y el televisor salta una sola vez, al soltarla.",
          "Chromecast: los subtítulos elegidos durante la carga ahora se muestran, y «Reintentar» los conserva.",
          "Sus subtítulos le acompañan cuando envía una película a un Chromecast.",
        ],
      },
      {
        title: "Subtítulos",
        items: [
          "Los subtítulos elegidos se mantienen cuando la reproducción cambia de idioma o de calidad durante la película.",
          "En los archivos grandes, un subtítulo elegido por primera vez ahora tiene tiempo de cargarse, tanto en pantalla como en las descargas.",
          "Ya no aparecen subtítulos en la imagen si no los ha elegido.",
          "Los subtítulos de algunos animes ya no muestran series de números en lugar de los diálogos.",
          "Cuando un subtítulo se sustituye por otro mejor, el antiguo ya no sigue apareciendo durante una hora.",
          "Dos pistas parecidas ahora llevan un número en el menú.",
        ],
      },
      {
        title: "Sin conexión",
        items: [
          "Una película o un episodio terminado sin conexión se marca como visto en cuanto vuelve la red.",
          "Reanudar una descarga en curso en una parte que aún no está lista muestra un mensaje claro y conserva su posición.",
          "La reproducción de una descarga en curso se reanuda sola tras un corte de red.",
          "Un episodio descargado ya no se borra mientras todavía lo está viendo.",
          "Cuando el dispositivo se queda sin espacio, la descarga se pone en pausa y se lo indica, en lugar de gastar sus datos para nada.",
          "Una breve interrupción ya no hace fallar las descargas en espera: se reanudan solas.",
          "«Reintentar» ya no hace desaparecer una descarga cuando la solicitud falla: sigue en la lista y se muestra el motivo.",
          "Una película descargada termina con normalidad en lugar de quedarse esperando en la última imagen.",
          "El temporizador de apagado también funciona con las películas y los episodios descargados.",
          "Las descargas eligen la pista de audio correcta en su idioma, y ya no una audiodescripción o un comentario.",
        ],
      },
      {
        title: "Inicio y fichas",
        items: [
          "Un título marcado como visto sigue así, incluso con un historial muy largo.",
          "«Seguir viendo» muestra las películas empezadas, aunque haya muchos episodios a medias.",
          "La ficha de una serie muestra antes sus episodios cuando un servicio va lento, y ya no dice que no hay ninguno durante una avería.",
          "Un remake recién añadido ya no se confunde con la película antigua del mismo nombre.",
          "La ficha de un director muestra por fin las películas que ha dirigido.",
          "La biografía de una persona ya no es la de alguien con el mismo nombre.",
          "Un título retirado de la biblioteca se puede volver a pedir desde su ficha.",
          "Con el teclado o el mando, las flechas ya no se bloquean en una ficha, y al volver se encuentra en el cartel del que venía.",
          "En el teléfono, apoyar un segundo dedo sin querer ya no bloquea el banner ni hace saltar una ficha.",
          "«Mi lista» siempre está al día: tras quitar un título al final de una película, sin conexión, o al volver a añadir uno que acaba de quitar.",
        ],
      },
      {
        title: "Búsqueda",
        items: [
          "Escribir un título completo ahora siempre lo encuentra, aunque contenga palabras como «show», «familia» o «guerra».",
          "Buscar «terror», «thriller» o «romance» ya no muestra series que no tienen nada que ver.",
          "Cuando la búsqueda falla, ahora lo indica en lugar de decir que no hay resultados.",
        ],
      },
      {
        title: "Notificaciones",
        items: [
          "«Disponible ahora» ya no se vuelve a enviar cada mes por un título que sigue en tu lista.",
          "Una película o un episodio que ya estaba no se anuncia como nuevo cuando lo sustituye una versión mejor.",
          "Algunos episodios nuevos de tus series en curso llegaban sin notificación: ahora se anuncian.",
        ],
      },
      {
        title: "Cuenta",
        items: [
          "Su idioma ya no vuelve al francés al cabo de una semana: títulos, resúmenes y búsqueda se mantienen en el idioma elegido.",
          "Cambiar la contraseña exige ahora que ambas entradas coincidan, y la lista de sus dispositivos conectados se actualiza al instante.",
          "Cerrar sesión ya no deja la página bloqueada cuando la red no responde.",
        ],
      },
    ],
  },
  de: {
    sections: [],
    fixesSummary: "Eine große Fehlersuche: mehr als 300 Korrekturen in der gesamten App.",
    fixes: [
      {
        title: "Wiedergabe",
        items: [
          "Nach einer Netzunterbrechung beim Start läuft der Film dort weiter, wo Sie aufgehört haben, statt von vorn zu beginnen.",
          "Ein pausierter Film bleibt pausiert, auch wenn Sie das Telefon mehrmals sperren oder vom Fernseher zurückkehren.",
          "Der Ton läuft nicht mehr hinter einer Fehlermeldung weiter.",
          "Wenn der Ton eines Films vor dem Bild endet, läuft die Wiedergabe jetzt bis zum Schluss, statt einzufrieren.",
          "Ein Film startet nicht mehr mit der Kommentarspur oder der Audiodeskription, wenn Sie keine Sprache gewählt haben.",
          "Nach einem erneuten Versuch oder Sprachwechsel geht es an der richtigen Stelle weiter, auch direkt nach einem Sprung oder Episodenwechsel.",
          "Bricht das Netz beim Start eines Films ab, sehen Sie jetzt eine Meldung und eine Schaltfläche zum Wiederholen statt endlosem Laden.",
          "Der Ton einiger Filme bleibt sauber und synchron zum Bild, auch nach einer Lücke in der Tonspur oder einem Sprung.",
          "Einige Filme mit variabler Bildrate überspringen keine Bilder mehr.",
          "Filme von DVDs, die gestaucht erscheinen konnten, werden jetzt im richtigen Seitenverhältnis angezeigt.",
          "Wenn Sie während eines Films oft die App wechseln, bleibt die Wiedergabe bei der Rückkehr nicht mehr hängen.",
          "Ein Film, den Sie auf einem anderen Gerät weitergesehen haben, wird an der richtigen Stelle fortgesetzt, auch wenn seine Seite hier noch offen war.",
          "Die gewählte Wiedergabegeschwindigkeit bleibt erhalten, wenn Sie die Sprache wechseln oder zur nächsten Folge gehen.",
          "Der Vollbildmodus bleibt aktiv, wenn die nächste Episode startet.",
          "Bei langsamer Verbindung erfolgt der Wechsel auf eine leichtere Qualität treffsicherer und schneller.",
          "Wenn Sie die Lautstärke auf null gezogen haben, bringt die Lautsprechertaste den Ton zurück.",
          "Ein Rechtsklick auf die Zeitleiste verschiebt den Film nicht mehr, und ein Sprung direkt nach mehreren ±10-s-Schritten landet dort, wo Sie es wollten.",
          "Am Ende einer Folge funktionieren „Abspann ansehen“ und das Kreuz auf der Karte „Nächste Folge“.",
        ],
      },
      {
        title: "Übertragung",
        items: [
          "Chromecast: Die nächste Folge beginnt jetzt von vorn und wird beim Laden nicht mehr an der Endposition der vorherigen gespeichert.",
          "Chromecast: Ein Sleep-Timer, den Sie vor der Übertragung einstellen, hält den Fernseher jetzt an, und „Ende der Folge“ verhindert den Start der nächsten Folge.",
          "Chromecast: Der Positionsbalken folgt Ihrem Finger, und der Fernseher springt nur einmal, sobald Sie loslassen.",
          "Chromecast: Untertitel, die Sie während des Ladens wählen, werden jetzt angezeigt und bleiben bei „Erneut versuchen“ erhalten.",
          "Ihre Untertitel werden übernommen, wenn Sie einen Film an einen Chromecast senden.",
        ],
      },
      {
        title: "Untertitel",
        items: [
          "Ihre gewählten Untertitel bleiben eingeblendet, wenn die Wiedergabe während des Films Sprache oder Qualität wechselt.",
          "Bei großen Dateien haben Untertitel, die Sie zum ersten Mal auswählen, jetzt genug Zeit zum Laden, auf dem Bildschirm wie in Downloads.",
          "Es erscheinen keine Untertitel mehr im Bild, wenn Sie keine ausgewählt haben.",
          "Bei manchen Animes zeigen die Untertitel keine Zahlenfolgen mehr anstelle der Dialoge.",
          "Wird ein Untertitel durch einen besseren ersetzt, sehen Sie den alten nicht mehr noch eine Stunde lang.",
          "Zwei ähnliche Spuren sind im Menü jetzt nummeriert.",
        ],
      },
      {
        title: "Offline",
        items: [
          "Ein ohne Netz zu Ende gesehener Film oder eine Folge wird als gesehen markiert, sobald Sie wieder online sind.",
          "Wenn Sie einen laufenden Download an einer noch nicht bereiten Stelle fortsetzen, erscheint ein klarer Hinweis, und Ihre Position bleibt erhalten.",
          "Die Wiedergabe eines laufenden Downloads geht nach einer Netzunterbrechung von selbst weiter.",
          "Eine heruntergeladene Folge wird nicht mehr gelöscht, während Sie sie noch ansehen.",
          "Wenn auf Ihrem Gerät kein Platz mehr ist, pausiert der Download und sagt es Ihnen, statt unnötig Datenvolumen zu verbrauchen.",
          "Eine kurze Störung lässt wartende Downloads nicht mehr fehlschlagen: Sie laufen von selbst weiter.",
          "„Erneut versuchen“ lässt einen Download nicht mehr verschwinden, wenn die Anfrage scheitert: Er bleibt in der Liste, und Sie sehen den Grund.",
          "Ein heruntergeladener Film endet jetzt richtig, statt beim letzten Bild hängen zu bleiben.",
          "Der Einschlaftimer funktioniert jetzt auch bei heruntergeladenen Filmen und Folgen.",
          "Downloads wählen die richtige Tonspur in Ihrer Sprache und keine Audiodeskription oder Kommentarspur mehr.",
        ],
      },
      {
        title: "Startseite und Titelseiten",
        items: [
          "Ein als gesehen markierter Titel bleibt es auch, selbst wenn Ihr Verlauf sehr lang ist.",
          "„Weiterschauen“ zeigt Ihre angefangenen Filme auch dann, wenn viele Episoden noch laufen.",
          "Die Seite einer Serie zeigt ihre Episoden schneller, wenn ein Dienst langsam antwortet, und behauptet bei einer Störung nicht mehr, es gäbe keine.",
          "Ein gerade hinzugefügtes Remake wird nicht mehr mit dem älteren Film gleichen Namens verwechselt.",
          "Auf der Seite eines Regisseurs sehen Sie jetzt auch die Filme, bei denen er Regie geführt hat.",
          "Sie sehen bei einer Person nicht mehr die Biografie eines Namensvetters.",
          "Einen aus der Bibliothek entfernten Titel können Sie auf seiner Seite wieder anfragen.",
          "Mit Tastatur oder Fernbedienung bleiben die Pfeiltasten auf einer Titelseite nicht mehr hängen, und beim Zurückgehen landen Sie wieder auf dem Plakat, von dem Sie kamen.",
          "Am Telefon blockiert ein versehentlich aufgelegter zweiter Finger das Banner nicht mehr und lässt eine Titelseite nicht mehr springen.",
          "„Meine Liste“ stimmt jetzt immer: nach dem Entfernen am Filmende, ohne Verbindung oder wenn Sie einen gerade entfernten Titel wieder hinzufügen.",
        ],
      },
      {
        title: "Suche",
        items: [
          "Wenn Sie einen vollständigen Titel eingeben, wird er immer gefunden, auch wenn er Wörter wie „Show“, „Familie“ oder „Krieg“ enthält.",
          "Die Suche nach „Horror“, „Thriller“ oder „Romanze“ zeigt keine unpassenden Serien mehr.",
          "Wenn die Suche fehlschlägt, sehen Sie das jetzt, statt „keine Ergebnisse“ zu lesen.",
        ],
      },
      {
        title: "Benachrichtigungen",
        items: [
          "„Jetzt verfügbar“ wird für einen Titel, der noch auf Ihrer Merkliste steht, nicht mehr jeden Monat erneut gesendet.",
          "Ein bereits vorhandener Film oder eine vorhandene Folge wird nicht mehr als neu gemeldet, wenn eine bessere Version sie ersetzt.",
          "Manche neuen Folgen Ihrer laufenden Serien kamen ohne Benachrichtigung an: Sie werden jetzt gemeldet.",
        ],
      },
      {
        title: "Konto",
        items: [
          "Ihre Sprache wechselt nach einer Woche nicht mehr zu Französisch: Titel, Beschreibungen und Suche bleiben in der von Ihnen gewählten Sprache.",
          "Beim Ändern Ihres Passworts müssen jetzt beide Eingaben übereinstimmen, und die Liste Ihrer verbundenen Geräte wird sofort aktualisiert.",
          "Beim Abmelden bleibt die Seite nicht mehr hängen, wenn das Netzwerk nicht antwortet.",
        ],
      },
    ],
  },
};
