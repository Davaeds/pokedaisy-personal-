// CLOUD SYNC's numbers, shared by the functions and checked against firestore.rules / storage.rules and the app's
// cloud/CloudLimits.kt by test/cloud.test.js: change them together.

/** The most a save may weigh: DS saves, then everything else (128 KB flash + RetroArch's RTC footer). */
export const MAX_SAVE_NDS = 2097152;
export const MAX_SAVE_OTHER = 262144;
/** A cloud ROM: Game Boy / Color / GBA only, at most 32 MB, gzipped at most 34 MB. */
export const MAX_ROM = 33554432;
export const MAX_ROM_GZ = 35651584;
export const ROM_SLOTS = 5;
export const ROM_PLATFORMS = ['gb', 'gbc', 'gba'];
export const SAVE_PLATFORMS = ['gb', 'gbc', 'gba', 'nds'];
/** Versions kept per game (the player picks), and the default. */
export const KEEP_CHOICES = [3, 5, 10, 20];
export const KEEP_DEFAULT = 10;
/** A side that lost a conflict is kept this long (a TTL policy on versions.expireAt). */
export const CONFLICT_DAYS = 30;
/** Devices an account may have that aren't revoked; games an account may have. */
export const MAX_DEVICES = 10;
export const MAX_GAMES = 1000;
/** Someone taken off the list: cut off at once, everything deleted this many days later unless added back. */
export const REMOVAL_GRACE_DAYS = 30;
/** Link codes: how long one waits for an approval; new ones per IP per window; wrong lookups per account per window. */
export const LINK_MINUTES = 10;
export const LINK_STARTS_PER_IP = 5;
export const LINK_MISSES_PER_UID = 10;
export const RATE_WINDOW_MINUTES = 10;
/** Admin and destructive web actions: a sign-in at most this old. */
export const ADMIN_FRESH_SECONDS = 15 * 60;
export const DELETE_FRESH_SECONDS = 5 * 60;
