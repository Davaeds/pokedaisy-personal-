package com.pokedaisy.app.companion.ui

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.pokedaisy.app.companion.i18n.tk
import com.pokedaisy.app.companion.ui.theme.AppColors
import com.pokedaisy.app.companion.ui.theme.AppFont
import com.pokedaisy.app.companion.ui.theme.AppFontSize
import com.pokedaisy.app.companion.ui.theme.AppFonts
import com.pokedaisy.app.companion.ui.theme.AppView
import com.pokedaisy.app.companion.ui.theme.AppViews
import com.pokedaisy.app.companion.ui.theme.CustomFont
import com.pokedaisy.app.companion.ui.theme.CustomLook
import com.pokedaisy.app.companion.ui.theme.DarkMode
import com.pokedaisy.app.companion.ui.theme.DarkModeSetting
import com.pokedaisy.app.companion.ui.theme.FontChoice
import com.pokedaisy.app.companion.ui.theme.TabBarPlace
import com.pokedaisy.app.companion.ui.theme.ThemeStore
import com.pokedaisy.app.companion.ui.theme.availableThemes
import com.pokedaisy.app.companion.ui.theme.pickTheme
import com.pokedaisy.app.companion.ui.theme.themeById

/**
 * CUSTOMIZE (docs/plans/customize-wizard.md): 1.7.0's look settings one step at a time, each pick put on at once through the
 * setters the SETTINGS rows use, so both screens (and a preview companion) follow by themselves. The steps and their
 * choices are here; [CustomizeScreen] draws them, [CustomizePreview] the companion beside them, the app's
 * CustomizeActivity hosts both.
 */
enum class WizardStep(val title: String, val line: String, val previewTab: String, val focus: WizardFocus, val fields: Set<LookField>) {
    VIEW(
        tk("VIEW"), tk("The whole app's look: pixel art, or smooth and round like the newer games."),
        "PARTY", WizardFocus.WHOLE, setOf(LookField.VIEW, LookField.FONT),
    ),
    COLORS(
        tk("COLORS"), tk("A theme colors the app and the companion. DARK MODE dims them for the night."),
        "PARTY", WizardFocus.WHOLE, setOf(LookField.THEME, LookField.DARK, LookField.FONT),
    ),
    IN_GAME(
        tk("IN A GAME"), tk("While you play: the companion in the game's own colors, or in your theme."),
        "PARTY", WizardFocus.WHOLE, setOf(LookField.GAME_COLORS),
    ),
    TEXT(
        tk("TEXT"), tk("The letters everywhere in the app: their font and their size."),
        "PARTY", WizardFocus.WHOLE, setOf(LookField.FONT, LookField.SIZE),
    ),
    TAB_BAR(
        tk("TAB BAR"), tk("The companion's tabs: where they sit, how big, and names or icons."),
        "HOME", WizardFocus.TAB_BAR, setOf(LookField.TAB_BAR),
    ),
    DONE(tk("ALL SET"), tk("Here's what you changed. KEEP IT, or put everything back."), "HOME", WizardFocus.WHOLE, emptySet());

    /** The preview's summary page for this step: a lot of text to see the font on. */
    val previewMon: Int? get() = if (this == TEXT) 0 else null
}

/** The part of the preview a step changes: [WHOLE], or a part it's spotlit on ([CustomizePreview]). */
enum class WizardFocus { WHOLE, TAB_BAR }

/** What a step changes, for [LookSnapshot.restore] (BEFORE, UNDO ALL) and the DONE page's list. */
enum class LookField { VIEW, THEME, DARK, FONT, SIZE, TAB_BAR, GAME_COLORS }

/** One tile of a step: its [label] (an English table key, translated where drawn), whether it's what's on now, what a tap does. */
class WizardChoice(
    val label: String,
    val isOn: Boolean,
    /** A label drawn in its own letters (FONT TYPE). */
    val font: FontChoice? = null,
    /** What the tile draws above its label; null = the label alone. */
    val art: WizardArt? = null,
    val pick: () -> Unit,
)

/** A tile's picture. */
sealed interface WizardArt {
    data class View(val view: AppView) : WizardArt
    data class Theme(val label: String) : WizardArt
    data class Dark(val setting: DarkModeSetting) : WizardArt
    data class Font(val font: FontChoice) : WizardArt
    data class Size(val size: AppFontSize) : WizardArt
    data class TabPlace(val place: TabBarPlace) : WizardArt
    data class TabSize(val compact: Boolean) : WizardArt
    data class TabShow(val icons: Boolean, val plain: Boolean) : WizardArt
    data class InGame(val gameColors: Boolean) : WizardArt
}

/** A titled row of tiles in a step: THEME and DARK MODE in COLORS. */
class WizardQuestion(val title: String, val choices: List<WizardChoice>)

