// Host C++ unit tests for DS EXP SHARE patch recovery, DS Wild Encounters state-load reset, and native DS action cancel.
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "pk_nds_call_abi.h"
#include "pk_nds_call_memory.h"
#include "pk_nds_field.h"

namespace {

static int failures = 0;

#define CHECK(cond, ...) do { if (!(cond)) { \
    fprintf(stderr, "FAIL %s:%d: ", __FILE__, __LINE__); \
    fprintf(stderr, __VA_ARGS__); \
    fputc('\n', stderr); \
    failures++; \
} } while (0)

constexpr uint32_t RAM_BASE = 0x02000000u;
constexpr uint32_t RAM_SIZE = 0x00400000u;
constexpr uint32_t ITCM_SIZE = 0x8000u;
static uint8_t ram[RAM_SIZE];
static uint8_t itcm[ITCM_SIZE];
static int write16Count = 0;

void clearMem() {
    memset(ram, 0, sizeof(ram));
    memset(itcm, 0, sizeof(itcm));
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

PkNdsCallMemory fakeCallMemory() {
    return {
        nullptr,
        [](void*, uint32_t addr) { return read32(addr); },
        [](void*, uint32_t addr, uint32_t value) { write32(addr, value); },
        [](void*, uint32_t addr, void* dst, uint32_t len) {
            auto* out = static_cast<uint8_t*>(dst);
            for (uint32_t i = 0; i < len; ++i) out[i] = itcm[(addr + i) & (ITCM_SIZE - 1)];
        },
        [](void*, uint32_t addr, const void* src, uint32_t len) {
            const auto* in = static_cast<const uint8_t*>(src);
            for (uint32_t i = 0; i < len; ++i) itcm[(addr + i) & (ITCM_SIZE - 1)] = in[i];
        },
    };
}

void testGen4FullExpRestoredOnFreshCoreWhenOffOrSplit() {
    const PkNdsFieldGame* plat = pk_nds_field_game("CPUE", 1);
    CHECK(plat != nullptr, "expected Platinum field game");
    if (!plat) return;
    clearMem();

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
    CHECK(!stillPatched, "mode=0 should return false");
    CHECK(write16Count == 3, "expected 3 writes restoring Gen 4 FULL EXP, got %d", write16Count);
    CHECK(read16(s0) == 0x9901u && read16(s1) == 0x1C20u && read16(s2) == 0x9901u, "Gen 4 originals not restored on OFF");

    // Re-plant FULL EXP patch and test fresh core (patched = false) with SPLIT (mode = 1).
    write16(s0, 0x2101u);
    write16(s1, 0x1C00u);
    write16(s2, 0x2101u);
    write16Count = 0;

    stillPatched = pk_nds_exp_share_tick(plat, 1, 0x1Fu, /*patched=*/false, read32, write32, write16);
    CHECK(!stillPatched, "mode=1 should return false");
    CHECK(write16Count == 3, "expected 3 writes restoring Gen 4 FULL EXP on SPLIT, got %d", write16Count);
    CHECK(read16(s0) == 0x9901u && read16(s1) == 0x1C20u && read16(s2) == 0x9901u, "Gen 4 originals not restored on SPLIT");

    // FULL EXP (mode = 2) patches original bytes and returns true; turning OFF restores them.
    write16Count = 0;
    CHECK(pk_nds_exp_share_tick(plat, 2, 0x1Fu, /*patched=*/false, read32, write32, write16), "mode=2 should patch");
    CHECK(read16(s0) == 0x2101u && read16(s1) == 0x1C00u && read16(s2) == 0x2101u, "Gen 4 FULL EXP bytes mismatch");
    CHECK(!pk_nds_exp_share_tick(plat, 0, 0, /*patched=*/true, read32, write32, write16), "mode=0 should unpatch");
    CHECK(read16(s0) == 0x9901u, "Gen 4 s0 not restored");
}

void testGen5FullExpRestoredOnFreshCoreWhenOff() {
    const PkNdsFieldGame* black = pk_nds_field_game("IRBO", 0);
    CHECK(black != nullptr, "expected Black field game");
    if (!black) return;
    clearMem();

    const uint32_t s0 = 0x021CB368u;
    const uint32_t s1 = 0x021CB3EEu;
    write16(s0, 0x46C0u); // THUMB_NOP
    write16(s1, 0x2101u); // movs r1, #1
    write16Count = 0;

    // Fresh core (patched = false) with mode = 0 restores Gen 5 original instructions.
    bool stillPatched = pk_nds_exp_share_tick(black, 0, 0, /*patched=*/false, read32, write32, write16);
    CHECK(!stillPatched, "Gen 5 mode=0 should return false");
    CHECK(write16Count == 2, "expected 2 writes restoring Gen 5 FULL EXP, got %d", write16Count);
    CHECK(read16(s0) == 0x1A09u && read16(s1) == 0x1C31u, "Gen 5 originals not restored");
}

void testGen4WildRatesRestoredAfterStateLoadResetOnSameMap() {
    const PkNdsFieldGame* plat = pk_nds_field_game("CPUE", 1);
    CHECK(plat != nullptr, "expected Platinum field game");
    if (!plat) return;
    clearMem();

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
    CHECK((bits & PK_NDS_FIELD_KNOWN) != 0, "expected KNOWN bit");
    CHECK((bits & PK_NDS_FIELD_WILD_HELD) == 0, "expected WILD_HELD clear");
    CHECK(read32(mapData + plat->offGrassRate) == 30u && read32(mapData + plat->offSurfRate) == 15u, "initial rates changed");

    // Simulate loading a state saved on the SAME map (same mapData/mapId) while WILD ENCOUNTERS was OFF.
    write32(mapData + plat->offGrassRate, 0u);
    write32(mapData + plat->offSurfRate, 0u);
    pk_nds_field_reset_wild();

    // Next frame with WILD ENCOUNTERS ON must immediately restore cart rates for mapId.
    bits = pk_nds_field_state(plat, read32, write32, /*wildOff=*/0);
    CHECK((bits & PK_NDS_FIELD_WILD_HELD) == 0, "expected WILD_HELD clear after state load");
    CHECK(read32(mapData + plat->offGrassRate) == 30u, "Gen 4 grass rate not restored: %u", read32(mapData + plat->offGrassRate));
    CHECK(read32(mapData + plat->offSurfRate) == 15u, "Gen 4 surf rate not restored: %u", read32(mapData + plat->offSurfRate));
}

void testGen5WildRatesRestoredAfterStateLoadResetOnSameZone() {
    const PkNdsFieldGame* black = pk_nds_field_game("IRBO", 0);
    CHECK(black != nullptr, "expected Black field game");
    if (!black) return;
    clearMem();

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
    CHECK((bits & PK_NDS_FIELD_KNOWN) != 0, "expected Gen 5 KNOWN bit");
    CHECK(read32(ev + black->offEncounterRates) == w0Orig, "initial Gen 5 w0 changed");

    // Simulate loading a state saved in the SAME zone with WILD ENCOUNTERS OFF (table zeroed, flag byte preserved).
    write32(ev + black->offEncounterRates, 0u);
    write32(ev + black->offEncounterRates + 4, 0xAA000000u);
    pk_nds_field_reset_wild();

    // Next frame with WILD ENCOUNTERS ON restores all 7 rate bytes while preserving the flag byte (0xAA).
    bits = pk_nds_field_state(black, read32, write32, /*wildOff=*/0);
    CHECK((bits & PK_NDS_FIELD_WILD_HELD) == 0, "expected Gen 5 WILD_HELD clear");
    CHECK(read32(ev + black->offEncounterRates) == w0Orig, "Gen 5 w0 not restored: 0x%08X", read32(ev + black->offEncounterRates));
    CHECK(read32(ev + black->offEncounterRates + 4) == w1Orig, "Gen 5 w1 not restored: 0x%08X", read32(ev + black->offEncounterRates + 4));
}

void testGen4ActionCancelUnhooksArmedJobBeforeStateCapture() {
    const PkNdsFieldGame* plat = pk_nds_field_game("CPUE", 1);
    CHECK(plat != nullptr, "expected Platinum field game");
    if (!plat) return;
    clearMem();
    pk_nds_call_reset();

    const uint32_t fs = 0x02100000u;
    const uint32_t pm = 0x02101000u;
    const uint32_t parent = 0x02102000u;
    write32(plat->fieldSystemPtr, fs);
    write32(fs + plat->offProcessManager, pm);
    write32(pm, parent);
    write32(pm + 4, 0);
    write32(pm + 8, 0);
    write32(fs + plat->offTask, 0);
    write32(fs + plat->offRunningFieldMap, 1);
    write32(parent + 4, plat->fieldMapMain);

    PkNdsCallMemory mem = fakeCallMemory();
    const uint32_t args[4] = {0, 0, 0, 0};
    int seq = pk_nds_call_action(mem, plat, PK_NDS_ACTION_PC, args);
    CHECK(seq > 0, "expected armed Gen 4 PC action seq > 0, got %d", seq);
    CHECK(read32(parent + 4) == PK_NDS_HOOK_ADDR, "expected hook installed at parent+4, got 0x%08X", read32(parent + 4));
    CHECK(pk_nds_call_status(seq) == 0, "expected pending status 0, got %d", pk_nds_call_status(seq));

    // Cancelling before state capture / rewind / teardown immediately unhooks parent+4 and marks the job failed.
    pk_nds_call_cancel(mem, plat);
    CHECK(read32(parent + 4) == plat->fieldMapMain, "expected parent+4 restored to 0x%08X, got 0x%08X",
          plat->fieldMapMain, read32(parent + 4));
    CHECK(pk_nds_call_status(seq) == -1, "expected cancelled job status -1, got %d", pk_nds_call_status(seq));

    // A subsequent action can be armed cleanly once cancelled.
    int seq2 = pk_nds_call_action(mem, plat, PK_NDS_ACTION_PC, args);
    CHECK(seq2 > seq, "expected fresh action after cancel, got %d", seq2);
    pk_nds_call_cancel(mem, plat);
    CHECK(read32(parent + 4) == plat->fieldMapMain, "expected second cancel to restore parent+4");
}

} // namespace

int main() {
    testGen4FullExpRestoredOnFreshCoreWhenOffOrSplit();
    testGen5FullExpRestoredOnFreshCoreWhenOff();
    testGen4WildRatesRestoredAfterStateLoadResetOnSameMap();
    testGen5WildRatesRestoredAfterStateLoadResetOnSameZone();
    testGen4ActionCancelUnhooksArmedJobBeforeStateCapture();
    if (failures) {
        fprintf(stderr, "pk_nds_field_test: %d failure(s)\n", failures);
        return 1;
    }
    puts("pk_nds_field_test: OK");
    return 0;
}
