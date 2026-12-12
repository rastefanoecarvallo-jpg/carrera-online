/* ================= NÚCLEO DEL MODO «MANEJO» =================
   Sin pantalla ni three.js. Lo usan igual:
     · el navegador (modo local contra la computadora y predicción del propio auto en línea)
     · el servidor de Cloudflare (Durable Object): ahí vive la carrera «de verdad».
   Todo es información simple (números y listas), así que se puede enviar por la red tal cual.
   Coordenadas de pista: x = avance (continuo, sigue sumando vuelta tras vuelta), d = desplazamiento lateral
   (0 = eje de la pista, + = lado derecho de la marcha). Igual que el resto del juego. */

export const FIXED = 1 / 60;
export const START = 15;
export const STRAIGHT_L = 1500;
export const POOL = ['missile', 'missile', 'missile', 'mine', 'mine', 'oil', 'oil', 'shield', 'shield', 'turbo', 'turbo', 'rayo'];
export const LAPS_DEF = 4;
// Cantidad de cajas de objetos. «normal»: como antes (pocas cajas por fila). «muchas»: filas más seguidas y cajas repartidas por casi todo el ancho,
// para que siempre haya alguna al alcance (en el sorteo, con tantos autos, la pista siempre se ve llena de cajas).
export const BOX_LEVELS = { normal: { gapK: 1, fill: 0 }, muchas: { gapK: .75, fill: .6 } };

const TAU = Math.PI * 2;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const wrapA = a => a - TAU * Math.round(a / TAU);

export function makeRng(seed) {
  let sa = seed >>> 0;
  return () => { sa = (sa + 0x6D2B79F5) >>> 0; let q = sa; q = Math.imul(q ^ (q >>> 15), q | 1); q ^= q + Math.imul(q ^ (q >>> 7), q | 61); return ((q ^ (q >>> 14)) >>> 0) / 4294967296; };
}

/* ---------------- pista ---------------- */
// ancho de la pista según la cantidad de autos (en el modo manejo no crece sin límite: se maneja mejor en una pista razonable)
export const trackW = n => Math.min(64, Math.round(38 + n));

/* ---------------- pistas con forma libre (catálogo) ----------------
   Cada pista es un polígono cerrado con las esquinas redondeadas (arcos de círculo unidos por rectas): así siempre cierra y no se cruza sola.
   Puntos [x, z, k] en coordenadas de diseño para un semiancho de 32: k = espacio libre del borde interior de la curva en esa esquina (radio del eje = hw + k·S).
   Para pistas más anchas (hw > 32) todo el dibujo crece por igual (S = hw/32), así nunca se juntan los tramos. El recorrido va en el mismo sentido en todas
   (rumbo th que disminuye en las esquinas «sg=+1», como el óvalo) salvo en las curvas en S, que giran al revés (sg=-1).
   La línea de meta está en la mitad del primer tramo (siempre una recta larga, con rumbo 0). El óvalo clásico NO usa esto: sigue con su fórmula de siempre. */
export const LAYOUTS = Object.assign(Object.create(null), {   // sin prototipo: nombres como «constructor» o «__proto__» no existen
  horquilla: { name: 'Horquilla', pts: [
    [-250, 110, 30], [250, 110, 22], [250, -110, 22],
    [130, -110, 40], [70, -35, 40], [-70, -35, 40], [-130, -110, 40],
    [-250, -110, 30]] },
  esses: { name: 'Curvas en S', pts: [
    [-280, 130, 60], [280, 130, 60], [300, -40, 60], [210, -170, 34], [100, -60, 34], [-10, -170, 34], [-120, -60, 34], [-230, -170, 34], [-320, -40, 60]] },
  serpiente: { name: 'Serpiente', pts: [
    [-230, 125, 22], [130, 125, 22], [130, 0, 22], [-90, 0, 22], [-90, -125, 22], [250, -125, 40], [250, 250, 40], [-230, 250, 30]] },
  gp: { name: 'Gran Premio', pts: [
    [-300, 140, 50], [120, 140, 45], [300, 50, 40], [270, -110, 30], [120, -170, 30],
    [20, -80, 26], [-80, -170, 26], [-230, -170, 40], [-330, -20, 50]] },
  herradura: { name: 'Herradura', pts: [
    [-300, 200, 60], [300, 200, 60], [300, -140, 60], [110, -140, 50], [110, 60, 78], [-110, 60, 78], [-110, -140, 50], [-300, -140, 60]] },
});
export const LAYOUT_IDS = ['oval', ...Object.keys(LAYOUTS)];
export const layoutName = id => id === 'oval' ? 'Clásico (óvalo)' : (typeof id === 'string' && LAYOUTS[id] ? LAYOUTS[id].name : '');
export const cleanLayout = id => (typeof id === 'string' && (id === 'oval' || LAYOUTS[id])) ? id : 'oval';
const CORNER_A = 65;     // a los autos de la computadora se les limita la velocidad en las curvas: v ≤ √(65·radio), parecido a lo que aguanta un auto de jugador
const PEPS = 1e-4;

