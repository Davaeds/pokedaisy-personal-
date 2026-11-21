@file:OptIn(ExperimentalForeignApi::class)

package com.pokedaisy.app.game

import com.pokedaisy.app.WideCamera
import kotlinx.atomicfu.locks.SynchronizedObject
import kotlinx.atomicfu.locks.synchronized
import kotlinx.cinterop.COpaquePointer
import kotlinx.cinterop.ExperimentalForeignApi
import kotlinx.cinterop.addressOf
import kotlinx.cinterop.usePinned
import platform.Metal.MTLTextureProtocol
import platform.posix.memcpy

/**
 * Lock-minimized frame handoff from the dedicated emulator thread to the Metal presentation thread.
 *
 * CPU frames rotate across three slots (write / ready / present) so neither [memcpy] on the
 * emulator thread nor [MTLTextureProtocol.replaceRegion] on the main thread holds [lock].
 * External GPU textures (future ANGLE IOSurface 2x-8x DS frames) swap a texture handle under the
 * same short mutex with independent logical vs. texel dimensions and zero CPU copy.
 */
class IosFrameBuffer {
    private class Slot {
        var pixels = ByteArray(0)
        var logicalW = 0
        var logicalH = 0
        var texelW = 0
        var texelH = 0
        var window: WideCamera.Window? = null
        var externalTexture: MTLTextureProtocol? = null

        fun ensureCapacity(bytes: Int) {
            if (pixels.size < bytes) pixels = ByteArray(bytes)
        }

        fun resetMetadata() {
            logicalW = 0
            logicalH = 0
            texelW = 0
            texelH = 0
            window = null
            externalTexture = null
        }
    }

    private val lock = SynchronizedObject()
    private var writeSlot = Slot()
    private var readySlot = Slot()
    private var presentSlot = Slot()
    private var dirty = false
    private var generation = 0L

    /** Emu thread: copies [texelW] x [texelH] RGBA pixels into the private write slot, then swaps into ready. */
    fun publishCpuFrame(
        src: COpaquePointer,
        logicalW: Int,
        logicalH: Int,
        texelW: Int = logicalW,
        texelH: Int = logicalH,
        window: WideCamera.Window? = null,
    ): Boolean {
        if (logicalW <= 0 || logicalH <= 0 || texelW <= 0 || texelH <= 0) return false
        val byteCount = texelW.toLong() * texelH.toLong() * 4L
        if (byteCount <= 0L || byteCount > Int.MAX_VALUE) return false
        val bytes = byteCount.toInt()
        val dst = writeSlot
        dst.ensureCapacity(bytes)
        dst.pixels.usePinned { pinned ->
            memcpy(pinned.addressOf(0), src, bytes.toULong())
        }
        dst.logicalW = logicalW
        dst.logicalH = logicalH
        dst.texelW = texelW
        dst.texelH = texelH
        dst.window = window
        dst.externalTexture = null
        synchronized(lock) {
            val prev = readySlot
            readySlot = dst
            writeSlot = prev
            dirty = true
            generation++
        }
        return true
    }

    /** Emu thread: publishes a GPU-produced texture (e.g. future ANGLE IOSurface) with zero CPU copy. */
    fun publishExternalTexture(
        texture: MTLTextureProtocol,
        logicalW: Int,
        logicalH: Int,
        texelW: Int = texture.width.toInt(),
        texelH: Int = texture.height.toInt(),
        window: WideCamera.Window? = null,
    ): Boolean {
        if (logicalW <= 0 || logicalH <= 0 || texelW <= 0 || texelH <= 0) return false
        if (texelW > texture.width.toInt() || texelH > texture.height.toInt()) return false
        val dst = writeSlot
        dst.logicalW = logicalW
        dst.logicalH = logicalH
        dst.texelW = texelW
        dst.texelH = texelH
        dst.window = window
        dst.externalTexture = texture
        synchronized(lock) {
            val prev = readySlot
            readySlot = dst
            writeSlot = prev
            dirty = true
            generation++
        }
        return true
    }

    /**
     * Presentation thread: consumes the newest staged frame (if any) and uploads or binds it into [renderer]
     * without holding [lock]. Returns true when a new frame was applied.
     */
    fun presentInto(renderer: GameRenderer): Boolean = consume { slot ->
        val external = slot.externalTexture
        if (external != null) {
            renderer.setExternalTexture(
                external, slot.logicalW, slot.logicalH, slot.texelW, slot.texelH, slot.window,
            )
        } else {
            val bytes = slot.texelW * slot.texelH * 4
            if (bytes <= 0 || slot.pixels.size < bytes) false
            else slot.pixels.usePinned { pinned ->
                renderer.uploadFrame(
                    pinned.addressOf(0), slot.logicalW, slot.logicalH, slot.texelW, slot.texelH, slot.window,
                )
            }
        }
    }

    /** Internal presentation hook so tests can verify CPU staging & metadata handoff even without a Metal device. */
    internal fun consumeCpu(
        onFrame: (pixels: ByteArray, logicalW: Int, logicalH: Int, texelW: Int, texelH: Int, window: WideCamera.Window?) -> Boolean,
    ): Boolean = consume { slot ->
        if (slot.externalTexture != null) false
        else onFrame(slot.pixels, slot.logicalW, slot.logicalH, slot.texelW, slot.texelH, slot.window)
    }

    private inline fun consume(block: (Slot) -> Boolean): Boolean {
        val slot = synchronized(lock) {
            if (!dirty) return false
            val next = readySlot
            readySlot = presentSlot
            presentSlot = next
            dirty = false
            next
        }
        return block(slot)
    }

    /** Drops any unpresented frame (emu thread before teardown, or after the emu thread has joined). */
    fun clearReady() = synchronized(lock) {
        dirty = false
        readySlot.resetMetadata()
    }

    /** Releases the presentation slot's external texture reference (presentation thread on close). */
    fun clearPresented() {
        presentSlot.resetMetadata()
    }

    val publishedFrames: Long get() = synchronized(lock) { generation }
    val hasPendingFrame: Boolean get() = synchronized(lock) { dirty }
}
