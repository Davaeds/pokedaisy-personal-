package com.pokedaisy.app.companion.data

/**
 * UNCAUGHT ALERT (SETTINGS > GAMEPLAY > QUALITY OF LIFE): says so the moment a wild foe the Pokédex hasn't caught shows up,
 * as SHINY ALERT ([ShinyHunt]) does for a shiny one, but in a line alone: FF, turbo and the music go on. Fed one sample
 * at a time ([sample]); a battle alerts once, for its first foe whose National Dex number isn't in the caught flags. A trainer's battle never does (its Pokémon can't be caught), nor a
 * game without the Pokédex's flags read (caught null).
 *
 * As a battle opens, its first samples can still carry the battle before's foes until the game writes its own (ShinyHunt's
 * #1376): a foe read in the last battle is skipped until a foe of this one is read, so one that ran away isn't announced again.
 */
class UncaughtAlert {
    private var alerted = false
    private var stale: Set<Any> = emptySet()
    private val thisBattle = HashSet<Any>()

    /** [dexOf] turns a game's species id into the National Dex number [caught] goes by. Returns the foe to announce, or null. */
    fun sample(inBattle: Boolean, wild: Boolean, foes: List<MonView>, caught: Set<Int>?, dexOf: (Int) -> Int): MonView? {
        if (!inBattle) {
            if (thisBattle.isNotEmpty()) stale = thisBattle.toSet()
            thisBattle.clear()
            alerted = false
            return null
        }
        if (!wild || caught == null) return null
        // A foe the game's tables can't name, or at no real level, is a battle read wrong (NUZLOCKE's rule).
        val read = foes.filter { !it.isEgg && it.level in 1..100 && speciesKnown(it.species) }
        val fresh = read.filter { key(it) !in stale }
        if (fresh.isEmpty()) return null
        stale = emptySet()
        for (f in fresh) thisBattle += key(f)
        if (alerted) return null
        val found = fresh.firstOrNull { dexOf(it.species).let { d -> d > 0 && d !in caught } } ?: return null
        alerted = true
        return found
    }

    companion object {
        /** A battler as read: the same species at the same level with the same HP, stats and personality is the same one. */
        private fun key(m: MonView): Any = listOf(m.species, m.level, m.maxHp, m.personality, m.stats, m.battleStats)

        /** [snap]'s caught flags and its species-to-National-Dex lookup, as NUZLOCKE reads them. */
        fun caughtOf(snap: SnapshotView): Set<Int>? = snap.pokedex?.caught ?: snap.ownCaught
        fun dexOf(snap: SnapshotView): (Int) -> Int =
            snap.pokedex?.let { d -> { species: Int -> PokedexSource.nationalOf(d.tables, species) } } ?: { it }
    }
}
