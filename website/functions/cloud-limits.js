// CLOUD SYNC's numbers, shared by the functions and checked against firestore.rules / storage.rules and the app's
// cloud/CloudLimits.kt by test/cloud.test.js: change them together.

/** The most a save may weigh: DS saves, then everything else (128 KB flash + RetroArch's RTC footer). */
export const MAX_SAVE_NDS = 2097152;
export const MAX_SAVE_OTHER = 262144;
export const SAVE_PLATFORMS = ['gb', 'gbc', 'gba', 'nds'];
/** Versions kept per game (the player picks), and the default. */
export const KEEP_CHOICES = [3, 5, 10, 20];
export const KEEP_DEFAULT = 10;
/** A side that lost a conflict is kept this long (a TTL policy on versions.expireAt). */
export const CONFLICT_DAYS = 30;
/** The most versions kept per game a player may pick (BACKUPS PER GAME). */
export const MAX_KEEP = 50;

/**
 * The tiers: what an account may hold, by plan (cloudAccess/{email}.plan; the admin page sets it, a payment will later):
 *   maxBytes    cloud space: saves and their older versions, as stored
 *   maxSaves    saves stored in all: every game's current save and its older versions together. A new game needs room
 *               for one more; past it, the oldest older versions go first (never a game's current save or a pinned one)
 *   maxDevices  devices signed in at once
 *   days        how long the plan lasts from the account's first sign-in on it (0 = no end). Past it nothing new goes
 *               up (the rules refuse it); everything stored stays readable and downloadable, and moving to another
 *               plan lets the account sync again.
 * The admin's per-account override (cloudAccess/{email}.limits) goes on top; the result is copied into the account's
 * gate (cloudMembers/{uid}.limits, with the end as cloudMembers/{uid}.until), where the rules read it. LIMIT_RANGES:
 * what an override may be.
 */
export const PLANS = {
  free: { maxBytes: 134217728, maxSaves: 60, maxDevices: 2, days: 30 },
  basic: { maxBytes: 1073741824, maxSaves: 300, maxDevices: 5, days: 0 },
};
export const PLAN_NAMES = { free: 'Free', basic: 'Basic' };
/** Monthly price in US dollars (for the admin page's margin figures; nothing is charged yet). */
export const PLAN_PRICES = { free: 0, basic: 5 };
/** The plan an account gets until one is picked for it (everyone invited before the tiers is on it). */
export const DEFAULT_PLAN = 'basic';
/** Plans that are gone, and the one their accounts are on now. */
export const RETIRED_PLANS = { plus: 'basic' };
export const DEFAULT_LIMITS = PLANS[DEFAULT_PLAN];
export const LIMIT_RANGES = {
  maxBytes: [16777216, 107374182400],
  maxSaves: [1, 100000],
  maxDevices: [1, 50],
  days: [0, 3650],
};

/** Someone taken off the list: cut off at once, everything deleted this many days later unless added back. */
export const REMOVAL_GRACE_DAYS = 30;
/** Link codes: how long one waits for an approval; new ones per IP per window; wrong lookups per account per window. */
export const LINK_MINUTES = 10;
export const LINK_STARTS_PER_IP = 5;
export const LINK_MISSES_PER_UID = 10;
export const RATE_WINDOW_MINUTES = 10;
/** The admin page's sign-in lasts this long (with its authenticator); destructive web actions want a fresher one. */
export const ADMIN_FRESH_SECONDS = 30 * 24 * 3600;
export const DELETE_FRESH_SECONDS = 5 * 60;

// SETTINGS FROM THE CLOUD: one settings file (the app's SettingsBackup text) per account, in a Firestore document.
export const MAX_SETTINGS = 900000;

// FRIENDS: added by code (no search), each one's games shown only by its owner's choice; trades between friends' saves.
export const MAX_FRIENDS = 50;
export const FRIEND_NAME_MAX = 20;
export const FRIEND_MISSES_PER_UID = 10;
export const MAX_OPEN_TRADES = 10;
/** An offer nobody answered goes back to its sender after this many days. */
export const TRADE_DAYS = 14;
