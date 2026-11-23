package com.pokedaisy.app.ios

import com.pokedaisy.app.companion.data.NdsArt
import com.pokedaisy.app.companion.data.RomIdentityReader
import com.pokedaisy.app.companion.data.StateFiles
import com.pokedaisy.app.companion.data.isFile
import com.pokedaisy.app.companion.data.length
import com.pokedaisy.app.companion.data.readBytes
import com.pokedaisy.app.companion.data.save.Gen3SaveEditor
import com.pokedaisy.app.companion.data.save.Gen3SaveFile
import com.pokedaisy.app.companion.data.save.Gen3SaveReader
import com.pokedaisy.app.companion.data.save.Gen4GameData
import com.pokedaisy.app.companion.data.save.Gen4SaveData
import com.pokedaisy.app.companion.data.save.Gen4SaveEditor
import com.pokedaisy.app.companion.data.save.Gen4SaveFile
import com.pokedaisy.app.companion.data.save.Gen5GameData
import com.pokedaisy.app.companion.data.save.Gen5SaveData
import com.pokedaisy.app.companion.data.save.Gen5SaveEditor
import com.pokedaisy.app.companion.data.save.Gen5SaveFile
import com.pokedaisy.app.companion.data.save.MonSaveEditor
import com.pokedaisy.app.companion.data.save.RomMonIcons
import com.pokedaisy.app.companion.data.save.SPECIES_EGG
import com.pokedaisy.app.companion.data.save.TradeSide
import com.pokedaisy.app.companion.i18n.tr
import com.pokedaisy.app.companion.ui.MonIconLoader
import com.pokedaisy.app.companion.ui.imageBitmap
import com.pokedaisy.app.game.RomPicker
import okio.Path
import okio.Path.Companion.toPath

internal enum class IosSaveGen { GEN3, GEN4, GEN5 }

internal sealed interface IosSaveFile {
    sealed class Ready(
        val path: Path,
        val stateKey: String,
        val gameCode: String,
        val bytes: ByteArray,
        val icons: MonIconLoader?,
    ) : IosSaveFile {
        abstract val gen: IosSaveGen
        abstract fun editor(): MonSaveEditor
        fun tradeSide(title: String) = TradeSide(title, editor(), gameCode)
        abstract fun reparse(editedBytes: ByteArray): MonSaveEditor?

        class Gen3(
            path: Path, stateKey: String, gameCode: String,
            val source: Gen3SaveReader.Result.Ready, icons: MonIconLoader?,
        ) : Ready(path, stateKey, gameCode, source.bytes, icons) {
            override val gen = IosSaveGen.GEN3
            override fun editor(): Gen3SaveEditor = Gen3SaveEditor(source.save)
            override fun reparse(editedBytes: ByteArray): MonSaveEditor? =
                (Gen3SaveFile.parse(editedBytes, source.save.format) as? Gen3SaveFile.Parsed.Ok)
                    ?.let { Gen3SaveEditor(it.save) }
        }

        class Gen4(
            path: Path, stateKey: String, gameCode: String, bytes: ByteArray,
            val file: Gen4SaveFile, val game: Gen4GameData, icons: MonIconLoader?,
        ) : Ready(path, stateKey, gameCode, bytes, icons) {
            override val gen = IosSaveGen.GEN4
            override fun editor(): Gen4SaveEditor = Gen4SaveEditor(file, game)
            override fun reparse(editedBytes: ByteArray): MonSaveEditor? =
                (Gen4SaveFile.parse(editedBytes) as? Gen4SaveFile.Parsed.Ok)
                    ?.takeIf { it.save.layout == game.layout }
                    ?.let { Gen4SaveEditor(it.save, game) }
        }

        class Gen5(
            path: Path, stateKey: String, gameCode: String, bytes: ByteArray,
            val file: Gen5SaveFile, val game: Gen5GameData, icons: MonIconLoader?,
        ) : Ready(path, stateKey, gameCode, bytes, icons) {
            override val gen = IosSaveGen.GEN5
            override fun editor(): Gen5SaveEditor = Gen5SaveEditor(file, game)
            override fun reparse(editedBytes: ByteArray): MonSaveEditor? =
                (Gen5SaveFile.parse(editedBytes) as? Gen5SaveFile.Parsed.Ok)
                    ?.takeIf { it.save.layout == game.layout }
                    ?.let { Gen5SaveEditor(it.save, game) }
        }
    }

    class Failed(val message: String) : IosSaveFile
}

/**
 * Matches Android SaveFileEdits.isDsEditable: HeartGold / SoulSilver in any language (IPK / IPG),
 * Platinum USA rev 1 (CPUE, including Renegade Platinum), and English Diamond / Pearl (ADAE / APAE).
 */
