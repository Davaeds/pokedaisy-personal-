package com.pokedaisy.app

import android.os.Bundle
import android.view.KeyEvent
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import com.pokedaisy.app.companion.ui.AppBackdrop
import com.pokedaisy.app.companion.ui.CompanionBack
import com.pokedaisy.app.companion.ui.CustomizeLayout
import com.pokedaisy.app.companion.ui.CustomizePreview
import com.pokedaisy.app.companion.ui.CustomizeScreen
import com.pokedaisy.app.companion.ui.CustomizeWizard
import com.pokedaisy.app.companion.ui.InventedCompanion
import com.pokedaisy.app.companion.ui.LocalCompanionBack
import com.pokedaisy.app.companion.ui.LocalOverlayStack
import com.pokedaisy.app.companion.ui.OptionColors
import com.pokedaisy.app.companion.ui.OverlayStack
import com.pokedaisy.app.companion.ui.SidePanelCompanion
import com.pokedaisy.app.companion.ui.theme.AppTheme

/**
 * CUSTOMIZE from the top-screen Settings (docs/plans/customize-wizard.md): the wizard on this screen and the preview companion,
 * over the invented save ([InventedCompanion]), on the second one ([LauncherSecondScreen]); on one screen the two side by side
 * (sideways) or one over the other (upright) - [CustomizeLayout]. Every pick is put on and saved at once, so finishing is
 * just closing. The game's buttons: the D-pad and A on the tiles, B back a step, L / R a step, Y SEE BEFORE, X FULL VIEW.
 */
class CustomizeActivity : ComponentActivity() {
    private lateinit var wizard: CustomizeWizard
    private val back = CompanionBack()
    private val overlays = OverlayStack()
    private val snapshot by lazy { InventedCompanion.snapshot() }
    private var twoScreens by mutableStateOf(false)

    /** The preview on the second screen: full size, no spotlight zoom (it has the whole screen). */
    private val second by lazy {
        LauncherSecondScreen(this) {
            AppBackdrop()
            CustomizePreview(wizard, snapshot, Modifier.fillMaxSize(), zoom = false, itemNames = InventedCompanion.itemNames)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        InventedCompanion.install()
        wizard = CustomizeWizard()
        setContent { AppTheme { Root() } }
    }

    override fun onResume() {
        super.onResume()
        OptionColors.inGame = false
        // The previews read the invented game's tables: put it back on (another screen may have run a game meanwhile).
        InventedCompanion.install()
        twoScreens = !Prefs(this).singleScreen && Screens.isOnMainDisplay(this) && second.show()
    }

    // Settings (or a game) resumes before this activity is destroyed: the invented game goes the moment it isn't in front.
    override fun onPause() {
        super.onPause()
        InventedCompanion.uninstall()
    }

    override fun onStop() {
        super.onStop()
        second.dismiss()
        twoScreens = false
    }

    override fun onDestroy() {
        super.onDestroy()
        InventedCompanion.uninstall()
    }

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        val wizardKey = when (event.keyCode) {
            KeyEvent.KEYCODE_BUTTON_L1, KeyEvent.KEYCODE_BUTTON_R1, KeyEvent.KEYCODE_BUTTON_X, KeyEvent.KEYCODE_BUTTON_Y -> true
            else -> false
        }
        // A pop-up (KEEP YOUR CHANGES?) has the buttons to itself.
        if (!wizardKey || overlays.isOpen) return super.dispatchKeyEvent(event)
        if (event.action == KeyEvent.ACTION_DOWN && event.repeatCount == 0) when (event.keyCode) {
            KeyEvent.KEYCODE_BUTTON_L1 -> if (wizard.first) back.back() else wizard.back()
            KeyEvent.KEYCODE_BUTTON_R1 -> wizard.next()
            KeyEvent.KEYCODE_BUTTON_Y -> wizard.toggleBefore()
            KeyEvent.KEYCODE_BUTTON_X -> if (!twoScreens) wizard.fullPreview = !wizard.fullPreview
        }
        return true
    }

    @Composable
    private fun Root() {
        BackHandler { if (!overlays.dismissTop() && !back.back()) finish() }
        CompositionLocalProvider(LocalCompanionBack provides back, LocalOverlayStack provides overlays) {
            BoxWithConstraints(Modifier.fillMaxSize()) {
                AppBackdrop()
                val layout = when {
                    twoScreens -> CustomizeLayout.WIZARD_ONLY
                    maxWidth >= maxHeight -> CustomizeLayout.SIDE
                    else -> CustomizeLayout.STACKED
                }
                CustomizeScreen(wizard, layout, preview = { mod, zoom ->
                    // The companion at the side panel's density: laid out as on a handheld's companion, sharp.
                    Box(mod) {
                        SidePanelCompanion {
                            CustomizePreview(wizard, snapshot, Modifier.fillMaxSize(), zoom = zoom, itemNames = InventedCompanion.itemNames)
                        }
                    }
                }, onClose = ::finish)
            }
        }
    }
}
