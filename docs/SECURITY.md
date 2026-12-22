# Security

How accounts, roles and sessions work, and what the server refuses. Installation:
[DEPLOYMENT.md](../DEPLOYMENT.md); every variable: [ENV.md](../ENV.md).

## Authentication and roles

Two household roles, `admin` and `user`, and a third for share links, `share`.

**Jellyfin accounts (the normal way).** Any existing Jellyfin user logs in with their Jellyfin
username and password. The session carries a Jellyfin identity, which is what per-user resume,
play history, watched state, playback preferences and recommendations are all built on. Jellyfin
administrators are administrators here; everyone else is a regular user.

**The local admin account** is created by the setup assistant (its password stored hashed) and is
independent from Jellyfin — for setup, and for the day Jellyfin is unreachable. It has no Jellyfin
identity, so nothing depending on one works under it, and it lands on `/gestion` rather than on
Cinema. The sign-in page hides it while Jellyfin answers: open `/login?admin` to use it — its link comes back by
itself when Jellyfin is down. A deployment managed as code can fix it in `.env` instead (`APP_ADMIN_USER` /
`APP_ADMIN_PASSWORD`, see [ENV.md](../ENV.md)), which replaces the assistant's.

**Share links** open one film or one series to someone without an account: a password and an end
date. Their session has the `share` role, and every request it makes goes through a closed list of
routes (`src/lib/share/gate.ts`), each checking its item against the shared title — anything not
listed answers as if it did not exist. A link that has ended or been removed ends its sessions; share
links never get any AI feature.

**A Stream Deck** reads with a token of its own, not a session: created per device in
*Management → Configuration → Administrator*, kept as a SHA-256 and revocable. It reaches only
`/api/streamdeck`, whose routes check the token first, and reads the plays in progress and the posters
of the titles playing, nothing else.

Permissions are never enforced by the interface. `src/proxy.ts` refuses every write a `user`
should not make, whatever the screen happens to show; hiding a button is presentation, not
security. A number of reads are refused too (`ADMIN_ONLY_READS`): the interactive release and
subtitle searches, which start work at the indexers and subtitle providers although they are
`GET`s, and every read only the management screens use — the Radarr/Sonarr library lists and
items, the calendar, queues, download client, indexers, statistics, service status and activity.
Cinema reads its own routes, which apply the account's restrictions.

**Jellyfin's parental control is honoured everywhere.** A tag blocked in an account's Jellyfin policy
(*Blocked tags*) hides the tagged titles in Laterna as it does in Jellyfin: from the catalogue, the
search, the discovery rows, filmographies, sagas and similar titles, and the title's own routes
answer as if it did not exist. The rest of the account's policy applies the same way: libraries it
cannot access, *Allowed tags* and the maximum parental rating. When Jellyfin cannot say what a
restricted account may see, that account gets its last known filtered view, never the whole library.
New Jellyfin accounts can receive a set of blocked tags
automatically: list them in *Management → Configuration → New accounts* (`NEW_ACCOUNT_BLOCKED_TAGS`). Within five
minutes, any account the server has not seen before gets them in its Jellyfin policy, once —
existing accounts are left untouched, administrators always, and removing the tag by hand later is
final.

---

## Keys, tokens and what never to commit

Never commit:

```text
.env
data/
*.db
*.db-wal
*.db-shm
```

All service API keys stay server-side and are never exposed to the browser, and the server's
configuration module is never bundled into client code (a constant a screen needs lives in a
module of its own, such as `src/lib/tmdbImageBase.ts`). Jellyfin writes its
access token into the playlists and subtitle URLs it generates (`ApiKey=`); the stream relay
authenticates every request with its own header and strips that parameter from every address and
playlist it forwards (`src/lib/stripAccessToken.ts`), so it never reaches a page, a history or a
reverse proxy's access log. Streams, segments and subtitles are served `Cache-Control: private`:
only the viewer's browser may keep them, never a shared cache.

### Sessions

A session is a signed token (HMAC-SHA256) in an `httpOnly` cookie, with a server-side row so it
can be revoked immediately rather than only on expiry. A few things are worth knowing:

- **The Jellyfin token and the Jellyseerr cookie travel inside it, encrypted** (AES-GCM, key
  derived from `SESSION_SECRET`). Signing is not hiding: without this, a stolen cookie handed over
  a working Jellyfin token rather than just a Laterna session.
