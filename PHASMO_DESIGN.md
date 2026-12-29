# Ghost Hunting Game — Technical Design Document

**Game codename:** `phasmo`  
**Target:** Multiplayer co-op ghost investigation game (1-4 players)  
**Inspired by:** Phasmophobia  
**Date:** 2026-12-29

---

## 1. ARCHITECTURE OVERVIEW

### 1.1 Netcode Model

**Server Authority:** Authoritative server simulation at 30 Hz (33.33ms tick)
- Ghost AI state machine (roaming, interacting, event, hunting)
- Door states, light switches, temperature, fuse box
- Item placements and interactions
- Sanity drain calculations
- Hunt mechanics and kills
- Evidence generation

**Client Prediction:** Players predict their own movement locally, reconcile on server snapshots
- Input sent at up to 60 Hz: `{ seq, moveX, moveY, aimAngle, sprint, crouch, actions }`
- Server authoritative position sent back at 15-20 Hz with sequence numbers
- Client rewinds and replays inputs after last acknowledged sequence

**Snapshot Rate:** 15-20 Hz with interest management
- Only send entities on the same floor as the player
- Only send entities within vision cone + audio range (configurable radius, e.g., 20m)
- Ghost type never sent to client (only visual appearance states)
- Ghost's true position only sent when visible or making sound in range

**Reliable Events:** Via explicit acknowledgment or guaranteed delivery flag
- Door slams, light toggles, EMF spikes
- Ghost sounds (position + floor + type)
- Hunt start/end, kills, deaths
- Photo evaluations, objective completions
- Chat messages

**RNG:** Server-seeded per contract (using mulberry32 pattern from platform)
- Ghost type, name, age, gender
- Favourite room, evidence, interaction timing
- Ghost event types
- Map cursed possession spawns

### 1.2 Vision & Fog of War Rendering

**Client-Side Rendering** (Canvas 2D)

Three rendering passes:
1. **Base layer:** Map tiles (floor, walls, furniture) for current floor only
2. **Lighting layer:** 
   - Start with black overlay covering everything
   - Punch holes for light sources using composite operations
   - Light sources: flashlights (cone), room lights (area), candles, UV, glowsticks, screens
   - Each light source renders as gradient with falloff
3. **Vision cone layer:**
   - Compute visibility polygon from player position + aim angle + FOV
   - Ray casting against wall segments (angular sweep, ~360 rays for smooth edges)
   - Occlusion by walls and closed doors
   - Awareness circle (1.5m radius, very dim) around player for 360° close-range visibility

**Occlusion Algorithm:**
- Precompute wall segments from map data at map load
- Grid-based spatial hash for fast segment queries (10m cells)
- For each light source:
  - Query nearby wall segments
  - Cast rays to form shadow polygons
  - Clip light area by shadow polygons
- Cache visibility polygon when aim angle and position haven't changed significantly

**Map Memory System** (3 lobby settings):
- **Off:** No memory, only current vision
- **Walls only (default):** Faint outline of previously seen walls (alpha 0.15)
- **Full:** Faint memory of all previously explored areas (alpha 0.2)

**Performance Target:** 60 FPS with 4 players on large maps
- Offscreen canvas for fog layer (only redraw when lights change)
- Dirty region tracking for map layer
- Limit ray count based on distance (fewer rays for distant lights)

### 1.3 Data Architecture

**All game data in JSON/TS data files:**
```
public/phasmo-data/
├── ghosts.json          # 35 ghost definitions (30 official + 5 original)
├── equipment.json       # 21 equipment items × 3 tiers
├── maps.json            # 12+ map definitions
├── objectives.json      # Optional objective pool
├── difficulty.json      # 9 presets + multiplier weights
└── cursed.json          # 7 cursed possession definitions
```

**Server Room State Structure:**
```js
room.phasmo = {
  active: true,
  status: 'setup' | 'investigation' | 'ended',
  
  // Contract config
  difficulty: { ...settings },
  mapId: 'suburban_house_1',
  weather: 'clear_night',
  seed: 1234567890,
  
  // Ghost state (NEVER sent to clients)
  ghost: {
    type: 'revenant',
    name: 'Sarah', age: 32, gender: 'female',
    favouriteRoom: 'bedroom',
    evidenceTypes: ['FRZ', 'ORB', 'WRT'],
    position: { x: 15.5, y: 20.3, floor: 1 },
    state: 'roaming' | 'interacting' | 'event' | 'hunting',
    huntCooldownUntil: timestamp,
    lastInteraction: timestamp,
    // State-specific data...
  },
  
  // Player states (server authority)
  players: Map<playerId, {
    position: { x, y, floor },
    aimAngle: radians,
    sanity: 0-100,
    stamina: 0-100,
    inventory: [itemId, itemId, itemId],
    headSlot: itemId | null,
    equipped: 0-3,
    alive: boolean,
    hiding: boolean,
    lastInputSeq: number,
  }>(),
  
  // World state
  doors: Map<doorId, { open: boolean, locked: boolean }>(),
  lights: Map<lightId, boolean>(),
  fuseBox: { on: boolean, floor: 1, position: {x, y} },
  temperature: Map<roomId, celsius>(),
  
  // Placed items
  items: Map<itemInstanceId, {
    type: 'camera' | 'book' | 'sensor' | ...,
    position: { x, y, floor },
    rotation: radians,
    state: { /* item-specific */ },
  }>(),
  
  // Evidence found (clients build journal from this)
  evidenceFound: Set(['EMF', 'SPB']),
  
  // Objectives
  objectives: [
    { type: 'witness_event', complete: false },
    { type: 'photo_ghost', complete: false },
    { type: 'cleanse_incense', complete: false },
  ],
  
  // Timing
  setupEndsAt: timestamp | null,
  contractStartedAt: timestamp,
  
  // Tick state
  tickInterval: setInterval ref,
  lastTick: timestamp,
}
```

