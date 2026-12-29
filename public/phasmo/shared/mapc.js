/*
 * Map compiler. Maps are authored as rooms on a 1 m grid (see data/maps.js); walls, doors, windows,
 * light switches, furniture, hiding spots and spawn points are derived here, identically on server and client.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./geom'));
  else (root.PH = root.PH || {}).mapc = factory(root.PH.geom);
})(this, function (G) {
  'use strict';

  const FURNITURE = {
    bed: [2, 1.4, 1], sofa: [2, 0.8, 1], table: [1.4, 0.9, 1], desk: [1.3, 0.7, 1], counter: [2, 0.7, 1],
    shelf: [1.4, 0.45, 1], dresser: [1.2, 0.5, 1], tub: [1.7, 0.8, 1], sink: [0.7, 0.5, 1], toilet: [0.5, 0.7, 1],
    stove: [0.8, 0.7, 1], fridge: [0.8, 0.7, 1], tv: [1.2, 0.35, 1], piano: [1.6, 0.8, 1], bench: [1.6, 0.5, 1],
    crate: [0.9, 0.9, 1], bunk: [2, 1, 1], lockers: [1.6, 0.5, 1], board: [1.8, 0.2, 0], rug: [2, 1.4, 0],
    tree: [0.9, 0.9, 1], car: [2.2, 4, 1], barrel: [0.6, 0.6, 1], pew: [2, 0.6, 1], stall: [1, 1, 1],
    closet: [1.1, 0.7, 1], locker: [0.8, 0.7, 1],
  };
  const PROPS = ['cup', 'book', 'toy', 'can', 'plate', 'bottle', 'frame', 'shoe'];

  function hash(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
    return h >>> 0;
  }
  function rng(seed) {
    return () => {
      seed |= 0; seed = seed + 0x6D2B79F5 | 0;
      let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }

  function compile(spec, options) {
    const opts = options || {};
    const errors = [];
    const rand = rng(hash(spec.id));
    const floorsSpec = spec.floors;
    let W = 0, H = 0;
    for (const f of floorsSpec) for (const r of f.rooms) { W = Math.max(W, r[2] + r[4]); H = Math.max(H, r[3] + r[5]); }
    const rooms = [];
    const roomById = Object.create(null);
    const floors = [];
    const doors = [];

    floorsSpec.forEach((fs, fi) => {
      const grid = new Array(W * H).fill(-1);
      for (const def of fs.rooms) {
        const [id, name, x, y, w, h, o = {}] = def;
        if (roomById[id]) errors.push(`duplicate room id ${id}`);
        const room = {
          idx: rooms.length, id, name, floor: fi, x, y, w, h, outdoor: !!o.o, ghost: o.g !== false && !o.o && !o.truck,
          truck: !!o.truck, furnitureList: o.f || [], hide: o.hide || 0, hideType: o.ht || 'closet', fuse: !!o.fuse,
          cursed: !!o.cursed, color: o.c || null,
        };
        rooms.push(room); roomById[id] = room;
        for (let ty = y; ty < y + h; ty++) for (let tx = x; tx < x + w; tx++) grid[ty * W + tx] = room.idx;
      }
      floors.push({ index: fi, name: fs.name, level: fs.level === undefined ? fi : fs.level, grid, hEdge: new Array(W * (H + 1)).fill(0), vEdge: new Array((W + 1) * H).fill(0), furniture: [], hiding: [], windows: [], fences: [] });
    });

    const at = (f, x, y) => (x < 0 || y < 0 || x >= W || y >= H) ? -1 : floors[f].grid[y * W + x];
    const tiles = {}; // room idx -> tile list
    floors.forEach((fl, fi) => {
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const r = at(fi, x, y);
        if (r >= 0) (tiles[r] = tiles[r] || []).push([x, y]);
      }
    });
    for (const r of rooms) {
      const list = tiles[r.idx] || [];
      if (!list.length) errors.push(`room ${r.id} has no tiles`);
      const cx = list.reduce((a, t) => a + t[0] + 0.5, 0) / (list.length || 1);
      const cy = list.reduce((a, t) => a + t[1] + 0.5, 0) / (list.length || 1);
      let best = list[0] || [r.x, r.y], bd = 1e9;
      for (const t of list) { const d = Math.hypot(t[0] + 0.5 - cx, t[1] + 0.5 - cy); if (d < bd) { bd = d; best = t; } }
      r.cx = best[0] + 0.5; r.cy = best[1] + 0.5; r.area = list.length;
    }

    // Walls: every edge between different rooms (outdoor↔outdoor stays open).
    const WALL = 1, DOOR = 2, WINDOW = 3, FENCE = 4;
    const edgeRooms = (fi, horiz, x, y) => horiz ? [at(fi, x, y - 1), at(fi, x, y)] : [at(fi, x - 1, y), at(fi, x, y)];
    floors.forEach((fl, fi) => {
      for (const horiz of [true, false]) {
        const nx = horiz ? W : W + 1, ny = horiz ? H + 1 : H;
        for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) {
          const [a, b] = edgeRooms(fi, horiz, x, y);
          if (a === b) continue;
          const ra = rooms[a], rb = rooms[b];
          if (ra && rb && ra.outdoor && rb.outdoor) continue;
          if (ra && rb && (ra.truck && rb.outdoor || rb.truck && ra.outdoor)) continue;
          const outside = (!ra && rb && rb.outdoor) || (!rb && ra && ra.outdoor);
          (horiz ? fl.hEdge : fl.vEdge)[y * nx + x] = outside ? FENCE : WALL;
        }
      }
    });

    function sharedEdges(fi, aId, bId) {
      const a = roomById[aId], b = roomById[bId];
      const out = [];
      if (!a || !b) { errors.push(`unknown room in pair ${aId}/${bId}`); return out; }
      for (const horiz of [true, false]) {
        const nx = horiz ? W : W + 1, ny = horiz ? H + 1 : H;
        for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) {
          const [p, q] = edgeRooms(fi, horiz, x, y);
          if ((p === a.idx && q === b.idx) || (p === b.idx && q === a.idx)) out.push({ horiz, x, y });
        }
      }
      return out;
    }
    const setEdge = (fi, e, v) => {
      if (e.horiz) floors[fi].hEdge[e.y * W + e.x] = v;
      else floors[fi].vEdge[e.y * (W + 1) + e.x] = v;
    };
    const pick = (list, offset) => list[Math.min(list.length - 1, Math.max(0, Math.round((list.length - 1) * offset)))];

    floorsSpec.forEach((fs, fi) => {
      for (const [a, b] of fs.open || []) {
        const edges = sharedEdges(fi, a, b);
        if (!edges.length) errors.push(`open ${a}/${b}: rooms not adjacent`);
        for (const e of edges) setEdge(fi, e, 0);
      }
      for (const [a, b, offset = 0.5] of fs.doors || []) {
        const edges = sharedEdges(fi, a, b).filter(e => (e.horiz ? floors[fi].hEdge[e.y * W + e.x] : floors[fi].vEdge[e.y * (W + 1) + e.x]) === WALL);
        if (!edges.length) { errors.push(`door ${a}/${b}: rooms not adjacent`); continue; }
        const e = pick(edges, offset);
        setEdge(fi, e, DOOR);
        const seg = e.horiz ? { x1: e.x, y1: e.y, x2: e.x + 1, y2: e.y } : { x1: e.x, y1: e.y, x2: e.x, y2: e.y + 1 };
        const ra = roomById[a], rb = roomById[b];
        doors.push({
          id: `d${doors.length}`, floor: fi, horiz: e.horiz, x: (seg.x1 + seg.x2) / 2, y: (seg.y1 + seg.y2) / 2,
          // "Exterior" doors (building ↔ front yard) are the ones a hunt locks; camp cabin doors stay usable.
          seg, rooms: [ra.idx, rb.idx], exterior: (ra.id === 'yard' || rb.id === 'yard') && ra.outdoor !== rb.outdoor, locked: false,
        });
      }
      for (const [roomId, side, offset = 0.5] of fs.windows || []) {
        const r = roomById[roomId];
        if (!r) { errors.push(`window: unknown room ${roomId}`); continue; }
        const horiz = side === 'n' || side === 's';
        const list = [];
        const along = horiz ? r.w : r.h;
        for (let i = 0; i < along; i++) {
          const x = horiz ? r.x + i : (side === 'w' ? r.x : r.x + r.w);
          const y = horiz ? (side === 'n' ? r.y : r.y + r.h) : r.y + i;
          const cur = horiz ? floors[fi].hEdge[y * W + x] : floors[fi].vEdge[y * (W + 1) + x];
          if (cur === WALL) list.push({ horiz, x, y });
        }
        if (!list.length) { errors.push(`window ${roomId}/${side}: no wall`); continue; }
        const e = pick(list, offset);
        setEdge(fi, e, WINDOW);
        floors[fi].windows.push({ x: horiz ? e.x + 0.5 : e.x, y: horiz ? e.y : e.y + 0.5, horiz, room: r.idx });
      }
    });

    // Merge unit edges into long segments for fast ray casting.
    function mergeEdges(fl, types) {
      const segs = [];
      for (let y = 0; y <= H; y++) {
        let start = null;
        for (let x = 0; x <= W; x++) {
          const on = x < W && types.includes(fl.hEdge[y * W + x]);
          if (on && start === null) start = x;
          if (!on && start !== null) { segs.push({ x1: start, y1: y, x2: x, y2: y }); start = null; }
        }
      }
      for (let x = 0; x <= W; x++) {
        let start = null;
        for (let y = 0; y <= H; y++) {
          const on = y < H && types.includes(fl.vEdge[y * (W + 1) + x]);
          if (on && start === null) start = y;
          if (!on && start !== null) { segs.push({ x1: x, y1: start, x2: x, y2: y }); start = null; }
        }
      }
      return segs;
    }

    // Stairs
    const stairs = (spec.stairs || []).map(([fa, ax, ay, fb, bx, by], i) => {
      for (const [f, x, y] of [[fa, ax, ay], [fb, bx, by]]) {
        if (!floors[f] || at(f, x, y) < 0) errors.push(`stair ${i} endpoint ${f}:${x},${y} is not on a floor tile`);
      }
      return { id: `st${i}`, a: { floor: fa, x: ax + 0.5, y: ay + 0.5 }, b: { floor: fb, x: bx + 0.5, y: by + 0.5 } };
    });

    // Places that furniture must stay clear of
    const keepClear = [];
    for (const d of doors) keepClear.push({ f: d.floor, x: d.x, y: d.y, r: 1.15 });
    for (const s of stairs) keepClear.push({ f: s.a.floor, x: s.a.x, y: s.a.y, r: 1.3 }, { f: s.b.floor, x: s.b.x, y: s.b.y, r: 1.3 });
    for (const r of rooms) keepClear.push({ f: r.floor, x: r.cx, y: r.cy, r: 0.5 });

    const occupied = [];
    const overlaps = (f, x, y, w, h) =>
      occupied.some(o => o.f === f && x < o.x + o.w + 0.15 && x + w + 0.15 > o.x && y < o.y + o.h + 0.15 && y + h + 0.15 > o.y) ||
      keepClear.some(k => k.f === f && Math.hypot(Math.max(x, Math.min(k.x, x + w)) - k.x, Math.max(y, Math.min(k.y, y + h)) - k.y) < k.r);

    function inRoom(r, x, y, w, h) {
      for (const [px, py] of [[x, y], [x + w, y], [x, y + h], [x + w, y + h]]) {
        const tx = Math.floor(Math.min(W - 0.01, Math.max(0, px - 0.001 * Math.sign(px - (x + w / 2)))));
        const ty = Math.floor(Math.min(H - 0.01, Math.max(0, py - 0.001 * Math.sign(py - (y + h / 2)))));
        if (at(r.floor, tx, ty) !== r.idx) return false;
      }
      return true;
    }

    function placeAgainstWall(r, fw, fh) {
      const m = 0.06;
      const sides = [0, 1, 2, 3].sort(() => rand() - 0.5);
      for (const side of sides) {
        const rotated = side === 1 || side === 3;
        const w = rotated ? fh : fw, h = rotated ? fw : fh;
        if (w + m * 2 > r.w || h + m * 2 > r.h) continue;
        for (let attempt = 0; attempt < 14; attempt++) {
          let x, y, back;
          if (side === 0) { x = r.x + m + rand() * (r.w - w - 2 * m); y = r.y + m; back = 'n'; }
          else if (side === 2) { x = r.x + m + rand() * (r.w - w - 2 * m); y = r.y + r.h - h - m; back = 's'; }
          else if (side === 3) { x = r.x + m; y = r.y + m + rand() * (r.h - h - 2 * m); back = 'w'; }
          else { x = r.x + r.w - w - m; y = r.y + m + rand() * (r.h - h - 2 * m); back = 'e'; }
          if (inRoom(r, x, y, w, h) && !overlaps(r.floor, x, y, w, h)) return { x, y, w, h, back };
        }
      }
      return null;
    }

    const sinks = [], lights = [], switches = [], fuseSpots = [], cursedSpots = [], props = [], lamps = [];
    let hideCount = 0;
    for (const r of rooms) {
      const fl = floors[r.floor];
      // Hiding spots first so they always get a wall
      for (let i = 0; i < r.hide; i++) {
        const [fw, fh] = FURNITURE[r.hideType];
        const p = placeAgainstWall(r, fw, fh);
        if (!p) { errors.push(`no space for hiding spot in ${r.id}`); continue; }
        occupied.push({ f: r.floor, ...p });
        const spot = { id: `h${hideCount++}`, floor: r.floor, room: r.idx, type: r.hideType, x: p.x + p.w / 2, y: p.y + p.h / 2, rect: p };
        fl.hiding.push(spot);
        fl.furniture.push({ type: r.hideType, ...p, solid: true, hideId: spot.id });
      }
      for (const type of r.furnitureList) {
        const spec2 = FURNITURE[type];
        if (!spec2) { errors.push(`unknown furniture ${type}`); continue; }
        const [fw, fh, solid] = spec2;
        let p = null;
        if (type === 'rug') { p = { x: r.cx - 1, y: r.cy - 0.7, w: Math.min(2, r.w - 0.4), h: Math.min(1.4, r.h - 0.4) }; }
        else p = placeAgainstWall(r, fw, fh);
        if (!p) continue;
        if (solid) occupied.push({ f: r.floor, ...p });
        fl.furniture.push({ type, ...p, solid: !!solid });
        if (type === 'sink' || type === 'tub') sinks.push({ floor: r.floor, room: r.idx, x: p.x + p.w / 2, y: p.y + p.h / 2 });
      }
      if (!r.outdoor && !r.truck) {
        lights.push({ id: `l_${r.id}`, floor: r.floor, room: r.idx, x: r.cx, y: r.cy });
        // Switch: just inside the first door of the room, next to the frame.
        const door = doors.find(d => d.rooms.includes(r.idx));
        let sw = { x: r.x + 0.15, y: r.y + r.h / 2 };
        if (door) {
          const inward = (tx, ty) => { const x = Math.floor(tx), y = Math.floor(ty); return at(r.floor, x, y) === r.idx; };
          const cands = door.horiz
            ? [[door.x + 0.75, door.y + 0.14], [door.x - 0.75, door.y + 0.14], [door.x + 0.75, door.y - 0.14], [door.x - 0.75, door.y - 0.14]]
            : [[door.x + 0.14, door.y + 0.75], [door.x + 0.14, door.y - 0.75], [door.x - 0.14, door.y + 0.75], [door.x - 0.14, door.y - 0.75]];
          const c = cands.find(([x, y]) => inward(x, y)) || [r.cx, r.cy];
          sw = { x: c[0], y: c[1] };
        }
        switches.push({ id: `s_${r.id}`, floor: r.floor, room: r.idx, x: sw.x, y: sw.y });
      }
      if (r.fuse) {
        const p = placeAgainstWall(r, 0.6, 0.25);
        if (p) fuseSpots.push({ floor: r.floor, room: r.idx, x: p.x + p.w / 2, y: p.y + p.h / 2 });
        else fuseSpots.push({ floor: r.floor, room: r.idx, x: r.cx, y: r.cy });
      }
      if (r.cursed) cursedSpots.push({ floor: r.floor, room: r.idx, x: r.cx + 0.4, y: r.cy + 0.4 });
      if (!r.truck) {
        const n = r.outdoor ? 2 : Math.min(3, 1 + Math.floor(r.area / 20));
        const list = tiles[r.idx] || [];
        for (let i = 0; i < n && list.length; i++) {
          const t = list[Math.floor(rand() * list.length)];
          props.push({ floor: r.floor, room: r.idx, type: PROPS[Math.floor(rand() * PROPS.length)], x: t[0] + 0.25 + rand() * 0.5, y: t[1] + 0.25 + rand() * 0.5 });
        }
      }
    }

    const truckRoom = rooms.find(r => r.truck);
    if (!truckRoom) errors.push('map has no truck');
    const spawns = [];
    if (truckRoom) for (let i = 0; i < 4; i++) spawns.push({ floor: truckRoom.floor, x: truckRoom.x + 0.6 + (i % 2) * 0.9, y: truckRoom.y + 0.8 + Math.floor(i / 2) * 0.9 });
    for (const spot of spec.lamps || []) lamps.push({ floor: spot[0], x: spot[1], y: spot[2] });

    // Restricted variants: seal the doors leading out of the chosen section.
    let activeRooms = null;
    if (spec.sections) {
      const si = opts.section === undefined || opts.section === null ? 0 : opts.section % spec.sections.length;
      activeRooms = new Set(spec.sections[si].rooms.map(id => (roomById[id] || {}).idx));
      for (const id of spec.sections[si].rooms) if (!roomById[id]) errors.push(`section references unknown room ${id}`);
      for (const r of rooms) if (!activeRooms.has(r.idx) && !r.truck && !r.outdoor) r.ghost = false, r.sealed = true;
      for (const d of doors) if (d.rooms.some(i => rooms[i].sealed)) d.locked = true;
    }

    // Collision/sight segments per floor. Doors are separate so their open state can change.
    for (const fl of floors) {
      fl.walls = mergeEdges(fl, [WALL]);
      fl.glass = mergeEdges(fl, [WINDOW]);
      fl.fenceSegs = mergeEdges(fl, [FENCE]);
    }

    const map = {
      id: spec.id, name: spec.name, size: spec.size, level: spec.level || 0, w: W, h: H,
      rooms, floors, doors, stairs, lights, switches, fuseSpots, cursedSpots, sinks, props, spawns, lamps,
      truck: truckRoom, roomById,
    };
    map.roomAt = (f, x, y) => {
      const i = at(f, Math.floor(x), Math.floor(y));
      return i >= 0 ? rooms[i] : null;
    };
    map.errors = errors.concat(validate(map, activeRooms));
    return map;
  }

  /** Reachability from the truck (doors passable, stairs connect floors). */
  function validate(map, activeRooms) {
    const errors = [];
    if (!map.truck) return errors;
    if (!map.fuseSpots.length) errors.push('no fuse box spawn point');
    if (map.rooms.filter(r => r.ghost).length < 3) errors.push('fewer than three ghost room candidates');
    for (const d of map.doors) if (d.rooms[0] === d.rooms[1]) errors.push(`door ${d.id} joins a room to itself`);
    const W = map.w, H = map.h;
    const seen = map.floors.map(() => new Uint8Array(W * H));
    const sx = Math.floor(map.spawns[0].x), sy = Math.floor(map.spawns[0].y);
    const queue = [[map.spawns[0].floor, sx, sy]];
    seen[map.spawns[0].floor][sy * W + sx] = 1;
    const locked = new Set(map.doors.filter(d => d.locked).map(d => `${d.floor}:${d.horiz ? 'h' : 'v'}:${d.seg.x1}:${d.seg.y1}`));
    while (queue.length) {
      const [f, x, y] = queue.pop();
      const fl = map.floors[f];
      const moves = [
        [x + 1, y, fl.vEdge[y * (W + 1) + x + 1], `${f}:v:${x + 1}:${y}`],
        [x - 1, y, fl.vEdge[y * (W + 1) + x], `${f}:v:${x}:${y}`],
        [x, y + 1, fl.hEdge[(y + 1) * W + x], `${f}:h:${x}:${y + 1}`],
        [x, y - 1, fl.hEdge[y * W + x], `${f}:h:${x}:${y}`],
      ];
      for (const [nx, ny, edge, key] of moves) {
        if (nx < 0 || ny < 0 || nx >= W || ny >= H || fl.grid[ny * W + nx] < 0) continue;
        if (edge === 1 || edge === 3 || edge === 4 || (edge === 2 && locked.has(key))) continue;
        if (!seen[f][ny * W + nx]) { seen[f][ny * W + nx] = 1; queue.push([f, nx, ny]); }
      }
      for (const s of map.stairs) {
        for (const [from, to] of [[s.a, s.b], [s.b, s.a]]) {
          if (from.floor === f && Math.floor(from.x) === x && Math.floor(from.y) === y) {
            const tx = Math.floor(to.x), ty = Math.floor(to.y);
            if (!seen[to.floor][ty * W + tx]) { seen[to.floor][ty * W + tx] = 1; queue.push([to.floor, tx, ty]); }
          }
        }
      }
    }
    for (const r of map.rooms) {
      if (activeRooms && !activeRooms.has(r.idx) && !r.truck && !r.outdoor) continue;
      if (!seen[r.floor][Math.floor(r.cy) * W + Math.floor(r.cx)]) errors.push(`room ${r.id} is unreachable`);
    }
    return errors;
  }

  /** Static + dynamic segments that block movement on a floor, given the current door states. */
  function solidSegments(map, floor, doorOpen) {
    const fl = map.floors[floor];
    const segs = fl.walls.concat(fl.glass, fl.fenceSegs);
    for (const d of map.doors) if (d.floor === floor) segs.push({ ...d.seg, open: !d.locked && !!doorOpen[d.id], door: d.id });
    return segs;
  }
  /** Segments that block sight: windows and fences do not. */
  function sightSegments(map, floor, doorOpen) {
    const segs = map.floors[floor].walls.slice();
    for (const d of map.doors) if (d.floor === floor) segs.push({ ...d.seg, open: !d.locked && !!doorOpen[d.id], door: d.id });
    return segs;
  }
  function geometry(map, floor, doorOpen) {
    return {
      solid: G.buildIndex(solidSegments(map, floor, doorOpen)),
      sight: G.buildIndex(sightSegments(map, floor, doorOpen)),
      rects: map.floors[floor].furniture.filter(f => f.solid && !f.hideId),
    };
  }

  return { compile, geometry, solidSegments, sightSegments, FURNITURE };
});
