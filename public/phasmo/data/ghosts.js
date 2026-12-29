/* Ghost roster: 30 official ghosts + 5 originals. Shared by server (behaviour parameters) and client (journal). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else (root.PH = root.PH || {}).ghosts = factory();
})(this, function () {
  'use strict';
  const EVIDENCE = ['EMF', 'SPB', 'UV', 'ORB', 'WRT', 'FRZ', 'DOTS'];
  const EVIDENCE_NAMES = {
    EMF: 'EMF Level 5', SPB: 'Spirit Box', UV: 'Ultraviolet', ORB: 'Ghost Orb',
    WRT: 'Ghost Writing', FRZ: 'Freezing Temperatures', DOTS: 'D.O.T.S. Projector',
  };

  // threshold: average sanity (%) at which hunts can begin; speed: m/s at default ghost speed.
  const g = (id, name, evidence, threshold, speed, tells, extra) =>
    Object.assign({ id, name, evidence, threshold, speed, tells }, extra || {});

  const LIST = [
    g('aswang', 'Aswang', ['DOTS', 'FRZ', 'WRT'], 50, 1.53, [
      'Cannot take you out of a locker or closet, but remembers it: the next hunt goes straight there.',
      'Slow to start, then speeds up faster than anything else.',
      'Now and then a hunt starts with no grace period at all.'], { accel: 0.11 }),
    g('banshee', 'Banshee', ['DOTS', 'ORB', 'UV'], 50, 1.7, [
      'Fixates on one investigator; only that sanity matters.',
      'Her shriek can be picked up with a parabolic microphone or sound recorder.',
      'Sings more than most.'], { female: true }),
    g('dayan', 'Dayan', ['EMF', 'ORB', 'SPB'], 50, 1.7, [
      'Hunts earlier if someone near her is moving, later if they stand still.',
      'Within 10 m she is very fast towards a moving target and very slow towards a still one.'], { female: true }),
    g('deildegast', 'Deildegast', ['DOTS', 'EMF', 'WRT'], 50, 3.0, [
      'Starts every hunt fast, but each different object the team has moved slows it down.',
      'Rarely touches doors or light switches.'], { noAccel: true }),
    g('demon', 'Demon', ['FRZ', 'UV', 'WRT'], 70, 1.7, [
      'Can hunt at very high sanity, and once in a while at any sanity.',
      'Shorter rest between hunts, incense wears off quickly.',
      'A crucifix reaches it from further away.'], { cooldown: 20, incenseBlock: 60, crucifixMul: 1.5 }),
    g('deogen', 'Deogen', ['DOTS', 'SPB', 'WRT'], 40, 3.0, [
      'Always knows where you are, so hiding is useless.',
      'Very fast from afar and nearly at a crawl up close.',
      'Heavy breathing on the Spirit Box when it is right beside you.'], { guaranteed: ['SPB'], noAccel: true }),
    g('gallu', 'Gallu', ['EMF', 'SPB', 'UV'], 50, 1.7, [
      'Crucifixes, salt and incense make it furious: faster and keener.',
      'When spent it is sluggish. While furious it walks over salt without a trace.']),
    g('goryo', 'Goryo', ['DOTS', 'EMF', 'UV'], 50, 1.7, [
      'Its D.O.T.S. silhouette only shows on camera while nobody is in the room.',
      'Almost never leaves its room.'], { guaranteed: ['DOTS'], roamMul: 0.1 }),
    g('hantu', 'Hantu', ['FRZ', 'ORB', 'UV'], 50, 1.4, [
      'The colder the room, the faster it moves. It does not speed up on sight.',
      'With the power off you see its breath during hunts.',
      'Never switches the fuse box on.'], { guaranteed: ['FRZ'], noAccel: true }),
    g('jinn', 'Jinn', ['EMF', 'FRZ', 'UV'], 50, 1.7, [
      'Sprints at a distant target it can see while the power is on.',
      'Can drain the sanity of anyone near the fuse box.',
      'Cannot switch the fuse box off itself.']),
    g('kormos', 'Kormos', ['ORB', 'SPB', 'UV'], 50, 1.7, [
      'Poor eyes (5 m), superb ears: it hears footsteps across the floor.',
      'Moves faster towards noise. Running in its room lets it hunt early.'], { sight: 5 }),
    g('mare', 'Mare', ['ORB', 'SPB', 'WRT'], 60, 1.7, [
      'Braver in the dark than in the light.',
      'Turns lights off, never on.'], { threshLit: 40 }),
    g('moroi', 'Moroi', ['FRZ', 'SPB', 'WRT'], 50, 1.5, [
      'A Spirit Box answer can curse you, bleeding sanity faster.',
      'Grows faster as sanity falls.',
      'Incense blinds it for longer.'], { guaranteed: ['SPB'], blind: 7 }),
    g('myling', 'Myling', ['EMF', 'UV', 'WRT'], 50, 1.7, [
      'Hunts very quietly: you only hear it when it is close.',
      'Makes more paranormal noises than usual.'], { quiet: true }),
    g('obake', 'Obake', ['EMF', 'ORB', 'UV'], 50, 1.7, [
      'Its prints are sometimes strange, and sometimes missing.',
      'Flickers into another shape during hunts.'], { guaranteed: ['UV'] }),
    g('obambo', 'Obambo', ['DOTS', 'UV', 'WRT'], 65, 1.955, [
      'Swaps between a restless and a calm mood every two minutes.',
      'Calm, it barely hunts and moves slowly.']),
    g('oni', 'Oni', ['DOTS', 'EMF', 'FRZ'], 50, 1.7, [
      'Loud and busy, and shows itself often.',
      'Never appears as mist. Walking into it costs double sanity.'], { activityMul: 1.8, noMist: true }),
    g('onryo', 'Onryo', ['FRZ', 'ORB', 'SPB'], 60, 1.7, [
      'A nearby flame holds it back like a crucifix would.',
      'After snuffing three flames it can hunt at any sanity.']),
    g('phantom', 'Phantom', ['DOTS', 'SPB', 'UV'], 50, 1.7, [
      'Disappears when photographed.',
      'Stays invisible for long stretches while hunting.']),
    g('poltergeist', 'Poltergeist', ['SPB', 'UV', 'WRT'], 50, 1.7, [
      'Throws many things at once.'], { throwMul: 3 }),
    g('raiju', 'Raiju', ['DOTS', 'EMF', 'ORB'], 50, 1.7, [
      'Hunts earlier and runs faster near switched-on electronics.',
      'Scrambles equipment from further away.']),
    g('revenant', 'Revenant', ['FRZ', 'ORB', 'WRT'], 50, 1.0, [
      'Creeps while searching, then charges the moment it notices you.'], { noAccel: true }),
    g('shade', 'Shade', ['EMF', 'FRZ', 'WRT'], 35, 1.7, [
      'Shy: does nothing and will not hunt while you stand in its room.',
      'Only hunts when sanity is very low.'], { activityMul: 0.55 }),
    g('spirit', 'Spirit', ['EMF', 'SPB', 'WRT'], 50, 1.7, [
      'Incense keeps it from hunting for twice as long.'], { incenseBlock: 180 }),
    g('thaye', 'Thaye', ['DOTS', 'ORB', 'WRT'], 75, 2.75, [
      'Wild at first, then ages as you stay near: slower and slower to hunt.'], { noAccel: true }),
    g('mimic', 'The Mimic', ['FRZ', 'SPB', 'UV'], 50, 1.7, [
      'Borrows another ghost\'s habits, changing every half minute to two minutes.',
      'Always shows ghost orbs on top of its evidence.']),
    g('twins', 'The Twins', ['EMF', 'FRZ', 'SPB'], 50, 1.5, [
      'Each hunt is either a little slow or a little fast.',
      'Sometimes two things happen in two places at once.']),
    g('wraith', 'Wraith', ['DOTS', 'EMF', 'SPB'], 50, 1.7, [
      'Never steps in salt.',
      'Can jump right next to an investigator.']),
    g('yokai', 'Yokai', ['DOTS', 'ORB', 'SPB'], 50, 1.7, [
      'Talking in its room angers it into hunting early.',
      'During hunts it only hears voices and held electronics from very close.']),
    g('yurei', 'Yurei', ['DOTS', 'FRZ', 'ORB'], 50, 1.7, [
      'Slams doors shut hard, draining sanity nearby.',
      'Incense keeps it shut in its room for a while.']),

    // ── Original ghosts (the five otherwise unused evidence triples) ──
    g('wisp', 'Wisp', ['EMF', 'FRZ', 'ORB'], 50, 1.7, [
      'With nobody to chase in a hunt, it drifts to the nearest light.',
      'Test: leave a lit flashlight or Firelight far away and hide.'], { original: true }),
    g('echo', 'Echo', ['EMF', 'ORB', 'WRT'], 50, 1.7, [
      'A few seconds after you use a door or switch, it copies you on another one nearby.',
      'Test: flick a switch near a second switch and wait.'], { original: true }),
    g('umbra', 'Umbra', ['DOTS', 'FRZ', 'UV'], 50, 2.0, [
      'Never changes floors while hunting, but runs faster on its own floor.',
      'Test: take the stairs during a hunt.'], { original: true }),
    g('hollow', 'Hollow', ['DOTS', 'FRZ', 'SPB'], 50, 1.7, [
      'Calls out in a teammate\'s voice from a place they are not.',
      'Test: check the truck map against the message.'], { original: true }),
    g('scribe', 'Scribe', ['ORB', 'UV', 'WRT'], 50, 1.7, [
      'Writes only in books nobody (and no camera) is watching, in real words.',
      'Test: keep one book in view and leave another unseen.'], { original: true }),
  ];

  // Null prototype: client-supplied ids like "__proto__" must not look like entries.
  const BY_ID = Object.assign(Object.create(null), Object.fromEntries(LIST.map(x => [x.id, x])));
  return { EVIDENCE, EVIDENCE_NAMES, LIST, BY_ID };
});