**Client State (per player):**
```js
{
  // Predicted local state
  myPosition: { x, y, floor },
  myAimAngle: radians,
  inputBuffer: [{ seq, moveX, moveY, aimAngle, ... }],
  lastAckedSeq: number,
  
  // Synchronized state from server
  otherPlayers: Map<playerId, { ... }>(),
  visibleEntities: Map<entityId, { ... }>(),
  
  // UI state
  inventory: [...],
  sanity: 90,
  stamina: 100,
  journal: { evidenceFound: Set(), ghostGuess: null },
  
  // Rendering caches
  visibilityPolygon: [...points],
  exploredWalls: Set([wallSegmentIds]),
  lightingCanvas: OffscreenCanvas,
}
```

---

## 2. GHOST AI SYSTEM

### 2.1 State Machine (Server Tick @ 30 Hz)

```
Idle/Roaming → Interacting → back to Idle
     ↓
  Event → back to Idle
     ↓
  Hunting → back to Idle (cooldown)
```

**Idle/Roaming:**
- 70% of time in favourite room vicinity
- Roaming frequency setting controls how often it leaves (None/Low/Medium/High → 0/10/30/60% chance per minute)
- Wander speed: 0.5 m/s
- Changing favourite room setting periodically updates the favourite room

**Interacting:**
- Activity level setting controls interaction frequency (Low/Medium/High → 0.3/0.6/1.0 interactions per minute base rate)
- Ghost-specific modifiers (Oni very active, Shade very passive)
- Interactions: doors (open/close/slam), lights (toggle), touch surfaces (EMF + fingerprints), throw items, write in books, D.O.T.S. appearance
- Each interaction generates evidence if applicable

**Ghost Event:**
- Event frequency setting controls rate (Low/Medium/High → 0.2/0.4/0.8 events per minute)
- Types: manifestation (visible ghost), mist form, airball, singing, shadow, flicker
- Each event drains sanity of all players who can see it (10-25% based on event type and distance)
- Cannot occur during hunts

**Hunting:**
- Trigger conditions:
  - Average team sanity ≤ ghost's threshold (from ghost data)
  - Random roll every 10-20 seconds during investigation phase
  - OR special ghost abilities (Demon early hunt, Banshee target-based)
  - OR cursed possession triggered hunt (ignores sanity)
- Blocked by:
  - Setup phase active
  - Hunt cooldown (25s default, Demon 20s)
  - Incense protection (90s, Spirit 180s, Demon 60s)
  - Crucifix in range of hunt initiation point
- Hunt phases:
  - **Grace period:** 0-5s (from difficulty) where ghost cannot kill
  - **Active hunt:** Ghost tracks players, can kill on contact
  - **Duration:** 15-60s based on map size and hunt duration setting
  - **End:** Ghost returns to favourite room, cooldown starts

### 2.2 Hunt Mechanics

**Tracking Logic:**
- **Line of sight:** Forward cone (90°, range 20m), check every tick
  - Ray cast from ghost to player
  - Blocked by walls, closed doors
  - If detected → update last known position, begin acceleration
- **Sound detection:** Players make sound when:
  - Sprinting (30m radius)
  - Talking on voice/text chat (10m radius)
  - Using electronics that make sound (Spirit Box 15m, EMF Reader 10m)
  - Myling has reduced audio range (12m vs 20m standard)
- **Pathfinding:** A* on navmesh grid (1m cells)
  - Ghost opens doors in path (no animation delay)
  - Uses stairs to change floors

**Speed System:**
- Base speed: 1.7 m/s (most ghosts)
- **Line-of-sight acceleration:** When ghost sees a player, speed increases by +6.5% per second, maxing at ~1.65× base (~2.8 m/s) after ~13 seconds
- After losing line of sight, acceleration decays over ~60 seconds
- Ghost-specific speeds override (see roster)
- Special: Revenant (1.0 m/s searching, 3.0 m/s when detected), Deogen (3.0 m/s far, 0.4 m/s close)

**Electronics Interference:**
- All electronics within 10m of ghost flicker/glitch during hunt (Myling 12m, Raiju per map size)
- Flashlights flicker, screens show static, EMF/Spirit Box emit noise

**Kill Mechanic:**
- Contact with ghost during active hunt (after grace period) → instant death
- Death state: player becomes a ghost body (can be photographed), enters spectator mode
- Spectator: free camera, no fog of war, can only chat with other dead players

---

## 3. EVIDENCE SYSTEM

### 3.1 Seven Evidence Types

**EMF Level 5:**
- Trigger: Ghost interaction flagged as "strong" (15% of interactions)
- Detection: EMF Reader within range, reads level 5 (vs 2-4 for normal interactions)
- Lasts 20 seconds at interaction point

