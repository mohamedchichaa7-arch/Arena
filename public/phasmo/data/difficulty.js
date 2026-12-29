/* Difficulty presets (values from the Difficulty and Custom Settings wiki page), custom options and pay weights. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else (root.PH = root.PH || {}).difficulty = factory();
})(this, function () {
  'use strict';
  const PRESET_IDS = ['training', 'amateur', 'intermediate', 'professional', 'nightmare', 'insanity', 'apoc1', 'apoc2', 'apoc3'];
  const NAMES = ['Training', 'Amateur', 'Intermediate', 'Professional', 'Nightmare', 'Insanity', 'Apocalypse I', 'Apocalypse II', 'Apocalypse III'];
  const LEVELS = [0, 0, 10, 20, 30, 40, 50, 50, 50];
  const MULTIPLIERS = [0, 1, 2, 3, 4, 6, 6, 10, 15];

  const L = 'low', M = 'medium', H = 'high', N = 'none', VH = 'veryhigh';
  // Columns follow PRESET_IDS order. fingerprintDuration 0 = infinite.
  const TABLE = {
    startingSanity: [100, 100, 100, 100, 100, 75, 75, 50, 0],
    sanityDrain: [50, 100, 150, 200, 200, 200, 200, 200, 200],
    pillRestoration: [40, 40, 35, 30, 25, 20, 20, 5, 0],
    evidenceGiven: [3, 3, 3, 3, 2, 1, 2, 1, 0],
    setupTime: [300, 300, 120, 0, 0, 0, 0, 0, 0],
    huntDuration: [L, L, M, H, H, H, H, H, H],
    gracePeriod: [5, 5, 4, 3, 2, 2, 2, 2, 0],
    killsExtendHunts: ['off', 'off', 'off', 'off', L, L, H, H, H],
    ghostSpeed: [100, 100, 100, 100, 100, 100, 150, 150, 150],
    playerSpeed: [100, 100, 100, 100, 100, 100, 100, 75, 50],
    sprinting: ['on', 'on', 'on', 'on', 'on', 'on', 'off', 'off', 'off'],
    flashlights: ['on', 'on', 'on', 'on', 'on', 'on', 'on', 'on', 'off'],
    activityLevel: [H, H, M, L, L, L, L, L, L],
    eventFrequency: [L, L, M, M, H, H, L, L, L],
    roaming: [L, M, M, H, H, H, H, H, H],
    changingRoom: [N, N, N, L, M, H, H, H, H],
    fingerprintChance: [100, 100, 100, 100, 100, 100, 100, 100, 25],
    fingerprintDuration: [0, 120, 120, 120, 120, 60, 60, 60, 15],
    doorsOpen: [N, N, L, M, H, H, H, H, H],
    hidingPlaces: [VH, VH, H, M, L, L, N, N, N],
    weather: ['clear_night', 'random', 'random', 'random', 'random', 'random', 'random', 'heavy_rain', 'heavy_rain'],
    fuseBoxStart: ['on', 'on', 'off', 'off', 'off', 'off', 'on', 'broken', 'broken'],
    fuseBoxVisible: ['on', 'on', 'on', 'on', 'off', 'off', 'off', 'off', 'off'],
    sanityMonitor: ['on', 'on', 'on', 'on', 'off', 'off', 'on', 'off', 'off'],
    activityMonitor: ['on', 'on', 'on', 'on', 'off', 'off', 'on', 'off', 'off'],
    cursedCount: [0, 1, 1, 1, 1, 0, 1, 0, 0],
    loseItems: ['on', 'on', 'on', 'on', 'on', 'on', 'on', 'on', 'on'],
    friendlyGhost: ['off', 'off', 'off', 'off', 'off', 'off', 'off', 'off', 'off'],
  };

  const PRESETS = PRESET_IDS.map((id, i) => {
    const settings = { forcedGhost: 'random', cursedChoices: [] };
    for (const k of Object.keys(TABLE)) settings[k] = TABLE[k][i];
    return { id, name: NAMES[i], unlockLevel: LEVELS[i], multiplier: MULTIPLIERS[i], settings };
  });
  const BY_ID = Object.assign(Object.create(null), Object.fromEntries(PRESETS.map(p => [p.id, p])));

  const opt = (label, values, unit) => ({ label, values, unit });
  const CUSTOM_OPTIONS = {
    startingSanity: opt('Starting sanity', [0, 25, 50, 75, 100], '%'),
    sanityDrain: opt('Sanity drain speed', [0, 50, 100, 150, 200], '%'),
    pillRestoration: opt('Sanity pill restoration', [0, 5, 10, 20, 25, 30, 35, 40, 45, 50, 75, 100], '%'),
    sprinting: opt('Sprinting', ['off', 'on', 'infinite']),
    flashlights: opt('Flashlights', ['off', 'on']),
    loseItems: opt('Lose items and consumables', ['off', 'on']),
    playerSpeed: opt('Player speed', [50, 75, 100, 125, 150], '%'),
    evidenceGiven: opt('Evidence given', [0, 1, 2, 3]),
    changingRoom: opt('Changing favourite room', [N, L, M, H]),
    activityLevel: opt('Activity level', [L, M, H]),
    eventFrequency: opt('Event frequency', [L, M, H]),
    roaming: opt('Roaming frequency', [L, M, H]),
    huntDuration: opt('Hunt duration', [L, M, H]),
    gracePeriod: opt('Grace period', [0, 1, 2, 3, 4, 5], 's'),
    killsExtendHunts: opt('Kills extend hunts', ['off', L, M, H]),
    fingerprintChance: opt('Fingerprint chance', [25, 50, 75, 100], '%'),
    fingerprintDuration: opt('Fingerprint duration (0 = infinite)', [15, 30, 60, 90, 120, 180, 0], 's'),
    friendlyGhost: opt('Friendly ghost', ['off', 'on']),
    ghostSpeed: opt('Ghost speed', [50, 75, 100, 125, 150], '%'),
    forcedGhost: opt('Ghost', ['random']),
    setupTime: opt('Setup time', [0, 30, 60, 120, 180, 240, 300], 's'),
    weather: opt('Weather', ['random', 'clear_night', 'clear_moon', 'light_rain', 'heavy_rain', 'light_snow', 'heavy_snow', 'windy']),
    doorsOpen: opt('Doors starting open', [N, L, M, H]),
    hidingPlaces: opt('Number of hiding places', [N, L, M, H, VH]),
    sanityMonitor: opt('Sanity monitor', ['off', 'on']),
    activityMonitor: opt('Activity monitor', ['off', 'on']),
    fuseBoxVisible: opt('Fuse box visible on map', ['off', 'on']),
    fuseBoxStart: opt('Fuse box at start', ['broken', 'off', 'on']),
    cursedCount: opt('Cursed possessions', [0, 1, 2, 3, 4, 5, 6, 7]),
  };

  /* Weight of each option value towards a "difficulty score". pay.js maps the score onto a multiplier by
     piecewise-linear interpolation through the presets' (score, multiplier) points, so every preset is exact. */
  const WEIGHTS = {
    startingSanity: { 100: 0, 75: 3, 50: 6, 25: 8, 0: 10 },
    sanityDrain: { 0: 0, 50: -2, 100: 0, 150: 2, 200: 4 },
    pillRestoration: { 100: -3, 75: -2, 50: -1, 45: -0.5, 40: 0, 35: 0.5, 30: 1, 25: 1.5, 20: 2, 10: 3, 5: 3.5, 0: 4 },
    sprinting: { infinite: 0, on: 0, off: 5 },
    flashlights: { on: 0, off: 8 },
    loseItems: { on: 0, off: 0 },
    playerSpeed: { 150: -3, 125: -1.5, 100: 0, 75: 3, 50: 6 },
    evidenceGiven: { 3: 0, 2: 5, 1: 9, 0: 16 },
    changingRoom: { none: 0, low: 1, medium: 2, high: 3 },
    activityLevel: { high: -1, medium: 0, low: 1 },
    eventFrequency: { low: 0, medium: 0.5, high: 1 },
    roaming: { low: -1, medium: 0, high: 1 },
    huntDuration: { low: 0, medium: 1.5, high: 3 },
    gracePeriod: { 0: 4, 1: 3, 2: 2, 3: 1.3, 4: 0.6, 5: 0 },
    killsExtendHunts: { off: 0, low: 1, medium: 2, high: 3 },
    fingerprintChance: { 100: 0, 75: 0.5, 50: 1, 25: 1.5 },
    fingerprintDuration: { 0: -0.5, 180: -0.25, 120: 0, 90: 0.5, 60: 1, 30: 1.5, 15: 2 },
    friendlyGhost: { off: 0, on: 0 },
    ghostSpeed: { 50: -6, 75: -3, 100: 0, 125: 4, 150: 8 },
    setupTime: { 300: 0, 240: 0.25, 180: 0.5, 120: 1, 60: 1.5, 30: 1.75, 0: 2 },
    doorsOpen: { none: 0, low: 0.25, medium: 0.5, high: 1 },
    hidingPlaces: { veryhigh: 0, high: 0.5, medium: 1, low: 1.5, none: 3 },
    sanityMonitor: { on: 0, off: 0.75 },
    activityMonitor: { on: 0, off: 0.75 },
    fuseBoxVisible: { on: 0, off: 0.5 },
    fuseBoxStart: { on: 0, off: 0.5, broken: 2 },
    cursedCount: { 0: 0, 1: 0, 2: -0.5, 3: -1, 4: -1.5, 5: -2, 6: -2.5, 7: -3 },
  };

  const HUNT_DURATION = { small: { low: 15, medium: 20, high: 30 }, medium: { low: 30, medium: 40, high: 50 }, large: { low: 40, medium: 50, high: 60 } };
  const KILL_EXTEND = { small: 15, medium: 20, large: 25 };
  const KILL_EXTEND_SCALE = { off: 0, low: 1 / 3, medium: 2 / 3, high: 1 };
  const DRAIN = { small: { setup: 0.09, main: 0.12 }, medium: { setup: 0.05, main: 0.08 }, large: { setup: 0.03, main: 0.05 } };
  const BREAKER_LIMIT = { small: 10, medium: 9, large: 8 };
  const RAIJU_RANGE = { small: 6, medium: 8, large: 10 };
  const DOORS_OPEN_FRACTION = { small: { none: 0, low: 0.15, medium: 0.3, high: 0.5 }, other: { none: 0, low: 0.05, medium: 0.1, high: 0.15 } };
  const HIDING_KEEP = { none: 0, low: 0.25, medium: 0.5, high: 0.75, veryhigh: 1 };

  return {
    PRESET_IDS, PRESETS, BY_ID, CUSTOM_OPTIONS, WEIGHTS, HUNT_DURATION, KILL_EXTEND, KILL_EXTEND_SCALE, DRAIN,
    BREAKER_LIMIT, RAIJU_RANGE, DOORS_OPEN_FRACTION, HIDING_KEEP,
  };
});
