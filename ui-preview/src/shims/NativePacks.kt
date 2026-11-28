package com.pokedaisy.app

/** Stand-in for the app's downloaded native parts (NativePacks.kt): the preview has none to download, so nothing is
 * ever missing and the library never asks for one. */
object NativePacks {
    class Pack(val id: String, val fileName: String, val url: String, val sha256: String, val size: Long, val gzipSize: Long)
    const val N3DS = "n3ds"
    const val PC_CORE = "pc-core"
    class Failed(val reason: String) : Exception(reason)
    fun pack(context: android.content.Context, id: String): Pack? = null
    fun file(context: android.content.Context, pack: Pack) = java.io.File(pack.fileName)
    fun ready(context: android.content.Context, pack: Pack): Boolean = true
    fun download(context: android.content.Context, pack: Pack, onProgress: (Float) -> Unit): Unit = throw Failed("preview")
}
