package com.pokedaisy.app.ios

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import com.pokedaisy.app.SaveEditFiles
import com.pokedaisy.app.SaveTradeJournal
import com.pokedaisy.app.companion.data.save.BoxSlot
import com.pokedaisy.app.companion.i18n.tk
import com.pokedaisy.app.companion.i18n.tr
import com.pokedaisy.app.companion.ui.CompanionBackHandler
import com.pokedaisy.app.companion.ui.OptionConfirm
import com.pokedaisy.app.companion.ui.OptionSelector
import com.pokedaisy.app.companion.ui.PalParkScreen
import com.pokedaisy.app.companion.ui.PalParkState
import com.pokedaisy.app.companion.ui.PokeTransferScreen
import com.pokedaisy.app.companion.ui.PokeTransferState
import com.pokedaisy.app.companion.ui.SaveEditorText
import com.pokedaisy.app.companion.ui.rememberGbaTextMetrics
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

internal data class IosPalParkRequest(
    val gba: String? = null,
    val ds: String? = null,
    val pick: BoxSlot? = null,
)

internal data class IosPokeTransferRequest(
    val gen4: String? = null,
    val gen5: String? = null,
    val pick: BoxSlot? = null,
)

private class OpenPalPark(
    val gba: IosSaveFile.Ready.Gen3,
    val ds: IosSaveFile.Ready.Gen4,
    val state: PalParkState,
)

private class OpenPokeTransfer(
    val gen4: IosSaveFile.Ready.Gen4,
    val gen5: IosSaveFile.Ready.Gen5,
    val state: PokeTransferState,
)

