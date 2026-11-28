package com.pokedaisy.app.wii

/** Stand-in for the Wii game screen (behind FeatureFlags.wii, off in the preview): the library names it. */
class WiiGameActivity : androidx.activity.ComponentActivity() {
    companion object {
        const val EXTRA_DISC = "disc"
    }
}

/** Stand-in for the player's Wii keys (the app's wii/WiiKeys.kt): the preview has them, so a disc never asks. */
object WiiKeys {
    const val SIZE = 0x400
    enum class Problem { NOT_KEYS_BIN, NOT_RETAIL }
    fun present(context: android.content.Context): Boolean = true
    fun install(context: android.content.Context, bytes: ByteArray): Problem? = null
}
