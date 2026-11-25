package com.pokedaisy.app.cloud

import com.pokedaisy.app.companion.data.save.BoxSlot
import com.pokedaisy.app.companion.data.save.Gen3BoxMon
import com.pokedaisy.app.companion.data.save.Gen3CloudTrade
import com.pokedaisy.app.companion.data.save.Gen3SaveEditor
import com.pokedaisy.app.companion.data.save.Gen3SaveFormat
import com.pokedaisy.app.companion.data.save.Gen3Species
import com.pokedaisy.app.companion.data.save.TradeRefused
import com.pokedaisy.app.companion.data.speciesNames
import com.pokedaisy.app.companion.data.speciesTypeData
import com.pokedaisy.app.companion.i18n.tr

/**
 * A trade between friends, the steps this device takes (the website's `src/lib/cloud/trades.js` is the same in
 * JavaScript; functions/friends.js has the server's side of each): each step writes only this account's own save in the
 * cloud (its newest version, as a new one: a device that synced a newer save meanwhile makes it refuse), and a step that
 * didn't finish is settled by looking at the save: the Pokémon is there or it isn't. Blocking: the cloud's worker.
 */
class CloudTrades(private val api: CloudApi) {
    /** One of the account's games opened for a trade: its head, its newest save being edited, its side's facts. */
    class Opened(val head: CloudHead, val editor: Gen3SaveEditor, val side: Gen3CloudTrade.Side) {
        /** Its PC's Pokémon, box by box, with where each is. */
        val pc: List<Pair<BoxSlot, Gen3BoxMon>> get() = editor.data.boxes.flatMapIndexed { box, b ->
            b.mons.mapIndexedNotNull { slot, m -> if (m.isEmpty) null else BoxSlot(box, slot) to m }
        }
    }

    /** [gameKey]'s head as the cloud has it now. */
    fun head(gameKey: String): CloudHead = api.head(gameKey) ?: throw TradeRefused(tr("That game isn't in your cloud any more"))

    fun open(head: CloudHead): Opened {
        val editor = Gen3CloudTrade.open(api.download(head.gameKey, head.versionId))
            ?: throw TradeRefused(tr("{0}'s save can't be read here, so it can't trade", head.title))
        return Opened(head, editor, Gen3CloudTrade.sideOf(editor, head.title.uppercase(), Gen3CloudTrade.englishRetail(head.title)))
    }

    /** [o]'s edit as its game's next save in the cloud, over the head it was read from. */
    fun save(o: Opened) {
        val bytes = o.editor.build()
        val code = when (o.side.format) { Gen3SaveFormat.FIRERED_LEAFGREEN -> "BPRE"; Gen3SaveFormat.RUBY_SAPPHIRE -> "AXVE"; else -> "BPEE" }
        val facts = SaveFacts.read(bytes, code, retail = true)
        api.push(o.head.gameKey, SaveUpload(bytes, facts.sha1, o.head.platform, o.head.title, facts.summary, VersionKind.EDITED), o.head)
    }

    fun gameOf(o: Opened) = TradeGame(o.head.gameKey, o.head.title, o.side.family, o.side.national, o.side.linkRs, o.side.english)

    private fun holds(o: Opened, record: ByteArray): Boolean {
        val m = Gen3BoxMon.read(record, 0, o.editor.file.rules)
        return !m.isEmpty && Gen3CloudTrade.holds(o.editor, m.personality, m.otId)
    }

    /** OFFER: the PC Pokémon at [at] of [o] to friend [to]; it leaves the save at once and the cloud holds it. */
    fun sendOffer(to: String, o: Opened, at: BoxSlot): String {
        val record = Gen3CloudTrade.record(o.editor, at)
        val id = api.tradeOffer(to, record, monOf(o.editor.data.mon(at)), gameOf(o))
        try {
            Gen3CloudTrade.takeOut(o.editor, at)
            save(o)
        } catch (e: Exception) {
            runCatching { api.tradeStep(id, "returning"); api.tradeStep(id, "closed") }
            throw e
        }
        api.tradeStep(id, "offered")
        return id
    }