**Spirit Box:**
- Trigger: Player in dark room, within ghost's range (3-5m), asks via phrase wheel
- Conditions: Ghost must be alone with player (Yokai exception)
- Response: Audio cue + text popup for player (others can hear if nearby)
- Deogen guaranteed response within 1m with heavy breathing

**Ultraviolet:**
- Trigger: Ghost touches door handle, light switch, window, or walks (footprints)
- Detection: UV light reveals handprint/fingerprint/footprint
- Duration: 15-180s or infinite (from difficulty fingerprint duration setting)
- Obake: 1/6 chance of odd print (6 fingers, 5 fingers instead of 5 normal), 1/6 chance no print at all

**Ghost Orb:**
- Trigger: Passive, always present in ghost room if ghost has this evidence
- Detection: Only visible in night-vision video feeds (camera on tripod, head gear)
- Render: Small floating particle effect, slow movement in room
- The Mimic always adds fake orbs

**Ghost Writing:**
- Trigger: Placed writing book in ghost vicinity, 15-60s delay, 20-60% chance (from book tier + activity level)
- Detection: Scribbles or symbols appear in book
- Range: 3-5m from ghost's current position (from book tier)
- Scribe (original ghost): writes legible words when unobserved

**Freezing Temperatures:**
- Trigger: Ghost's favourite room temperature drops below 0°C over 60-120 seconds
- Detection: Thermometer reading < 0.0°C
- Hantu guaranteed, speeds up in cold
- Temperature simulation: each room starts at 15-20°C, ghost room drops 0.2°C per second

**D.O.T.S. Projector:**
- Trigger: Ghost passes through projection area
- Detection: Silhouette visible in dots (10% chance per pass)
- Goryo: only visible on camera when room empty (special case)
- Render: Distortion/shimmer in dot pattern

### 3.2 Evidence Distribution

- Each ghost shows exactly 3 evidence types (unique combination)
- Evidence hidden by difficulty:
  - Nightmare: hides 1 evidence (not guaranteed evidence)
  - Insanity: hides 2
  - Apocalypse I/II/III: hides 2, 2, 3
- Guaranteed evidence cannot be hidden:
  - Deogen & Moroi: Spirit Box
  - Goryo: D.O.T.S.
  - Hantu: Freezing
  - Obake: UV

---

## 4. PLAYER SYSTEMS

### 4.1 Sanity System

**Drain Rates (per second):**
```
Base rate by map size (before difficulty multiplier):
  Small: 0.09% (setup), 0.12% (investigation)
  Medium: 0.05% (setup), 0.08% (investigation)
  Large: 0.03% (setup), 0.05% (investigation)

Modifiers:
  × Difficulty sanity drain multiplier (0.5 to 2.0)
  × 0.5 if in lit area (room lights on and player in room)
  × 0.75 per nearby teammate within 3m (stacks up to 3 teammates)
  × 0.5 if holding/near active Firelight
  × 0 if in truck

Solo modifier: 0.66× all drain rates
```

**Sanity Events:**
- Ghost event witnessed: -5% to -25% instant
- Cursed possession use: varies by item (-10% to -50%)
- Photo of ghost: -5%
- Hunt nearby: -2% per second while ghost on same floor

**Sanity Restoration:**
- Sanity Medication: +20/30/40% over 10-20s (by tier and difficulty setting)
- Truck safe zone: +1% per 10 seconds while inside

**Sanity Effects (Client Visual):**
- 50-100%: Normal vision
- 25-50%: FOV narrows from 100° to 70°, subtle vignette, screen noise
- 0-25%: Heavy effects, hallucinations (fake ghost silhouettes and sounds, flagged client-side only)

### 4.2 Movement & Stamina

**Movement Speeds:**
```
Walk: 1.6 m/s
Sprint: 3.0 m/s (drains stamina)
Crouch: 0.8 m/s (silent to ghost sound detection)

Difficulty modifiers:
  Player speed setting: 50/75/100/125/150% multiplier
  Sprinting setting: Off / On / Infinite

Stamina:
  Max: 100
  Sprint drain: -10 per second
  Recovery: +8 per second (not sprinting)
  Empty stamina: cannot sprint until ≥20
```

**Hiding:**
- Official hiding spots only (closets, lockers from map data)
- Press E to enter, hides from ghost line of sight
- Exceptions: Deogen always knows position, Aswang teleports to your hiding spot after first hide

### 4.3 Inventory & Equipment

**Slots:**
- 3 main inventory slots
- 1 head slot (Head Gear only)
- Hotkeys 1-4 to select (4 = head slot display)
- G to drop, E to pick up

**Truck Loadout:**
- Before contract, players buy equipment from truck
- Each item has max per contract limit
- Items lost on death if "Lose items and consumables" difficulty setting is On

**Interaction Range:** 2m reach for doors, switches, items

---

## 5. MAPS & WORLD

### 5.1 Map Format (Tiled-style JSON)