// el recorrido de una pista libre para un semiancho hw: lista de tramos (recta {t:0} o arco {t:1}) con su inicio, largo y centro
export function buildPath(id, hw) {
  const def = LAYOUTS[id];
  if (!def) return null;
  const S = Math.max(1, hw / 32);
  const P = def.pts.map(([x, z, k]) => ({ x: x * S, z: z * S, k: k * S }));
  const m = P.length, E = [];
  for (let i = 0; i < m; i++) {
    const a = P[i], b = P[(i + 1) % m], dx = b.x - a.x, dz = b.z - a.z, L = Math.hypot(dx, dz);
    E.push({ L, th: Math.atan2(dz, dx), ux: dx / L, uz: dz / L });
  }
  const V = P.map((p, i) => {                          // esquina i: entre la arista i-1 y la arista i
    const e0 = E[(i + m - 1) % m], e1 = E[i], dth = wrapA(e1.th - e0.th), phi = Math.abs(dth), R = hw + p.k;
    return { phi, sg: dth < 0 ? 1 : -1, R, t: phi < 1e-9 ? 0 : R * Math.tan(phi / 2) };
  });
  const segs = [];
  for (let i = 0; i < m; i++) {
    const v = V[i], e = E[i], w = V[(i + 1) % m];
    const len = e.L - v.t - w.t;
    if (len < -1e-6) throw new Error('la pista «' + id + '» no cabe con este ancho (arista ' + i + ')');
    segs.push({ t: 0, len: Math.max(0, len), x0: P[i].x + e.ux * v.t, z0: P[i].z + e.uz * v.t, th0: e.th, cos: e.ux, sin: e.uz, s0: 0 });
    if (w.phi > 1e-9) segs.push({ t: 1, len: w.R * w.phi, r: w.R, sg: w.sg, ang: w.phi, x0: P[(i + 1) % m].x - e.ux * w.t, z0: P[(i + 1) % m].z - e.uz * w.t, th0: e.th, s0: 0, cx: 0, cz: 0 });
  }
  let cum = 0;
  for (const q of segs) {
    q.s0 = cum; cum += q.len;
    if (q.t === 1) { q.cx = q.x0 + q.sg * q.r * Math.sin(q.th0); q.cz = q.z0 - q.sg * q.r * Math.cos(q.th0); }   // centro de la curva: x0 - sg·r·n0 con n0 = (-sin th0, cos th0)
  }
  const sOff = segs[0].len / 2;
  const list = segs.filter(q => q.len > 1e-6);
  const P0 = { id, hw, S, segs: list, cP: cum, sOff, T: { x: 0, z: 0 }, free: 0, bb: null, ext: 0 };
  // el «centro» del circuito: el lugar de adentro más lejos de la pista (ahí van el lago y la torre) pasa a ser el origen (0, 0) del mundo
  const NS = 240, sx = [], sz = [], o = { x: 0, z: 0, th: 0, k: 1 };
  for (let i = 0; i < NS; i++) { pathFrame(P0, START + i * cum / NS, 0, o); sx.push(o.x); sz.push(o.z); }
  let x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9;
  for (let i = 0; i < NS; i++) { if (sx[i] < x0) x0 = sx[i]; if (sx[i] > x1) x1 = sx[i]; if (sz[i] < z0) z0 = sz[i]; if (sz[i] > z1) z1 = sz[i]; }
  const inside = (X, Z) => { let c = false; for (let i = 0, j = NS - 1; i < NS; j = i++) if ((sz[i] > Z) !== (sz[j] > Z) && X < (sx[j] - sx[i]) * (Z - sz[i]) / (sz[j] - sz[i]) + sx[i]) c = !c; return c; };
  const clear = (X, Z) => {      // distancia a la línea central (poligonal de las muestras)
    let best = 1e18;
    for (let i = 0, j = NS - 1; i < NS; j = i++) {
      const ax = sx[j], az = sz[j], bx = sx[i] - ax, bz = sz[i] - az, l2 = bx * bx + bz * bz;
      let u = l2 > 0 ? ((X - ax) * bx + (Z - az) * bz) / l2 : 0; u = u < 0 ? 0 : u > 1 ? 1 : u;
      const dx = X - ax - u * bx, dz = Z - az - u * bz, d2 = dx * dx + dz * dz;
      if (d2 < best) best = d2;
    }
    return Math.sqrt(best);
  };
  let bx = (x0 + x1) / 2, bz = (z0 + z1) / 2, bc = -1, st = Math.max(x1 - x0, z1 - z0) / 36;
  for (let pass = 0; pass < 3; pass++) {
    const cx = bc < 0 ? (x0 + x1) / 2 : bx, cz = bc < 0 ? (z0 + z1) / 2 : bz, n = pass === 0 ? 36 : 6;
    const sp = pass === 0 ? st : st / 3;
    for (let a = -n; a <= n; a++) for (let b = -n; b <= n; b++) {
      const X = cx + a * sp, Z = cz + b * sp;
      if (!inside(X, Z)) continue;
      const c = clear(X, Z);
      if (c > bc + 1e-9) { bc = c; bx = X; bz = Z; }
    }
    if (pass > 0) st = sp;
  }
  if (bc < 0) { bx = (x0 + x1) / 2; bz = (z0 + z1) / 2; bc = clear(bx, bz); }
  for (const q of list) { q.x0 -= bx; q.z0 -= bz; if (q.t === 1) { q.cx -= bx; q.cz -= bz; } }
  P0.T = { x: bx, z: bz }; P0.free = bc - hw;
  P0.bb = { x0: x0 - bx, x1: x1 - bx, z0: z0 - bz, z1: z1 - bz };
  P0.px = sx.map(v => v - bx); P0.pz = sz.map(v => v - bz);        // la línea central, en 240 puntos (para saber si un punto está adentro del circuito)
  let ext = 0; for (let i = 0; i < NS; i++) { const e = Math.hypot(sx[i] - bx, sz[i] - bz); if (e > ext) ext = e; }
  P0.ext = ext + hw;
  return P0;
}
function pathSeg(P, s) {                                // el tramo que contiene la posición s (0 ≤ s < cP)
  const g = P.segs; let lo = 0, hi = g.length - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (g[mid].s0 <= s) lo = mid; else hi = mid - 1; }
  return g[lo];
}
const pathS = (P, x) => { const s = (x - START) + P.sOff, c = P.cP; return ((s % c) + c) % c; };
// (avance, lateral) -> mundo + rumbo (igual que el óvalo)
export function pathFrame(P, x, d, o = _F) {
  const s = pathS(P, x), q = pathSeg(P, s), u = s - q.s0;
  if (q.t === 0) { o.x = q.x0 + u * q.cos - d * q.sin; o.z = q.z0 + u * q.sin + d * q.cos; o.th = q.th0; o.k = 1; }
  else {
    const th = q.th0 - q.sg * u / q.r, rr = q.sg * q.r + d;
    o.x = q.cx - rr * Math.sin(th); o.z = q.cz + rr * Math.cos(th); o.th = th; o.k = 1 + q.sg * d / q.r;
  }
  return o;
}
// mundo -> (avance continuo, lateral, rumbo). Varios tramos pueden «ver» el mismo punto: se elige el que está más cerca del avance anterior («hint»)
export function pathProject(P, X, Z, hint, o) {
  o = o || { x: 0, d: 0, th: 0 };
  const g = P.segs, cP = P.cP, sh = hint === undefined ? -1 : pathS(P, hint), lim = P.hw + 20;
  let bs = 0, bd = 0, bth = 0, bscore = 1e18, bany = 1e18, as = 0, ad = 0, ath = 0;
  for (let i = 0; i < g.length; i++) {
    const q = g[i]; let u, d, th;
    if (q.t === 0) {
      const dx = X - q.x0, dz = Z - q.z0;
      u = dx * q.cos + dz * q.sin; d = -dx * q.sin + dz * q.cos; th = q.th0;
    } else {
      const vx = X - q.cx, vz = Z - q.cz, rho = Math.hypot(vx, vz);
      if (rho < 1e-9) continue;
      d = q.sg * (rho - q.r);
      th = Math.atan2(-q.sg * vx / rho, q.sg * vz / rho);       // normal n(th) = sg·v/|v| = (-sin th, cos th)
      u = -q.sg * q.r * wrapA(th - q.th0);
    }
    if (u < -PEPS || u > q.len + PEPS) continue;
    const s = q.s0 + (u < 0 ? 0 : u > q.len ? q.len : u), ad_ = d < 0 ? -d : d;
    if (ad_ < bany) { bany = ad_; as = s; ad = d; ath = th; }                       // el más cercano a la pista (por si ninguno está en la pista)
    if (ad_ > lim) continue;
    let sc = 0;
    if (sh >= 0) { sc = s - sh; sc -= cP * Math.round(sc / cP); if (sc < 0) sc = -sc; } else sc = ad_;
    if (sc < bscore) { bscore = sc; bs = s; bd = d; bth = th; }
  }
  if (bscore >= 1e18) { bs = as; bd = ad; bth = ath; }
  const x0 = START + bs - P.sOff;
  o.x = x0 + cP * Math.round(((hint === undefined ? x0 : hint) - x0) / cP);
  o.d = bd; o.th = bth;
  return o;
}
// distancia desde un punto del mundo hasta el eje de la pista (se puede ignorar un tramo: «skip» = índice en P.segs)
export function pathDist(P, X, Z, skip) {
  const g = P.segs; let best = 1e18;
  for (let i = 0; i < g.length; i++) {
    if (i === skip) continue;
    const q = g[i]; let dd;
    if (q.t === 0) {
      const dx = X - q.x0, dz = Z - q.z0; let u = dx * q.cos + dz * q.sin; u = u < 0 ? 0 : u > q.len ? q.len : u;
      dd = Math.hypot(dx - u * q.cos, dz - u * q.sin);
    } else {
      const vx = X - q.cx, vz = Z - q.cz, rho = Math.hypot(vx, vz);
      const th = Math.atan2(-q.sg * vx / (rho || 1), q.sg * vz / (rho || 1)), u = -q.sg * q.r * wrapA(th - q.th0);
      if (rho > 1e-9 && u >= 0 && u <= q.len) dd = Math.abs(rho - q.r);
      else {
        let m = 1e18;
        for (const uu of [0, q.len]) { const t2 = q.th0 - q.sg * uu / q.r, ex = q.cx - q.sg * q.r * Math.sin(t2), ez = q.cz + q.sg * q.r * Math.cos(t2); const e = Math.hypot(X - ex, Z - ez); if (e < m) m = e; }
        dd = m;
      }
    }
    if (dd < best) best = dd;
  }
  return best;
}
// lado «de afuera» de la pista en el avance x (+1 / -1): en una curva es el lado de afuera de la curva; en una recta, +1
export function pathSide(P, x) { const q = pathSeg(P, pathS(P, x)); return q.t === 1 ? q.sg : 1; }
// ¿el punto está adentro del circuito (rodeado por la pista)?
export function pathInside(P, X, Z) {
  const sx = P.px, sz = P.pz, n = sx.length; let c = false;
  for (let i = 0, j = n - 1; i < n; j = i++) if ((sz[i] > Z) !== (sz[j] > Z) && X < (sx[j] - sx[i]) * (Z - sz[i]) / (sz[j] - sz[i]) + sx[i]) c = !c;
  return c;
}
// largo de una vuelta del óvalo clásico para un semiancho hw (las mismas fórmulas de makeTrack)
export function ovalLapLen(hw) {
  const cR = Math.max(70, Math.round((hw + 4) * 1.5 + 28)), cS = Math.max(110, Math.round((900 - 2 * Math.PI * cR) / 2));
  return 2 * cS + 2 * Math.PI * cR;
}
// límite de velocidad de una curva para un auto de la computadora que va por el carril d: v ≤ √(A·radio del carril). Mira un poco adelante para frenar antes.
export function pathCap(P, x, d) {
  let cap = 1e9;
  for (const ax of [0, 28]) {
    const q = pathSeg(P, pathS(P, x + ax));
    if (q.t === 1) { const r = q.r + q.sg * d, v = Math.sqrt(CORNER_A * (r > 6 ? r : 6)); if (v < cap) cap = v; }
  }
  return cap;
}

