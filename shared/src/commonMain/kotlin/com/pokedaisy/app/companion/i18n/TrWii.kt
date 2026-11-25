package com.pokedaisy.app.companion.i18n

/**
 * Wii games (WiiGameActivity; behind FeatureFlags.wii, docs/plans/battle-revolution.md): what the game screen says when
 * the Wii Remote's hold changes, Battle Revolution's battle buttons (GIVE IN is its RUN: the localized games' own word).
 * THE GAME DIDN'T START is the PC games' table's.
 */
internal val trWii: Map<String, Tr> = mapOf(
    "WII REMOTE: SIDEWAYS" to Tr(ja = "Wiiリモコン: よこもち", fr = "TÉLÉCOMMANDE WII : À L'HORIZONTALE", de = "WII-FERNBEDIENUNG: QUER", it = "TELECOMANDO WII: IN ORIZZONTALE", es = "MANDO DE WII: EN HORIZONTAL", br = "CONTROLE WII: NA HORIZONTAL", pt = "COMANDO WII: NA HORIZONTAL", ko = "Wii 리모컨: 가로로"),
    "WII REMOTE: UPRIGHT" to Tr(ja = "Wiiリモコン: たてもち", fr = "TÉLÉCOMMANDE WII : À LA VERTICALE", de = "WII-FERNBEDIENUNG: AUFRECHT", it = "TELECOMANDO WII: IN VERTICALE", es = "MANDO DE WII: EN VERTICAL", br = "CONTROLE WII: NA VERTICAL", pt = "COMANDO WII: NA VERTICAL", ko = "Wii 리모컨: 세로로"),
    "GIVE IN" to Tr(ja = "こうさん", fr = "ABANDON", de = "AUFGEBEN", it = "ARRENDITI", es = "RENDIRSE", br = "DESISTIR", pt = "DESISTIR", ko = "항복"),
)