```json
{
  "id": "suburban_house_1",
  "name": "Willow Street House",
  "size": "small",
  "floors": [
    {
      "index": 0,
      "name": "Ground Floor",
      "width": 50, "height": 50, "tileSize": 1.0,
      "tiles": [
        { "type": "floor", "rect": [0, 0, 50, 50] },
        // ...
      ],
      "walls": [
        { "x1": 10, "y1": 10, "x2": 10, "y2": 30 },
        // ...
      ],
      "doors": [
        { "id": "d_01", "x": 10, "y": 20, "angle": 0, "startOpen": true },
        // ...
      ],
      "lights": [
        { "id": "l_01", "type": "ceiling", "x": 15, "y": 15, "radius": 5, "room": "living_room" },
        // ...
      ],
      "furniture": [
        { "type": "table", "x": 20, "y": 20, "w": 2, "h": 1, "rotation": 0, "collidable": true },
        // ...
      ],
      "hidingSpots": [
        { "id": "h_01", "x": 12, "y": 25, "type": "closet" },
        // ...
      ]
    },
    { "index": 1, "name": "Upstairs", ... }
  ],
  "stairs": [
    { "floor1": 0, "x1": 25, "y1": 30, "floor2": 1, "x2": 25, "y2": 30 },
    // ...
  ],
  "rooms": [
    { "id": "living_room", "name": "Living Room", "floor": 0, "bounds": [10, 10, 20, 20], "ghostCandidate": true },
    { "id": "bedroom_1", "name": "Master Bedroom", "floor": 1, "bounds": [15, 15, 25, 25], "ghostCandidate": true },
    // ...
  ],
  "spawns": {
    "truck": { "x": 0, "y": 25, "floor": 0 },
    "players": [
      { "x": 1, "y": 25, "floor": 0 },
      // ...
    ],
    "fuseBox": [
      { "x": 5, "y": 10, "floor": 0 },
      { "x": 30, "y": 5, "floor": 1 }
    ],
    "cursedPossessions": [
      { "type": "ouija", "x": 18, "y": 22, "floor": 1 },
      // ...
    ]
  }
}
```

### 5.2 Map Compilation & Validation

**Build step:** `node phasmo-compile-maps.js`
- Validates all maps in `phasmo-data/maps.json`
- Checks:
  - All rooms are reachable via pathfinding
  - Stairs pairs connect properly
  - Every map has truck spawn, player spawns, fuse box options
  - At least 8 ghost candidate rooms
  - Doors reference valid walls
  - Hiding spots have nearby furniture/walls
- Outputs compiled navmesh for each map (preprocessed A*)

### 5.3 Weather System

**Weather types:** clear_night, clear_full_moon, rain_light, rain_heavy, snow_light, snow_heavy, fog, wind
**Blood Moon event:** Special weather, ghosts hunt 20% faster
**Effects:**
- Ambient audio changes
- Outdoor visibility changes
- Some equipment affected (Igniter fails in rain without waterproof tier)

---

## 6. EQUIPMENT IMPLEMENTATION

### 6.1 Core Mechanics

**Tiered System:**
- Each item has 3 tiers (some unlock at high levels)
- Higher tiers: better range, accuracy, speed, or add features
- One-time unlock cost + per-use cost

**Consumables:**
- Crucifix, Firelight, Igniter, Incense, Salt, Sanity Medication
- Lost after use or on death (if difficulty setting enabled)

**Examples:**

**Flashlight (Tier III):**
- Cone angle: 60°, range: 20m, intensity: bright (1.0)
- Battery: infinite (cosmetic only, no drain mechanic for simplicity)
- Render: yellow cone gradient in lighting layer

**EMF Reader (Tier III):**
- Range: 3.5m sphere
- Tracks 3 nearest EMF spots with range/direction/intensity
- UI: radar-style display showing direction arrows + beeping audio
- Server sends EMF events within range

**Spirit Box (Tier III):**
- Range: 5m
- Dual channel (unused, cosmetic)
- Noise filter reduces static (cosmetic)
- Use: Hold left-click + select phrase from wheel
- Server checks conditions → responds if valid

**Video Camera (Tier III):**
- Renders cone view to truck feed
- Quality affects resolution (cosmetic)
- Night vision tint (green monochrome)
- Detects ghost orbs in view (special particle layer)

**D.O.T.S. Projector (Tier III):**
- Motorized scanner (placement rotates over time)
- 7m projection cone
- Dots render as particle field
- Ghost silhouette appears when ghost passes through

### 6.2 Photo Camera Evidence System

**Server-side evaluation:**
- Client takes photo → sends snapshot data (position, aim angle, FOV, floor)
- Server ray casts within that cone at time of photo
- Checks for evidence subjects:
  - Ghost (visible at moment) → +$50, Interaction photo
  - Fingerprint/print on surface → +$20
  - Bone (hidden collectible) → +$30
  - Dead body → +$20
  - Dirty water (sink interaction) → +$20
  - Cursed possession → +$15
- Assigns value, photo saved to journal with timestamp and tag

---

## 7. CURSED POSSESSIONS

All 7 implemented, random spawn points from map data, quantity controlled by difficulty.

**Ouija Board:**
- Interact → question menu (from phrase pool)
- Ghost answers with text + sanity cost (5-25%)
- Bad question (insulting) → triggers hunt, breaks board

**Monkey Paw:**
- 5 wishes available
- Each wish has outcome + side effect
- Examples: "I wish to be safe" → teleport to truck, all lights break

**Haunted Mirror:**
- Hold + look → shows direction to ghost room
- Continuous sanity drain while active (-7% per second)
- Breaks at 0 sanity

**Summoning Circle:**
- Requires 5 Firelights placed in circle
- Activate → ghost appears in circle for 5s, cannot leave
- Photo opportunity, triggers hunt after

