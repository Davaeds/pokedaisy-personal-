# Achievements offline with RAOfflineProxy

> DRAFT, not published. This section is behind `FeatureFlags.raProxy` (off by default), so it waits here. When the flag
> goes: put the text below into `docs/manual/achievements.md` right after "When the site can't be reached", add
> `offline` and `proxy` to that page's `keywords`, and move the `RAOfflineProxy` line from `FLAGGED_SETTING_KEYWORDS` to
> `SETTING_KEYWORDS` (SettingRows.kt). It also needs RAOfflineProxy to start with PokeDaisy alone
> (docs/plans/raofflineproxy.md, phase 3); until then the steps say a supported emulator has to be installed too.
> Delete this note when it moves.

## Playing offline with RAOfflineProxy

[RAOfflineProxy](https://raofflineproxy.com) is a free app that lets you earn achievements without a connection. It
runs a small helper on your device that keeps a copy of each game's achievements, so the set still loads when you're
offline, and it holds on to what you unlock until you're back online, then sends it to RetroAchievements for you. It's
softcore only, like PokeDaisy.

1. Install RAOfflineProxy and start its proxy there.
2. Open PokeDaisy. The first time it sees the proxy running, it asks whether to use it. Tap `USE IT`.
3. Play a game once while you're online, so RAOfflineProxy keeps a copy of its achievements. After that, the game's
   achievements work offline too.

You can turn it on or off any time: on the top screen in Settings > `RetroAchievements`, under `OFFLINE`, or on the
companion in `SETTINGS` under `ACHIEVEMENTS`. The `RAOfflineProxy` row only shows while the app is installed. Its grey
line tells you what's going on: whether the proxy is running, whether you're offline, and how many unlocks are waiting
to be sent.

PokeDaisy checks whether RAOfflineProxy's proxy is running as it starts and every half minute or so after, and only
uses it while it is. If you stop the proxy in the middle of a game, PokeDaisy goes back to talking to RetroAchievements
itself, and picks the proxy up again once you start it.

Don't swipe RAOfflineProxy away in your recent apps: on many devices that stops its proxy until you open it again, and
then nothing is kept while you're offline. Press HOME to leave it instead. The choice is tied
to the RAOfflineProxy app you have installed: if it's ever replaced by one from someone else, PokeDaisy stops using it
and asks you again.

While you play offline, the site doesn't see your play time, and leaderboard entries and unlocks show up on your
profile only once they've been sent.
