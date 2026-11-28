# RAOfflineProxy: achievements without a connection

Status: phases 1 (the plumbing) and 2 (the rows and the ask) built 2026-11-25, behind `FeatureFlags.raProxy` (`-Ppokedaisy.raProxy=true`
or marker `ra-proxy`), off: players see nothing yet. Not tried on a device or with the proxy app. For 1.7.0 or later.

## What it is

[RAOfflineProxy](https://github.com/misantronic/RAOfflineProxy) (GPL-3.0, approved by RetroAchievements) is an Android app that runs a
small HTTP proxy on the device, at `127.0.0.1:8080` by default, between emulators and retroachievements.org. Online it passes every
request through and caches what can be cached (`login2`, `achievementsets`, `patch`, `gameid`, `unlocks`, the badges). Offline it
answers those from its cache and queues `awardachievement` / `submitlbentry`, signed in a hash chain, and sends them once the device is
back online. Softcore only, which is all PokeDaisy does anyway.

Other emulators get there by having their config files patched (RetroArch, PPSSPP) or, newer, by asking the proxy themselves. The
proxy's author built that second way for Dolphin (misantronic/RAOfflineProxy#288, dolphin-emu/dolphin#14671): at a game's start the
emulator calls the proxy app's automation API, `content://com.raofflineproxy.config`, method `status` (no permission needed), which
answers `{"running": true, "host": "127.0.0.1:8080", ...}`, and uses that host for the session. That's the way for PokeDaisy: we have
no config file to patch, and rcheevos already lets the host change.

## Phase 1: the plumbing (built)

- `RaProxy` (shared-ui, `companion/RaProxy.kt`: outside `achievements/` so ui-preview's data module, which compiles
  `CompanionSettings`, has it; `RaProxyTest`): the status read (`hostFromStatus`: running and a host, else null),
  `normalizeHost` (only `127.0.0.1` / `localhost`, with a port: a status naming another machine would get the player's token) and
  `route` (only `https://retroachievements.org/...` moves; box art, the Web API, media stay where they are).
- `RaSession.proxyHost`: while set, `serverCall` sends rcheevos' requests to the proxy. A request the proxy can't take (it stopped)
  clears it, so the retry goes to the server; the next game start asks again.
- `RaOfflineProxy` (app, `achievements/RaOfflineProxy.kt`): finds the provider's app, pins the player's choice to its package and
  signing certificate (`Prefs.raProxyPin`, Dolphin's form `package:sha256[+sha256]`; `raProxyDeclined`), `shouldAsk`, `choose`,
  `decline`, and `applyForSession`, called from `RetroAchievements.onCoreStarted` before the set loads (on the emu thread, at most
  1.5 s, only once the player chose it). The pin means an app that takes the provider's name later is never sent the login.
- Manifest: `<queries>` for the provider, the proxy's `com.raofflineproxy.PULLS_AUTOMATION_API` marker (it then never patches us),
  and `network_security_config.xml`: plain HTTP to `127.0.0.1` only (debug builds' config already had it, plus `localhost`).

## Phase 2: the player's side (built)

- One row, `RaProxy.LABEL` ("RAOfflineProxy", never translated) ON / OFF, NEW tag `RA_PROXY`, shown only while its app is installed:
  the top screen's Settings > RetroAchievements under OFFLINE (`RaAccountScreen(proxy, onProxy)`) and the companion's SETTINGS in the
  ACHIEVEMENTS group (`CompanionSettings.raProxy` / `setRaProxy`, in `SETTINGS_GROUPS`). Its grey line (`RaProxy.Choice.subtitle`):
  what it does while off; on, whether the proxy runs, the unlocks waiting (`status`' `pendingAwards.count`) or that it's offline.
- The row's state is Compose state (`RaOfflineProxy.choice`), worked out off the UI thread (`refresh`: at a game's start, when the
  RetroAchievements page opens, and on the provider's change notices, `watch` from `RetroAchievements.init`). Composition never
  makes the provider call.
- Asked once on the Library (`raProxyAsk`, after every other one-time window): when `shouldAsk` (flag on, its app installed, signed in
  to RetroAchievements, its proxy running, no choice yet or the chosen app replaced by another signer). USE IT / NO THANKS; BACK is a no.
- Search words in `FLAGGED_SETTING_KEYWORDS`; the manual's section is a draft, `docs/manual-drafts/raofflineproxy.md` (into
  `achievements.md` when the flag goes). ui-preview: `settings-retroachievements-proxy`, `library-ra-proxy-ask`, `$g-settings-ra-proxy`
  (its stand-in, `src/shims/RaOfflineProxy.kt`: on, offline, three waiting).
- Left for later: the ACHIEVEMENTS tab could say the proxy is in use, and the library's INFO lookups (`lookupGameId`, `progress`) stay
  on the server (asked once, cached by us).

## Phase 3: with the proxy's author

- RAOfflineProxy only starts with an emulator it knows installed (`EmulatorSupport.canStartProxy`: its list, or Argosy). PokeDaisy
  alone can't start it. It needs a PokeDaisy entry that patches nothing (the marker above is how Dolphin's is told apart), or a way to
  start without one. Ask its author (an issue / PR on misantronic/RAOfflineProxy) once phase 2 works on a device.
- Its game cache hashes ROMs in its watched folders with rcheevos' own methods, so a GBA / GB / DS game cached there is the one we ask
  for. A zipped ROM: we hash the ROM inside (`RomIdentity.raHash`), as RetroArch does; check the proxy does the same.

## To check on a device

- Online through the proxy: sign-in, a set loads, an unlock, a leaderboard, badges (they come back as `http://127.0.0.1:8080/Badge/...`).
- Offline (Wi-Fi off) after one online run: the set loads from the proxy, an unlock pops, the proxy lists it pending, and it reaches
  RetroAchievements after Wi-Fi is back.
- The proxy stopped mid-game: PokeDaisy goes back to the server (or shows its usual offline notice) without a hang.
- A cold start offline: the token login waits on the game start (`onCoreStarted` asks again), which now goes through the proxy.

## Other ports

RAOfflineProxy also runs on Linux handhelds (KNULLI, ROCKNIX, muOS...), where it patches RetroArch's config. `pokedaisy-linux` is our own
frontend and reads no RetroArch config, so it would need the same ask there (its proxy's own way of saying where it listens). Later, if
players ask.