internal fun isIosGen4Editable(rom: Path, reader: RomIdentityReader = RomIdentityReader.forPath(rom)): Boolean {
    if (!reader.isNds()) return false
    val code = reader.ndsGameCode() ?: return false
    return code.take(3) in setOf("IPK", "IPG") ||
        (code == "CPUE" && reader.ndsRevision() == 1) ||
        code == "ADAE" || code == "APAE"
}

/** Matches Android SaveFileEdits.isGen5: Black / White and Black 2 / White 2 in any language. */
internal fun isIosGen5Editable(rom: Path, reader: RomIdentityReader = RomIdentityReader.forPath(rom)): Boolean {
    if (!reader.isNds()) return false
    val code = reader.ndsGameCode() ?: return false
    return code.take(3) in setOf("IRB", "IRA", "IRE", "IRD")
}

internal fun iosSaveGen(path: String): IosSaveGen? {
    val rom = path.toPath()
    val reader = RomIdentityReader.forPath(rom)
    return when {
        isIosGen4Editable(rom, reader) -> IosSaveGen.GEN4
        isIosGen5Editable(rom, reader) -> IosSaveGen.GEN5
        Gen3SaveReader.formatFor(reader) { rom.length } != null -> IosSaveGen.GEN3
        else -> null
    }
}

/** Whether a DS ROM in the library context menu should offer SAVE EDITOR (GBA games always do, matching Android). */
internal fun isIosDsSaveMenuEligible(path: String): Boolean {
    val rom = path.toPath()
    val reader = RomIdentityReader.forPath(rom)
    return isIosGen4Editable(rom, reader) || isIosGen5Editable(rom, reader)
}

internal fun editableIosGames(
    paths: List<String>,
    gen: IosSaveGen? = null,
    allowed: Set<IosSaveGen>? = null,
    savePathFor: (String) -> String = RomPicker::savePathFor,
): List<String> = paths.filter {
    val saveGen = iosSaveGen(it)
    saveGen != null &&
        (gen == null || saveGen == gen) &&
        (allowed == null || saveGen in allowed) &&
        savePathFor(it).toPath().isFile
}.distinctBy { savePathFor(it) }

/** Same-generation trade partners for [sourcePath] (excluding any game sharing its battery file). */
internal fun iosTradePartners(
    paths: List<String>,
    sourcePath: String,
    sourceGen: IosSaveGen,
    savePathFor: (String) -> String = RomPicker::savePathFor,
): List<String> {
    val sourceSave = savePathFor(sourcePath).toPath(normalize = true)
    return editableIosGames(paths, gen = sourceGen, savePathFor = savePathFor).filter {
        it != sourcePath && savePathFor(it).toPath(normalize = true) != sourceSave
    }
}

/**
 * Other saves that MissingDex can source Pokémon from for [sourceGen], matching Android:
 * Gen 3 -> Gen 3; Gen 4 -> Gen 3 (Pal Park) + Gen 4; Gen 5 -> Gen 4 (Poké Transfer) + Gen 5.
 */
internal fun iosMissingCandidates(
    paths: List<String>,
    sourcePath: String,
    sourceGen: IosSaveGen,
    savePathFor: (String) -> String = RomPicker::savePathFor,
): List<String> {
    val allowed = when (sourceGen) {
        IosSaveGen.GEN3 -> setOf(IosSaveGen.GEN3)
        IosSaveGen.GEN4 -> setOf(IosSaveGen.GEN3, IosSaveGen.GEN4)
        IosSaveGen.GEN5 -> setOf(IosSaveGen.GEN4, IosSaveGen.GEN5)
    }
    val sourceSave = savePathFor(sourcePath).toPath(normalize = true)
    return editableIosGames(paths, allowed = allowed, savePathFor = savePathFor).filter {
        it != sourcePath && savePathFor(it).toPath(normalize = true) != sourceSave
    }
}

internal fun loadIosDsMonIcons(rom: Path): MonIconLoader? {
    val source = runCatching { NdsArt.monIcons(rom) }.getOrNull() ?: return null
    return MonIconLoader { species, egg -> source.get(species, egg)?.imageBitmap() }
}

/** Unified Gen 3 / Gen 4 / Gen 5 save reader over the raw battery files iOS plays from. Blocking. */
internal fun readIosSave(
    path: String,
    title: String,
    savePathFor: (String) -> String = RomPicker::savePathFor,
    gen4Tables: (Path) -> Gen4GameData? = NdsArt::readSaveTables,
    gen5Tables: (Path) -> Gen5GameData? = NdsArt::readGen5SaveTables,
    recover: () -> Boolean = ::recoverIosSaveTrades,
): IosSaveFile {
    if (!recover()) return IosSaveFile.Failed(iosSaveTradeRecoveryError())
    return runCatching {
        val rom = path.toPath()
        val reader = RomIdentityReader.forPath(rom)
        val battery = savePathFor(path).toPath(normalize = true)
        when {
            isIosGen4Editable(rom, reader) -> readIosGen4Save(rom, reader, battery, title, gen4Tables)
            isIosGen5Editable(rom, reader) -> readIosGen5Save(rom, reader, battery, title, gen5Tables)
            else -> readIosGen3SaveInternal(rom, reader, battery)
        }
    }.getOrElse { IosSaveFile.Failed(tr("Can't read the save {0}", title)) }
}

