package com.pokedaisy.app.companion.data

import com.pokedaisy.app.GameTitleCatalog
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** What works where in the app ([Support] over SupportGen.kt; support.test.js checks the letters against the website's answers). */
class SupportTest {
    @Test fun everyGameHasAnAnswerForEveryFeature() {
        for (g in SUPPORT_GAMES) assertEquals(SUPPORT_FEATURES.size, g.has.length, g.name)
    }

    /** A title the table doesn't know leaves INFO without its section: a new game's name goes in support/games/, or in support.js' TITLE_OF. */
    @Test fun everyKnownRomIsAGameOfTheTable() {
        val ports = NDS_PORTS.map { it.sha1 }.toSet()   // an official cart's title is in its own language: by its code
        val missing = GameTitleCatalog.BY_SHA1.filter { (sha1, title) ->
            BlockedGames.forSha1(sha1) == null && !GameTitleCatalog.isRetail(sha1) && sha1 !in ports && Support.game(title) == null
        }.values.toSet()
        assertEquals(emptySet(), missing)
    }

    @Test fun blockedGamesHaveNoAnswers() {
        for ((sha1, title) in GameTitleCatalog.BY_SHA1) if (BlockedGames.forSha1(sha1) != null) assertNull(Support.game(title), title)
    }

    @Test fun featuresStandWhereTheyDo() {
        val android = assertNotNull(Support.whatWorks("Pokémon FireRed", null, SupportDevice.ANDROID))
        assertTrue("PARTY" in android.works)
        assertTrue("MISSIONS" in android.notInGame)
        assertTrue(android.notHere.isEmpty(), "${android.notHere}")
        val ios = assertNotNull(Support.whatWorks("Pokémon FireRed", null, SupportDevice.IOS))
        assertTrue("TWO SCREENS" in ios.notHere)
        assertEquals(android.total, ios.total)
        // A German cart by its code, since its title is its own.
        assertNotNull(Support.whatWorks("Pokémon Feuerrote Edition", "BPRD", SupportDevice.ANDROID))
        assertNotNull(Support.whatWorks("Pokémon Mystery Dungeon: Explorers of Darkness", null, SupportDevice.ANDROID))
        assertNull(Support.whatWorks("Pokémon Nobody Made", null, SupportDevice.ANDROID))
    }

    @Test fun whyNot() {
        fun why(label: String, kind: GameKind, title: String?, device: SupportDevice = SupportDevice.ANDROID) = Support.whyNot(label, kind, title, device)
        assertEquals("Nothing for it to do in this game", why("SHINY ODDS", GameKind.RED, "Pokémon Red"))
        assertEquals("Not in this game yet", why("WILD PIN", GameKind.UNBOUND, "Pokémon Unbound"))
        assertEquals("Not in 3DS games", why("INSTANT TEXT", GameKind.POKEMON_X, "Pokémon X"))
        assertEquals("Not on this device yet", why("QUICK HATCH", GameKind.PLATINUM, "Pokémon Platinum", SupportDevice.IOS))
        assertNull(why("NO SUCH ROW", GameKind.RED, null))
    }
}