/** The steps' questions and their choices, read fresh from the look as it is now (Compose state: a pick redraws them). */
object WizardChoices {
    fun of(step: WizardStep): List<WizardQuestion> = when (step) {
        WizardStep.VIEW -> listOf(
            WizardQuestion(tk("VIEW"), AppView.entries.map { v ->
                WizardChoice(v.label, AppViews.current == v, art = WizardArt.View(v)) { AppViews.set(v) }
            }),
        )
        WizardStep.COLORS -> listOf(
            WizardQuestion(tk("THEME"), availableThemes().map { t ->
                WizardChoice(t.label, AppColors.chosen.id == t.id, art = WizardArt.Theme(t.label)) { pickTheme(t) }
            }),
            WizardQuestion(tk("DARK MODE"), DarkModeSetting.entries.map { d ->
                WizardChoice(d.label, DarkMode.setting == d, art = WizardArt.Dark(d)) { DarkMode.set(d) }
            }),
        )
        WizardStep.IN_GAME -> listOf(
            WizardQuestion(tk("IN GAME"), listOf(true, false).map { on ->
                WizardChoice(if (on) tk("GAME COLORS") else tk("MY THEME"), CompanionSkins.enabled == on, art = WizardArt.InGame(on)) {
                    CompanionSkins.change(on)
                }
            }),
        )
        WizardStep.TEXT -> listOf(
            WizardQuestion(tk("FONT TYPE"), AppFonts.menu().map { f ->
                WizardChoice(f.label, AppFonts.currentLabel == f.label, font = f, art = WizardArt.Font(f)) { AppFonts.pick(f.label) }
            }),
            // MORE SIZES (a slider) stays on its row in SETTINGS; a player on it sees none of these lit until they pick one.
            WizardQuestion(tk("FONT SIZE"), listOf(AppFontSize.SMALL, AppFontSize.MEDIUM, AppFontSize.LARGE).map { s ->
                WizardChoice(s.label, AppFonts.size == s, art = WizardArt.Size(s)) { AppFonts.changeSize(s) }
            }),
        )
        WizardStep.TAB_BAR -> listOf(
            WizardQuestion(tk("POSITION"), TabBarPlace.entries.map { p ->
                WizardChoice(p.label, CustomLook.tabBarPlace == p, art = WizardArt.TabPlace(p)) { CustomLook.changeTabBar(place = p) }
            }),
            WizardQuestion(tk("SIZE"), listOf(false, true).map { compact ->
                WizardChoice(if (compact) tk("COMPACT") else tk("NORMAL"), CustomLook.tabBarCompact == compact, art = WizardArt.TabSize(compact)) {
                    CustomLook.changeTabBar(compact = compact)
                }
            }),
            WizardQuestion(tk("SHOW AS"), listOf(false to false, true to false, true to true).map { (icons, plain) ->
                val label = if (!icons) tk("NAMES") else if (plain) tk("PLAIN ICONS") else tk("ICONS")
                WizardChoice(label, CustomLook.tabIcons == icons && CustomLook.tabIconsPlain == plain, art = WizardArt.TabShow(icons, plain)) {
                    CustomLook.changeTabIcons(on = icons, plain = plain)
                }
            }),
        )
        WizardStep.DONE -> emptyList()
    }
}

/**
 * Every look setting the wizard can change, as it was ([take]): put back by [restore], field by field (BEFORE shows one step's
 * fields as they were, UNDO ALL all of them). Written through [ThemeStore] and the look's state objects, so it's saved too.
 */
