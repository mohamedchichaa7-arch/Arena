/* Dungeon Deduction - original inline-SVG icon set (64x64, ink style, themable via --dd-a..e; optional --dd-v = dark "void" tone). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else (root.DD = root.DD || {}).icons = factory();
})(typeof self !== 'undefined' ? self : globalThis, function () {
  const PAL = { a: '#c9a24b', b: '#7a2e2e', c: '#4f7a5a', d: '#5b6f9a', e: '#8a6a4a' };
  const v = (k) => `var(--dd-${k}, ${PAL[k]})`;
  const FA = `fill="${v('a')}"`, FB = `fill="${v('b')}"`, FC = `fill="${v('c')}"`,
    FD = `fill="${v('d')}"`, FE = `fill="${v('e')}"`;
  const SA = `stroke="${v('a')}"`, SB = `stroke="${v('b')}"`, SC = `stroke="${v('c')}"`,
    SD = `stroke="${v('d')}"`, SE = `stroke="${v('e')}"`;
  const INK = 'fill="currentColor"';
  const NO = 'fill="currentColor" stroke="none"';
  // optional --dd-v: the "void" tone used for dark holes, pupils and shadows
  const VOID = 'var(--dd-v, #17120e)';
  const VD = `fill="${VOID}"`;
  const SV = `stroke="${VOID}"`;
  const W2 = 'stroke-width="2"';

  // ink dot of diameter d (zero-length round-capped stroke)
  const dot = (x, y, d = 4, extra = '') => `<path d="M${x} ${y}h.01" stroke-width="${d}" ${extra}/>`;
  // glowing eye: coloured disc with void pupil
  const eye = (x, y, r = 3, fill = FA) =>
    `<circle cx="${x}" cy="${y}" r="${r}" ${fill} ${W2}/>${dot(x, y, r, SV)}`;
  const star = (cx, cy, R, r) => {
    let d = '';
    for (let i = 0; i < 10; i++) {
      const a = -Math.PI / 2 + i * Math.PI / 5, rad = i % 2 ? r : R;
      d += (i ? 'L' : 'M') + (cx + rad * Math.cos(a)).toFixed(1) + ' ' + (cy + rad * Math.sin(a)).toFixed(1);
    }
    return d + 'Z';
  };
  // zig-zag of n teeth starting at (x,y), each w wide and h tall (negative h points up)
  const teeth = (x, y, n, w, h) => `M${x} ${y}` + `l${w / 2} ${h}l${w / 2} ${-h}`.repeat(n);

  const SVG = {};
  const def = (id, inner, name) => {
    const n = name || id.charAt(0).toUpperCase() + id.slice(1).replace(/-/g, ' ');
    SVG[id] = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" role="img" aria-label="${n}"><title>${n}</title>${inner}</svg>`;
  };

  /* ---------- Deadly monsters ---------- */
  def('skeleton',
    `<path d="M12 45L52 58M52 45L12 58" stroke-width="5"/>` +
    dot(12, 45, 8) + dot(52, 45, 8) + dot(12, 58, 8) + dot(52, 58, 8) +
    `<path d="M32 5C20 5 14 13 14 23C14 29 17 33 21 35V41H43V35C47 33 50 29 50 23C50 13 44 5 32 5Z" ${FE}/>` +
    `<circle cx="25" cy="23" r="4.5" ${VD} stroke="none"/><circle cx="39" cy="23" r="4.5" ${VD} stroke="none"/>` +
    `<path d="M32 28L29 34H35Z" ${VD} stroke-width="1.5"/>` +
    `<path d="M26 41V36M32 41V37M38 41V36" stroke-width="2.5"/>`);

  def('mummy',
    `<path d="M32 5C18 5 12 14 12 28C12 44 18 58 32 58C46 58 52 44 52 28C52 14 46 5 32 5Z" ${FE}/>` +
    `<path d="M15 14L49 9M12 22L52 18M12 44L52 48M16 52L48 56M51 46L60 52" />` +
    eye(23, 32, 4, FB) + eye(41, 32, 4, FB));

  def('witch',
    `<path d="M18 35L20 46Q26 58 32 58Q38 58 44 46L46 35Z" ${FC}/>` +
    `<path d="M32 40L28 50Q32 53 35 49"/>` + dot(24, 41, 4) + dot(40, 41, 4) +
    `<path d="M20 31L29 9Q31 3 40 7L38 12L44 31Z" ${FD}/>` +
    `<path d="M23 24H41" ${W2}/>` +
    `<path d="M6 34Q32 24 58 34Q32 40 6 34Z" ${INK}/>`);

  def('ogre',
    `<path d="M10 22Q10 8 32 8Q54 8 54 22V40Q54 54 32 54Q10 54 10 40Z" ${FE}/>` +
    `<path d="M16 21L28 26M48 21L36 26" stroke-width="4"/>` + dot(22, 30, 4) + dot(42, 30, 4) +
    `<path d="M29 37H35M20 47H44"/>` +
    `<path d="M16 49L19 34L25 49ZM48 49L45 34L39 49Z" ${FA}/>`);

  def('troll',
    `<path d="M6 60V44Q4 32 14 30H32Q42 32 40 44V60Z" ${FC}/>` +
    `<circle cx="23" cy="17" r="10" ${FC}/>` + dot(19, 15, 4) + dot(27, 15, 4) +
    `<path d="M18 22H28M19 22V18M27 22V18" ${W2}/>` + dot(15, 43, 4) + dot(30, 51, 4) +
    `<path d="M38 38H50M52 60V30"/>` +
    `<path d="M46 8H58V22Q58 30 52 30Q46 30 46 22Z" ${FE}/>` + dot(50, 14, 3) + dot(54, 18, 3) + dot(50, 23, 3));

  def('demon',
    `<path d="M14 28Q4 22 8 6Q18 12 20 22ZM38 28Q48 22 44 6Q34 12 32 22Z" ${INK}/>` +
    `<path d="M26 20C14 20 10 30 11 38C12 50 18 56 26 56C34 56 40 50 41 38C42 30 38 20 26 20Z" ${FB}/>` +
    `<path d="M15 34L23 37L21 40L14 38ZM37 34L29 37L31 40L38 38Z" ${FA} ${W2}/>` +
    `<path d="M17 46Q26 52 35 46"/><path d="M20 48L22 53L24 49M32 48L30 53L28 49" ${W2}/>` +
    `<path d="M38 54Q52 58 52 44V16M44 20V28Q44 34 52 34Q60 34 60 28V20"/>` +
    `<path d="M52 11L48.5 18H55.5ZM44 15L41 21H47ZM60 15L57 21H63Z" ${NO}/>`);

  def('cyclops',
    `<path d="M32 6C14 6 8 18 8 32C8 48 18 58 32 58C46 58 56 48 56 32C56 18 50 6 32 6Z" ${FE}/>` +
    `<ellipse cx="32" cy="29" rx="15" ry="11" ${FA}/>` +
    `<circle cx="32" cy="29" r="7" ${FB} ${W2}/>` + dot(32, 29, 6) +
    `<path d="M14 18Q32 6 50 18" stroke-width="4"/>` +
    `<path d="M20 47Q32 54 44 47"/><path d="M26 50V46M32 52V47M38 50V46" ${W2}/>`);

  def('minotaur',
    `<path d="M20 18Q6 18 6 4M44 18Q58 18 58 4" stroke-width="4"/>` +
    `<path d="M18 24L6 28L16 34ZM46 24L58 28L48 34Z" ${FE}/>` +
    `<path d="M22 14H42L46 34Q47 44 40 50H24Q17 44 18 34Z" ${FE}/>` +
    dot(26, 26, 5) + dot(38, 26, 5) +
    `<ellipse cx="32" cy="41" rx="9" ry="6"/>` + dot(28, 41, 3) + dot(36, 41, 3) +
    `<circle cx="32" cy="53" r="5" ${SA}/>`);

  def('spider',
    `<path d="M26 26L14 12L6 20M26 31L10 24L4 34M26 37L10 40L6 52M27 43L16 52L14 60` +
    `M38 26L50 12L58 20M38 31L54 24L60 34M38 37L54 40L58 52M37 43L48 52L50 60" stroke-width="2.5"/>` +
    `<ellipse cx="32" cy="41" rx="9" ry="12" ${INK}/>` +
    `<circle cx="32" cy="24" r="6" ${INK}/>` +
    `<path d="M32 34L28.5 41L32 48L35.5 41Z" ${FB} stroke="none"/>` + dot(29.5, 23, 3) + dot(34.5, 23, 3));

  const snakePath = 'M12 56H40Q54 56 54 45Q54 34 40 34H26Q12 34 12 23Q12 12 26 12H36';
  def('snake',
    `<path d="${snakePath}" stroke-width="10"/>` +
    `<path d="${snakePath}" ${SC} stroke-width="5"/>` +
    `<ellipse cx="42" cy="12" rx="9" ry="6.5" ${FC}/>` + dot(44, 10, 3.5) +
    `<path d="M51 12H57M57 12L61 9M57 12L61 15" ${SB} ${W2}/>`);

  def('zombie',
    `<path d="M14 23H32V47L28 43L23 48L18 43L14 47Z" ${FD}/>` +
    `<path d="M30 30H58M30 37H58M18 48L14 60M28 48L32 60"/>` +
    `<circle cx="22" cy="13" r="9" ${FC}/>` +
    `<path d="M16 10L20 14M20 10L16 14" ${W2}/>` + dot(26, 12, 4) +
    `<path d="M17 18H27M19 16V20M22 16V20M25 16V20" stroke-width="1.8"/>`);

  def('medusa',
    `<path d="M22 33Q4 32 8 18Q9 12 14 9M26 28Q14 22 18 8M32 26Q38 16 32 5M38 28Q50 22 46 8M42 33Q60 32 56 18Q55 12 50 9" stroke-width="2.5"/>` +
    dot(14, 9, 6) + dot(18, 8, 6) + dot(32, 5, 6) + dot(46, 8, 6) + dot(50, 9, 6) +
    `<circle cx="32" cy="40" r="14" ${FC}/>` +
    `<path d="M22 38Q26 34 30 38Q26 42 22 38ZM34 38Q38 34 42 38Q38 42 34 38Z" ${FA} ${W2}/>` +
    `<path d="M26 36V40M38 36V40M26 48H38" ${W2}/>`);

  def('wraith',
    `<path d="M32 4C20 4 14 14 14 26C14 34 10 40 6 46C12 46 17 45 21 42C21 51 26 57 33 60C31 54 34 48 38 44C42 46 48 46 56 42C50 38 50 34 50 26C50 14 44 4 32 4Z" ${FD}/>` +
    `<path d="M32 14C25 14 22 20 22 27C22 33 26 38 32 38C38 38 42 33 42 27C42 20 39 14 32 14Z" ${VD}/>` +
    `<circle cx="28" cy="26" r="2.4" ${FA} stroke="none"/><circle cx="36" cy="26" r="2.4" ${FA} stroke="none"/>`);

  def('dragon',
    `<path d="M30 36L8 6L10 20L3 22L12 30L8 38Z" ${FD}/>` +
    `<path d="M20 60L24 42L26 28L36 22L52 28L58 33L52 36L38 36L36 60Z" ${FB}/>` +
    `<path d="M38 41H54L48 48L38 49Z" ${FB}/>` +
    `<path d="M30 24L22 11L37 21Z" ${INK}/>` +
    `<path d="M42 36L44 40L46 36M49 36L51 39L52 35" ${FA} ${W2}/>` +
    eye(33, 29, 3) + dot(53, 30, 3) +
    `<path d="M24 46H31M24 54H31" ${W2}/>` +
    `<path d="M56 42Q59 40 61 44Q63 44 62 50Q61 57 56 56Q53 52 56 42Z" ${FA}/>`);

  /* ---------- Special creatures ---------- */
  def('rat',
    `<path d="M46 44Q60 46 58 32Q57 24 49 22" stroke-width="2.5"/>` +
    `<path d="M4 46Q10 30 24 30Q44 28 46 42Q46 52 34 52H14Q6 52 4 46Z" ${FE}/>` +
    `<circle cx="23" cy="29" r="5.5" ${FB}/>` + dot(13, 40, 4) + dot(5.5, 46, 4) +
    `<path d="M16 52V58M36 52V58"/>`);

  def('wolf',
    `<path d="M8 6L22 16H42L56 6L58 30Q56 42 44 48L40 58H24L20 48Q8 42 6 30Z" ${FD}/>` +
    `<path d="M14 28L26 32L24 36L14 32ZM50 28L38 32L40 36L50 32Z" ${FA} ${W2}/>` +
    `<path d="M27 42H37L32 48Z" ${NO}/><path d="M32 48V52M24 52H40"/>` +
    `<path d="M25 52L27.5 59L30 52ZM34 52L36.5 59L39 52Z" ${FA} ${W2}/>`);

  def('mimic',
    `<path d="M8 30V22Q8 8 32 8Q56 8 56 22V30Z" ${FE}/><path d="M22 9V30M42 9V30" ${W2}/>` +
    `<path d="M8 30H56V42H8Z" ${VD}/>` +
    `<path d="M8 42H56V57H8Z" ${FE}/>` +
    `<path d="${teeth(10, 30, 6, 7, 8)}" ${FA} ${W2}/>` +
    `<path d="${teeth(13.5, 42, 5, 7, -8)}" ${FA} ${W2}/>` +
    `<path d="M26 42Q26 54 32 54Q38 54 38 42Z" ${FB}/>`);

  def('mage',
    `<path d="M14 32L24 8Q27 2 34 7L38 32Z" ${FD}/>` +
    `<path d="${star(25, 21, 5, 2.2)}" ${FA} stroke="none"/>` +
    `<path d="M8 33H44" stroke-width="4"/>` +
    `<path d="M15 38Q16 58 26 61Q36 58 37 38"/>` + dot(21, 40, 3.5) + dot(31, 40, 3.5) +
    `<path d="M20 46Q26 49 32 46" ${W2}/>` +
    `<path d="M52 24V60"/><path d="${star(52, 13, 10, 4.4)}" ${FA}/>`);

  def('orc',
    `<path d="M10 22L3 16L10 32ZM42 22L49 16L42 32Z" ${FC}/>` +
    `<path d="M10 24Q10 10 26 10Q42 10 42 24V38Q42 52 26 52Q10 52 10 38Z" ${FC}/>` +
    `<path d="M15 24L23 28M37 24L29 28" stroke-width="3.5"/>` + dot(19, 32, 4) + dot(33, 32, 4) +
    `<path d="M18 46H34"/>` +
    `<path d="M17 49L19 37L23 48ZM35 49L33 37L29 48Z" ${FA}/>` +
    `<path d="M54 12V60"/><path d="M54 10Q62 12 61 20Q60 27 54 29Z" ${FD}/>`);

  def('dwarf',
    `<path d="M12 28V42Q12 60 28 60Q44 60 44 42V28Z" ${FE}/>` +
    `<path d="M20 46V54M36 46V54" ${W2}/>` + dot(20, 56, 5) + dot(36, 56, 5) +
    `<circle cx="28" cy="37" r="4" ${FB} ${W2}/>` + dot(21, 32, 4) + dot(35, 32, 4) +
    `<path d="M10 26Q10 8 28 8Q46 8 46 26Z" ${FD}/><path d="M8 26H48M28 8V3"/>` +
    `<path d="M54 12V60M44 15Q54 6 62 15" />`);

  def('vampire',
    `<path d="M18 30L4 14Q6 26 4 34Q10 32 12 42Q15 38 18 44ZM46 30L60 14Q58 26 60 34Q54 32 52 42Q49 38 46 44Z" ${FD}/>` +
    `<path d="M32 14C22 14 20 24 20 34C20 44 26 52 32 52C38 52 44 44 44 34C44 24 42 14 32 14Z" ${FA}/>` +
    `<path d="M20 30Q26 20 32 27Q38 20 44 30Q46 14 32 12Q18 14 20 30Z" ${VD}/>` +
    `<circle cx="27" cy="35" r="2.4" ${FB} stroke="none"/><circle cx="37" cy="35" r="2.4" ${FB} stroke="none"/>` +
    `<path d="M26 44Q32 48 38 44" stroke-width="2.5"/>` +
    `<path d="M27.5 45L29 51L30.5 46ZM36.5 45L35 51L33.5 46Z" ${FA} ${W2}/>` +
    `<path d="M20 48L8 62H56L44 48L32 58Z" ${FB}/>`);

  def('giant',
    `<path d="M12 24H36L34 44H14Z" ${FE}/>` +
    `<circle cx="24" cy="13" r="9" ${FA}/>` + dot(21, 12, 3.5) + dot(27, 12, 3.5) + `<path d="M21 17H27" ${W2}/>` +
    `<path d="M12 26L6 44M36 26L40 38M19 44V58M29 44V58M13 58H22M26 58H35"/>` +
    `<path d="M44 58V50H56V58Z" ${FE}/><path d="M42 50L50 43L58 50Z" ${FB}/>`);

  def('oracle',
    `<path d="M16 58L20 46H44L48 58Z" ${FE}/>` +
    `<circle cx="32" cy="26" r="20" ${FD}/>` +
    `<path d="M17 26Q32 14 47 26Q32 38 17 26Z" ${FA}/>` +
    `<circle cx="32" cy="26" r="5.5" ${FB} ${W2}/>` + dot(32, 26, 4.5) +
    `<path d="M18 14Q21 10 27 8" ${W2}/>`);

  def('reaper',
    `<path d="M22 5Q8 8 8 24L4 60H40L36 24Q36 8 22 5Z" ${FE}/>` +
    `<path d="M22 14Q14 15 14 25Q14 33 22 33Q30 33 30 25Q30 15 22 14Z" ${VD}/>` +
    `<circle cx="19" cy="25" r="2" ${FA} stroke="none"/><circle cx="25" cy="25" r="2" ${FA} stroke="none"/>` +
    `<path d="M36 36L47 42M48 6V60"/>` +
    `<path d="M48 8Q64 6 62 26Q56 15 48 16Z" ${FD}/>`);

  def('titan',
    `<path d="M3 3H61V10H3ZM5 10H11V56H5ZM53 10H59V56H53ZM3 56H61V61H3Z" ${FE}/>` +
    `<path d="M23 33L16 22V11M41 33L48 22V11M28 50V56M36 50V56"/>` +
    `<path d="M22 31H42L40 50H24Z" ${FD}/>` +
    `<circle cx="32" cy="21" r="7" ${FA}/>` + dot(29.5, 20, 3) + dot(34.5, 20, 3));

  const armPath = 'M12 50H40Q46 50 46 44V26';
  def('chuck',
    `<path d="${armPath}" stroke-width="17"/><path d="${armPath}" ${SE} stroke-width="11"/>` +
    `<path d="M15 46Q15 27 27 28Q38 29 37 46Z" ${FE} stroke="none"/><path d="M15 46Q15 27 27 28Q38 29 37 46"/>` +
    `<path d="M21 41Q26 35 32 41" ${W2}/>` +
    `<rect x="35" y="5" width="22" height="20" rx="6" ${FE}/><path d="M35 15H57M42 5V15M50 5V15" ${W2}/>` +
    `<path d="M10 8Q5 15 10 18Q15 15 10 8ZM22 14Q19 18 22 20Q25 18 22 14Z" ${FA} ${W2}/>`);

  /* ---------- Weaklings ---------- */
  def('goblin',
    `<path d="M19 28L2 20L6 36L19 40ZM45 28L62 20L58 36L45 40Z" ${FC}/>` +
    `<circle cx="32" cy="34" r="14" ${FC}/>` +
    eye(25, 32, 4) + eye(39, 32, 4) +
    `<path d="M32 35L29.5 41H34.5M23 45Q32 53 41 45M28 49V46M36 49V46" ${W2}/>`);

  def('imp',
    `<path d="M34 50Q47 54 49 42Q50 36 52 31" /><path d="M52 31L47 25L52 18L57 25Z" ${INK}/>` +
    `<path d="M18 15L14 3L25 12ZM34 15L38 3L27 12Z" ${INK}/>` +
    `<ellipse cx="26" cy="43" rx="9" ry="10" ${FB}/><path d="M22 53V60M30 53V60"/>` +
    `<circle cx="26" cy="22" r="10" ${FB}/>` +
    `<circle cx="22" cy="21" r="2.2" ${FA} stroke="none"/><circle cx="30" cy="21" r="2.2" ${FA} stroke="none"/>` +
    `<path d="M22 27Q26 31 30 27" ${W2}/>`);

  def('bandit',
    `<circle cx="30" cy="32" r="18" ${FE}/>` +
    `<path d="M47 32Q57 33 58 46L52 41ZM47 32Q58 27 62 36L53 36Z" ${FB}/>` +
    `<path d="M12 26H48V38H12Z" ${FB}/>` +
    `<ellipse cx="22" cy="32" rx="4.5" ry="3" ${FA} ${W2}/><ellipse cx="38" cy="32" rx="4.5" ry="3" ${FA} ${W2}/>` +
    dot(22, 32, 3) + dot(38, 32, 3) +
    `<path d="M22 46Q30 50 38 45" ${W2}/>`);

  def('thief',
    `<path d="M20 35L14 60H46L40 35Z" ${FE}/>` +
    `<path d="M30 4Q16 6 16 22Q16 30 20 35H40Q44 30 44 22Q44 6 30 4Z" ${FE}/>` +
    `<path d="M30 12Q22 13 22 21Q22 27 30 27Q38 27 38 21Q38 13 30 12Z" ${VD}/>` +
    `<circle cx="27" cy="20" r="1.8" ${FA} stroke="none"/><circle cx="33" cy="20" r="1.8" ${FA} stroke="none"/>` +
    `<path d="M54 14L58 22V40H50V22Z" ${FD}/><path d="M47 40H61M54 40V52" /><circle cx="54" cy="56" r="3" ${FA}/>`);

  def('cultist',
    `<path d="M32 4Q20 8 20 22L10 60H54L44 22Q44 8 32 4Z" ${FB}/>` +
    `<path d="M32 13Q25 15 25 23Q25 29 32 29Q39 29 39 23Q39 15 32 13Z" ${VD}/>` +
    `<circle cx="29" cy="22" r="1.6" ${FA} stroke="none"/><circle cx="35" cy="22" r="1.6" ${FA} stroke="none"/>` +
    `<circle cx="32" cy="46" r="8" ${FA} ${W2}/><path d="M27 43H37L32 51Z" ${INK} stroke-width="1.5"/>`);

  def('kobold',
    `<path d="M14 30L6 22L22 27Z" ${FE}/>` +
    `<path d="M10 46Q6 30 20 26L44 28Q60 30 58 40Q56 46 46 46L24 52Q12 54 10 46Z" ${FE}/>` +
    `<rect x="19" y="14" width="7" height="13" ${FA} stroke-width="2.5"/>` +
    `<path d="M22.5 13Q18 8 22.5 3Q27 8 22.5 13Z" ${FB} ${W2}/>` +
    eye(37, 35, 3.5) + dot(54, 36, 3) +
    `<path d="M30 42L56 41" /><path d="M40 42L42 46L44 42M48 42L50 45L52 41.5" ${W2}/>`);

  /* ---------- Terrain ---------- */
  def('spikes',
    `<path d="M4 56L11 12L18 56L25 12L32 56L39 12L46 56L53 12L60 56Z" ${FD}/>` +
    `<circle cx="39" cy="12" r="2.8" ${FB} stroke="none"/><circle cx="11" cy="12" r="2.8" ${FB} stroke="none"/>`);

  def('swamp',
    `<path d="M14 40V14M26 40V22M38 40V28"/>` +
    `<ellipse cx="14" cy="17" rx="3.5" ry="6" ${FE}/><ellipse cx="26" cy="25" rx="3" ry="5" ${FE}/>` +
    `<path d="M4 42Q11 36 18 42T32 42T46 42T60 42V58H4Z" ${FC}/>` +
    `<path d="M10 50Q16 46 22 50T34 50" ${W2}/>` +
    `<circle cx="46" cy="51" r="2.5"/><circle cx="52" cy="48" r="2"/><circle cx="46" cy="33" r="3"/><circle cx="52" cy="24" r="2"/>`);

  def('pit',
    `<circle cx="32" cy="32" r="26" ${FE}/><circle cx="32" cy="32" r="18"/>` +
    `<circle cx="32" cy="32" r="10" ${VD}/>` +
    `<path d="M10 14L16 20M54 50L48 44M50 12L44 18" ${W2}/>`);

  def('rubble',
    `<path d="M6 54L9 38L22 33L31 44L27 56Z" ${FE}/><path d="M33 56L36 42L50 39L59 50L54 58Z" ${FE}/>` +
    `<path d="M24 30L29 19L41 21L43 31L33 34Z" ${FE}/>` +
    `<path d="M14 38L18 46M44 44L46 52M31 21L34 28" ${W2}/>` + dot(10, 24, 5) + dot(54, 26, 6) + dot(52, 12, 3));

  def('moss',
    `<path d="M4 56Q4 44 14 46Q14 34 26 38Q30 26 40 36Q50 32 52 44Q62 44 60 56Z" ${FC}/>` +
    `<path d="M16 54Q18 48 20 54M30 54Q32 46 34 54M44 54Q46 48 48 54" ${W2}/>`);

  def('planks',
    `<path d="M5 6H17V58H5ZM19 10H31V56H19ZM33 5H45V59H33ZM47 9H59V57H47Z" ${FE}/>` +
    `<path d="M11 12h.01M11 52h.01M25 16h.01M25 50h.01M39 11h.01M39 53h.01M53 15h.01M53 51h.01" stroke-width="3.5"/>` +
    `<path d="M25 24V34M39 22V30M53 30V40M11 24V34" stroke-width="1.5"/>`);

  def('bridge',
    `<path d="M4 38Q32 14 60 38V44Q32 20 4 44Z" ${FE}/>` +
    `<path d="M11 33V39M25 27V33M39 27V33M53 33V39" ${W2}/>` +
    `<path d="M4 56Q10 52 16 56T28 56T40 56T52 56T60 56" ${SD}/>`);

  def('wall',
    `<path d="M6 10H58V54H6Z" ${FE}/>` +
    `<path d="M6 24H58M6 38H58M22 10V24M42 10V24M14 24V38M32 24V38M50 24V38M22 38V54M42 38V54"/>`);

  def('lava',
    `<path d="M32 6Q24 16 26 22Q28 28 32 28Q36 28 38 22Q40 16 32 6Z" ${FA}/>` +
    `<path d="M14 12Q9 18 10 22Q11 26 14 26Q17 26 18 22Q19 18 14 12ZM50 12Q45 18 46 22Q47 26 50 26Q53 26 54 22Q55 18 50 12Z" ${FA} ${W2}/>` +
    `<path d="M4 38Q10 32 16 38T28 38T40 38T52 38T60 38V58H4Z" ${FB}/>` +
    `<path d="M12 48Q18 44 24 48M38 52Q44 48 50 52" ${SA} ${W2}/>`);

  def('tunnel',
    `<path d="M8 58V32Q8 8 32 8Q56 8 56 32V58Z" ${FE}/>` +
    `<path d="M18 58V34Q18 18 32 18Q46 18 46 34V58Z" ${VD}/>` +
    `<path d="M32 38q3 0 3 -3q0 -5 -6 -5q-7 0 -7 7q0 9 10 9" ${SA} stroke-width="2.5"/>`);

  def('shadow',
    `<circle cx="32" cy="32" r="28" stroke-width="2" stroke-dasharray="4 5"/>` +
    `<path d="M32 12C42 12 50 20 49 30C54 38 48 50 38 48C33 53 24 52 21 47C12 45 11 35 16 29C14 20 22 12 32 12Z" ${VD}/>` +
    `<circle cx="27" cy="31" r="3" ${FA} fill-opacity=".7" stroke="none"/><circle cx="38" cy="31" r="3" ${FA} fill-opacity=".7" stroke="none"/>`);

  def('empty',
    `<rect x="8" y="8" width="48" height="48" rx="8" stroke-width="2.5" stroke-dasharray="5 6"/>` + dot(32, 32, 5));

  def('number',
    `<rect x="6" y="6" width="52" height="52" rx="11" ${FE} fill-opacity=".3"/>` +
    `<rect x="12" y="12" width="40" height="40" rx="6" stroke-width="1.8"/>` +
    `<path d="M16 16h.01M48 16h.01M16 48h.01M48 48h.01" stroke-width="3"/>`, 'Number tile');

  /* ---------- Items ---------- */
  def('gold',
    `<path d="M12 22V50Q12 57 32 57Q52 57 52 50V22" ${FA}/>` +
    `<path d="M12 32Q32 39 52 32M12 42Q32 49 52 42" stroke-width="2.5"/>` +
    `<ellipse cx="32" cy="22" rx="20" ry="7" ${FA}/><ellipse cx="32" cy="22" rx="11" ry="3.5" ${W2}/>`);

  def('gem',
    `<path d="M18 10H46L58 24L32 58L6 24Z" ${FD}/>` +
    `<path d="M6 24H58M18 10L24 24L32 58L40 24L46 10M24 24L32 10L40 24" ${W2}/>`);

  def('scroll',
    `<path d="M14 14H50V48H14Z" ${FA}/><path d="M20 22H44M20 29H44M20 36H32" ${W2}/>` +
    `<rect x="8" y="6" width="48" height="10" rx="5" ${FE}/><rect x="8" y="46" width="48" height="10" rx="5" ${FE}/>` +
    `<path d="M40 43L37 48M44 43L47 48" stroke-width="2.5"/><circle cx="42" cy="38" r="5.5" ${FB}/>`);

  def('torch',
    `<path d="M28 34H36L35 60H29Z" ${FE}/><path d="M28.5 42H35.5M28.5 50H35.5" ${W2}/>` +
    `<path d="M23 28H41L37 36H27Z" ${INK}/>` +
    `<path d="M32 3C43 15 46 20 42 27H22C18 20 25 16 32 3Z" ${FA}/>` +
    `<path d="M32 14C38 20 38 25 32 27C26 25 26 20 32 14Z" ${FB} stroke="none"/>`);

  def('bow',
    `<path d="M18 6Q54 32 18 58" stroke-width="4"/><path d="M18 6L9 32L18 58" stroke-width="1.8"/>` +
    `<path d="M36 27V37" ${SE} stroke-width="6"/>` +
    `<path d="M5 32H54M9 32L3 27M9 32L3 37M15 32L9 27M15 32L9 37" />` +
    `<path d="M62 32L52 26V38Z" ${NO}/>`);

  def('sword',
    `<path d="M32 3L38 11V37H26V11Z" ${FD}/><path d="M32 13V34" ${W2}/>` +
    `<path d="M14 37H50V44H14Z" ${FA}/><path d="M32 44V54" stroke-width="5"/>` +
    `<circle cx="32" cy="57" r="4" ${FA}/>`);

  def('mask',
    `<path d="M8 12Q32 4 56 12Q58 34 44 50Q32 60 20 50Q6 34 8 12Z" ${FA}/>` +
    `<path d="M13 22Q21 18 27 27Q19 31 13 22ZM51 22Q43 18 37 27Q45 31 51 22Z" ${VD}/>` +
    `<path d="M22 42Q32 50 42 42M32 29V36"/><path d="M8 14L2 20M56 14L62 20" stroke-width="2.5"/>`);

  def('molotov',
    `<path d="M28 28V16H36V28Q44 30 44 38V56Q44 60 40 60H24Q20 60 20 56V38Q20 30 28 28Z" ${FC}/>` +
    `<path d="M20 44H44V56Q44 60 40 60H24Q20 60 20 56Z" ${FB}/>` +
    `<path d="M32 16V11" stroke-width="2.5"/>` +
    `<path d="M35 2C43 8 42 15 35 15C29 15 29 9 35 2Z" ${FA}/>`);

  def('mirror',
    `<ellipse cx="32" cy="24" rx="17" ry="20" ${FA}/><ellipse cx="32" cy="24" rx="11.5" ry="15" ${FD} ${W2}/>` +
    `<path d="M25 17Q27 13 31 12" ${W2}/>` +
    `<path d="M29 44H35V58Q35 62 32 62Q29 62 29 58Z" ${FA}/>` +
    `<path d="${star(53, 9, 6, 2.4)}" ${FA} ${W2}/>`);

  def('bazooka',
    `<path d="M8 18L2 14V42L8 38Z" ${FD}/><rect x="8" y="20" width="42" height="16" rx="3" ${FE}/>` +
    `<path d="M50 17H56V39H50Z" ${FD}/><path d="M56 22L62 28L56 34Z" ${FB}/>` +
    `<path d="M22 20V36M34 20V36" ${W2}/>` +
    `<path d="M30 20V14H38V20M20 36L19 50M40 36V46" /><path d="M8 36Q8 46 16 46"/>`);

  const tweezerArms = 'M31 5L24 48L30 60M33 5L40 48L34 60';
  def('tweezers',
    `<g transform="rotate(30 32 32)">` +
    `<path d="${tweezerArms}" stroke-width="6"/><path d="${tweezerArms}" ${SA} stroke-width="2.5"/>` +
    `<path d="M27 26H37" stroke-width="5"/></g>`);

  def('excalibur',
    `<path d="M20 9L13 6M44 9L51 6" ${SA} ${W2}/>` +
    `<circle cx="32" cy="8" r="4.5" ${FA}/><path d="M32 12.5V22" stroke-width="5"/>` +
    `<path d="M14 22H50V28H14Z" ${FA}/><path d="M27 28H37V46H27Z" ${FD}/>` +
    `<path d="M4 60L6 52Q9 44 20 44H44Q55 44 58 52L60 60Z" ${FE}/>` +
    `<path d="M24 50L28 56M42 48L40 54" ${W2}/>`);

  /* ---------- Boss ---------- */
  def('boss',
    `<path d="M16 24Q2 20 4 3Q16 9 24 19ZM48 24Q62 20 60 3Q48 9 40 19ZM24 14L28 3L32 11L36 3L40 14Z" ${INK}/>` +
    `<path d="M32 10C16 10 10 22 10 34C10 46 18 54 32 54C46 54 54 46 54 34C54 22 48 10 32 10Z" ${FB}/>` +
    eye(32, 22, 5) + eye(20, 29, 3.5) + eye(44, 29, 3.5) + eye(24, 38, 3) + eye(40, 38, 3) +
    `<path d="M18 43H46Q44 52 32 53Q20 52 18 43Z" ${VD}/>` +
    `<path d="${teeth(18, 43, 4, 7, 6)}" ${FA} ${W2}/>`, 'Boss');

  /* ---------- UI glyphs ---------- */
  def('entrance',
    `<path d="M18 58V28Q18 8 36 8Q54 8 54 28V58Z" ${FE}/>` +
    `<path d="M26 58V30Q26 18 36 18Q46 18 46 30V58Z" ${VD}/>` +
    `<path d="M28 54H44M30 48H42M32 42H40" ${SA} stroke-width="2.5"/>` +
    `<path d="M2 40H15M9 33L16 40L9 47"/>`);

  def('exit',
    `<path d="M10 58V28Q10 8 28 8Q46 8 46 28V58Z" ${FE}/>` +
    `<path d="M18 58V30Q18 18 28 18Q38 18 38 30V58Z" ${FA}/>` +
    `<path d="M28 24V54M23 30V54M33 30V54" ${W2}/>` +
    `<path d="M48 40H61M54 33L61 40L54 47"/>`);

  const markCheck = 'M10 34L26 50L54 14';
  def('mark-safe',
    `<path d="${markCheck}" stroke-width="13"/><path d="${markCheck}" ${SC} stroke-width="7"/>`, 'Mark safe');

  const markX = 'M14 14L50 50M50 14L14 50';
  def('mark-deadly',
    `<path d="${markX}" stroke-width="13"/><path d="${markX}" ${SB} stroke-width="7"/>`, 'Mark deadly');

  def('note',
    `<g transform="rotate(-45 32 32)"><rect x="12" y="25" width="34" height="14" ${FA}/>` +
    `<path d="M12 25L2 32L12 39Z" ${FE}/><rect x="46" y="25" width="9" height="14" rx="2" ${FB}/></g>` +
    `<path d="M4 59H26" stroke-width="2.5"/>`);

  def('unknown',
    `<rect x="5" y="5" width="54" height="54" rx="13" ${FE} fill-opacity=".25"/>` +
    `<path d="M23 24Q23 13 32 13Q41 13 41 22Q41 28 34 32Q32 34 32 38" stroke-width="4.5"/>` + dot(32, 47, 6));

  def('tunnel-link',
    `<circle cx="32" cy="32" r="26" ${FD}/>` +
    `<path d="M32 32q4 0 4 -4q0 -7 -8 -7q-10 0 -10 11q0 13 14 13q16 0 16 -17" ${SA} stroke-width="3.5"/>`);

  def('leaf-link',
    `<rect x="27" y="5" width="10" height="54" rx="4" ${FA}/>` +
    `<path d="M6 22H58M50 14L58 22L50 30M58 42H6M14 34L6 42L14 50"/>`);

  def('bridge-jump',
    `<path d="M8 48Q32 4 56 48"/><path d="M56 37V48L47 42"/>` +
    `<path d="M2 57H16M48 57H62" ${W2}/>` + dot(8, 48, 7));

  def('lit',
    `<circle cx="32" cy="32" r="11" ${FA}/>` +
    `<path d="M32 4V12M32 52V60M4 32H12M52 32H60M12 12L18 18M46 46L52 52M52 12L46 18M12 52L18 46"/>`);

  def('petrified',
    `<path d="M16 8L44 6L58 24L52 50L30 58L10 46L6 24Z" ${FE}/>` +
    `<path d="M30 10L26 24L36 30L28 42L34 56"/>`);

  function get(id) { return SVG[id] || SVG.unknown; }
  return { SVG, get, ids: Object.keys(SVG) };
});