**Music Box:**
- Wind up → plays music, ghost sings and walks toward box
- Reveals position via audio
- Ghost aggression increases

**Tarot Cards:**
- Deck of 10 cards, draw random
- Effects: Sun (+25% sanity), Moon (-25% sanity), Death (hunt), Devil (ghost event), Fool (fake card, no effect), etc.

**Voodoo Doll:**
- Each pin forces an interaction at cost of -10% sanity
- 10 pins available
- Last pin triggers hunt

---

## 8. OBJECTIVES & CONTRACT FLOW

### 8.1 Contract Phases

**1. Truck Phase (pre-contract):**
- Host configures difficulty, map, weather
- Players buy equipment from truck shop
- Ready up system
- Host starts contract → all load into map

**2. Setup Phase:**
- Duration: 0-5 minutes (from difficulty)
- Hunts disabled
- Players explore, place equipment, gather initial evidence
- Ghost still interacts and does events

**3. Investigation Phase:**
- Begins after setup timer or first hunt-triggering action
- Hunts enabled based on average sanity
- Full ghost activity

**4. Exit:**
- All living players return to truck, vote to leave
- OR all players dead → auto-end after 30s
- Return to truck, choose ghost type in journal, submit
- Results screen

### 8.2 Objectives

**Main objective:** Identify ghost type (required)

**Optional objectives (3 per contract, random from pool):**
- Witness a ghost event
- Photograph the ghost
- Cleanse the area with incense
- Detect ghost with motion sensor
- Prevent a hunt with incense (before it starts)
- Get a sound recording (Spirit Box or Parabolic Mic)
- Get the ghost to blow out a Firelight
- Escape a hunt (survive while ghost on same floor)
- Get ghost to walk through salt
- Use crucifix to prevent a hunt

Each objective pays bonus ($10-$30)

---

## 9. DIFFICULTY & PROGRESSION

### 9.1 Difficulty System

**9 Presets:** Training, Amateur, Intermediate, Professional, Nightmare, Insanity, Apocalypse I/II/III
- Each preset has ~25 settings (see design doc values)
- Custom difficulty: all settings exposed, live multiplier calculation

**Pay Multiplier:**
- Training: ×0
- Amateur: ×1 (baseline ~$200-400 per contract)
- Intermediate: ×2
- Professional: ×3
- Nightmare: ×4
- Insanity: ×6
- Apocalypse I/II/III: ×6/×10/×15

**Multiplier formula:**
```js
function computePayMultiplier(settings) {
  // Zero multiplier conditions
  if (settings.friendlyGhost || !settings.loseItems || settings.forcedGhost !== 'random') return 0;
  if (settings.infiniteSprint || settings.sanityDrain === 0) return 0;
  
  // Base from starting sanity
  let mult = 1.0;
  mult *= (1 + (100 - settings.startingSanity) / 100); // 0 sanity → ×2
  mult *= settings.sanityDrainSpeed / 100; // 200% drain → ×2
  mult *= settings.ghostSpeed / 100; // 150% speed → ×1.5
  mult *= (101 - settings.playerSpeed) / 100; // 50% player speed → ×1.5
  mult *= (1 + (3 - settings.evidenceGiven) * 0.5); // 0 evidence → ×2.5
  if (!settings.sprinting) mult *= 2;
  if (!settings.flashlights) mult *= 3;
  mult *= (1 + settings.huntDuration * 0.3); // High hunts → ×1.3
  mult *= (1 + (5 - settings.gracePeriod) * 0.1); // 0s grace → ×1.5
  // ... more weight factors
  return Math.round(mult * 10) / 10;
}
```

### 9.2 Progression System

**Player Profile (Firestore: `phasmo_profiles/{uid}`):**
```js
{
  xp: 0,
  level: 0,
  money: 1000, // starting cash
  unlockedTiers: { 'emf': 2, 'flashlight': 3, ... },
  unlockedMaps: ['suburban_1', 'suburban_2', ...],
  unlockedDifficulties: ['amateur', 'intermediate', ...],
  stats: {
    contractsCompleted: 0,
    correctIdentifications: 0,
    ghostsEncountered: { 'spirit': 2, 'revenant': 5, ... },
    deaths: 0,
    photosTaken: 0,
    // ...
  }
}
```

**Leveling:**
- XP = money earned (1:1 ratio)
- XP per level: 100 × level (level 1 → 2 requires 100 XP, level 2 → 3 requires 200 XP)
- Max level: 100 (stretch goal: prestige system)

**Unlocks:**
- Level 0: Training map, small starter house, Tier I basics
- Level 2: Photo Camera, 2 more small maps
- Level 7: Crucifix
- Level 10: Intermediate difficulty, Sound Sensor
- Level 20: Professional difficulty
- ... (see equipment table in requirements)

---

## 10. TECHNICAL CONSTRAINTS & ADAPTATIONS

### 10.1 Top-Down Adaptations from Phasmophobia