export function makeTrack({ circ, n, laps, layout }) {
  const W = trackW(n), hw = W / 2;
  const t = { circ: !!circ, n, W, hw, laps: laps || LAPS_DEF, spd: circ ? 1.3 : 1 };
  layout = cleanLayout(layout); t.layout = 'oval'; t.path = null;
  if (t.circ && layout !== 'oval') {            // pista con forma libre del catálogo
    t.layout = layout; t.path = buildPath(layout, hw);
    t.cR = 0; t.cS = 0; t.cP = t.path.cP;
    t.finishX = START + t.laps * t.cP;
    t.boxGap = t.laps <= 3 ? 120 : 140;
  } else if (t.circ) {   // mismas fórmulas que setupCircuit() del juego: la pista dibujada y la simulada coinciden
    t.cR = Math.max(70, Math.round((hw + 4) * 1.5 + 28));
    t.cS = Math.max(110, Math.round((900 - 2 * Math.PI * t.cR) / 2));
    t.cP = 2 * t.cS + 2 * Math.PI * t.cR;
    t.finishX = START + t.laps * t.cP;
    t.boxGap = t.laps <= 3 ? 120 : 140;
  } else { t.cR = 0; t.cS = 0; t.cP = 1e9; t.finishX = STRAIGHT_L; t.boxGap = 70; }
  return t;
}