data class LookSnapshot(
    val view: AppView,
    val themeId: Int,
    val themeBefore: Int,
    val dark: DarkModeSetting,
    val font: AppFont,
    val customFont: CustomFont?,
    val fontRetro: Int,
    val size: AppFontSize,
    val sizePercent: Int,
    val tabPlace: TabBarPlace,
    val tabCompact: Boolean,
    val tabIcons: Boolean,
    val tabPlain: Boolean,
    val gameColors: Boolean,
) {
    fun restore(fields: Set<LookField> = LookField.entries.toSet()) {
        val store = ThemeStore.current
        if (LookField.VIEW in fields) {
            store?.appView = view.ordinal
            AppViews.setting = view
        }
        if (LookField.THEME in fields) {
            store?.appTheme = themeId
            store?.themeBeforeSeasonal = themeBefore
            AppColors.applyTheme(themeById(themeId))
        }
        if (LookField.DARK in fields) DarkMode.set(dark)
        if (LookField.FONT in fields) {
            store?.appFontRetro = fontRetro
            val added = customFont?.takeIf { font == AppFont.CUSTOM && it in CustomLook.fonts }
            if (added != null) AppFonts.wear(added) else AppFonts.set(if (font == AppFont.CUSTOM) AppFont.DEFAULT else font)
        }
        if (LookField.SIZE in fields) {
            store?.fontSizePercent = sizePercent
            AppFonts.customPercent = sizePercent
            AppFonts.changeSize(size)
        }
        if (LookField.TAB_BAR in fields) {
            CustomLook.changeTabBar(tabPlace, tabCompact)
            CustomLook.changeTabIcons(tabIcons, tabPlain)
        }
        if (LookField.GAME_COLORS in fields && CompanionSkins.enabled != gameColors) CompanionSkins.change(gameColors)
    }

    /** What's different in [now], as the DONE page lists it: a setting's label, its value here, its value there. */
    fun changes(now: LookSnapshot): List<LookChange> = buildList {
        fun add(label: String, was: String, is_: String) { if (was != is_) add(LookChange(label, was, is_)) }
        add(tk("VIEW"), view.label, now.view.label)
        add(tk("THEME"), themeById(themeId).label, themeById(now.themeId).label)
        add(tk("DARK MODE"), dark.label, now.dark.label)
        add(tk("IN GAME"), gameColorsLabel(gameColors), gameColorsLabel(now.gameColors))
        add(tk("FONT TYPE"), fontLabel(), now.fontLabel())
        add(tk("FONT SIZE"), sizeLabel(), now.sizeLabel())
        add(tk("TAB BAR"), tabPlace.label, now.tabPlace.label)
        add(tk("SIZE"), if (tabCompact) tk("COMPACT") else tk("NORMAL"), if (now.tabCompact) tk("COMPACT") else tk("NORMAL"))
        add(tk("SHOW AS"), showLabel(), now.showLabel())
    }

    private fun gameColorsLabel(on: Boolean) = if (on) tk("GAME COLORS") else tk("MY THEME")
    private fun fontLabel() = if (font == AppFont.CUSTOM) customFont?.label ?: AppFont.DEFAULT.label else font.label
    private fun sizeLabel() = if (size == AppFontSize.CUSTOM) "$sizePercent%" else size.label
    private fun showLabel() = if (!tabIcons) tk("NAMES") else if (tabPlain) tk("PLAIN ICONS") else tk("ICONS")

    companion object {
        fun take(): LookSnapshot {
            val store = ThemeStore.current
            return LookSnapshot(
                view = AppViews.setting,
                themeId = AppColors.chosen.id,
                themeBefore = store?.themeBeforeSeasonal ?: AppColors.chosen.id,
                dark = DarkMode.setting,
                font = AppFonts.setting,
                customFont = AppFonts.custom,
                fontRetro = store?.appFontRetro ?: AppFont.DEFAULT.ordinal,
                size = AppFonts.size,
                sizePercent = AppFonts.customPercent,
                tabPlace = CustomLook.tabBarPlace,
                tabCompact = CustomLook.tabBarCompact,
                tabIcons = CustomLook.tabIcons,
                tabPlain = CustomLook.tabIconsPlain,
                gameColors = CompanionSkins.enabled,
            )
        }
    }
}

/** A line of the DONE page: [label] went from [was] to [now] (English keys, translated where drawn). */
data class LookChange(val label: String, val was: String, val now: String)

/**
 * One run of the wizard: where it is, the look it started from (UNDO ALL), BEFORE, the full-size preview. Compose state, for
 * the wizard's screen and the preview on the other screen alike.
 */
class CustomizeWizard(val steps: List<WizardStep> = WizardStep.entries) {
    /** The look when the wizard opened. */
    val start: LookSnapshot = LookSnapshot.take()

    var index by mutableIntStateOf(0)
        private set
    val step: WizardStep get() = steps[index]
    val first: Boolean get() = index == 0
    val last: Boolean get() = index == steps.lastIndex

    /** Bumped on every pick and step: the preview's spotlight blinks once. */
    var pulse by mutableIntStateOf(0)
        private set

    /** BEFORE is shown: [step]'s settings as they were when the wizard opened ([held]: as they are, to go back to). */
    var before by mutableStateOf(false)
        private set
    private var held: LookSnapshot? = null

    /** The preview fills the screen (one screen only: on two it's the other screen already). */
    var fullPreview by mutableStateOf(false)

    fun pick(choice: WizardChoice) {
        endBefore()
        choice.pick()
        pulse++
    }

    fun next() {
        endBefore()
        if (!last) { index++; pulse++ }
    }

    fun back() {
        endBefore()
        if (!first) { index--; pulse++ }
    }

    fun goTo(i: Int) {
        endBefore()
        index = i.coerceIn(0, steps.lastIndex)
        pulse++
    }

    /** BEFORE on / off: the step's settings as they were, then back to what's picked. */
    fun toggleBefore() {
        if (before) { endBefore(); return }
        if (step.fields.isEmpty()) return
        held = LookSnapshot.take()
        start.restore(step.fields)
        before = true
    }

    private fun endBefore() {
        if (!before) return
        held?.restore(step.fields)
        held = null
        before = false
    }

    /** What changed since the wizard opened (with BEFORE off). */
    fun changes(): List<LookChange> = start.changes(LookSnapshot.take())

    /** UNDO ALL: everything back as it was when the wizard opened. */
    fun undoAll() {
        endBefore()
        start.restore()
        pulse++
    }

    /** Leaves with what's picked (BEFORE put away first). */
    fun keep() = endBefore()
}
