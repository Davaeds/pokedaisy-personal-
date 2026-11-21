package com.pokedaisy.app.cloud

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

/** What a device remembers per account survives a restart: the cloud ROMs it already brought down (never fetched twice). */
class SyncStateTest {
    @get:Rule
    val tmp = TemporaryFolder()

    @Test
    fun fetchedRomsAreRememberedAcrossARestart() {
        val file = File(tmp.newFolder("s"), "state.json")
        val sha = "a".repeat(40)
        SyncState(file).apply {
            assertFalse(romFetched(sha))
            markRomFetched(sha)
            update("k".repeat(40)) { it.copy(syncedAt = 5) }
        }
        val again = SyncState(file)
        assertTrue(again.romFetched(sha))
        assertFalse(again.romFetched("b".repeat(40)))
    }
}