const _F = { x: 0, z: 0, th: 0, k: 1 };
// (avance, lateral) -> mundo + rumbo de la pista
export function frame(t, x, d, o = _F) {
  if (!t.circ) { o.x = x; o.z = d; o.th = 0; o.k = 1; return o; }
  if (t.path) return pathFrame(t.path, x, d, o);
  const { cS, cR, cP } = t;
  let s = (x - START) + cS / 2; s = ((s % cP) + cP) % cP;
  if (s < cS) { o.x = -cS / 2 + s; o.z = cR + d; o.th = 0; o.k = 1; }
  else if (s < cS + Math.PI * cR) { const a = (s - cS) / cR, r = cR + d; o.x = cS / 2 + r * Math.sin(a); o.z = r * Math.cos(a); o.th = -a; o.k = r / cR; }
  else if (s < 2 * cS + Math.PI * cR) { o.x = cS / 2 - (s - cS - Math.PI * cR); o.z = -(cR + d); o.th = -Math.PI; o.k = 1; }
  else { const a = (s - 2 * cS - Math.PI * cR) / cR, r = cR + d; o.x = -cS / 2 - r * Math.sin(a); o.z = -r * Math.cos(a); o.th = -Math.PI - a; o.k = r / cR; }
  return o;
}

// mundo -> (avance continuo, lateral, rumbo de la pista). «hint» es el avance anterior (para no perder la cuenta de vueltas)
export function project(t, X, Z, hint, o) {
  o = o || { x: 0, d: 0, th: 0 };
  if (!t.circ) { o.x = X; o.d = Z; o.th = 0; return o; }
  if (t.path) return pathProject(t.path, X, Z, hint, o);
  const { cS, cR, cP } = t;
  let s, d, th;
  if (X > cS / 2) { const px = X - cS / 2, a = Math.atan2(px, Z); s = cS + a * cR; d = Math.hypot(px, Z) - cR; th = -a; }
  else if (X < -cS / 2) { const px = -cS / 2 - X, a = Math.atan2(px, -Z); s = 2 * cS + Math.PI * cR + a * cR; d = Math.hypot(px, Z) - cR; th = -Math.PI - a; }
  else if (Z >= 0) { s = X + cS / 2; d = Z - cR; th = 0; }
  else { s = cS + Math.PI * cR + (cS / 2 - X); d = -Z - cR; th = -Math.PI; }
  const x0 = START + s - cS / 2;
  o.x = x0 + cP * Math.round(((hint === undefined ? x0 : hint) - x0) / cP);
  o.d = d; o.th = th;
  return o;
}

/* ---------------- manejo del auto (un jugador) ---------------- */
export const PH = {
  vmax: 54,        // velocidad máxima normal (unidades por segundo)
  acc: 55,         // aceleración inicial
  brake: 95,       // frenado
  coast: .3,       // freno motor al soltar el acelerador (1/s)
  yaw: 2.5,        // giro máximo (rad/s) con el volante a fondo, a velocidad baja
  yawFall: .9,     // cuánto cuesta girar a alta velocidad
  grip: 6.5,       // agarre lateral (1/s): más alto = menos derrape
  steerRate: 10,   // qué tan rápido responde el volante (1/s)
  wallBounce: .2,  // rebote contra las vallas
  half: 1.5,       // margen entre el centro del auto y la valla
  boostV: 26,      // velocidad extra del turbo
  carL: 3.6,       // largo del auto para los choques (distancia mínima entre centros, uno detrás de otro)
  carW: 2.15,      // ancho del auto para los choques (uno al lado del otro)
  bounce: .25,     // rebote en los choques entre autos
};

// Entrada de un jugador en un instante: volante -100..100, acelerador 0..100, freno 0..100, usar objeto 0/1 (siempre números enteros)
export const NOINPUT = Object.freeze({ st: 0, th: 0, br: 0, use: 0 });
export function qin(st, th, br, use) {
  return { st: clamp(Math.round(st * 100), -100, 100), th: clamp(Math.round(th * 20) * 5, 0, 100), br: clamp(Math.round(br * 20) * 5, 0, 100), use: use ? 1 : 0 };
}

// los contadores de estado (turbo, lentitud, aturdimiento, escudo) bajan con el tiempo
export function tickMods(c, dt) {
  if (c.grace > 0) c.grace -= dt;
  if (c.boost > 0) c.boost -= dt;
  if (c.slow > 0) c.slow -= dt;
  if (c.shield > 0) c.shield -= dt;
  if (c.stun > 0) { c.stun -= dt; c.ang += 16 * dt; if (c.stun <= 0) { c.stun = 0; c.ang = 0; } }
}

