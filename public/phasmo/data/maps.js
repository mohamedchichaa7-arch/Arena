/*
 * Original map layouts (1 tile = 1 m). Room: [id, name, x, y, w, h, {o:outdoor, truck, f:[furniture], hide, ht, fuse, cursed, g:false}]
 * Later rooms paint over earlier ones. doors: [a, b, position 0..1 along the shared wall]; stairs: [floorA,x,y, floorB,x,y].
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else (root.PH = root.PH || {}).maps = factory();
})(this, function () {
  'use strict';
  const R = (id, name, x, y, w, h, o) => [id, name, x, y, w, h, o || {}];
  const yard = (w, h, extra) => R('yard', 'Front Yard', 0, 0, w, h, Object.assign({ o: true }, extra));
  const truck = (x, y) => R('truck', 'Truck', x, y, 3, 5, { truck: true });
  const MAPS = [];

  // ───────── Training ─────────
  MAPS.push({
    id: 'training', name: 'Training House', size: 'small', level: 0,
    floors: [{
      name: 'Ground Floor',
      rooms: [
        yard(18, 14), truck(0, 4),
        R('t_hall', 'Entry Hall', 6, 4, 4, 6, { f: ['dresser'], fuse: true }),
        R('t_study', 'Study', 10, 2, 6, 5, { f: ['desk', 'shelf'], cursed: true }),
        R('t_bed', 'Bedroom', 10, 7, 6, 5, { f: ['bed', 'dresser'], hide: 1 }),
        R('t_bath', 'Washroom', 6, 10, 4, 2, { f: ['sink'] }),
      ],
      doors: [['yard', 't_hall'], ['t_hall', 't_study'], ['t_hall', 't_bed'], ['t_hall', 't_bath']],
      windows: [['t_study', 'n'], ['t_study', 'e'], ['t_bed', 'e']],
    }],
  });

  // ───────── Small ─────────
  MAPS.push({
    id: 'willow_court', name: '12 Willow Court', size: 'small', level: 0,
    floors: [
      {
        name: 'Ground Floor',
        rooms: [
          yard(23, 17), truck(1, 5),
          R('living', 'Living Room', 6, 2, 6, 6, { f: ['sofa', 'tv', 'table', 'rug'], cursed: true }),
          R('kitchen', 'Kitchen', 12, 2, 8, 5, { f: ['counter', 'counter', 'stove', 'fridge', 'sink', 'table'] }),
          R('hall', 'Hallway', 12, 7, 3, 7, { f: ['dresser'] }),
          R('dining', 'Dining Room', 15, 7, 5, 7, { f: ['table', 'shelf', 'piano'], hide: 1 }),
          R('den', 'Den', 6, 8, 6, 6, { f: ['desk', 'shelf', 'sofa'], fuse: true, hide: 1 }),
        ],
        doors: [['yard', 'living'], ['living', 'hall'], ['hall', 'den', 0.4], ['living', 'kitchen', 0.3], ['kitchen', 'dining', 0.7], ['hall', 'dining', 0.6], ['kitchen', 'hall'], ['den', 'yard', 0.2]],
        windows: [['living', 'n'], ['living', 'w', 0.8], ['kitchen', 'n'], ['kitchen', 'e'], ['dining', 'e'], ['dining', 's'], ['den', 's'], ['den', 'w']],
      },
      {
        name: 'Upstairs',
        rooms: [
          R('landing', 'Landing', 12, 7, 3, 7),
          R('master', 'Master Bedroom', 6, 2, 6, 7, { f: ['bed', 'dresser', 'rug'], hide: 1, cursed: true }),
          R('bathroom', 'Bathroom', 6, 9, 6, 5, { f: ['tub', 'sink', 'toilet'] }),
          R('bedroom', 'Kids Room', 12, 2, 8, 5, { f: ['bunk', 'desk', 'crate'], hide: 1 }),
          R('nursery', 'Nursery', 15, 7, 5, 7, { f: ['dresser', 'crate', 'shelf'], fuse: true }),
        ],
        doors: [['landing', 'master'], ['landing', 'bathroom'], ['landing', 'bedroom'], ['landing', 'nursery', 0.3], ['master', 'bathroom']],
        windows: [['master', 'n'], ['master', 'w'], ['bedroom', 'n'], ['bedroom', 'e'], ['nursery', 'e'], ['bathroom', 's']],
      },
    ],
    stairs: [[0, 12, 12, 1, 12, 12]],
  });

  MAPS.push({
    id: 'birchwood_lane', name: '4 Birchwood Lane', size: 'small', level: 2,
    floors: [
      {
        name: 'Ground Floor',
        rooms: [
          yard(25, 17), truck(1, 7),
          R('living', 'Living Room', 6, 3, 7, 6, { f: ['sofa', 'tv', 'shelf', 'rug'], cursed: true }),
          R('kitchen', 'Kitchen', 13, 3, 5, 6, { f: ['counter', 'stove', 'fridge', 'sink'] }),
          R('garage', 'Garage', 18, 3, 5, 11, { f: ['car', 'shelf', 'crate', 'barrel'], fuse: true, hide: 1, ht: 'locker' }),
          R('hall', 'Hallway', 6, 9, 12, 2, {}),
          R('bed1', 'Blue Bedroom', 6, 11, 5, 4, { f: ['bed', 'dresser'], hide: 1 }),
          R('bath', 'Bathroom', 11, 11, 3, 4, { f: ['tub', 'sink', 'toilet'] }),
          R('bed2', 'Green Bedroom', 14, 11, 4, 4, { f: ['bed', 'desk'], hide: 1, cursed: true }),
        ],
        doors: [['yard', 'living'], ['living', 'kitchen'], ['living', 'hall', 0.2], ['kitchen', 'garage', 0.3], ['hall', 'garage'], ['hall', 'bed1'], ['hall', 'bath'], ['hall', 'bed2'], ['garage', 'yard', 0.95]],
        windows: [['living', 'n'], ['living', 'w'], ['kitchen', 'n'], ['bed1', 's'], ['bed2', 's'], ['bed1', 'w']],
      },
      {
        name: 'Basement', level: -1,
        rooms: [
          R('boiler', 'Boiler Room', 6, 7, 6, 7, { f: ['barrel', 'barrel', 'crate'], fuse: true }),
          R('cellar', 'Cellar Hall', 12, 9, 6, 3, {}),
          R('storage', 'Storage', 12, 12, 9, 4, { f: ['shelf', 'shelf', 'crate', 'crate'], hide: 1, ht: 'locker', cursed: true }),
          R('workshop', 'Workshop', 18, 7, 5, 5, { f: ['desk', 'bench', 'crate'] }),
          R('laundry', 'Laundry', 12, 6, 6, 3, { f: ['sink', 'fridge'] }),
        ],
        doors: [['cellar', 'boiler'], ['cellar', 'storage'], ['cellar', 'workshop'], ['cellar', 'laundry']],
      },
    ],
    stairs: [[0, 16, 9, 1, 16, 10]],
  });

  MAPS.push({
    id: 'maple_ridge', name: '31 Maple Ridge', size: 'small', level: 2,
    floors: [
      {
        name: 'Ground Floor',
        rooms: [
          yard(22, 17), truck(1, 6),
          R('foyer', 'Foyer', 6, 6, 4, 5, { f: ['dresser'] }),
          R('lounge', 'Lounge', 10, 2, 9, 6, { f: ['sofa', 'sofa', 'tv', 'table', 'piano'], cursed: true }),
          R('kitchen', 'Kitchen', 10, 8, 5, 7, { f: ['counter', 'counter', 'stove', 'fridge', 'sink'] }),
          R('dining', 'Dining Room', 15, 8, 4, 7, { f: ['table', 'shelf'], hide: 1 }),
          R('cloak', 'Cloakroom', 6, 11, 4, 4, { f: ['toilet', 'sink'], fuse: true }),
        ],
        doors: [['yard', 'foyer'], ['foyer', 'lounge'], ['foyer', 'kitchen', 0.3], ['foyer', 'cloak'], ['kitchen', 'dining'], ['lounge', 'dining', 0.6], ['dining', 'yard', 0.9]],
        windows: [['lounge', 'n', 0.2], ['lounge', 'n', 0.8], ['lounge', 'e'], ['dining', 'e'], ['kitchen', 's'], ['foyer', 'n']],
      },
      {
        name: 'Upstairs',
        rooms: [
          R('up_hall', 'Upper Hall', 6, 6, 9, 3),
          R('master', 'Master Suite', 15, 2, 4, 9, { f: ['bed', 'dresser', 'desk'], hide: 1 }),
          R('ensuite', 'En Suite', 15, 11, 4, 4, { f: ['tub', 'sink', 'toilet'] }),
          R('study', 'Study', 6, 2, 5, 4, { f: ['desk', 'shelf', 'shelf'], cursed: true }),
          R('sewing', 'Sewing Room', 11, 2, 4, 4, { f: ['desk', 'crate'] }),
          R('guest', 'Guest Room', 6, 9, 9, 6, { f: ['bed', 'bed', 'dresser', 'rug'], hide: 1 }),
        ],
        doors: [['up_hall', 'master'], ['up_hall', 'study'], ['up_hall', 'sewing'], ['up_hall', 'guest', 0.4], ['master', 'ensuite']],
        windows: [['study', 'n'], ['sewing', 'n'], ['master', 'e'], ['guest', 's'], ['guest', 'w']],
      },
      {
        name: 'Basement', level: -1,
        rooms: [
          R('b_stair', 'Basement Landing', 6, 6, 4, 5),
          R('rec', 'Rec Room', 10, 4, 9, 7, { f: ['sofa', 'table', 'tv', 'shelf'], cursed: true }),
          R('furnace', 'Furnace Room', 6, 11, 6, 4, { f: ['barrel', 'barrel', 'crate'], fuse: true }),
          R('pantry', 'Root Pantry', 12, 11, 7, 4, { f: ['shelf', 'shelf', 'crate'], hide: 1, ht: 'locker' }),
        ],
        doors: [['b_stair', 'rec'], ['b_stair', 'furnace'], ['rec', 'pantry']],
      },
    ],
    stairs: [[0, 7, 7, 1, 7, 7], [0, 8, 9, 2, 8, 9]],
  });

  MAPS.push({
    id: 'gull_point', name: 'Gull Point Light', size: 'small', level: 11,
    floors: [
      {
        name: 'Keeper\'s House',
        rooms: [
          yard(24, 18, { c: '#26343a' }), truck(1, 7),
          R('galley', 'Galley', 7, 4, 5, 5, { f: ['counter', 'stove', 'sink'] }),
          R('parlor', 'Parlor', 12, 4, 6, 5, { f: ['sofa', 'table', 'shelf'], cursed: true }),
          R('tower0', 'Tower Base', 18, 4, 4, 4, { f: ['barrel'] }),
          R('quarters', 'Keeper\'s Quarters', 7, 9, 7, 5, { f: ['bed', 'desk', 'dresser'], hide: 1 }),
          R('oilstore', 'Oil Store', 14, 9, 4, 5, { f: ['barrel', 'barrel', 'crate'], fuse: true, hide: 1, ht: 'locker' }),
        ],
        doors: [['yard', 'galley'], ['galley', 'parlor'], ['parlor', 'tower0', 0.7], ['galley', 'quarters'], ['parlor', 'oilstore'], ['oilstore', 'yard', 0.8]],
        windows: [['galley', 'n'], ['parlor', 'n'], ['quarters', 's'], ['quarters', 'w'], ['tower0', 'e']],
      },
      {
        name: 'Watch Floor',
        rooms: [
          R('bunks', 'Bunk Loft', 10, 4, 8, 5, { f: ['bunk', 'bunk', 'crate'], hide: 1, ht: 'locker' }),
          R('watch', 'Watch Room', 18, 4, 4, 4, { f: ['desk'], cursed: true }),
        ],
        doors: [['bunks', 'watch']],
        windows: [['watch', 'e'], ['watch', 'n'], ['bunks', 'n']],
      },
      {
        name: 'Lantern',
        rooms: [
          R('gallery', 'Gallery', 16, 2, 8, 8, { o: true }),
          R('lantern', 'Lantern Room', 18, 4, 4, 4, { f: ['barrel'] }),
        ],
        doors: [['lantern', 'gallery', 0.5]],
        windows: [['lantern', 'n'], ['lantern', 'e'], ['lantern', 's']],
      },
    ],
    stairs: [[0, 21, 4, 1, 21, 4], [1, 18, 7, 2, 18, 7]],
  });

  // ───────── Medium ─────────
  MAPS.push({
    id: 'harrowfield', name: 'Harrowfield Farmhouse', size: 'medium', level: 4,
    floors: [
      {
        name: 'Ground Floor',
        rooms: [
          yard(34, 24, { c: '#22301f' }), truck(1, 9),
          R('porch', 'Porch', 7, 9, 3, 6, { o: true }),
          R('parlor', 'Parlor', 10, 4, 7, 8, { f: ['sofa', 'table', 'piano', 'rug'], cursed: true }),
          R('farmkitchen', 'Farm Kitchen', 17, 4, 9, 7, { f: ['counter', 'counter', 'stove', 'sink', 'table', 'fridge'] }),
          R('mudroom', 'Mud Room', 26, 4, 4, 7, { f: ['bench', 'locker'], hide: 1, ht: 'locker' }),
          R('corridor', 'Corridor', 17, 11, 13, 3),
          R('office', 'Farm Office', 10, 12, 7, 8, { f: ['desk', 'shelf', 'crate'], fuse: true }),
          R('pantry', 'Pantry', 17, 14, 5, 6, { f: ['shelf', 'shelf', 'crate'] }),
          R('dining', 'Long Dining Room', 22, 14, 8, 6, { f: ['table', 'table', 'dresser'], hide: 1 }),
          R('barn', 'Barn', 12, 0, 10, 3, { f: ['crate', 'barrel', 'barrel'], g: false, hide: 1, ht: 'locker' }),
        ],
        doors: [['porch', 'parlor'], ['parlor', 'farmkitchen'], ['farmkitchen', 'mudroom'], ['farmkitchen', 'corridor', 0.3], ['parlor', 'office', 0.5], ['corridor', 'pantry'], ['corridor', 'dining', 0.4], ['office', 'corridor'], ['mudroom', 'yard', 0.2], ['barn', 'yard', 0.5], ['pantry', 'dining']],
        windows: [['parlor', 'n'], ['parlor', 'w', 0.2], ['farmkitchen', 'n'], ['dining', 's'], ['dining', 'e'], ['office', 's'], ['office', 'w'], ['mudroom', 'e']],
        open: [],
      },
      {
        name: 'Upstairs',
        rooms: [
          R('gallery', 'Gallery Hall', 14, 10, 16, 3),
          R('bed_north', 'North Bedroom', 10, 4, 7, 6, { f: ['bed', 'dresser'], hide: 1 }),
          R('bed_child', 'Child\'s Room', 17, 4, 6, 6, { f: ['bed', 'crate', 'shelf'], cursed: true }),
          R('bed_east', 'East Bedroom', 23, 4, 7, 6, { f: ['bed', 'desk', 'dresser'], hide: 1 }),
          R('washroom', 'Washroom', 10, 10, 4, 6, { f: ['tub', 'sink', 'toilet'] }),
          R('linen', 'Linen Room', 14, 13, 6, 5, { f: ['shelf', 'shelf'] }),
          R('loft', 'Seed Loft', 20, 13, 10, 5, { f: ['crate', 'crate', 'barrel'], hide: 1, ht: 'locker' }),
        ],
        doors: [['gallery', 'bed_north'], ['gallery', 'bed_child'], ['gallery', 'bed_east'], ['gallery', 'washroom'], ['gallery', 'linen'], ['gallery', 'loft', 0.4]],
        windows: [['bed_north', 'n'], ['bed_child', 'n'], ['bed_east', 'n'], ['bed_east', 'e'], ['loft', 's'], ['washroom', 'w']],
      },
      {
        name: 'Cellar', level: -1,
        rooms: [
          R('c_main', 'Cellar', 17, 8, 8, 8, { f: ['barrel', 'barrel', 'crate', 'shelf'], cursed: true }),
          R('c_coal', 'Coal Store', 25, 8, 5, 8, { f: ['crate', 'crate'], hide: 1, ht: 'locker' }),
          R('c_wine', 'Wine Vault', 10, 8, 7, 5, { f: ['shelf', 'shelf', 'barrel'] }),
          R('c_pump', 'Pump Room', 10, 13, 7, 5, { f: ['barrel', 'sink'], fuse: true }),
        ],
        doors: [['c_main', 'c_coal'], ['c_main', 'c_wine'], ['c_main', 'c_pump'], ['c_wine', 'c_pump']],
      },
    ],
    stairs: [[0, 28, 12, 1, 28, 11], [0, 19, 12, 2, 19, 12]],
    lamps: [[0, 8, 6], [0, 20, 22]],
  });

  MAPS.push({
    id: 'stonebrook', name: 'Stonebrook Farm', size: 'medium', level: 4,
    floors: [
      {
        name: 'Ground Floor',
        rooms: [
          yard(34, 24, { c: '#2a2e22' }), truck(1, 10),
          R('hearth', 'Hearth Room', 9, 6, 9, 9, { f: ['sofa', 'sofa', 'table', 'shelf', 'rug'], cursed: true }),
          R('s_kitchen', 'Kitchen', 18, 6, 7, 5, { f: ['counter', 'stove', 'sink', 'fridge'] }),
          R('s_hall', 'Hall', 18, 11, 7, 4),
          R('weaving', 'Weaving Room', 25, 6, 6, 9, { f: ['desk', 'desk', 'crate', 'shelf'], hide: 1 }),
          R('s_bed', 'Old Bedroom', 9, 15, 7, 5, { f: ['bed', 'dresser'], hide: 1 }),
          R('s_bath', 'Washhouse', 16, 15, 5, 5, { f: ['tub', 'sink'] }),
          R('s_bed2', 'Hired Hand\'s Room', 21, 15, 10, 5, { f: ['bunk', 'dresser', 'crate'], hide: 1 }),
          R('stables', 'Stables', 10, 0, 12, 4, { f: ['stall', 'stall', 'stall', 'barrel', 'crate'], hide: 1, ht: 'locker' }),
          R('silo', 'Silo Shed', 26, 0, 6, 4, { f: ['barrel', 'barrel'], fuse: true }),
        ],
        doors: [['yard', 'hearth'], ['hearth', 's_kitchen'], ['hearth', 's_hall', 0.5], ['s_kitchen', 's_hall'], ['s_hall', 'weaving'], ['hearth', 's_bed'], ['s_hall', 's_bath', 0.1], ['s_hall', 's_bed2'], ['stables', 'yard', 0.3], ['silo', 'yard'], ['weaving', 'yard', 0.1]],
        windows: [['hearth', 'n'], ['hearth', 'w'], ['s_kitchen', 'n'], ['weaving', 'e'], ['s_bed', 's'], ['s_bed2', 's'], ['stables', 's', 0.8]],
      },
      {
        name: 'Cellar', level: -1,
        rooms: [
          R('s_cellar', 'Cheese Cellar', 14, 8, 8, 8, { f: ['shelf', 'shelf', 'barrel', 'crate'], cursed: true }),
          R('s_cold', 'Cold Room', 22, 8, 6, 8, { f: ['crate', 'crate', 'shelf'], hide: 1, ht: 'locker' }),
          R('s_boiler', 'Boiler Nook', 9, 8, 5, 8, { f: ['barrel', 'barrel'], fuse: true }),
          R('s_tunnel', 'Drain Tunnel', 14, 16, 14, 2, {}),
        ],
        doors: [['s_cellar', 's_cold'], ['s_cellar', 's_boiler'], ['s_cellar', 's_tunnel'], ['s_cold', 's_tunnel']],
      },
    ],
    stairs: [[0, 23, 12, 1, 20, 12]],
    lamps: [[0, 8, 4], [0, 24, 22]],
  });

  MAPS.push({
    id: 'lucky_spoon', name: 'Lucky Spoon Diner', size: 'small', level: 5,
    floors: [
      {
        name: 'Diner',
        rooms: [
          yard(28, 20, { c: '#25252a' }), truck(1, 8),
          R('floor_diner', 'Dining Floor', 7, 3, 11, 10, { f: ['table', 'table', 'table', 'bench', 'bench', 'counter'], cursed: true }),
          R('counterarea', 'Service Counter', 18, 3, 3, 10, { f: ['counter', 'counter'] }),
          R('grill', 'Grill Kitchen', 21, 3, 6, 7, { f: ['stove', 'stove', 'fridge', 'sink', 'counter'] }),
          R('walkin', 'Walk-in Freezer', 21, 10, 6, 3, { f: ['shelf'], hide: 1, ht: 'locker' }),
          R('restroom', 'Restrooms', 7, 13, 6, 4, { f: ['toilet', 'toilet', 'sink'] }),
          R('backhall', 'Back Corridor', 13, 13, 8, 2),
          R('d_office', 'Manager\'s Office', 21, 13, 6, 4, { f: ['desk', 'locker', 'shelf'], hide: 1, fuse: true }),
          R('breakroom', 'Break Room', 13, 15, 8, 3, { f: ['table', 'locker'], hide: 1, ht: 'locker' }),
        ],
        doors: [['yard', 'floor_diner', 0.5], ['floor_diner', 'counterarea', 0.8], ['counterarea', 'grill'], ['grill', 'walkin'], ['floor_diner', 'restroom'], ['floor_diner', 'backhall'], ['backhall', 'd_office'], ['backhall', 'breakroom'], ['grill', 'yard', 0.2]],
        windows: [['floor_diner', 'n', 0.2], ['floor_diner', 'n', 0.8], ['floor_diner', 'w', 0.2], ['floor_diner', 'w', 0.8], ['grill', 'e'], ['d_office', 'e']],
        open: [],
      },
      {
        name: 'Basement', level: -1,
        rooms: [
          R('d_store', 'Dry Storage', 13, 9, 8, 6, { f: ['shelf', 'shelf', 'crate', 'crate'], cursed: true }),
          R('d_boiler', 'Utility Room', 21, 9, 6, 6, { f: ['barrel', 'barrel'], fuse: true, hide: 1, ht: 'locker' }),
          R('d_freezer', 'Old Meat Locker', 7, 9, 6, 6, { f: ['crate'], hide: 1, ht: 'locker' }),
        ],
        doors: [['d_store', 'd_boiler'], ['d_store', 'd_freezer']],
      },
    ],
    stairs: [[0, 19, 13, 1, 19, 10]],
  });

  const campRooms = [
    R('grounds', 'Camp Grounds', 0, 0, 40, 30, { o: true, fuse: true, cursed: true, f: ['tree', 'tree', 'tree', 'tree', 'bench', 'bench', 'barrel', 'tree', 'tree', 'tree'] }),
    truck(1, 12),
    R('cabin_a', 'Otter Cabin', 8, 2, 7, 6, { f: ['bunk', 'bunk', 'dresser'], hide: 1 }),
    R('cabin_b', 'Fox Cabin', 19, 2, 7, 6, { f: ['bunk', 'bunk', 'desk'], hide: 1 }),
    R('cabin_c', 'Owl Cabin', 30, 4, 7, 6, { f: ['bunk', 'bunk', 'crate'], hide: 1, cursed: true }),
    R('mess', 'Mess Hall', 13, 13, 10, 8, { f: ['table', 'table', 'table', 'bench', 'stove', 'fridge'] }),
    R('office_camp', 'Ranger Office', 29, 16, 6, 5, { f: ['desk', 'locker'], hide: 1, fuse: true }),
    R('showers', 'Shower Block', 8, 23, 8, 5, { f: ['sink', 'sink', 'toilet', 'tub'] }),
    R('boathouse', 'Boathouse', 30, 24, 8, 5, { f: ['crate', 'barrel', 'barrel', 'shelf'], hide: 1, ht: 'locker' }),
    R('tent', 'Story Circle Tent', 19, 24, 6, 5, { f: ['bench', 'crate'] }),
  ];
  MAPS.push({
    id: 'pinewatch', name: 'Camp Pinewatch', size: 'medium', level: 13,
    floors: [{
      name: 'Camp',
      rooms: campRooms,
      doors: [['cabin_a', 'grounds', 0.6], ['cabin_b', 'grounds', 0.6], ['cabin_c', 'grounds', 0.7], ['mess', 'grounds', 0.15], ['mess', 'grounds', 0.6], ['office_camp', 'grounds', 0.3], ['showers', 'grounds', 0.1], ['boathouse', 'grounds', 0.2], ['tent', 'grounds', 0.1]],
      windows: [['cabin_a', 'n'], ['cabin_b', 'n'], ['cabin_c', 'e'], ['mess', 'n'], ['mess', 'e'], ['office_camp', 'w']],
    }],
    lamps: [[0, 6, 14], [0, 18, 10], [0, 26, 14], [0, 24, 22], [0, 34, 13]],
  });

  MAPS.push({
    id: 'cinder_row', name: '9 Cinder Row', size: 'medium', level: 15,
    floors: [
      {
        name: 'Ground Floor',
        rooms: [
          yard(28, 22), truck(1, 8),
          R('r_entry', 'Entry', 7, 8, 5, 4, { f: ['dresser'] }),
          R('r_gallery', 'Portrait Gallery', 12, 8, 12, 4, { f: ['bench', 'dresser'] }),
          R('r_drawing', 'Drawing Room', 7, 2, 10, 6, { f: ['sofa', 'sofa', 'piano', 'table', 'rug'], cursed: true }),
          R('r_library', 'Library', 17, 2, 7, 6, { f: ['shelf', 'shelf', 'shelf', 'desk'], hide: 1 }),
          R('r_kitchen', 'Kitchen', 7, 12, 8, 7, { f: ['counter', 'counter', 'stove', 'sink', 'fridge'] }),
          R('r_dining', 'Dining Hall', 15, 12, 9, 7, { f: ['table', 'table', 'dresser', 'shelf'], hide: 1 }),
        ],
        doors: [['yard', 'r_entry'], ['r_entry', 'r_gallery'], ['r_drawing', 'r_entry'], ['r_drawing', 'r_library'], ['r_library', 'r_gallery', 0.6], ['r_gallery', 'r_dining', 0.6], ['r_entry', 'r_kitchen'], ['r_kitchen', 'r_dining'], ['r_kitchen', 'yard', 0.2]],
        windows: [['r_drawing', 'n'], ['r_drawing', 'w'], ['r_library', 'n'], ['r_library', 'e'], ['r_dining', 's'], ['r_kitchen', 's']],
      },
      {
        name: 'Bedroom Floor',
        rooms: [
          R('r_up', 'Upper Corridor', 7, 8, 17, 4),
          R('r_master', 'Master Chamber', 7, 2, 9, 6, { f: ['bed', 'dresser', 'dresser', 'rug'], hide: 1, cursed: true }),
          R('r_bath', 'Marble Bath', 16, 2, 4, 6, { f: ['tub', 'sink', 'toilet'] }),
          R('r_blue', 'Blue Room', 20, 2, 4, 6, { f: ['bed', 'desk'] }),
          R('r_red', 'Red Room', 7, 12, 8, 7, { f: ['bed', 'dresser', 'desk'], hide: 1 }),
          R('r_music', 'Music Room', 15, 12, 9, 7, { f: ['piano', 'shelf', 'sofa'], fuse: true }),
        ],
        doors: [['r_up', 'r_master'], ['r_up', 'r_bath'], ['r_up', 'r_blue'], ['r_up', 'r_red'], ['r_up', 'r_music'], ['r_master', 'r_bath']],
        windows: [['r_master', 'n'], ['r_master', 'w'], ['r_blue', 'e'], ['r_red', 'w'], ['r_red', 's'], ['r_music', 's']],
      },
      {
        name: 'Attic',
        rooms: [
          R('r_attic', 'Attic', 9, 6, 10, 8, { f: ['crate', 'crate', 'crate', 'shelf', 'dresser'], hide: 1, cursed: true }),
          R('r_servant', 'Servant\'s Room', 19, 6, 5, 8, { f: ['bunk', 'locker'], hide: 1, ht: 'locker', fuse: true }),
        ],
        doors: [['r_attic', 'r_servant']],
        windows: [['r_attic', 'n'], ['r_attic', 's'], ['r_servant', 'e']],
      },
    ],
    stairs: [[0, 22, 9, 1, 22, 9], [1, 13, 10, 2, 13, 10]],
  });

  // ───────── Large ─────────
  const cells = (prefix, name, n, x, y, w, h, side) => {
    const rooms = [], doors = [];
    for (let i = 0; i < n; i++) {
      const id = `${prefix}${i + 1}`;
      rooms.push(R(id, `${name} ${i + 1}`, x + i * w, y, w, h, { f: ['bunk', 'toilet'], hide: i % 3 === 1 ? 1 : 0, ht: 'locker' }));
      doors.push([id, side, 0.5]);
    }
    return { rooms, doors };
  };
  const blockA = cells('cell_a', 'Cell A', 7, 10, 2, 4, 4, 'spine');
  const blockB = cells('cell_b', 'Cell B', 7, 10, 10, 4, 4, 'spine');
  const blockC = cells('cell_c', 'Cell C', 7, 10, 2, 4, 4, 'walk');
  const prison = {
    id: 'blackmere', name: 'Blackmere Penitentiary', size: 'large', level: 18,
    floors: [
      {
        name: 'Ground Floor',
        rooms: [
          yard(50, 34, { c: '#2b2b30' }), truck(1, 6),
          R('intake', 'Intake', 6, 2, 4, 12, { f: ['desk', 'locker', 'bench'], fuse: true }),
          R('spine', 'Block A Walkway', 10, 6, 28, 4),
          ...blockA.rooms, ...blockB.rooms,
          R('guard', 'Guard Station', 38, 2, 6, 12, { f: ['desk', 'desk', 'locker', 'locker'], hide: 1, ht: 'locker', cursed: true }),
          R('p_hall', 'South Hall', 6, 14, 38, 3),
          R('canteen', 'Canteen', 6, 17, 14, 10, { f: ['table', 'table', 'table', 'table', 'bench', 'bench'] }),
          R('p_kitchen', 'Prison Kitchen', 20, 17, 8, 10, { f: ['stove', 'stove', 'sink', 'fridge', 'counter'] }),
          R('laundry_p', 'Laundry', 28, 17, 8, 10, { f: ['barrel', 'barrel', 'sink', 'shelf'], hide: 1, ht: 'locker' }),
          R('infirmary', 'Infirmary', 36, 17, 8, 10, { f: ['bed', 'bed', 'shelf', 'sink'], hide: 1, ht: 'locker', cursed: true }),
        ],
        doors: [['yard', 'intake'], ['intake', 'spine'], ['spine', 'guard'], ...blockA.doors, ...blockB.doors, ['intake', 'p_hall'], ['guard', 'p_hall'], ['p_hall', 'canteen'], ['p_hall', 'p_kitchen'], ['p_hall', 'laundry_p'], ['p_hall', 'infirmary'], ['canteen', 'p_kitchen'], ['infirmary', 'yard', 0.8]],
        windows: [['intake', 'w', 0.9], ['canteen', 's'], ['canteen', 'w'], ['infirmary', 'e'], ['guard', 'e']],
      },
      {
        name: 'Upper Tier',
        rooms: [
          R('walk', 'Block C Walkway', 10, 6, 28, 4),
          ...blockC.rooms,
          R('warden', 'Warden\'s Office', 10, 10, 8, 7, { f: ['desk', 'shelf', 'sofa', 'rug'], cursed: true, hide: 1 }),
          R('records', 'Records', 18, 10, 8, 7, { f: ['shelf', 'shelf', 'shelf', 'desk'], fuse: true }),
          R('chapel', 'Chapel', 26, 10, 12, 7, { f: ['pew', 'pew', 'pew', 'table'] }),
          R('solitary', 'Solitary', 38, 2, 6, 8, { f: ['bunk'], hide: 1, ht: 'locker' }),
        ],
        doors: [...blockC.doors, ['walk', 'warden'], ['walk', 'records'], ['walk', 'chapel'], ['walk', 'solitary']],
        windows: [['warden', 's'], ['chapel', 's'], ['chapel', 'e']],
      },
    ],
    stairs: [[0, 10, 8, 1, 10, 8], [0, 40, 12, 1, 37, 8]],
    lamps: [[0, 4, 4], [0, 25, 31], [0, 47, 17]],
  };
  MAPS.push(prison);

  const classrooms = (prefix, label, n, x, y, w, h, side) => {
    const rooms = [], doors = [];
    for (let i = 0; i < n; i++) {
      const id = `${prefix}${i + 1}`;
      rooms.push(R(id, `${label} ${i + 1}`, x + i * w, y, w, h, { f: ['desk', 'desk', 'desk', 'desk', 'board', 'shelf'], hide: i % 2 === 0 ? 1 : 0, ht: 'locker', cursed: i === 2 }));
      doors.push([id, side, 0.3]);
    }
    return { rooms, doors };
  };
  const g1 = classrooms('c1_', 'Room 1', 4, 8, 2, 9, 8, 'hall1');
  const g2 = classrooms('c2_', 'Room 2', 4, 8, 2, 9, 8, 'hall2');
  const g3 = classrooms('c3_', 'Room 3', 4, 8, 2, 9, 8, 'hall3');
  const school = {
    id: 'ravenhill', name: 'Ravenhill High School', size: 'large', level: 8,
    floors: [
      {
        name: 'Ground Floor',
        rooms: [
          yard(48, 34), truck(1, 11),
          ...g1.rooms,
          R('hall1', 'Main Corridor', 8, 10, 36, 4, { f: ['lockers', 'lockers', 'lockers', 'bench'] }),
          R('lobby_s', 'School Lobby', 8, 14, 8, 8, { f: ['bench', 'board'], fuse: true }),
          R('gym', 'Gymnasium', 16, 14, 16, 14, { f: ['bench', 'bench', 'crate', 'crate', 'lockers'], hide: 1, ht: 'locker' }),
          R('cafeteria', 'Cafeteria', 32, 14, 12, 14, { f: ['table', 'table', 'table', 'table', 'counter', 'fridge', 'sink'] }),
          R('toilets1', 'Washrooms', 8, 22, 8, 6, { f: ['toilet', 'toilet', 'sink', 'sink'] }),
        ],
        doors: [['yard', 'lobby_s'], ['lobby_s', 'hall1'], ...g1.doors, ['hall1', 'gym', 0.2], ['hall1', 'gym', 0.8], ['hall1', 'cafeteria'], ['lobby_s', 'toilets1'], ['cafeteria', 'yard', 0.85], ['gym', 'yard', 0.5]],
        windows: [['c1_1', 'n'], ['c1_2', 'n'], ['c1_3', 'n'], ['c1_4', 'n'], ['gym', 's'], ['cafeteria', 'e'], ['c1_1', 'w']],
      },
      {
        name: 'Second Floor',
        rooms: [
          ...g2.rooms,
          R('hall2', 'Science Corridor', 8, 10, 36, 4, { f: ['lockers', 'lockers', 'lockers'] }),
          R('lab', 'Chemistry Lab', 8, 14, 12, 9, { f: ['counter', 'counter', 'counter', 'sink', 'shelf'], cursed: true }),
          R('library_s', 'Library', 20, 14, 16, 9, { f: ['shelf', 'shelf', 'shelf', 'shelf', 'desk', 'desk'], hide: 1, ht: 'locker' }),
          R('staff', 'Staff Room', 36, 14, 8, 9, { f: ['sofa', 'table', 'fridge', 'sink'], fuse: true }),
        ],
        doors: [...g2.doors, ['hall2', 'lab'], ['hall2', 'library_s'], ['hall2', 'staff']],
        windows: [['c2_1', 'n'], ['c2_2', 'n'], ['c2_3', 'n'], ['c2_4', 'n'], ['lab', 's'], ['library_s', 's'], ['staff', 'e']],
      },
      {
        name: 'Third Floor',
        rooms: [
          ...g3.rooms,
          R('hall3', 'Arts Corridor', 8, 10, 36, 4, { f: ['lockers', 'bench'] }),
          R('artroom', 'Art Studio', 8, 14, 12, 9, { f: ['desk', 'desk', 'crate', 'shelf', 'sink'] }),
          R('musicroom', 'Music Room', 20, 14, 12, 9, { f: ['piano', 'bench', 'shelf'], hide: 1, ht: 'locker', cursed: true }),
          R('principal', 'Principal\'s Office', 32, 14, 12, 9, { f: ['desk', 'sofa', 'shelf', 'rug'], fuse: true, hide: 1 }),
        ],
        doors: [...g3.doors, ['hall3', 'artroom'], ['hall3', 'musicroom'], ['hall3', 'principal']],
        windows: [['c3_1', 'n'], ['c3_3', 'n'], ['artroom', 's'], ['musicroom', 's'], ['principal', 'e']],
      },
    ],
    stairs: [[0, 9, 11, 1, 9, 11], [1, 42, 12, 2, 42, 12]],
    lamps: [[0, 4, 4], [0, 4, 28], [0, 46, 30]],
  };
  MAPS.push(school);

  const wards = (prefix, label, n, x, y, w, h, side, furn) => {
    const rooms = [], doors = [];
    for (let i = 0; i < n; i++) {
      const id = `${prefix}${i + 1}`;
      rooms.push(R(id, `${label} ${i + 1}`, x + i * w, y, w, h, { f: furn, hide: i % 2 === 1 ? 1 : 0, ht: 'locker', cursed: i === 3 }));
      doors.push([id, side, 0.5]);
    }
    return { rooms, doors };
  };
  const wN = wards('wn', 'North Ward', 6, 8, 3, 6, 6, 'a_hall', ['bed', 'bed', 'dresser']);
  const wS = wards('ws', 'South Ward', 6, 8, 13, 6, 6, 'a_hall', ['bed', 'sink']);
  const wP = wards('pc', 'Padded Cell', 8, 8, 3, 5, 5, 'a2_hall', ['bunk']);
  const wT = wards('th', 'Treatment Room', 5, 8, 12, 8, 7, 'a2_hall', ['bed', 'shelf', 'sink']);
  const wD = wards('dr', 'Dormitory', 4, 8, 3, 9, 7, 'a3_hall', ['bunk', 'bunk', 'bunk', 'dresser']);
  const asylum = {
    id: 'hollowmere', name: 'Hollowmere Asylum', size: 'large', level: 24,
    floors: [
      {
        name: 'Ground Floor',
        rooms: [
          yard(52, 34, { c: '#232a26' }), truck(1, 9),
          ...wN.rooms, ...wS.rooms,
          R('a_hall', 'Ward Corridor', 8, 9, 36, 4, {}),
          R('reception', 'Reception', 44, 3, 6, 16, { f: ['desk', 'bench', 'bench', 'shelf'], fuse: true }),
          R('a_cafe', 'Day Room', 8, 19, 18, 9, { f: ['table', 'table', 'sofa', 'sofa', 'tv', 'piano'], cursed: true }),
          R('a_wash', 'Hydrotherapy', 26, 19, 18, 9, { f: ['tub', 'tub', 'tub', 'sink', 'sink'], hide: 1, ht: 'locker' }),
        ],
        doors: [['yard', 'a_hall'], ...wN.doors, ...wS.doors, ['a_hall', 'reception'], ['ws1', 'a_cafe'], ['ws3', 'a_cafe'], ['ws4', 'a_wash'], ['ws6', 'a_wash'], ['a_cafe', 'a_wash'], ['reception', 'yard', 0.9]],
        windows: [['wn1', 'n'], ['wn3', 'n'], ['wn5', 'n'], ['a_cafe', 's'], ['a_wash', 's'], ['reception', 'e']],
      },
      {
        name: 'Second Floor',
        rooms: [
          ...wP.rooms,
          R('a2_hall', 'Restraint Corridor', 8, 8, 40, 4, {}),
          ...wT.rooms,
        ],
        doors: [...wP.doors, ...wT.doors],
        windows: [['th1', 's'], ['th3', 's'], ['th5', 's']],
      },
      {
        name: 'Third Floor',
        rooms: [
          ...wD.rooms,
          R('a3_hall', 'Dormitory Corridor', 8, 10, 36, 4),
          R('director', 'Director\'s Office', 8, 14, 12, 8, { f: ['desk', 'shelf', 'shelf', 'sofa', 'rug'], hide: 1, cursed: true }),
          R('archive', 'Patient Archive', 20, 14, 14, 8, { f: ['shelf', 'shelf', 'shelf', 'shelf', 'crate'], fuse: true }),
          R('obs', 'Observatory', 34, 14, 10, 8, { f: ['desk', 'crate'] }),
        ],
        doors: [...wD.doors, ['a3_hall', 'director'], ['a3_hall', 'archive'], ['a3_hall', 'obs']],
        windows: [['dr1', 'n'], ['dr2', 'n'], ['dr3', 'n'], ['director', 's'], ['obs', 'e']],
      },
      {
        name: 'Basement', level: -1,
        rooms: [
          R('morgue', 'Morgue', 8, 6, 14, 9, { f: ['table', 'table', 'table', 'lockers'], cursed: true, hide: 1, ht: 'locker' }),
          R('b_corr', 'Service Tunnel', 8, 15, 36, 3),
          R('boilers', 'Boiler Hall', 22, 6, 14, 9, { f: ['barrel', 'barrel', 'barrel', 'crate'], fuse: true, hide: 1, ht: 'locker' }),
          R('incin', 'Incinerator', 36, 6, 8, 9, { f: ['stove', 'crate'] }),
          R('crypt', 'Old Cells', 8, 18, 36, 6, { f: ['bunk', 'bunk', 'bunk', 'bunk'] }),
        ],
        doors: [['b_corr', 'morgue'], ['b_corr', 'boilers'], ['b_corr', 'incin'], ['b_corr', 'crypt', 0.2], ['b_corr', 'crypt', 0.8], ['morgue', 'boilers']],
      },
    ],
    stairs: [[0, 9, 11, 1, 9, 10], [1, 46, 10, 2, 42, 12], [0, 42, 11, 3, 42, 16]],
    lamps: [[0, 4, 4], [0, 25, 31], [0, 50, 26]],
  };
  MAPS.push(asylum);

  // ───────── Restricted variants of the largest maps ─────────
  const restricted = (base, sections) => Object.assign({}, base, { id: base.id + '_r', name: base.name + ' (Restricted)', restrictedOf: base.id, size: 'medium', sections });
  const ids = list => list.map(r => r[0]);
  MAPS.push(restricted(prison, [
    { name: 'Block A', rooms: ['intake', 'spine', 'guard', ...ids(blockA.rooms), ...ids(blockB.rooms)] },
    { name: 'South Wing', rooms: ['intake', 'p_hall', 'canteen', 'p_kitchen', 'laundry_p', 'infirmary', 'guard'] },
  ]));
  MAPS.push(restricted(school, [
    { name: 'Ground Floor', rooms: ['lobby_s', 'hall1', 'gym', 'cafeteria', 'toilets1', ...ids(g1.rooms)] },
    { name: 'Upper Classrooms', rooms: ['lobby_s', 'hall1', 'hall2', 'lab', 'library_s', 'staff', ...ids(g2.rooms), ...ids(g1.rooms)] },
  ]));
  MAPS.push(restricted(asylum, [
    { name: 'Wards', rooms: ['a_hall', 'reception', 'a_cafe', 'a_wash', ...ids(wN.rooms), ...ids(wS.rooms)] },
    { name: 'Lower Levels', rooms: ['a_hall', 'reception', 'b_corr', 'morgue', 'boilers', 'incin', 'crypt', 'ws1', 'ws6'] },
  ]));

  const BY_ID = Object.assign(Object.create(null), Object.fromEntries(MAPS.map(m => [m.id, m])));
  return { LIST: MAPS, BY_ID };
});
