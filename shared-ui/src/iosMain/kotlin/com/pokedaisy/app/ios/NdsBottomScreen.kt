package com.pokedaisy.app.ios

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.FilterQuality
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.toComposeImageBitmap
import androidx.compose.ui.input.pointer.PointerId
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import com.pokedaisy.app.core.PkApiCore
import com.pokedaisy.app.game.IosNdsBottomBuffer
import kotlinx.coroutines.flow.collectLatest
import org.jetbrains.skia.ColorAlphaType
import org.jetbrains.skia.ColorType
import org.jetbrains.skia.Image
import org.jetbrains.skia.ImageInfo
import kotlin.math.roundToInt

private val NDS_BOTTOM_IMAGE_INFO = ImageInfo(
    width = IosNdsBottomBuffer.WIDTH,
    height = IosNdsBottomBuffer.HEIGHT,
    colorType = ColorType.RGBA_8888,
    alphaType = ColorAlphaType.OPAQUE,
)

/**
 * Computes the destination rectangle for the 256x192 DS bottom screen inside a [viewW] x [viewH] px box.
 * Preserves 4:3 aspect ratio unless [stretch] is true; top-aligned by default (matching Android's NdsTouchScreenView)
 * or centered vertically when [centerVertically] is true.
 */
internal fun dsBottomRect(
    viewW: Float,
    viewH: Float,
    stretch: Boolean = false,
    centerVertically: Boolean = false,
): Rect {
    if (viewW <= 0f || viewH <= 0f) return Rect.Zero
    if (stretch) return Rect(0f, 0f, viewW, viewH)
    val scale = minOf(viewW / IosNdsBottomBuffer.WIDTH, viewH / IosNdsBottomBuffer.HEIGHT)
    val dw = IosNdsBottomBuffer.WIDTH * scale
    val dh = IosNdsBottomBuffer.HEIGHT * scale
    val left = (viewW - dw) / 2f
    val top = if (centerVertically) (viewH - dh) / 2f else 0f
    return Rect(left, top, left + dw, top + dh)
}

/**
 * Maps a touch offset ([x], [y]) in view pixels to Nintendo DS stylus coordinates `(0..255, 0..191)`,
 * or null if outside the rendered bottom screen picture.
 */
internal fun mapStylusToDs(
    x: Float,
    y: Float,
    viewW: Float,
    viewH: Float,
    stretch: Boolean = false,
    centerVertically: Boolean = false,
): Pair<Int, Int>? {
    val dst = dsBottomRect(viewW, viewH, stretch, centerVertically)
    if (dst.width <= 0f || dst.height <= 0f) return null
    if (x < dst.left || x >= dst.right || y < dst.top || y >= dst.bottom) return null
    val dx = (((x - dst.left) * IosNdsBottomBuffer.WIDTH) / dst.width).toInt().coerceIn(0, IosNdsBottomBuffer.WIDTH - 1)
    val dy = (((y - dst.top) * IosNdsBottomBuffer.HEIGHT) / dst.height).toInt().coerceIn(0, IosNdsBottomBuffer.HEIGHT - 1)
    return dx to dy
}

/**
 * Renders the Nintendo DS 256x192 bottom screen directly in Compose via Skia from [buffer] (double-buffered off the
 * emulator thread) and maps pointer down/drag/up/cancel into DS stylus coordinates via [onTouch].
 * Always lifts the stylus when [inputEnabled] becomes false, while [buffer.held] is true, or on detach.
 */
@Composable
internal fun NdsBottomScreen(
    buffer: IosNdsBottomBuffer,
    modifier: Modifier = Modifier,
    stretch: Boolean = false,
    centerVertically: Boolean = false,
    inputEnabled: Boolean = true,
    onTouch: (down: Boolean, x: Int, y: Int) -> Unit = PkApiCore::ndsTouch,
) {
    val scratch = remember(buffer) { ByteArray(IosNdsBottomBuffer.BYTE_COUNT) }
    var bitmap by remember(buffer) { mutableStateOf<ImageBitmap?>(null) }
    val currentEnabled by rememberUpdatedState(inputEnabled)
    val currentOnTouch by rememberUpdatedState(onTouch)

    LaunchedEffect(buffer) {
        buffer.frameSequence.collectLatest { seq ->
            if (seq > 0L) {
                withFrameNanos {
                    if (buffer.copyLatestInto(scratch)) {
                        bitmap = Image.makeRaster(
                            NDS_BOTTOM_IMAGE_INFO,
                            scratch,
                            IosNdsBottomBuffer.ROW_BYTES,
                        ).toComposeImageBitmap()
                    }
                }
            } else {
                bitmap = null
            }
        }
    }

    LaunchedEffect(inputEnabled) {
        if (!inputEnabled) currentOnTouch(false, 0, 0)
    }

    DisposableEffect(Unit) {
        onDispose { currentOnTouch(false, 0, 0) }
    }

    Canvas(
        modifier
            .background(Color.Black)
            .pointerInput(buffer, stretch, centerVertically) {
                awaitPointerEventScope {
                    var activePointer: PointerId? = null
                    while (true) {
                        val event = awaitPointerEvent()
                        if (!currentEnabled || buffer.held) {
                            if (activePointer != null) {
                                activePointer = null
                                currentOnTouch(false, 0, 0)
                            }
                            continue
                        }
                        val changes = event.changes
                        var tracked = activePointer?.let { id -> changes.firstOrNull { it.id == id } }
                        if (tracked == null) {
                            tracked = changes.firstOrNull { it.pressed && !it.isConsumed }
                            activePointer = tracked?.id
                        }
                        if (tracked == null) continue
                        if (tracked.pressed && !tracked.isConsumed) {
                            val pt = mapStylusToDs(
                                tracked.position.x,
                                tracked.position.y,
                                size.width.toFloat(),
                                size.height.toFloat(),
                                stretch = stretch,
                                centerVertically = centerVertically,
                            )
                            if (pt != null) {
                                currentOnTouch(true, pt.first, pt.second)
                                tracked.consume()
                            } else {
                                currentOnTouch(false, 0, 0)
                            }
                        } else {
                            activePointer = null
                            currentOnTouch(false, 0, 0)
                        }
                    }
                }
            },
    ) {
        val frame = bitmap ?: return@Canvas
        val dst = dsBottomRect(size.width, size.height, stretch, centerVertically)
        if (dst.width <= 0f || dst.height <= 0f) return@Canvas
        drawImage(
            image = frame,
            dstOffset = IntOffset(dst.left.roundToInt(), dst.top.roundToInt()),
            dstSize = IntSize(dst.width.roundToInt(), dst.height.roundToInt()),
            filterQuality = FilterQuality.None,
        )
    }
}