@Composable
internal fun IosPalPark(
    paths: List<String>,
    request: IosPalParkRequest,
    title: (String) -> String,
    onClose: () -> Unit,
    onSaved: () -> Unit,
) = SaveEditorText {
    val m = rememberGbaTextMetrics()
    val scope = rememberCoroutineScope()
    var gbaGames by remember(paths) { mutableStateOf<List<String>?>(null) }
    var dsGames by remember(paths) { mutableStateOf<List<String>?>(null) }
    var from by remember(request) { mutableStateOf(request.gba) }
    var to by remember(request) { mutableStateOf(request.ds) }
    var open by remember(request) { mutableStateOf<OpenPalPark?>(null) }
    var saving by remember(request) { mutableStateOf(false) }
    var reload by remember(request) { mutableIntStateOf(0) }
    var notice by remember(request) { mutableStateOf<String?>(null) }

    LaunchedEffect(paths) {
        val (gba, ds) = withContext(Dispatchers.Default) {
            editableIosGames(paths, gen = IosSaveGen.GEN3) to editableIosGames(paths, gen = IosSaveGen.GEN4)
        }
        gbaGames = gba
        dsGames = ds
    }

    fun chooseAgain() {
        to = null
        open = null
    }

    val source = from
    val target = to
    LaunchedEffect(source, target, reload) {
        if (source == null || target == null) return@LaunchedEffect
        val gbaName = title(source)
        val dsName = title(target)
        val (a, b) = withContext(Dispatchers.Default) {
            readIosSave(source, gbaName) to readIosSave(target, dsName)
        }
        if (a is IosSaveFile.Ready.Gen3 && b is IosSaveFile.Ready.Gen4 && a.path != b.path) {
            val state = PalParkState(a.tradeSide(gbaName), b.tradeSide(dsName))
            if (reload == 0) {
                request.pick?.let { pick ->
                    state.boxGba = pick.box
                    state.toggle(pick)
                }
            }
            open = OpenPalPark(a, b, state)
        } else {
            notice = (a as? IosSaveFile.Failed)?.message ?: (b as? IosSaveFile.Failed)?.message
                ?: tr("PAL PARK needs a GBA game (FireRed, LeafGreen, Emerald, Ruby or Sapphire) and Diamond, Pearl, HeartGold, SoulSilver or Platinum, each with a save it can read, saved once in the game.")
            chooseAgain()
        }
    }

    val current = open
    if (current != null) {
        CompanionBackHandler {
            if (!saving) {
                val s = current.state
                when {
                    s.confirmSave -> s.confirmSave = false
                    s.confirmDiscard -> s.confirmDiscard = false
                    s.changed -> s.confirmDiscard = true
                    else -> onClose()
                }
            }
        }
        PalParkScreen(
            current.state, m, onBack = onClose, saving = saving,
            iconsGba = current.gba.icons, iconsDs = current.ds.icons,
            onSave = {
                if (!saving) {
                    val edits = runCatching {
                        fun side(save: IosSaveFile.Ready, updated: ByteArray) =
                            SaveTradeJournal.Side(SaveEditFiles.Edit(save.path, save.bytes, updated), save.stateKey)
                        side(current.gba, current.state.gba.editor.build()) to
                            side(current.ds, current.state.ds.editor.build())
                    }.getOrNull()
                    if (edits == null) {
                        notice = tr("Can't write the save")
                    } else {
                        saving = true
                        scope.launch {
                            val result = withContext(NonCancellable + Dispatchers.Default) {
                                runCatching { commitIosSaveTrade(edits.first, edits.second) }
                                    .getOrElse { SaveEditFiles.Result.Failed(tr("Can't write the save")) }
                            }
                            saving = false
                            when (result) {
                                is SaveEditFiles.Result.Written -> {
                                    notice = tr("Saved. The previous save is in {0}", result.backup.parent?.name ?: "pokedaisy-backups")
                                    open = null
                                    reload++
                                    onSaved()
                                }
                                is SaveEditFiles.Result.Failed -> notice = result.reason
                            }
                        }
                    }
                }
            },
        )
    } else {
        val gba = gbaGames
        val ds = dsGames
        val loading = gba == null || ds == null || target != null
        val missing = !loading && (gba.isNullOrEmpty() || ds.isNullOrEmpty())
        if (loading || missing) {
            val message = if (loading) tr("LOADING…")
                else tr("PAL PARK needs a GBA game (FireRed, LeafGreen, Emerald, Ruby or Sapphire) and Diamond, Pearl, HeartGold, SoulSilver or Platinum, each with a save it can read, saved once in the game.")
            val close: () -> Unit = if (target != null) ({ chooseAgain() }) else onClose
            OptionConfirm(tk("PAL PARK"), message, tr("CLOSE"), m,
                onConfirm = close, onDismiss = close, cancelLabel = null)
        } else if (source == null) {
            val list = gba!!
            OptionSelector(tk("BRING FROM"), list, list.first(), title, m,
                onPick = { from = it }, onDismiss = onClose)
        } else {
            val list = ds!!
            OptionSelector(tk("BRING TO"), list, list.first(), title, m,
                onPick = { to = it },
                onDismiss = { if (request.gba != null) onClose() else from = null })
        }
    }
    IosSaveWriteStatus(tk("PAL PARK"), saving, notice, clearNotice = { notice = null })
}

