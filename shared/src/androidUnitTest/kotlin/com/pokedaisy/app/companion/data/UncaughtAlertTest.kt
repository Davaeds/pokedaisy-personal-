package com.pokedaisy.app.companion.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** UNCAUGHT ALERT ([UncaughtAlert]): a wild foe missing from the caught flags, once a battle, never the last battle's left over. */
class UncaughtAlertTest {
    private val a = MonView(species = 25, name = "A", level = 5, hp = 10, maxHp = 10, status = "", types = emptyList(), iconAsset = null)
    private val b = a.copy(species = 16, name = "B", level = 3, maxHp = 14)
    private val same: (Int) -> Int = { it }

    private fun UncaughtAlert.wild(foes: List<MonView>, caught: Set<Int>?) = sample(true, true, foes, caught, same)
    private fun UncaughtAlert.field() = sample(false, false, emptyList(), emptySet(), same)

    @Test fun anUncaughtFoeOnceABattle() {
        val u = UncaughtAlert()
        assertNull(u.wild(emptyList(), emptySet()))
        assertEquals(a, u.wild(listOf(a), emptySet()))
        repeat(3) { assertNull(u.wild(listOf(a), emptySet())) }
    }

    @Test fun caughtFoesTrainersAndUnreadDexesSayNothing() {
        assertNull(UncaughtAlert().wild(listOf(a), setOf(25)))
        assertNull(UncaughtAlert().sample(true, false, listOf(a), emptySet(), same))
        assertNull(UncaughtAlert().wild(listOf(a), null))
        assertNull(UncaughtAlert().wild(listOf(a.copy(level = 0)), emptySet()))
    }

    @Test fun goesByTheNationalNumber() {
        // A game whose species ids part from the National Dex (Hoenn's in Gen 3): 25 is National 300 here.
        assertNull(UncaughtAlert().sample(true, true, listOf(a), setOf(300)) { if (it == 25) 300 else it })
        assertEquals(a, UncaughtAlert().sample(true, true, listOf(a), setOf(25)) { if (it == 25) 300 else it })
    }

    @Test fun theLastBattlesFoeLeftInMemoryIsSkipped() {
        val u = UncaughtAlert()
        assertEquals(a, u.wild(listOf(a), emptySet()))
        u.field()
        // The next battle's first samples still read the one that ran: nothing, then this battle's own foe.
        assertNull(u.wild(listOf(a), emptySet()))
        assertEquals(b, u.wild(listOf(b), emptySet()))
    }

    @Test fun inADoubleTheFirstUncaughtOne() {
        assertEquals(b, UncaughtAlert().wild(listOf(a, b), setOf(25)))
    }
}
