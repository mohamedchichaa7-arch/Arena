#!/usr/bin/env node
'use strict';
// Map compile step: validates every map (rooms reachable, stairs paired, fuse box and truck present, …).
const path = require('path');
const maps = require(path.join(__dirname, '../public/phasmo/data/maps'));
const { compile } = require(path.join(__dirname, '../public/phasmo/shared/mapc'));

let failed = 0;
for (const spec of maps.LIST) {
  const sections = spec.sections ? spec.sections.length : 1;
  for (let s = 0; s < sections; s++) {
    const m = compile(spec, { section: s });
    const label = spec.sections ? `${spec.id} [${spec.sections[s].name}]` : spec.id;
    const summary = `${m.floors.length} floor(s), ${m.rooms.length} rooms, ${m.doors.length} doors, ${m.floors.reduce((a, f) => a + f.hiding.length, 0)} hiding, ${m.rooms.filter(r => r.ghost).length} ghost rooms`;
    if (m.errors.length) { failed++; console.log(`✗ ${label}: ${summary}`); m.errors.forEach(e => console.log('    ' + e)); }
    else console.log(`✓ ${label}: ${summary}`);
  }
}
process.exit(failed ? 1 : 0);