@Composable
internal fun IosPokeTransfer(
    paths: List<String>,
    request: IosPokeTransferRequest,
    title: (String) -> String,
    onClose: () -> Unit,
    onSaved: () -> Unit,
) = SaveEditorText {
    val m = rememberGbaTextMetrics()
    val scope = rememberCoroutineScope()
    var gen4Games by remember(paths) { mutableStateOf<List<String>?>(null) }
    var gen5Games by remember(paths) { mutableStateOf<List<String>?>(null) }
    var from by remember(request) { mutableStateOf(request.gen4) }
    var to by remember(request) { mutableStateOf(request.gen5) }
    var open by remember(request) { mutableStateOf<OpenPokeTransfer?>(null) }
    var saving by remember(request) { mutableStateOf(false) }
    var reload by remember(request) { mutableIntStateOf(0) }
    var notice by remember(request) { mutableStateOf<String?>(null) }

    LaunchedEffect(paths) {
        val (g4, g5) = withContext(Dispatchers.Default) {
            editableIosGames(paths, gen = IosSaveGen.GEN4) to editableIosGames(paths, gen = IosSaveGen.GEN5)
        }
        gen4Games = g4
        gen5Games = g5
    }

    fun chooseAgain() {
        to = null
        open = null
    }

    val source = from
    val target = to
    LaunchedEffect(source, target, reload) {
        if (source == null || target == null) return@LaunchedEffect
        val g4Name = title(source)
        val g5Name = title(target)
        val (a, b) = withContext(Dispatchers.Default) {
            readIosSave(source, g4Name) to readIosSave(target, g5Name)
        }
        if (a is IosSaveFile.Ready.Gen4 && b is IosSaveFile.Ready.Gen5 && a.path != b.path) {
            val state = PokeTransferState(g4Name, a.editor(), g5Name, b.editor())
            if (reload == 0) {
                request.pick?.let { pick ->
                    state.boxGen4 = pick.box
                    state.toggle(pick)
                }
            }
            open = OpenPokeTransfer(a, b, state)
        } else {
            notice = (a as? IosSaveFile.Failed)?.message ?: (b as? IosSaveFile.Failed)?.message
                ?: tr("POKé TRANSFER needs Diamond, Pearl, HeartGold, SoulSilver or Platinum and Black, White, Black 2 or White 2, each with a save it can read, saved once in the game.")
            chooseAgain()
        }
    }

    val current = open
    if (current != null) {
        CompanionBackHandler {
            if (!saving) {
                val s = current.state
                when {
                    s.confirmSave -> s.confirmSave = false
                    s.confirmDiscard -> s.confirmDiscard = false
                    s.changed -> s.confirmDiscard = true
                    else -> onClose()
                }
            }
        }
        PokeTransferScreen(
            current.state, m, onBack = onClose, saving = saving,
            iconsGen4 = current.gen4.icons, iconsGen5 = current.gen5.icons,
            onSave = {
                if (!saving) {
                    val edits = runCatching {
                        fun side(save: IosSaveFile.Ready, updated: ByteArray) =
                            SaveTradeJournal.Side(SaveEditFiles.Edit(save.path, save.bytes, updated), save.stateKey)
                        side(current.gen4, current.state.gen4.build()) to
                            side(current.gen5, current.state.gen5.build())
                    }.getOrNull()
                    if (edits == null) {
                        notice = tr("Can't write the save")
                    } else {
                        saving = true
                        scope.launch {
                            val result = withContext(NonCancellable + Dispatchers.Default) {
                                runCatching { commitIosSaveTrade(edits.first, edits.second) }
                                    .getOrElse { SaveEditFiles.Result.Failed(tr("Can't write the save")) }
                            }
                            saving = false
                            when (result) {
                                is SaveEditFiles.Result.Written -> {
                                    notice = tr("Saved. The previous save is in {0}", result.backup.parent?.name ?: "pokedaisy-backups")
                                    open = null
                                    reload++
                                    onSaved()
                                }
                                is SaveEditFiles.Result.Failed -> notice = result.reason
                            }
                        }
                    }
                }
            },
        )
    } else {
        val g4 = gen4Games
        val g5 = gen5Games
        val loading = g4 == null || g5 == null || target != null
        val missing = !loading && (g4.isNullOrEmpty() || g5.isNullOrEmpty())
        if (loading || missing) {
            val message = if (loading) tr("LOADING…")
                else tr("POKé TRANSFER needs Diamond, Pearl, HeartGold, SoulSilver or Platinum and Black, White, Black 2 or White 2, each with a save it can read, saved once in the game.")
            val close: () -> Unit = if (target != null) ({ chooseAgain() }) else onClose
            OptionConfirm(tk("POKé TRANSFER"), message, tr("CLOSE"), m,
                onConfirm = close, onDismiss = close, cancelLabel = null)
        } else if (source == null) {
            val list = g4!!
            OptionSelector(tk("SEND FROM"), list, list.first(), title, m,
                onPick = { from = it }, onDismiss = onClose)
        } else {
            val list = g5!!
            OptionSelector(tk("SEND TO"), list, list.first(), title, m,
                onPick = { to = it },
                onDismiss = { if (request.gen4 != null) onClose() else from = null })
        }
    }
    IosSaveWriteStatus(tk("POKé TRANSFER"), saving, notice, clearNotice = { notice = null })
}