| Original (3D FPS) | Our Implementation (Top-Down 2D) |
|---|---|
| Head-mounted camera POV | Cone of vision from player position, mouse-aimed |
| Walk around and look up/down | WASD movement, mouse aim (rotation only), no Z-axis |
| VR hand interactions | Click/key interactions with range checks |
| Voice recognition for Spirit Box | Phrase wheel menu (hold Q, flick direction) |
| 3D audio positional sound | 2D audio panning + distance attenuation + floor muffling |
| EMF reader direction lights | Radar-style UI with direction arrows |
| Ghost model with animations | Top-down sprite/silhouette with rotation |
| Room lighting (3D shadows) | 2D composite lighting with gradient falloffs |
| Hide behind furniture | Official hiding spots only (closets, lockers) |
| Photo subjects in 3D space | 2D cone cast at time of photo |

### 10.2 Network Optimization

**Interest Management:**
- Server maintains per-player "interest set" (entities to send)
- Each tick, rebuild interest set:
  - All entities on player's floor
  - Within 30m radius (audio range)
  - OR in visibility polygon (more expensive, check less frequently)
- Diff interest sets, only send add/remove deltas

**Snapshot Compression:**
- Delta compression vs last sent state
- Position quantization (1cm precision = ±50m range in 16 bits)
- Angle quantization (0.5° precision = 720 steps in 10 bits)

**Event Batching:**
- Collect events during tick, send one message per player per tick
- Format: `{ type: 'phasmo-tick', seq, snapshot: {...}, events: [...] }`

### 10.3 Rendering Optimization

**Canvas Layers:**
1. **Static layer** (map base): Redraw only on floor change or pan
2. **Lighting layer** (offscreen): Redraw when lights change (door open/close, switch toggle)
3. **Entity layer** (players, ghost, items): Redraw every frame
4. **Vision overlay**: Redraw when player moves or aims significantly
5. **UI layer**: HUD, inventory, always on top

**Dirty Regions:**
- Track bounding boxes of changed entities
- Only redraw affected regions on entity layer

**LOD (Level of Detail):**
- Distant lights: render as simple circle, no gradient
- Distant furniture: skip rendering if not in vision cone

---

## 11. MILESTONE BREAKDOWN

### Milestone 1: Vertical Slice (MVP)
**Goal:** Playable demo with core loop

**Deliverables:**
- One small two-floor map (Willow Street House: ground floor, upstairs, basement stairs)
- 2 players max
- Player movement (WASD, mouse aim, sprint, crouch)
- Vision cone + lighting system (flashlight only)
- Sanity drain system (dark = drain, lit = safe)
- 8 ghosts: Spirit, Revenant, Demon, Hantu, Mare, Banshee, Wraith, Shade
- Core equipment: Flashlight, EMF Reader, Spirit Box, UV Light, Thermometer, Video Camera, Writing Book, D.O.T.S.
- Evidence system: all 7 types functional
- Hunt system: basic AI with pathfinding, speed, kills
- Truck journal: evidence checkboxes, ghost list, guess submission
- Results screen: correct/incorrect, money/XP (placeholder progression)
- Difficulty: Amateur only (baseline settings)

**Acceptance:**
- Two players can join, explore map, find evidence, identify ghost, survive/die in hunts
- Vision cone occludes walls properly
- Lighting feels atmospheric
- Hunts are tense and functional

---

### Milestone 2: Full Ghost Roster + Equipment
**Goal:** All 35 ghosts, all 21 equipment items × 3 tiers, all cursed possessions

**Deliverables:**
- 30 official ghosts implemented with all special behaviors
- 5 original ghosts with unique identifiable mechanics
- All 21 equipment types
- Tier system unlocks (UI only, full progression in M5)
- All 7 cursed possessions functional
- Equipment: Crucifix, Incense, Salt, Firelight, Igniter, Sanity Medication, Head Gear, Motion Sensor, Sound Sensor, Parabolic Mic, Photo Camera, Sound Recorder, Tripod
- Evidence system fully tuned per ghost

**Acceptance:**
- All 35 ghosts spawn correctly and show correct evidence
- Each ghost's special behavior is demonstrable
- Original 5 ghosts have clear identification tests
- All equipment works and tiers add value

---

### Milestone 3: All Maps + Weather + Truck + Objectives
**Goal:** 12+ maps, weather, truck system, objectives

**Deliverables:**
- 12 maps: 4 small (2 floors), 4 medium (2-3 floors), 4 large (3-4 floors)
- Map types: 3 suburban houses, 2 farmhouses, diner, camp (outdoor + cabins), lighthouse, prison, school, asylum, hospital
- 2 restricted variants (sections of large maps)
- Weather system: 8 weather types, Blood Moon event
- Truck interior UI: journal, video feeds, sensor screens, sanity monitor, activity monitor, map
- Objective system: 10 optional objectives, 3 chosen per contract
- Map memory setting (Off/Walls/Full)

**Acceptance:**
- All maps are playable and navigable
- Truck feeds show camera views correctly
- Objectives trigger and complete
- Weather affects ambiance

---

### Milestone 4: Difficulty System + Custom Settings + Reward Multiplier
**Goal:** 9 difficulty presets, full custom difficulty editor, live multiplier

**Deliverables:**
- 9 difficulty presets fully implemented with correct values
- Custom difficulty UI: 25+ settings exposed
- Save custom presets (up to 3 per player profile)
- Reward multiplier formula calibrated to match preset values
- Multiplier breakdown tooltip
- Difficulty affects all systems (sanity drain, hunt length, evidence hiding, etc.)