    /** TAKE IT BACK: the offered Pokémon back into [o] (its own game), unless it's there already. */
    fun takeBack(t: CloudTrade, o: Opened) {
        if (t.state != "returning") api.tradeStep(t.id, "returning")
        val record = t.offer.record ?: throw TradeRefused(tr("That Pokémon can't be read"))
        if (!holds(o, record)) {
            Gen3CloudTrade.receive(o.editor, record, null)
            save(o)
        }
        api.tradeStep(t.id, "closed")
    }

    /** ANSWER: the friend's Pokémon at PC [at] of [o] for the offer (both ways checked first: [blockers]). */
    fun accept(t: CloudTrade, o: Opened, at: BoxSlot) {
        val offered = t.offer.record ?: throw TradeRefused(tr("That Pokémon can't be read"))
        val record = Gen3CloudTrade.record(o.editor, at)
        val mine = o.editor.data.mon(at)
        api.tradeStep(t.id, "accepting", Triple(record, monOf(mine), gameOf(o)))
        try {
            Gen3CloudTrade.takeOut(o.editor, at)
            val incoming = Gen3BoxMon.read(offered, 0, o.editor.file.rules)
            Gen3CloudTrade.receive(o.editor, offered, Gen3CloudTrade.evolution(incoming, o.side))
            Gen3CloudTrade.afterTrade(o.editor, t.offer.game?.family.orEmpty())
            save(o)
        } catch (e: Exception) {
            runCatching { api.tradeStep(t.id, "offered") }
            throw e
        }
        api.tradeStep(t.id, "accepted")
    }

    /** TAKE YOURS IN: once the friend's side is done, their Pokémon into [o], evolved if the trade does that. */
    fun takeIn(t: CloudTrade, o: Opened) {
        val record = t.answer?.record ?: throw TradeRefused(tr("That Pokémon can't be read"))
        if (!holds(o, record)) {
            Gen3CloudTrade.receive(o.editor, record, Gen3CloudTrade.evolution(Gen3BoxMon.read(record, 0, o.editor.file.rules), o.side))
            Gen3CloudTrade.afterTrade(o.editor, t.answer.game?.family.orEmpty())
            save(o)
        }
        api.tradeStep(t.id, "done")
    }

    /** An answer whose step didn't finish: done if [o] (the answering game) has the offer, else back to waiting. */
    fun settleAnswer(t: CloudTrade, o: Opened?) {
        val offered = t.offer.record
        api.tradeStep(t.id, if (o != null && offered != null && holds(o, offered)) "accepted" else "offered")
    }

    fun decline(t: CloudTrade) = api.tradeStep(t.id, "declined")

    companion object {
        /**
         * Why the offer can't land in [o], or null; and [mine] (one of [o]'s PC Pokémon) can't go back for it. The games'
         * rules both ways, by what the offer says of its game.
         */
        fun incomingBlocker(t: CloudTrade, o: Opened): String? {
            val g = t.offer.game ?: return tr("That Pokémon can't be read")
            val record = t.offer.record ?: return tr("That Pokémon can't be read")
            return Gen3CloudTrade.blocker(Gen3BoxMon.read(record, 0, o.editor.file.rules), sideOf(g), o.side)
        }

        fun outgoingBlocker(t: CloudTrade, o: Opened, mine: Gen3BoxMon): String? =
            t.offer.game?.let { Gen3CloudTrade.blocker(mine, o.side, sideOf(it)) } ?: tr("That Pokémon can't be read")

        fun sideOf(g: TradeGame) = Gen3CloudTrade.Side(
            g.title.uppercase(), Gen3CloudTrade.formatOf(g.family) ?: Gen3SaveFormat.EMERALD, g.national, g.linkRs, g.english,
        )

        /** What an offer shows of a Pokémon (the names the shared tables have). */
        fun monOf(m: Gen3BoxMon): TradeMon {
            val name = if (m.isEgg) "Egg" else speciesNames[m.species] ?: "#${m.species}"
            val types = speciesTypeData[m.species]?.let { listOf(it.type1, it.type2) } ?: listOf(0, 0)
            return TradeMon(m.species, Gen3Species.nationalDex(m.species) ?: 0, m.level, name.take(20), m.nickname?.take(20)?.takeIf { it.isNotBlank() && !m.isEgg },
                m.isShiny, m.isEgg, types)
        }
    }
}