const _P = { x: 0, d: 0, th: 0 };
const _G = { x: 0, z: 0, th: 0, k: 1 };
// Un paso de física del auto de un jugador (dt = 1/60). Modifica «c» (x, d, psi, speed, X, Z, th, wvx, wvz, st).
// Devuelve la fuerza del golpe contra la valla (0 si no tocó) para el sonido.
export function stepHuman(c, inp, dt, t) {
  if (c.wvx !== c.wvx || c.wvz !== c.wvz || c.X !== c.X || c.Z !== c.Z || c.th !== c.th || c.st !== c.st) {        // número roto (NaN): no debería pasar, pero si pasa se rescata el auto donde estaba
    if (!(c.x === c.x)) c.x = START - 5;
    if (!(c.d === c.d)) c.d = 0;
    if (!(c.psi === c.psi)) c.psi = 0;
    c.speed = 0; toHuman(c, t);
  }
  let st = 0, thr = 0, brk = 0;
  if (!c.dead && c.stun <= 0) { st = inp.st / 100; thr = inp.th / 100; brk = inp.br / 100; }
  c.st += (st - c.st) * Math.min(1, dt * PH.steerRate);

  // 1) el volante gira el auto (cuanto más rápido va, menos gira)
  let fx = Math.cos(c.th), fz = Math.sin(c.th);
  let vf = c.wvx * fx + c.wvz * fz;
  c.th += c.st * PH.yaw * clamp(Math.abs(vf) / 6, 0, 1) / (1 + PH.yawFall * (vf / PH.vmax) * (vf / PH.vmax)) * dt;
  fx = Math.cos(c.th); fz = Math.sin(c.th);
  const nx = -fz, nz = fx;                               // costado derecho del auto
  vf = c.wvx * fx + c.wvz * fz;                          // la velocidad que traía ahora se reparte entre «adelante» y «de lado» (así nace el derrape)
  let vl = c.wvx * nx + c.wvz * nz;

  // 2) acelerar, frenar o soltar
  let vmax = PH.vmax;
  if (c.boost > 0) vmax += PH.boostV;
  if (c.slow > 0) vmax *= .55;
  if (c.stun > 0) vmax *= .12;
  if (c.dead) vmax = 0;
  const vd = thr * vmax;
  if (vmax > 0 && vd > vf) vf += Math.min(vd - vf, PH.acc * (c.boost > 0 ? 2 : 1) * (1 - Math.max(0, vf) / vmax * .7) * dt);
  else if (vf > vmax) vf -= Math.min(vf - vmax, Math.max(vf - vmax, 8) * (c.stun > 0 ? 6 : 3.5) * dt);   // por encima del tope (se acabó el turbo, lo aturdieron…): baja rápido
  else if (thr <= 0 || vd < vf) vf -= Math.min(vf, (PH.coast * vf + (thr <= 0 ? 3 : 0)) * dt);
  if (brk > 0) vf = Math.max(0, vf - brk * PH.brake * dt);
  if (c.dead) vf *= Math.pow(.2, dt);
  vl *= Math.exp(-PH.grip * dt);                          // el agarre va enderezando la trayectoria
  c.wvx = vf * fx + vl * nx; c.wvz = vf * fz + vl * nz;

  // 3) mover
  c.X += c.wvx * dt; c.Z += c.wvz * dt;
  project(t, c.X, c.Z, c.x, _P);
  let hit = 0;
  const dm = t.hw - PH.half;
  if (_P.d > dm || _P.d < -dm) {                          // contra la valla: se corrige la posición, rebota un poco y pierde velocidad
    const sg = _P.d > 0 ? 1 : -1;
    frame(t, _P.x, sg * dm, _G);
    c.X = _G.x; c.Z = _G.z;
    const ntx = -Math.sin(_P.th) * sg, ntz = Math.cos(_P.th) * sg;     // hacia afuera de la pista
    const vn = c.wvx * ntx + c.wvz * ntz;
    if (vn > 0) {
      c.wvx -= (1 + PH.wallBounce) * vn * ntx; c.wvz -= (1 + PH.wallBounce) * vn * ntz;
      const k = 1 - clamp(vn / PH.vmax, 0, 1) * .5; c.wvx *= k; c.wvz *= k;
      hit = vn;
    }
    // el roce enlentece y endereza un poco el auto hacia el sentido de la pista (así no queda de frente a la valla)
    c.wvx *= 1 - .9 * dt; c.wvz *= 1 - .9 * dt;
    c.th += wrapA(_P.th - c.th) * Math.min(1, 1.6 * dt);
    _P.d = sg * dm;
  }
  c.x = _P.x; c.d = _P.d;
  c.psi = wrapA(c.th - _P.th);
  c.speed = Math.max(0, c.wvx * Math.cos(c.th) + c.wvz * Math.sin(c.th));
  return hit;
}

// pone a un auto en modo «jugador» (física) en la posición de pista que tiene ahora
export function toHuman(c, t) {
  frame(t, c.x, c.d, _G);
  c.X = _G.x; c.Z = _G.z; c.th = _G.th + (c.psi || 0);
  c.wvx = c.speed * Math.cos(c.th); c.wvz = c.speed * Math.sin(c.th);
  c.st = 0; c.free = true; c.human = true;
}
// y de vuelta a «computadora» (por ejemplo, el jugador se desconectó)
export function toAI(c, lane, rnd) {
  c.free = false; c.human = false; c.psi = 0; c.vz = 0; c.lane = lane; c.laneT = rnd(.5, 2); c.pace = 0; c.st = 0;
}

// Un paso de «predicción» del auto propio en el cliente en línea: hace lo mismo que el servidor con el auto de un jugador
// (mover, bajar los contadores y usar el objeto), pero sin choques, cajas ni armas: eso lo decide solo el servidor.
// st: estado de la carrera (0 cuenta atrás · 1 carrera · 2 terminó).
export function predictStep(c, inp, t, st) {
  if (st === 0) { c.speed = 0; return 0; }
  const frozen = st === 2;
  const h = stepHuman(c, frozen ? NOINPUT : inp, FIXED, t);
  tickMods(c, FIXED);
  if (c.dead || frozen) return h;
  if (inp.use && !c.prevUse && c.item) {
    if (c.item === 'turbo') c.boost = 2.2; else if (c.item === 'shield') c.shield = 5;
    c.item = null;
  }
  c.prevUse = inp.use ? 1 : 0;
  return h;
}

