# Ghost Hunt (phasmo): notes, adaptations and milestone report

Top-down co-op ghost hunting for Game Arena. Architecture is in [PHASMO_DESIGN.md](PHASMO_DESIGN.md) and
[AGENT_CONTEXT.md](AGENT_CONTEXT.md#11-ghost-hunt-phasmo-module).

## Running and testing

```bash
node server.js                      # real Firebase sign-in, as usual
node scripts/phasmo-dev-server.js   # offline dev server; sign in by setting sessionStorage['arena-token'] = 'dev:<name>'
node scripts/phasmo-validate-maps.js
npm test
```

## Audio

All sounds come from `public/assets/phasmo_audio`. Synthesis is used only where there is no matching file (breathing,
whispers, airball, salt, incense hiss, the voodoo pin) or when a file fails to load.

- **Deploying:** the folder (≈140 MB) is untracked. Commit it (or use Git LFS) or production falls back to synthesis.
- **Licensing:** I don't know where these recordings come from. Make sure you may redistribute them before you
  publish the repo or a public deployment.

## Adaptations and assumptions

### Netcode
- JSON over the platform WebSocket, with no binary or delta compression. World state is resent when it changes, and
  item lists when they change plus twice a second. TCP provides the "reliable events".
- Client prediction replays unacknowledged inputs with the same movement code as the server. The server accepts at most
  30 inputs/s plus a short catch-up burst, so input flooding cannot speed anyone up.
- Other players and the ghost interpolate over about 70 ms rather than a 100 ms jitter buffer.

### Vision and light
- The client draws the visibility polygons. The server culls with a cone plus line-of-sight test (the ghost is sent only
  if seen and lit, within the 1.5 m awareness circle, or hunting within 6 m).
- Sanity below 50% narrows the field of view from 100° to 70° at 0%. Hallucinations below 25% are client-only.
- Dead players get no fog and drift freely (mouse wheel changes floor).

### Controls
- Doors toggle with E. **Hold-and-drag to push doors slowly is not implemented** (it was optional).
- **Stairs:** a pulsing cyan ▲/▼ marker (labelled with where it leads) shows through the dark whenever the stairs are in
  your view. Press **E** within about 2 m for a "Go upstairs / downstairs" prompt, or just walk onto them. They are also
  labelled on the truck map, and a hint appears at the start of any multi-floor contract. Others on the same floor hear
  footsteps on the stairs.
- Browsers will not let a page block Ctrl+W, so **C** is the main crouch key (Ctrl also works).
- The gamepad uses the standard mapping (listed in Settings).

### Journal
- Evidence and ghosts are on one screen. Hovering a ghost lights up its evidence (with a details box: evidence, ★ for
  guaranteed, sanity threshold, speed and tells); hovering an evidence type lights up every ghost that can leave it.
  Clicking a ghost's name pins its details for touch screens. Communication and Media are separate tabs.

### Players and sanity (tunable in `public/phasmo/data/misc.js`)
- Walk 1.6, sprint 3.0, crouch 0.8 m/s. Stamina drains 22/s, regenerates 9/s, and you can sprint again at 25.
- Drain multipliers: lit room ×0.3, each teammate within 4 m ×0.85 (two at most), solo ×0.66, Moroi curse ×1.6.

### Ghost
- Hunts are rolled every 4 s at 35% when sanity is at or below the threshold (Demon 45%, plus 1.2% at any sanity).
- Ghosts path through furniture (they're ghosts) and open doors on their way. The front door locks during hunts.
- Obake shapeshifting is visual. Twins sometimes (60%) interact in a second room at the same moment.
- Aswang remembers a hiding spot used during a hunt and heads there next time.
- Ghost events also fiddle with nearby TVs, pianos, drawers, cars, toilets and fridges (for sound and EMF).

### Evidence
- Following your rule, guaranteed evidence is never hidden, even at 0 evidence (the real game hides it at 0).
- EMF 5: 25% of interactions for EMF ghosts. Spirit Box: a dark room, in range, and some ghosts only answer when you
  are alone. Answers use the recorded words. Ghost Orbs appear only on night-vision feeds.
- Freezing: the favourite room cools toward −7 °C over a couple of minutes.

### Equipment
- Video camera, head gear and held camera render their own night-vision cone, only while someone is watching.
- Parabolic mic: amplified positional playback plus a level meter. Tier III shows distance, bearing and floor.
- The phrase wheel replaces speech and counts as talking (Yokai, Kormos, sound rules).
- Tripod "stability" is not simulated, so Tier III is the same as Tier II apart from price.
- Motion sensor Tier III detects in a 1.5 m circle, flashes, and photographs the ghost if it is visible.
- Sound sensor Tier III turns the 15 m setting into a 20 m directional cone.
- Salt Tier III slows a hunting ghost for 2 s; it is not a physical barrier.
- Photo cameras carry 10 shots. Each subject type pays once per contract; six photos at most count.
- A dropped flashlight stays lit (useful against Wisp).

### Cursed possessions
- The Haunted Mirror reports the ghost room by name and floor rather than rendering a view of it.
- The Summoning Circle needs one flame (match or lighter), not a ring of five Firelights.

### Maps
- 12 original maps plus Training, on a 1 m grid. Walls, doors, switches, furniture and hiding spots are derived from
  room rectangles, identically on server and client, and checked by the validator.
- Restricted variants (Blackmere, Ravenhill, Hollowmere) lock a random section and count as medium.

### Weather
- Seven normal types plus Blood Moon (4% of random rolls, ghost ×1.15). Rain puts out outdoor flames and stops
  non-waterproof igniters outside.

### Difficulty and pay
- Preset rows come from the wiki's Difficulty and Custom Settings page.
- `computePayMultiplier` sums per-setting weights from `data/difficulty.js` into a score, then interpolates through the
  presets' (score, multiplier) points. Every preset is exact; custom values are estimates, capped at ×15.

### Economy and progression (my numbers, all in `data/misc.js`)
- Money = XP = (correct $100 + $40 per objective + photos + video $6 + recordings $10 + survival $50) × multiplier.
- Level n → n+1 takes 100 + 15n XP. New hunters start with $300 and can never lose the last starter item.
- Buying costs the item price; upgrades cost the one-time tier price at the required level.
- Map unlocks: Willow 0; Birchwood, Maple 2; Harrowfield, Stonebrook 4; Lucky Spoon 5; Ravenhill 8; Gull Point 11;
  Pinewatch 13; Cinder Row 15; Blackmere 18; Hollowmere 24. The host's level gates maps and difficulties.
- Cosmetics are limited to the player colour. Profiles live in Firestore `phasmo_profiles` (server-side only).

## Milestone report

| Milestone | Status | Notes |
|---|---|---|
| 1. Architecture note | Done | PHASMO_DESIGN.md, updated to match the code |
| 2. Vertical slice | Done | Willow Court, co-op, cone/fog/lighting, hunts, core equipment |
| 3. All ghosts, evidence, equipment, cursed | Done | 35 ghosts, 21 items × 3 tiers, 7 possessions; gaps listed above |
| 4. Maps, weather, truck, journal, objectives | Done | 12 maps + Training + 3 restricted, 11 objectives |
| 5. Difficulty, custom, multiplier, economy | Done | 9 presets, 3 saved custom presets, live breakdown, shop and sandbox |
| 6. Originals, polish, audio, tutorial, balance, tests | Partial | Originals, audio, tutorial and tests done; **balance not playtested** |

**Missing:** proximity voice (WebRTC, marked stretch), door drag, tripod stability.

Objectives are only offered when the team brought the gear for them. The salt objective can't complete against a
Wraith (which never steps in salt); filtering it out would reveal the type.

**Verified:**
- 35 per-ghost signature tests, data tests, netcode under latency and loss, session and real `server.js` tests.
- A manual two-player browser run: lobby, shop, contract, lighting, equipment, truck, journal and results, at 60 fps
  on Willow Court.

**Not verified:**
- Large-map frame rate and four real players.
- Gamepad hardware.
- The full tutorial played end to end.
- Sound mixing by ear.
