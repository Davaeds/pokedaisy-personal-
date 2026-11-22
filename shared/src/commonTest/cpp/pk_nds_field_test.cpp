// Host C++ unit tests for DS EXP SHARE patch recovery and DS Wild Encounters state-load reset.
#include <assert.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

#include "pk_nds_field.h"

namespace {

constexpr uint32_t RAM_BASE = 0x02000000u;
constexpr uint32_t RAM_SIZE = 0x00400000u;
static uint8_t ram[RAM_SIZE];
static int write16Count = 0;

void clearRam() {
    memset(ram, 0, sizeof(ram));
    write16Count = 0;
}

uint32_t read32(uint32_t addr) {
    if (addr < RAM_BASE || addr + 4 > RAM_BASE + RAM_SIZE) return 0;
    uint32_t off = addr - RAM_BASE;
    return (uint32_t) ram[off] |
           ((uint32_t) ram[off + 1] << 8) |
           ((uint32_t) ram[off + 2] << 16) |
           ((uint32_t) ram[off + 3] << 24);
}

void write32(uint32_t addr, uint32_t value) {
    if (addr < RAM_BASE || addr + 4 > RAM_BASE + RAM_SIZE) return;
    uint32_t off = addr - RAM_BASE;
    ram[off] = (uint8_t) (value & 0xFFu);
    ram[off + 1] = (uint8_t) ((value >> 8) & 0xFFu);
    ram[off + 2] = (uint8_t) ((value >> 16) & 0xFFu);
    ram[off + 3] = (uint8_t) ((value >> 24) & 0xFFu);
}

uint16_t read16(uint32_t addr) {
    if (addr < RAM_BASE || addr + 2 > RAM_BASE + RAM_SIZE) return 0;
    uint32_t off = addr - RAM_BASE;
    return (uint16_t) ram[off] | ((uint16_t) ram[off + 1] << 8);
}

void write16(uint32_t addr, uint16_t value) {
    if (addr < RAM_BASE || addr + 2 > RAM_BASE + RAM_SIZE) return;
    uint32_t off = addr - RAM_BASE;
    ram[off] = (uint8_t) (value & 0xFFu);
    ram[off + 1] = (uint8_t) ((value >> 8) & 0xFFu);
    write16Count++;
}

void testGen4FullExpRestoredOnFreshCoreWhenOffOrSplit() {
    const PkNdsFieldGame* plat = pk_nds_field_game("CPUE", 1);
    assert(plat != nullptr);
    clearRam();

    // Plant already-patched FULL EXP overlay bytes (as if loaded from a state saved with FULL EXP ON).
    const uint32_t s0 = 0x02241D34u + 0x102u;
    const uint32_t s1 = 0x02241D34u + 0x104u;
    const uint32_t s2 = 0x02241D34u + 0x142u;
    write16(s0, 0x2101u);
    write16(s1, 0x1C00u);
    write16(s2, 0x2101u);
    write16Count = 0;

    // Fresh core (patched = false) with EXP SHARE OFF (mode = 0) must still restore original instructions.
    bool stillPatched = pk_nds_exp_share_tick(plat, 0, 0, /*patched=*/false, read32, write32, write16);
    assert(!stillPatched);
    assert(write16Count == 3);
    assert(read16(s0) == 0x9901u);
    assert(read16(s1) == 0x1C20u);
    assert(read16(s2) == 0x9901u);

    // Re-plant FULL EXP patch and test fresh core (patched = false) with SPLIT (mode = 1).
    write16(s0, 0x2101u);
    write16(s1, 0x1C00u);
    write16(s2, 0x2101u);
    write16Count = 0;

    stillPatched = pk_nds_exp_share_tick(plat, 1, 0x1Fu, /*patched=*/false, read32, write32, write16);
    assert(!stillPatched);
    assert(write16Count == 3);
    assert(read16(s0) == 0x9901u);
    assert(read16(s1) == 0x1C20u);
    assert(read16(s2) == 0x9901u);

    // FULL EXP (mode = 2) patches original bytes and returns true; turning OFF restores them.
    write16Count = 0;
    assert(pk_nds_exp_share_tick(plat, 2, 0x1Fu, /*patched=*/false, read32, write32, write16));
    assert(read16(s0) == 0x2101u);
    assert(read16(s1) == 0x1C00u);
    assert(read16(s2) == 0x2101u);
    assert(!pk_nds_exp_share_tick(plat, 0, 0, /*patched=*/true, read32, write32, write16));
    assert(read16(s0) == 0x9901u);
}

void testGen5FullExpRestoredOnFreshCoreWhenOff() {
    const PkNdsFieldGame* black = pk_nds_field_game("IRBO", 0);
    assert(black != nullptr);
    clearRam();

    const uint32_t s0 = 0x021CB368u;
    const uint32_t s1 = 0x021CB3EEu;
    write16(s0, 0x46C0u); // THUMB_NOP
    write16(s1, 0x2101u); // movs r1, #1
    write16Count = 0;

    // Fresh core (patched = false) with mode = 0 restores Gen 5 original instructions.
    bool stillPatched = pk_nds_exp_share_tick(black, 0, 0, /*patched=*/false, read32, write32, write16);
    assert(!stillPatched);
    assert(write16Count == 2);
    assert(read16(s0) == 0x1A09u);
    assert(read16(s1) == 0x1C31u);
}

void testGen4WildRatesRestoredAfterStateLoadResetOnSameMap() {
    const PkNdsFieldGame* plat = pk_nds_field_game("CPUE", 1);
    assert(plat != nullptr);
    clearRam();

    const uint32_t fs = 0x02100000u;
    const uint32_t pm = 0x02101000u;
    const uint32_t parent = 0x02102000u;
    const uint32_t mapData = 0x02103000u;
    const uint32_t loc = 0x02104000u;
    const uint32_t mapId = 42u;

    write32(plat->fieldSystemPtr, fs);
    write32(fs + plat->offProcessManager, pm);
    write32(pm, parent);
    write32(pm + 4, 0);
    write32(pm + 8, 0);
    write32(fs + plat->offTask, 0);
    write32(fs + plat->offRunningFieldMap, 1);
    write32(fs + plat->offMapHeaderData, mapData);
    write32(fs + plat->offLocation, loc);
    write32(loc, mapId);
    write32(mapData + plat->offGrassRate, 30u);
    write32(mapData + plat->offSurfRate, 15u);

    const int32_t rates[3] = { (int32_t) mapId, 30, 15 };
    pk_nds_field_reset_wild();
    pk_nds_field_set_rates(rates, 1);

    // Frame 1 with WILD ENCOUNTERS ON: marks (mapData, mapId) as already checked.
    int bits = pk_nds_field_state(plat, read32, write32, /*wildOff=*/0);
    assert((bits & PK_NDS_FIELD_KNOWN) != 0);
    assert((bits & PK_NDS_FIELD_WILD_HELD) == 0);
    assert(read32(mapData + plat->offGrassRate) == 30u);
    assert(read32(mapData + plat->offSurfRate) == 15u);

    // Simulate loading a state saved on the SAME map (same mapData/mapId) while WILD ENCOUNTERS was OFF.
    write32(mapData + plat->offGrassRate, 0u);
    write32(mapData + plat->offSurfRate, 0u);
    pk_nds_field_reset_wild();

    // Next frame with WILD ENCOUNTERS ON must immediately restore cart rates for mapId.
    bits = pk_nds_field_state(plat, read32, write32, /*wildOff=*/0);
    assert((bits & PK_NDS_FIELD_WILD_HELD) == 0);
    assert(read32(mapData + plat->offGrassRate) == 30u);
    assert(read32(mapData + plat->offSurfRate) == 15u);
}

void testGen5WildRatesRestoredAfterStateLoadResetOnSameZone() {
    const PkNdsFieldGame* black = pk_nds_field_game("IRBO", 0);
    assert(black != nullptr);
    clearRam();

    const uint32_t gs = 0x02100000u;
    const uint32_t ps = 0x02101000u;
    const uint32_t proc = 0x02102000u;
    const uint32_t fieldMap = 0x02103000u;
    const uint32_t gd = 0x02104000u;
    const uint32_t ev = 0x02105000u;
    const uint32_t zone = 17u;
    const uint32_t w0Orig = 0x000A141Eu;
    const uint32_t w1Orig = 0xAA00050Au; // top byte 0xAA is flag byte, lower 24 bits are rates 4-6

    write32(black->fieldSystemPtr, gs);
    write32(gs + black->offProcSys, ps);
    write32(ps + black->offCurrentProc, proc);
    write32(proc + black->offProcOverlay, (uint32_t) black->fieldOverlay);
    write32(gs + black->offFieldMap, fieldMap);
    write32(gs + black->offEvent, 0);
    write32(gs + black->offGameData, gd);
    write32(gd + black->offZone, zone);
    write32(gd + black->offEventData, ev);
    write32(ev + black->offEncounterRates, w0Orig);
    write32(ev + black->offEncounterRates + 4, w1Orig);

    const int32_t rates[3] = { (int32_t) zone, (int32_t) w0Orig, (int32_t) (w1Orig & 0x00FFFFFFu) };
    pk_nds_field_reset_wild();
    pk_nds_field_set_rates(rates, 1);

    // Frame 1 with WILD ENCOUNTERS ON marks (table, zone) checked.
    int bits = pk_nds_field_state(black, read32, write32, /*wildOff=*/0);
    assert((bits & PK_NDS_FIELD_KNOWN) != 0);
    assert(read32(ev + black->offEncounterRates) == w0Orig);

    // Simulate loading a state saved in the SAME zone with WILD ENCOUNTERS OFF (table zeroed, flag byte preserved).
    write32(ev + black->offEncounterRates, 0u);
    write32(ev + black->offEncounterRates + 4, 0xAA000000u);
    pk_nds_field_reset_wild();

    // Next frame with WILD ENCOUNTERS ON restores all 7 rate bytes while preserving the flag byte (0xAA).
    bits = pk_nds_field_state(black, read32, write32, /*wildOff=*/0);
    assert((bits & PK_NDS_FIELD_WILD_HELD) == 0);
    assert(read32(ev + black->offEncounterRates) == w0Orig);
    assert(read32(ev + black->offEncounterRates + 4) == w1Orig);
}

} // namespace

int main() {
    testGen4FullExpRestoredOnFreshCoreWhenOffOrSplit();
    testGen5FullExpRestoredOnFreshCoreWhenOff();
    testGen4WildRatesRestoredAfterStateLoadResetOnSameMap();
    testGen5WildRatesRestoredAfterStateLoadResetOnSameZone();
    puts("pk_nds_field_test: OK");
    return 0;
}