private fun readIosGen3SaveInternal(rom: Path, reader: RomIdentityReader, battery: Path): IosSaveFile {
    val format = Gen3SaveReader.formatFor(reader) { rom.length }
        ?: return IosSaveFile.Failed(tr("The save editor reads FireRed, LeafGreen, Emerald, Ruby, Sapphire, Diamond, Pearl, HeartGold, SoulSilver and Platinum saves (and builds that keep their save layout). This game's isn't one yet."))
    return when (val result = Gen3SaveReader.open(battery, format)) {
        is Gen3SaveReader.Result.Failed -> IosSaveFile.Failed(result.message)
        is Gen3SaveReader.Result.Ready -> {
            val code = reader.gameCode().orEmpty()
            val icons = RomMonIcons.forRom(rom, reader.sha1(), code, reader.revision())?.let { source ->
                MonIconLoader { species, egg -> source.get(if (egg) SPECIES_EGG else species)?.imageBitmap() }
            }
            IosSaveFile.Ready.Gen3(battery, StateFiles.romKey(rom), code, result, icons)
        }
    }
}

private fun readIosGen4Save(
    rom: Path, reader: RomIdentityReader, battery: Path, title: String,
    gen4Tables: (Path) -> Gen4GameData?,
): IosSaveFile {
    if (!battery.isFile) return IosSaveFile.Failed(tr("No save yet - save once in the game first."))
    val bytes = runCatching { battery.readBytes() }.getOrNull()
        ?: return IosSaveFile.Failed(tr("Can't read the save {0}", title))
    val game = runCatching { gen4Tables(rom) }.getOrNull()
        ?: return IosSaveFile.Failed(tr("The save editor reads FireRed, LeafGreen, Emerald, Ruby, Sapphire, Diamond, Pearl, HeartGold, SoulSilver and Platinum saves (and builds that keep their save layout). This game's isn't one yet."))
    return when (val parsed = Gen4SaveFile.parse(bytes)) {
        is Gen4SaveFile.Parsed.Failed -> IosSaveFile.Failed(parsed.reason)
        is Gen4SaveFile.Parsed.Ok -> {
            val why = if (parsed.save.layout != game.layout) "it's a ${parsed.save.layout.label} save"
                else Gen4SaveData(game, parsed.save.general, parsed.save.pc, parsed.save.layout).mismatch()
            if (why != null) {
                IosSaveFile.Failed(tr("This save doesn't look like a {0} save ({1}), so it's left alone.", game.layout.label, why))
            } else {
                val code = reader.ndsGameCode().orEmpty()
                IosSaveFile.Ready.Gen4(battery, StateFiles.romKey(rom), code, bytes, parsed.save, game, loadIosDsMonIcons(rom))
            }
        }
    }
}

private fun readIosGen5Save(
    rom: Path, reader: RomIdentityReader, battery: Path, title: String,
    gen5Tables: (Path) -> Gen5GameData?,
): IosSaveFile {
    if (!battery.isFile) return IosSaveFile.Failed(tr("No save yet - save once in the game first."))
    val bytes = runCatching { battery.readBytes() }.getOrNull()
        ?: return IosSaveFile.Failed(tr("Can't read the save {0}", title))
    val game = runCatching { gen5Tables(rom) }.getOrNull()
        ?: return IosSaveFile.Failed(tr("POKé TRANSFER reads Black, White, Black 2 and White 2 saves. This game's isn't one."))
    return when (val parsed = Gen5SaveFile.parse(bytes)) {
        is Gen5SaveFile.Parsed.Failed -> IosSaveFile.Failed(parsed.reason)
        is Gen5SaveFile.Parsed.Ok -> {
            if (parsed.save.layout != game.layout) {
                return IosSaveFile.Failed(tr("This save doesn't look like a {0} save ({1}), so it's left alone.", game.layout.label, parsed.save.layout.label))
            }
            val why = Gen5SaveData(game, parsed.save.data).mismatch()
            if (why != null) {
                IosSaveFile.Failed(tr("This save doesn't look like a {0} save ({1}), so it's left alone.", game.layout.label, why))
            } else {
                val code = reader.ndsGameCode().orEmpty()
                IosSaveFile.Ready.Gen5(battery, StateFiles.romKey(rom), code, bytes, parsed.save, game, loadIosDsMonIcons(rom))
            }
        }
    }
}
