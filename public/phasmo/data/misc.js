/* Weather, phrases, objectives, cursed possessions, tuning and progression tables. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else (root.PH = root.PH || {}).misc = factory();
})(this, function () {
  'use strict';

  const WEATHER = {
    clear_night: { name: 'Clear night', outdoor: 10, moon: 0.12 },
    clear_moon: { name: 'Full moon', outdoor: 9, moon: 0.2 },
    light_rain: { name: 'Light rain', outdoor: 8, moon: 0.08, rain: 0.4 },
    heavy_rain: { name: 'Heavy rain', outdoor: 6, moon: 0.06, rain: 1 },
    light_snow: { name: 'Light snow', outdoor: 2, moon: 0.15, snow: 0.4 },
    heavy_snow: { name: 'Heavy snow', outdoor: -3, moon: 0.13, snow: 1 },
    windy: { name: 'Windy', outdoor: 7, moon: 0.1, wind: 1 },
    blood_moon: { name: 'Blood moon', outdoor: 6, moon: 0.2, red: true, ghostSpeed: 1.15 },
  };
  const BLOOD_MOON_CHANCE = 0.04;

  // Phrase wheel. spirit: answered through the Spirit Box; comm: the ghost may act on it.
  const PHRASES = [
    { id: 'speak', text: 'Can you speak to us?', spirit: true },
    { id: 'where', text: 'Where are you?', spirit: true },
    { id: 'friendly', text: 'Are you friendly?', spirit: true },
    { id: 'old', text: 'How old are you?', spirit: true },
    { id: 'sign', text: 'Give us a sign', comm: 'sign' },
    { id: 'presence', text: 'Show us your presence', comm: 'show' },
    { id: 'open', text: 'Open a door', comm: 'open' },
    { id: 'close', text: 'Close a door', comm: 'close' },
    { id: 'throw', text: 'Throw something', comm: 'throw' },
    { id: 'on', text: 'Turn this on', comm: 'on' },
    { id: 'off', text: 'Turn this off', comm: 'off' },
  ];

  const WRITTEN_WORDS = ['LEAVE', 'COLD', 'BEHIND YOU', 'MINE', 'WHY', 'NOT ALONE', 'STAY', 'HUSH'];

  const OBJECTIVES = {
    event: 'Witness a ghost event',
    photo: 'Photograph the ghost',
    cleanse: 'Cleanse the ghost with incense',
    motion: 'Detect the ghost with a motion sensor',
    prevent: 'Use incense to block hunts before one starts',
    record: 'Capture a sound recording',
    flame: 'Have the ghost blow out a flame',
    escape: 'Survive a hunt',
    salt: 'Get the ghost to walk through salt',
    crucifix: 'Stop a hunt with a crucifix',
    room: 'Mark the ghost room on the truck map',
  };

  const CURSED = {
    mirror: { name: 'Haunted Mirror', icon: '🪞', desc: 'Shows the ghost room while your sanity pays for it.' },
    ouija: { name: 'Ouija Board', icon: '🔤', desc: 'Ask questions. Rudeness is punished.' },
    paw: { name: 'Monkey Paw', icon: '🐾', desc: 'Five wishes, each with a price.' },
    circle: { name: 'Summoning Circle', icon: '⭕', desc: 'Light it to drag the ghost inside.' },
    musicbox: { name: 'Music Box', icon: '🎶', desc: 'The ghost sings along and comes closer.' },
    tarot: { name: 'Tarot Cards', icon: '🃏', desc: 'Ten draws, good or terrible.' },
    voodoo: { name: 'Voodoo Doll', icon: '🧸', desc: 'Every pin forces an interaction.' },
  };

  const OUIJA = [
    { id: 'where', text: 'Where are you?', cost: 25 },
    { id: 'age', text: 'How old are you?', cost: 5 },
    { id: 'died', text: 'How long ago did you die?', cost: 5 },
    { id: 'friendly', text: 'Are you friendly?', cost: 10 },
    { id: 'name', text: 'What is your name?', cost: 5 },
    { id: 'insult', text: 'You are nothing. (provoke)', cost: 10, bad: true },
  ];

  const WISHES = [
    { id: 'see', text: 'I wish to see the ghost' },
    { id: 'safe', text: 'I wish to be safe' },
    { id: 'knowledge', text: 'I wish to know more' },
    { id: 'sanity', text: 'I wish for sanity' },
    { id: 'revive', text: 'I wish my friend back' },
  ];

  const TAROT = [
    { id: 'sun', name: 'The Sun', weight: 5 }, { id: 'moon', name: 'The Moon', weight: 5 },
    { id: 'wheel', name: 'Wheel of Fortune', weight: 20 }, { id: 'tower', name: 'The Tower', weight: 20 },
    { id: 'devil', name: 'The Devil', weight: 10 }, { id: 'death', name: 'Death', weight: 10 },
    { id: 'hermit', name: 'The Hermit', weight: 10 }, { id: 'fool', name: 'The Fool', weight: 17 },
    { id: 'priestess', name: 'High Priestess', weight: 2 }, { id: 'hanged', name: 'The Hanged Man', weight: 1 },
  ];

  const NAMES = {
    male: ['Arthur', 'Walter', 'Elias', 'Harold', 'Victor', 'Simon', 'Oscar', 'Felix', 'Martin', 'Cedric'],
    female: ['Agnes', 'Mabel', 'Edith', 'Clara', 'Ruth', 'Nora', 'Violet', 'Hazel', 'Ivy', 'Martha'],
    last: ['Ashby', 'Crane', 'Holloway', 'Marsh', 'Pryor', 'Sallow', 'Thorne', 'Vale', 'Wexford', 'Yardley'],
  };

  const TUNING = {
    walk: 1.6, sprint: 3.0, crouch: 0.8, radius: 0.28,
    stamina: { max: 100, drain: 22, regen: 9, resume: 25 },
    fov: 100, fovMin: 70, viewRange: 16, awareness: 1.5, hearing: 20,
    reach: 1.7, soloDrain: 0.66, litDrain: 0.3, mateDrain: 0.85, mateRange: 4,
    disconnectGrace: 90, huntCooldown: 25, incenseBlock: 90, huntRollEvery: 4, huntChance: 0.35,
    huntSight: { range: 16, fov: 130 }, hearSprint: 12, hearVoice: 9, hearElectronics: 7,
    accel: 0.05, maxMul: 1.65, decay: 0.011,
  };

  const PROGRESSION = {
    startMoney: 300,
    xpBase: 100, xpStep: 15, // XP from level n to n+1 = xpBase + xpStep * n
    maxLevel: 100,
    payout: {
      correct: 100, objective: 40, survival: 50, video: 6, record: 10, maxPhotos: 6,
      photoValue: { ghost: 25, body: 10, print: 8, bone: 10, interaction: 5, cursed: 8, sink: 5, salt: 8 },
    },
    colors: ['#22d3ee', '#f97316', '#4ade80', '#f472b6'],
  };

  return { WEATHER, BLOOD_MOON_CHANCE, PHRASES, WRITTEN_WORDS, OBJECTIVES, CURSED, OUIJA, WISHES, TAROT, NAMES, TUNING, PROGRESSION };
});
