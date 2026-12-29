/* Equipment: 21 items × 3 tiers. price = per item bought; max = per contract (whole team); tier cost = one-time unlock. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else (root.PH = root.PH || {}).equipment = factory();
})(this, function () {
  'use strict';
  // kind: 'hand' (held tool), 'place' (right-click to set down), 'head' (head slot)
  const item = (id, name, icon, price, max, kind, tiers, extra) =>
    Object.assign({ id, name, icon, price, max, kind, tiers, consumable: false }, extra || {});
  const t = (level, cost, desc, params) => Object.assign({ level, cost, desc }, params || {});

  const LIST = [
    item('flashlight', 'Flashlight', '🔦', 30, 4, 'hand', [
      t(0, 0, 'Dim, narrow beam', { intensity: 0.5, fov: 40, range: 9 }),
      t(18, 3000, 'Brighter narrow beam', { intensity: 0.75, fov: 42, range: 12 }),
      t(34, 3000, 'Bright, wide beam', { intensity: 1, fov: 68, range: 14 }),
    ]),
    item('emf', 'EMF Reader', '📟', 45, 2, 'hand', [
      t(0, 0, 'Basic reader, accuracy 1/3, 1.7 m', { acc: 1 / 3, range: 1.7 }),
      t(18, 3000, 'K2 with five LEDs and tone, 2 m', { acc: 2 / 3, range: 2 }),
      t(46, 4500, 'Tracks three hotspots with range and bearing, 3.5 m', { acc: 1, range: 3.5, track: 3 }),
    ], { evidence: 'EMF' }),
    item('spiritbox', 'Spirit Box', '📻', 50, 2, 'hand', [
      t(0, 0, 'Quality 1/3, response 1/3, 3 m', { response: 1 / 3, range: 3 }),
      t(23, 3000, 'Quality 2/3 with display, 4 m', { response: 2 / 3, range: 4, display: true }),
      t(46, 3000, 'Dual channel with noise filter, 5 m', { response: 0.9, range: 5, display: true }),
    ], { evidence: 'SPB' }),
    item('uv', 'UV Light', '🟣', 35, 2, 'hand', [
      t(0, 0, 'Narrow beam, 5 s charge', { mode: 'beam', fov: 30, range: 5, charge: 5 }),
      t(18, 3000, 'Glowstick: area light for 60 s, 10 s charge', { mode: 'glowstick', range: 3.5, charge: 10, duration: 60 }),
      t(46, 2000, 'Wide beam, 1.5 s charge', { mode: 'beam', fov: 70, range: 6, charge: 1.5 }),
    ], { evidence: 'UV' }),
    item('thermometer', 'Thermometer', '🌡️', 30, 2, 'hand', [
      t(0, 0, 'Slow and imprecise', { interval: 2.2, noise: 2.2 }),
      t(27, 3000, 'Digital, faster', { interval: 1.2, noise: 1.1 }),
      t(65, 3000, 'Air thermometer, fastest', { interval: 0.4, noise: 0.3 }),
    ], { evidence: 'FRZ' }),
    item('camera', 'Video Camera', '📹', 50, 4, 'hand', [
      t(0, 0, 'Night vision, quality 1/3', { quality: 1 / 3, fov: 70, range: 8, bonus: 0 }),
      t(27, 3000, 'Night vision, quality 2/3, +$1 video', { quality: 2 / 3, fov: 75, range: 10, bonus: 1 }),
      t(49, 3000, 'Night vision, quality 3/3, +$2 video', { quality: 1, fov: 80, range: 12, bonus: 2 }),
    ], { evidence: 'ORB', placeable: true }),
    item('book', 'Ghost Writing Book', '📖', 40, 2, 'place', [
      t(0, 0, 'Low interaction rate, 3 m', { rate: 1 / 3, range: 3 }),
      t(23, 3000, 'Better interaction rate, 4 m', { rate: 2 / 3, range: 4 }),
      t(55, 3000, 'Best interaction rate, 5 m', { rate: 1, range: 5 }),
    ], { evidence: 'WRT', placeable: true }),
    item('dots', 'D.O.T.S. Projector', '🟢', 65, 2, 'hand', [
      t(0, 0, 'Handheld laser pen, 5 m narrow beam', { mode: 'pen', range: 5, fov: 30 }),
      t(27, 3000, 'Placeable area projector, 2.5 m', { mode: 'area', range: 2.5 }),
      t(49, 3000, 'Motorised wide scanner, 7 m', { mode: 'scan', range: 7, fov: 90 }),
    ], { evidence: 'DOTS', placeable: true }),
    item('crucifix', 'Crucifix', '✝️', 30, 2, 'place', [
      t(7, 0, 'Stops a hunt starting within 3 m, one use', { range: 3, uses: 1 }),
      t(34, 4000, '4 m, two uses', { range: 4, uses: 2 }),
      t(80, 20000, '5 m, two uses, can stop one cursed hunt', { range: 5, uses: 2, cursed: true }),
    ], { consumable: true, placeable: true }),
    item('firelight', 'Firelight', '🕯️', 15, 4, 'place', [
      t(12, 0, 'Burns 5 min, −33% sanity drain within 2 m', { minutes: 5, reduce: 0.33, radius: 2 }),
      t(37, 3000, 'Candelabra, 10 min, −50%', { minutes: 10, reduce: 0.5, radius: 2.5 }),
      t(75, 10000, 'Lantern, reusable and waterproof, −66%', { minutes: 20, reduce: 0.66, radius: 3, waterproof: true, reusable: true }),
    ], { consumable: true, placeable: true }),
    item('headgear', 'Head Gear', '🪖', 60, 4, 'head', [
      t(13, 0, 'Live camera feed to the truck', { mode: 'cam', fov: 70, range: 8 }),
      t(42, 10000, 'Head-mounted LED flashlight', { mode: 'led', fov: 55, range: 9, intensity: 0.7 }),
      t(80, 10000, 'Night-vision goggles', { mode: 'nv', fov: 100, range: 12 }),
    ]),
    item('igniter', 'Igniter', '🔥', 10, 4, 'hand', [
      t(12, 0, 'Box of 10 matches', { uses: 10 }),
      t(37, 500, 'Lighter, 5 minutes of flame', { seconds: 300 }),
      t(52, 750, 'Refillable waterproof lighter, 10 minutes', { seconds: 600, waterproof: true, reusable: true }),
    ], { consumable: true }),
    item('incense', 'Incense', '🌿', 15, 4, 'hand', [
      t(14, 0, '3 m, blinds a hunting ghost for 5 s', { range: 3, effect: 'blind' }),
      t(37, 3500, '4 m, also slows it for 5 s', { range: 4, effect: 'slow' }),
      t(80, 15000, 'Censer, reusable, 5 m, halts it for 5 s', { range: 5, effect: 'halt', reusable: true }),
    ], { consumable: true }),
    item('motion', 'Motion Sensor', '📡', 100, 4, 'place', [
      t(3, 1, 'Line sensor with a light', { shape: 'line', length: 4 }),
      t(42, 2500, 'Line or cone, with an audio alert', { shape: 'cone', length: 4, audio: true }),
      t(70, 8000, '1.5 m all-round sensor with a camera flash', { shape: 'circle', length: 1.5, audio: true, photo: true }),
    ], { placeable: true }),
    item('parabolic', 'Parabolic Microphone', '🎙️', 50, 2, 'hand', [
      t(5, 0, 'Range 20 m', { range: 20 }),
      t(32, 3000, 'Range 30 m with a screen', { range: 30, screen: true }),
      t(70, 5000, 'Distance, direction and floor indicator', { range: 30, screen: true, floors: true }),
    ]),
    item('photo', 'Photo Camera', '📷', 40, 3, 'hand', [
      t(2, 0, '3 s between shots', { cooldown: 3, shots: 10, bonus: 0 }),
      t(23, 3000, '2 s between shots, +$1 photos', { cooldown: 2, shots: 10, bonus: 1 }),
      t(55, 5000, '1 s between shots, +$2 photos', { cooldown: 1, shots: 10, bonus: 2 }),
    ]),
    item('salt', 'Salt', '🧂', 15, 3, 'place', [
      t(8, 0, 'Two piles', { uses: 2, size: 0.6 }),
      t(39, 2500, 'Three piles, long lines', { uses: 3, size: 1.4 }),
      t(65, 5000, 'Three thick lines that slow a hunting ghost for 2 s', { uses: 3, size: 1.4, slow: 2 }),
    ], { consumable: true, placeable: true }),
    item('meds', 'Sanity Medication', '💊', 20, 4, 'hand', [
      t(14, 0, 'Restores over 20 s', { seconds: 20 }),
      t(39, 2000, 'Restores over 10 s', { seconds: 10 }),
      t(75, 5000, 'Restores over 10 s and boosts sprint', { seconds: 10, boost: true }),
    ], { consumable: true }),
    item('recorder', 'Sound Recorder', '⏺️', 30, 2, 'hand', [
      t(4, 0, 'Records sounds within 3 m', { range: 3, bonus: 0 }),
      t(39, 3000, 'Records within 5 m, +$1', { range: 5, bonus: 1 }),
      t(60, 5000, 'Directional, 8 m, +$2', { range: 8, bonus: 2, directional: true }),
    ]),
    item('soundsensor', 'Sound Sensor', '🔊', 80, 4, 'place', [
      t(10, 0, '5 or 10 m coverage on the truck screen', { ranges: [5, 10] }),
      t(32, 3000, 'Adds a 15 m coverage option', { ranges: [5, 10, 15] }),
      t(52, 1500, 'Adds cone-shaped coverage', { ranges: [5, 10, 15], cone: true }),
    ], { placeable: true }),
    item('tripod', 'Tripod', '🔱', 25, 4, 'place', [
      t(9, 0, 'Holds a video camera', {}),
      t(34, 5000, 'Camera can be rotated from the truck', { remote: true }),
      t(60, 3000, 'Steady, remote rotation', { remote: true, steady: true }),
    ], { placeable: true }),
  ];

  const BY_ID = Object.assign(Object.create(null), Object.fromEntries(LIST.map(x => [x.id, x])));
  // Everyone owns one of each of these for free so no profile can ever be soft-locked.
  const STARTER = ['flashlight', 'emf', 'spiritbox', 'uv', 'book', 'thermometer', 'dots', 'camera'];
  return { LIST, BY_ID, STARTER };
});
