package com.pokedaisy.app.companion

import com.pokedaisy.app.companion.data.BATTLE_INPUT_ACTION_SELECT
import com.pokedaisy.app.companion.data.BATTLE_INPUT_BUSY
import com.pokedaisy.app.companion.data.BATTLE_INPUT_MOVE_SELECT
import com.pokedaisy.app.companion.data.BATTLE_INPUT_NONE
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

class BattleButtonsTest {
    private val buttons = BattleButtons()

    @Test fun aPressOnTheMenuTakesThemAndTheTurnGivesThemBack() {
        assertFalse(buttons.press(reachable = true), "no battle menu on the companion")
        buttons.menu = BATTLE_INPUT_ACTION_SELECT
        assertNull(buttons.sync(BATTLE_INPUT_ACTION_SELECT, true), "nothing by itself before the first press")
        assertFalse(buttons.press(reachable = false), "the touch screen is up")
        assertTrue(buttons.press(reachable = true))
        assertFalse(buttons.press(reachable = true), "they're down there already")
        assertNull(buttons.sync(BATTLE_INPUT_MOVE_SELECT, true))
        assertEquals(BattleButtons.Move.RELEASE, buttons.sync(BATTLE_INPUT_BUSY, true))
    }

    @Test fun onceUsedTheyGoDownWithTheNextMenu() {
        buttons.menu = BATTLE_INPUT_ACTION_SELECT
        buttons.press(true)
        buttons.released(byPlayer = false)   // a move picked
        buttons.menu = BATTLE_INPUT_NONE
        assertNull(buttons.sync(BATTLE_INPUT_ACTION_SELECT, true), "the companion's buttons aren't up yet")
        buttons.menu = BATTLE_INPUT_ACTION_SELECT
        assertEquals(BattleButtons.Move.TAKE, buttons.sync(BATTLE_INPUT_ACTION_SELECT, true))
        assertTrue(buttons.held)
    }

    @Test fun sentBackOrTouchedTheyWaitForAPress() {
        buttons.menu = BATTLE_INPUT_ACTION_SELECT
        buttons.press(true)
        buttons.released(byPlayer = true)
        assertNull(buttons.sync(BATTLE_INPUT_ACTION_SELECT, true))
        buttons.press(true)
        buttons.released(byPlayer = false)
        buttons.touched()
        assertNull(buttons.sync(BATTLE_INPUT_ACTION_SELECT, true))
    }
}