- **Sessions slide.** The cookie is reissued past a day of age, keeping the same session id, so
  daily use never ends in a weekly sign-out.
- **Each sign-in is a Jellyfin device** (`Laterna`, id `cine-app-…`), revoked at sign-out. One a
  session never signed out of is removed by a daily task once it has been idle for 30 days —
  never another client's, never one still tied to a live session.
- **Writes from another page are refused.** The cookie is `SameSite=Lax`, which stops a
  third-party site but not a sibling subdomain of the same domain. Every write to `/api/` is
  checked in `src/proxy.ts`: `Sec-Fetch-Site` must say `same-origin` (or, from a browser that does
  not send it, `Origin` must match the host).
- **A casting pass dies with its session.** The pass a television uses to fetch one title's stream
  without a cookie (six hours, read-only, that title only) names the session that asked for it,
  and stops working once that session is signed out or closed.
- **Signing out turns this device's notifications off.** A push subscription belongs to the
  browser, not to the person; left in place, the next account on a shared tablet received the
  previous one's notifications. If they were on, the question is asked again at the next sign-in.
- **Abuse is bounded where one account could cost everyone.** Sign-in fields are typed and
  length-capped before any work; problem reports are capped per account (30 a day, 20 open
  drafts; the administrator is exempt), refused without a declared size, and their screenshots
  decoded under a pixel limit; push subscriptions are accepted only for known push services, ten
  per account; searches (120 a minute), ratings lookups (30 a minute, 50 new titles each) and
  player-log detail lines (400 an hour) are limited per account; the server's in-memory cache is
  bounded, so no stream of distinct queries can fill it. Every log line written on behalf of an
  account or an anonymous address is capped in bytes, per line and per author per day, so no
  account can push the others' history out of a log.
- **The stream relay serves only what Jellyfin itself writes**: the file, HLS playlists and segments,
  subtitles and trickplay images, each by its exact address shape; anything else is refused, and
  upstream content types are passed on only when they are media types. The Jellyfin policy of the
  account applies there too (no playback, no transcoding).
- **Requests are always someone's.** When Jellyseerr cannot tell which account is asking, a request
  is refused with a message rather than filed under the API key, which Jellyseerr would treat as
  its administrator (approved, outside quotas).
- **The image optimizer needs a session.** `/_next/image` downloads and keeps resized artwork for a
  year; open to anyone, walking TMDB addresses could fill the data volume. Only the server's own
  poster prewarm, on the loopback, passes without one.
- **Client addresses come from the connection.** Sign-in limits and logs are keyed by address. The
  server records the address of each connection itself and believes `X-Forwarded-For` only when the
  connection comes from a proxy listed in `TRUSTED_PROXIES` (a container name, an address or a
  network). Without it, any container on the same Docker network could claim a different address
  on every attempt. See [DEPLOYMENT.md](../DEPLOYMENT.md#3-put-it-behind-a-reverse-proxy).
- **A stranger cannot get a Jellyfin account disabled.** Every attempt Laterna forwards counts
  towards Jellyfin's own lockout (`LoginAttemptsBeforeLockout`), which disables the account for
  every client. From an address the account has never signed in from, Laterna reads Jellyfin's
  counter first and lets attempts — parallel ones included — raise it to half the threshold only,
  keeping the rest for the addresses the account already uses. Set that threshold to 10 or more in
  Jellyfin: at its default (3, or 5 for an administrator), once a stranger has used their share,
  the owner has a single attempt left before Jellyfin disables the account.
- **A stolen session cannot guess the password.** Changing it asks for the current one: five wrong answers per
  quarter of an hour and per account, and none at all once Jellyfin's own counter is halfway to disabling the
  account. Each refusal is written to `auth.log`.
- **Signing your other devices out affects Laterna only.** The Jellyfin sessions those logins
  opened are left alone — deliberately: nobody clicking that button expects to lose Jellyfin
  with it.

`SESSION_SECRET` is generated on first launch when `.env` leaves it empty, and kept in
`data/config/secrets.json`. A value set in `.env` wins; the server refuses to start rather than
logging a line nobody reads when that value is shorter than 16 characters or one of the published
example values (`openssl rand -hex 32` makes a good one). Likewise, `APP_ADMIN_PASSWORD` left at the old example
value `change-me` stops the startup (left empty, the account created by the setup assistant applies).