**Acceptance:**
- All 9 presets play correctly
- Custom difficulty live updates multiplier
- Extreme settings work (0 sanity start, no flashlights, etc.)
- Training mode pays ×0, Apocalypse III pays ×15

---

### Milestone 5: Progression + Economy + Full Loop
**Goal:** Leveling, money, unlocks, persistent profiles

**Deliverables:**
- Firestore profile system
- XP and leveling (100 levels)
- Money economy: contract payouts, equipment costs
- Unlock system: maps, difficulties, equipment tiers unlock by level
- Contract payout formula with photo bonuses, objectives
- Leaderboard integration (contracts completed, highest level)
- Sandbox mode toggle (unlock everything, no progression)

**Acceptance:**
- Players earn money and XP per contract
- Unlocks gate content appropriately
- Economy is balanced (can unlock tier II by level ~20, tier III by ~50)
- Sandbox mode works for friend groups

---

### Milestone 6: Polish + Audio + Tutorial + Tests
**Goal:** Production-ready quality

**Deliverables:**
- Tutorial map: guided walkthrough of all systems (5-10 minutes)
- Full audio pass: ambient sounds, ghost sounds, equipment sounds, hunt music
- Procedural audio for all sounds (Web Audio API)
- Positional 2D audio with floor muffling
- Visual polish: particle effects (breath, rain, dust), animations (door swing, light flicker)
- Accessibility: brightness, flicker intensity, colorblind mode, subtitles, no-jumpscare mode
- Balance pass: sanity drain rates, hunt speeds, ghost frequencies
- Headless test suite: all 35 ghosts signature tests, evidence uniqueness, multiplier formula
- Network stress test: 4 players, 100ms latency, packet loss

**Acceptance:**
- Tutorial teaches all systems effectively
- Audio is atmospheric and functional
- Game is accessible
- All automated tests pass
- Netcode handles latency gracefully

---

## 12. OPEN QUESTIONS & DECISIONS

### Q1: Proximity Voice Chat
**Decision:** Mark as stretch goal, design chat layer to plug in later.
- Core: text chat (team radio) + phrase wheel
- Stretch: WebRTC proximity voice with volume falloff and wall muffling

### Q2: Canvas 2D vs WebGL
**Decision:** Canvas 2D for MVP, evaluate WebGL if performance issues arise.
- Canvas 2D pros: simpler, platform-consistent, good enough for 2D top-down
- WebGL pros: better performance for complex lighting

### Q3: Ghost Orb Rendering
**Decision:** Client-side particle system, only visible in night-vision video feeds.
- Render particles on separate canvas layer
- Apply green monochrome filter to simulate night vision
- Only render when player is watching a feed showing that room

### Q4: Navmesh Complexity
**Decision:** 1m grid-based navmesh, precomputed at map compilation.
- Each cell: walkable/unwalkable flag
- A* pathfinding on grid
- Ghost ignores doors (opens them instantly)
- Simple, fast, good enough for 2D top-down

### Q5: Hit Registration During Hunt
**Decision:** Server-side circle collision (ghost position + 0.5m radius vs player position).
- Check every server tick during hunt (30 Hz)
- Grace period prevents kills for first 0-5 seconds
- Client prediction can cause perceived misses (reconcile on death event)

### Q6: Evidence Cheating Prevention
**Decision:** Ghost type never sent to client, evidence generation server-authoritative.
- Server flags interactions as "gives EMF 5" or "leaves fingerprint"
- Client only knows "EMF 5 detected here" after checking with reader
- Journal state derived from evidence found, not from ghost type