/* ---------------- el mundo de la carrera ---------------- */
export function createWorld(cfg) {
  const rs = makeRng(cfg.seed >>> 0);
  const rnd = (a, b) => a + rs() * (b - a);
  const players = cfg.players, N = players.length;
  const trk = makeTrack({ circ: cfg.circ, n: N, laps: cfg.laps, layout: cfg.layout });
  const SPD = trk.spd, W = trk.W, hw = trk.hw;
  const aiLevel = cfg.aiLevel || 1;
  const BL = BOX_LEVELS[cfg.boxes] || BOX_LEVELS.normal;
  const nL = Math.max(3, Math.round(W / 5)), laneW = W / nL;
  const laneD = i => (i - (nL - 1) / 2) * laneW;
  const nearLane = d => clamp(Math.round(d / laneW + (nL - 1) / 2), 0, nL - 1);
  const dt = FIXED;
  // El circuito es cerrado: una caja o una mina de la «vuelta 1» también está ahí en las vueltas siguientes.
  const cPw = trk.circ ? trk.cP : 1e9;
  const wrapH = v => v - cPw * Math.round(v / cPw);               // distancia con signo a lo largo de la vuelta, en (-cP/2, cP/2]
  const wrapP = v => ((v % cPw) + cPw) % cPw;                     // distancia hacia adelante, en [0, cP)
  const w = { trk, N, nL, laneW, cars: [], boxes: [], hazards: [], projs: [], events: [], t: 0, cd: 3.2, state: 'count', winner: -1, winNote: '', endTimer: 0, leadLap: 1, nextId: 1, tickN: 0, aiLevel, layout: trk.layout, nodeath: !!cfg.nodeath, boxLevel: BOX_LEVELS[cfg.boxes] ? cfg.boxes : 'normal' };
  const ev = o => w.events.push(o);

  // parrilla de salida: filas de 3, en orden mezclado con la semilla
  const order = players.map((_, i) => i);
  for (let i = N - 1; i > 0; i--) { const j = Math.floor(rs() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
  for (let k = 0; k < N; k++) {
    const i = order[k], p = players[i], r = Math.floor(k / 3), col = k % 3;
    const c = { i, name: p.name, human: !!p.human, free: false, x: START - 5 - r * 8, d: (col - 1) * W * .28, psi: 0, speed: 0, vz: 0, hp: 3,
      item: null, useAt: 0, shield: 0, boost: 0, slow: 0, stun: 0, ang: 0, dead: false, deadAt: 0, lane: 0, laneT: rnd(.5, 2), pace: rnd(-3, 3),
      X: 0, Z: 0, th: 0, wvx: 0, wvz: 0, st: 0, prevUse: 0, scrapeT: 0, slot: k };
    c.lane = nearLane(c.d);
    w.cars[i] = c;
    if (c.human) toHuman(c, trk);
  }

  // cajas de objetos: filas repartidas por la pista; en cada fila las cajas van en lugares distintos del ancho
  const many = BL.fill > 0;
  const per = many ? clamp(Math.round(nL * BL.fill), 3, nL) : Math.max(2, Math.round(N / 4));
  const rowsX = [];
  if (trk.circ) { const nr = Math.max(3, Math.round(trk.cP / (trk.boxGap * BL.gapK))), sp = trk.cP / nr; for (let q = 0; q < nr; q++) rowsX.push(START + 75 + q * sp); }
  else for (let x = 90; x < STRAIGHT_L - 60; x += 70 * BL.gapK) rowsX.push(x);
  for (const x of rowsX) {
    if (many) {            // «muchas»: el ancho de la pista se parte en tantas franjas como cajas; una caja al azar dentro de cada franja (así cubren todo el ancho y no se amontonan)
      const stride = nL / per;
      for (let k = 0; k < per; k++) {
        const l = Math.min(nL - 1, Math.floor(k * stride + rs() * stride));
        w.boxes.push({ x: x + rnd(-8, 8), d: laneD(l) + rnd(-1.2, 1.2), cd: 0 });
      }
      continue;
    }
    const used = new Set();
    for (let k = 0; k < per && used.size < nL; k++) {
      let l; do { l = Math.floor(rs() * nL); } while (used.has(l)); used.add(l);
      w.boxes.push({ x: x + rnd(-8, 8), d: laneD(l) + rnd(-1.2, 1.2), cd: 0 });
    }
  }

  const alive = () => w.cars.filter(c => !c.dead);

  function hit(c, by) {
    if (c.dead) return;
    if (c.shield > 0) { c.shield = 0; ev({ t: 'shield', i: c.i }); return; }
    if (w.nodeath) {                                          // modo «sin eliminaciones»
      if (c.grace > 0) return;
      c.stun = 1.1; c.grace = 2.6; ev({ t: 'hit', i: c.i });
      return;
    }
    c.hp--; c.stun = 1.1; ev({ t: 'hit', i: c.i });
    if (c.hp <= 0) {
      c.dead = true; c.deadAt = w.t; c.stun = 0; c.boost = 0; c.item = null;
      ev({ t: 'dead', i: c.i, by: by ? by.i : -1 });
      ev({ t: 'say', text: by ? `💥 ${by.name} destruyó a ${c.name}` : `💥 ${c.name} explotó` });
      const al = alive();
      if (w.state === 'race' && al.length === 1) win(al[0], 'Último auto en pie');
      else if (w.state === 'race' && al.length === 0) win(c, 'Último en explotar');
    }
  }
  function win(c, note) {
    w.winner = c.i; w.winNote = note; w.state = 'end'; w.endTimer = 2.4;
    ev({ t: 'win', i: c.i }); ev({ t: 'say', text: `🏆 ¡${c.name} gana!` });
  }
  w.hit = hit;

  function useItem(c) {
    let it = c.item;
    const ahead = w.cars.filter(o => !o.dead && o !== c && o.x > c.x);
    const ca = Math.cos(c.psi || 0), sa = Math.sin(c.psi || 0);
    if (it === 'missile') {
      if (!ahead.length) it = 'mine';
      else {
        const tg = ahead.reduce((a, b) => (b.x - c.x < a.x - c.x) ? b : a);
        w.projs.push({ id: w.nextId++, x: c.x + 3 * ca, d: c.d + 3 * sa, tg: tg.i, owner: c.i, age: 0 });
        ev({ t: 'use', i: c.i, k: 'missile' });
      }
    }
    if (it === 'rayo') {
      if (!ahead.length) it = 'turbo';
      else {
        const hits = [];
        ahead.forEach(o => { hits.push([o.x, o.d]); if (o.shield > 0) o.shield = 0; else { o.slow = 2.6; o.stun = Math.max(o.stun, .5); } });
        ev({ t: 'bolts', i: c.i, p: hits });
        ev({ t: 'say', text: `🌩️ ${c.name} lanzó un rayo` });
      }
    }
    if (it === 'mine') { w.hazards.push({ id: w.nextId++, type: 'mine', x: c.x - 5 * ca, d: c.d - 5 * sa, owner: c.i, age: 0 }); ev({ t: 'use', i: c.i, k: 'mine' }); }
    if (it === 'oil') { w.hazards.push({ id: w.nextId++, type: 'oil', x: c.x - 5 * ca, d: c.d - 5 * sa, owner: c.i, age: 0 }); ev({ t: 'use', i: c.i, k: 'oil' }); }
    if (it === 'shield') { c.shield = 5; ev({ t: 'use', i: c.i, k: 'shield' }); }
    if (it === 'turbo') { c.boost = 2.2; ev({ t: 'use', i: c.i, k: 'turbo' }); }
    c.item = null;
  }
  w.useItem = useItem;

  function chooseLane(c) {
    let nl = c.lane;
    if (!c.item && rs() < .7) {
      let best = null, bd = 1e9;
      for (const b of w.boxes) { if (b.cd > 0) continue; const dx = trk.circ ? wrapP(b.x - c.x) : b.x - c.x; if (dx > 10 && dx < 80 && dx < bd) { bd = dx; best = b; } }
      if (best) nl = nearLane(best.d);
    }
    if (nl === c.lane && rs() < .6) nl = c.lane + (rs() < .5 ? -1 : 1);
    c.lane = clamp(nl, 0, nL - 1);
  }

  /* Choques entre autos. Solo se mueven los autos de jugadores: los de la computadora van sobre «riel» y no se desvían,
     así que para ellos el jugador es como chocar contra un muro que avanza. Dos jugadores se empujan entre sí. */
  const cP = trk.circ ? trk.cP : 1e9;
  function trackVel(c, o) {                       // velocidad del auto en ejes de pista (adelante, lado)
    if (c.human) { const thT = c.th - c.psi, co = Math.cos(thT), si = Math.sin(thT); o.x = c.wvx * co + c.wvz * si; o.d = -c.wvx * si + c.wvz * co; o.co = co; o.si = si; }
    else { o.x = c.speed; o.d = clamp(c.vz || 0, -14, 14); o.co = 1; o.si = 0; }
    return o;
  }
  const _va = { x: 0, d: 0, co: 1, si: 0 }, _vb = { x: 0, d: 0, co: 1, si: 0 };
  function push(c, ax, ad, jx, jd) {              // desplaza al auto de un jugador (ejes de pista) y le cambia la velocidad
    const thT = c.th - c.psi, co = Math.cos(thT), si = Math.sin(thT);
    c.X += ax * co - ad * si; c.Z += ax * si + ad * co;
    c.wvx += jx * co - jd * si; c.wvz += jx * si + jd * co;
    project(trk, c.X, c.Z, c.x, _P);
    const dm = trk.hw - PH.half;
    if (_P.d > dm || _P.d < -dm) { _P.d = _P.d > 0 ? dm : -dm; frame(trk, _P.x, _P.d, _G); c.X = _G.x; c.Z = _G.z; }
    c.x = _P.x; c.d = _P.d; c.psi = wrapA(c.th - _P.th);
    c.speed = Math.max(0, c.wvx * Math.cos(c.th) + c.wvz * Math.sin(c.th));
  }
  function collide() {
    const cs = w.cars;
    for (let i = 0; i < cs.length; i++) {
      const a = cs[i]; if (a.dead) continue;
      for (let j = i + 1; j < cs.length; j++) {
        const b = cs[j]; if (b.dead || (!a.human && !b.human)) continue;
        let dx = a.x - b.x; dx -= cP * Math.round(dx / cP);
        if (dx >= PH.carL || dx <= -PH.carL) continue;
        const dd = a.d - b.d, q = (dx / PH.carL) * (dx / PH.carL) + (dd / PH.carW) * (dd / PH.carW);
        if (q >= 1) continue;
        let nx = dx, nd = dd, len = Math.hypot(nx, nd);
        if (len < 1e-4) { nx = 0; nd = (i + j) % 2 ? 1 : -1; len = 1; }
        const k = 1 / Math.sqrt(Math.max(q, 1e-6)) - 1;          // cuánto hay que separarlos (en la misma dirección que une sus centros)
        const sx = dx * k, sd = (Math.abs(dd) < 1e-4 ? nd * 1e-3 : dd) * k;
        nx /= len; nd /= len;
        trackVel(a, _va); trackVel(b, _vb);
        const rel = (_va.x - _vb.x) * nx + (_va.d - _vb.d) * nd;       // < 0: se están acercando
        const J = rel < 0 ? -(1 + PH.bounce) * rel : 0;
        const both = a.human && b.human;
        if (a.human) push(a, both ? sx / 2 : sx, both ? sd / 2 : sd, (both ? J / 2 : J) * nx, (both ? J / 2 : J) * nd);
        if (b.human) push(b, both ? -sx / 2 : -sx, both ? -sd / 2 : -sd, -(both ? J / 2 : J) * nx, -(both ? J / 2 : J) * nd);
        if (J > 5) for (const c of [a, b]) if (c.human && w.t - (c.bumpT || -9) > .25) { c.bumpT = w.t; ev({ t: 'bump', i: c.i, v: Math.min(1, J / 40) }); }
      }
    }
  }

  /* Un paso (1/60 s). «inputs»: lista por número de auto con la entrada de cada jugador (o nada). */
  w.step = function (inputs) {
    w.events.length = 0;
    w.tickN++;
    w.t += dt;
    if (w.state === 'count') {
      const before = Math.ceil(w.cd); w.cd -= dt;
      if (Math.ceil(w.cd) !== before && w.cd > 0) ev({ t: 'beep' });
      if (w.cd <= 0) { w.state = 'race'; ev({ t: 'go' }); }
    }
    let maxX = 0; for (const c of w.cars) if (!c.dead) maxX = Math.max(maxX, c.x);
    let fin = null;

    for (const c of w.cars) {
      if (c.human) {                                        // ---- auto de un jugador ----
        if (w.state === 'count') { c.speed = 0; continue; }
        const inp = (inputs && inputs[c.i]) || NOINPUT;
        const frozen = w.state === 'end';
        const h = stepHuman(c, frozen ? NOINPUT : inp, dt, trk);
        if (h > 6 && w.t - c.scrapeT > .3) { c.scrapeT = w.t; ev({ t: 'scrape', i: c.i, v: Math.min(1, h / 40) }); }
        if (c.dead || frozen) { tickMods(c, dt); continue; }
        tickMods(c, dt);
        if (!c.item) {
          for (const b of w.boxes) if (b.cd <= 0 && Math.abs(trk.circ ? wrapH(b.x - c.x) : b.x - c.x) < 3.4 && Math.abs(b.d - c.d) < 3.8) { c.item = POOL[Math.floor(rs() * POOL.length)]; b.cd = 5; ev({ t: 'pick', i: c.i, k: c.item }); break; }
        }
        if (inp.use && !c.prevUse && c.item) useItem(c);
        c.prevUse = inp.use ? 1 : 0;
        if (c.x >= trk.finishX && w.state === 'race') { if (!fin || c.x > fin.x) fin = c; }
        continue;
      }
      // ---- auto de la computadora (sobre «riel», como siempre) ----
      const tz = laneD(c.lane);
      c.d += (tz - c.d) * Math.min(1, dt * 5); c.vz = (tz - c.d) * 5;
      if (c.dead) { c.speed *= Math.pow(.2, dt); c.x += c.speed * dt; continue; }
      if (w.state === 'count') continue;
      if (w.state === 'end') { c.speed *= Math.pow(.3, dt); c.x += c.speed * dt; continue; }
      c.pace += (rs() - .5) * 30 * dt - c.pace * .6 * dt; c.pace = clamp(c.pace, -4.5, 4.5);
      let tgt = (34 + c.pace + clamp((maxX - c.x) * .05, 0, 8)) * SPD * aiLevel;
      if (c.boost > 0) tgt += 24 * SPD;
      if (c.slow > 0) tgt *= .55;
      if (c.stun > 0) tgt *= .12;
      if (trk.path) { const cap = pathCap(trk.path, c.x, c.d); if (tgt > cap) tgt = cap; }
      c.speed += (tgt - c.speed) * Math.min(1, dt * (c.stun > 0 ? 6 : 2.5));
      c.x += c.speed * dt;
      tickMods(c, dt);
      c.laneT -= dt; if (c.laneT <= 0) { c.laneT = rnd(1, 3); chooseLane(c); }
      if (!c.item) {
        for (const b of w.boxes) if (b.cd <= 0 && Math.abs(trk.circ ? wrapH(b.x - c.x) : b.x - c.x) < 3.4 && Math.abs(b.d - c.d) < 3.8) { c.item = POOL[Math.floor(rs() * POOL.length)]; c.useAt = w.t + rnd(.7, 2.3); b.cd = 5; ev({ t: 'pick', i: c.i, k: c.item }); break; }
      } else if (w.t >= c.useAt) useItem(c);
      if (c.x >= trk.finishX && w.state === 'race') { if (!fin || c.x > fin.x) fin = c; }
    }
    if (w.state !== 'count') collide();
    if (fin && w.state === 'race') win(fin, trk.circ ? (trk.laps === 1 ? 'Completó la vuelta primero' : `Completó las ${trk.laps} vueltas primero`) : 'Cruzó la meta primero');

    if (trk.circ && w.state === 'race') {
      let lead = null; for (const c of w.cars) if (!c.dead && (!lead || c.x > lead.x)) lead = c;
      if (lead) {
        const lp = clamp(Math.floor((lead.x - START) / trk.cP) + 1, 1, trk.laps);
        if (lp > w.leadLap) { w.leadLap = lp; ev({ t: 'lap', n: lp, i: lead.i }); ev({ t: 'say', text: `🏁 ${lead.name} lidera la vuelta ${lp}` }); }
      }
    }
    for (const b of w.boxes) if (b.cd > 0) b.cd -= dt;

    if (w.state !== 'end') {
      for (let i = w.projs.length - 1; i >= 0; i--) {                   // cohetes: persiguen a su objetivo
        const p = w.projs[i], tg = w.cars[p.tg]; p.age += dt;
        if (tg.dead || p.age > 8) { w.projs.splice(i, 1); continue; }
        const dx = tg.x - p.x, dd = tg.d - p.d, dist = Math.hypot(dx, dd) || 1, sp = 85 * SPD;
        p.x += dx / dist * sp * dt; p.d += dd / dist * sp * dt; p.ux = dx / dist; p.ud = dd / dist;
        if (dist < 2.8) { ev({ t: 'boom', x: tg.x, d: tg.d, s: .8 }); hit(tg, w.cars[p.owner]); w.projs.splice(i, 1); }
      }
      for (let i = w.hazards.length - 1; i >= 0; i--) {                  // minas y aceite
        const h = w.hazards[i]; h.age += dt;
        if (h.age > 30) { w.hazards.splice(i, 1); continue; }
        let hc = null, hd = -1e9;
        for (const c of w.cars) {
          if (c.dead || c.x < 0) continue;
          if (c.i === h.owner && (trk.circ || h.age < 1)) continue;
          const dx = trk.circ ? wrapH(c.x - h.x) : c.x - h.x;
          if (Math.abs(dx) < 3 && Math.abs(c.d - h.d) < 3.3 && dx > hd) { hd = dx; hc = c; }
        }
        if (hc) {
          if (h.type === 'mine') { ev({ t: 'boom', x: h.x, d: h.d, s: 1 }); hit(hc, w.cars[h.owner]); }
          else { hc.stun = Math.max(hc.stun, 1.4); ev({ t: 'slip', i: hc.i }); }
          w.hazards.splice(i, 1);
        }
      }
    }
    if (w.state === 'end' && w.endTimer > 0) { w.endTimer -= dt; if (w.endTimer <= 0) { w.endTimer = 0; w.over = true; } }
  };

  // un jugador se desconectó: su auto sigue solo (lo maneja la computadora); y si vuelve, retoma el volante
  w.setHuman = function (i, human) {
    const c = w.cars[i];
    if (!c || c.human === human) return;
    if (human) toHuman(c, trk); else toAI(c, nearLane(c.d), rnd);
  };
  w.alive = alive;
  w.ranking = function () {
    const win = w.cars[w.winner], rest = w.cars.filter(c => c !== win);
    const al = rest.filter(c => !c.dead).sort((a, b) => b.x - a.x);
    const de = rest.filter(c => c.dead).sort((a, b) => b.deadAt - a.deadAt);
    return [win, ...al, ...de].filter(Boolean);
  };
  return w;
}

// Un «piloto automático» sencillo para pruebas: sigue la línea central y baja la velocidad en las curvas
export function botInput(w, c, opt = {}) {
  const t = w.trk, vmax = PH.vmax;
  const look = 14 + c.speed * .35;
  const dTarget = opt.d === undefined ? 0 : opt.d;
  frame(t, c.x + look, dTarget, _G);
  const ang = Math.atan2(_G.z - c.Z, _G.x - c.X);
  const err = wrapA(ang - c.th);
  const st = clamp(err * 1.6, -1, 1);
  let th = 1, br = 0;
  const curve = t.circ ? 1 : 0;
  const vCurve = opt.vc || 47;
  if (curve && Math.abs(err) > .25 && c.speed > vCurve) { th = 0; if (c.speed > vCurve + 8) br = 1; }
  return qin(st, th, br, opt.use && c.item ? 1 : 0);
}