### Q7: Reconnection Support
**Decision:** 90-second disconnect grace period (like Bluff Rummy pattern).
- On disconnect: keep player avatar, mark as disconnected
- Items stay in inventory (don't drop)
- If reconnect within 90s: resume from disconnected state
- After 90s: treat as dead, drop items

---

## 13. PLATFORM INTEGRATION CHECKLIST

- [ ] Add `'phasmo'` to `VALID_GAMES` in server.js
- [ ] Add `'phasmo'` to `WIN_INCREMENT_GAMES` (wins tracked per contract completion)
- [ ] Add `'/phasmo': '/phasmo.html'` to `ROUTES`
- [ ] Add to create-room type ternary
- [ ] Add max players (4) to create-room max ternary
- [ ] Add lock check in join-room (lock during investigation phase)
- [ ] Add cleanup in removeFromRoom + hasActiveGame
- [ ] Add message handlers: `phasmo-start`, `phasmo-input`, `phasmo-action`, `phasmo-chat`, `phasmo-leave`, `phasmo-submit-journal`
- [ ] Add to lobby.html: game picker card, leaderboard tab, gameTypeSelect option
- [ ] Add to lobby.js: room icon, LB_SUBTITLES entry
- [ ] Create `phasmo.html`, `phasmo.css`, `phasmo.js`
- [ ] Create `phasmo-data/` directory with all JSON data files
- [ ] Create `phasmo-compile-maps.js` build script

---

## 14. FILE STRUCTURE

```
public/
├── phasmo.html                 # Main game page
├── phasmo.css                  # Styles
├── phasmo.js                   # Client game logic (~3000 lines estimated)
├── phasmo-data/
│   ├── ghosts.json            # 35 ghost definitions
│   ├── equipment.json         # 21 items × 3 tiers
│   ├── maps.json              # 12+ map definitions
│   ├── objectives.json        # Objective pool
│   ├── difficulty.json        # Presets + multiplier weights
│   └── cursed.json            # 7 cursed possessions
├── phasmo-render.js           # Rendering engine (vision cone, lighting) (~800 lines)
└── phasmo-audio.js            # Audio system (procedural sounds) (~400 lines)

server.js:
  # ~1500 lines of phasmo server logic added:
  - Game state management
  - 30 Hz tick loop
  - Ghost AI state machine
  - Hunt mechanics
  - Evidence generation
  - Input handling and reconciliation
  - Snapshot serialization

phasmo-compile-maps.js         # Build script for map validation & navmesh

PHASMO_DESIGN.md               # This file
PHASMO_TOPDOWN_NOTES.md        # Adaptation notes (created during implementation)
```

---

## 15. RENDERING DETAILS

### 15.1 Coordinate System
- Origin (0, 0) = top-left of map
- Units: meters (1 unit = 1 meter)
- Player position: float (x, y, floor)
- Rotation: radians, 0 = right, π/2 = down, π = left, 3π/2 = up

### 15.2 Camera
- Follow player position (center on screen)
- Zoom: fixed (show ~20m × 15m area)
- Pan: smooth lerp (0.15 factor)

### 15.3 Lighting Composite Operations
```js
// Pseudo-code for lighting layer:
ctx.fillStyle = 'black';
ctx.fillRect(0, 0, width, height); // Start fully dark

ctx.globalCompositeOperation = 'destination-out'; // Punch holes
for (let light of lights) {
  drawLightGradient(light); // Radial gradient, transparent center → opaque edge
}

ctx.globalCompositeOperation = 'source-over'; // Reset
```

### 15.4 Vision Cone Algorithm
```js
function computeVisionPolygon(playerX, playerY, aimAngle, fov, range, walls) {
  const rays = [];
  const angleStart = aimAngle - fov / 2;
  const angleEnd = aimAngle + fov / 2;
  const angleStep = fov / 180; // ~180 rays for smooth cone
  
  for (let angle = angleStart; angle <= angleEnd; angle += angleStep) {
    const ray = castRay(playerX, playerY, angle, range, walls);
    rays.push(ray.endPoint);
  }
  
  // Add awareness circle (small 360° around player)
  const awareRadius = 1.5; // meters
  for (let a = 0; a < Math.PI * 2; a += Math.PI / 12) {
    rays.push({
      x: playerX + Math.cos(a) * awareRadius,
      y: playerY + Math.sin(a) * awareRadius,
    });
  }
  
  return rays; // Render as filled polygon
}

function castRay(x, y, angle, maxDist, walls) {
  let minDist = maxDist;
  let hitPoint = {
    x: x + Math.cos(angle) * maxDist,
    y: y + Math.sin(angle) * maxDist,
  };
  
  for (let wall of walls) {
    const intersection = rayLineIntersection(x, y, angle, maxDist, wall);
    if (intersection && intersection.dist < minDist) {
      minDist = intersection.dist;
      hitPoint = intersection.point;
    }
  }
  
  return { endPoint: hitPoint, dist: minDist };
}
```

---

## 16. PERFORMANCE BUDGET

| System | Target | Method |
|---|---|---|
| Client FPS | 60 | Offscreen canvases, dirty regions, LOD |
| Server tick | 30 Hz (33ms) | Optimized ghost AI, spatial hash for collisions |
| Input latency | <50ms | Client prediction, 60 Hz input send rate |
| Snapshot rate | 15-20 Hz | Interest management, delta compression |
| Max players per room | 4 | Hard limit |
| Max rooms on server | 50 | No limit enforced, but test at scale |
| Vision cone compute | <5ms | Spatial hash for wall queries, cached rays |
| Pathfinding (A*) | <10ms | 1m grid, precomputed navmesh, A* with early exit |

---

## NOTES & ASSUMPTIONS

1. **Phasmophobia wiki as source of truth:** All ghost behaviors, evidence, hunt mechanics, and difficulty values come from fextralife wiki as of 2026-12-29.

2. **Top-down = simplified 3D:** We lose some ambiance (3D rooms, looking around corners) but gain clarity (see whole room, tactical overview).

3. **Mouse-aimed cone is core:** This is what makes it feel like Phasmophobia despite being top-down. You aim your vision and flashlight with the mouse, not your movement direction.

4. **No external assets needed:** All audio procedural (Web Audio API), all visuals drawn (Canvas 2D), all maps data-driven (JSON).

5. **Solo play is supported:** Sanity drain rates adjusted, difficulty presets work solo, but co-op is the intended experience.

6. **Training mode for onboarding:** Essential for teaching complex systems. Must be well-paced and cover all equipment.

7. **Economy is forgiving:** Players should unlock new content steadily. Avoid grind. Sandbox mode for friends who just want to play.

8. **Original ghosts must be identifiable:** Each of the 5 original ghosts needs a cheap, reliable test that distinguishes it from all 30 official ghosts. This is critical for game balance.

9. **Netcode is the hardest part:** Client prediction, reconciliation, interest management, and lag compensation are complex. Test extensively with latency.

10. **Milestone 1 is the risk:** If the vertical slice doesn't feel good (vision cone, lighting, hunts), the rest won't save it. Prioritize feel over features in M1.

---

**End of Design Document**
