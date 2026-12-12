/* ============================================================================
   Sala de carreras en línea · Durable Object de Cloudflare
   Aquí vive la carrera «de verdad» (la misma simulación que usa el juego en el navegador, core.mjs).
   Cada jugador manda lo que aprieta (volante, acelerador, freno, objeto) y recibe, 20 veces por segundo,
   dónde están todos los autos. Los autos sin jugador los maneja la computadora.
   Lo prepara el programa: no hace falta entenderlo ni editarlo.
   ============================================================================ */
import * as CORE from './core.mjs';

const FIXED_MS = 1000 / 60;          // un paso de la simulación
const SNAP_EVERY = 3;                // una foto de la carrera cada 3 pasos = 20 por segundo
const MAX_SEATS = 30;                // autos por carrera
const MAX_CONN = 70;                 // conexiones por sala (jugadores + espectadores)
const QHI = 8;                       // si hay más de 8 entradas esperando (≈130 ms), se descarta una por paso hasta bajar (para no acumular retraso)
const END_HOLD = 14000;              // tiempo que se muestran los resultados antes de volver a la sala de espera
const IDLE_ABORT = 25000;            // si todos se desconectan en plena carrera, se cancela pasado este tiempo
const ROOM_TTL = 24 * 3600 * 1000;   // una sala sin uso se borra sola después de 24 horas
const ITEMS = ['', 'missile', 'mine', 'oil', 'shield', 'turbo', 'rayo'];
const ITEM_CODE = { missile: 1, mine: 2, oil: 3, shield: 4, turbo: 5, rayo: 6 };
const LEVEL = { easy: .82, normal: .95, hard: 1.08 };
const AI_NAMES = ['Rayo', 'Cometa', 'Trueno', 'Fénix', 'Relámpago', 'Ciclón', 'Halcón', 'Jaguar', 'Pantera', 'Cóndor', 'Puma', 'Zorro', 'Lince', 'Tigre', 'Dragón', 'Tornado', 'Meteoro', 'Volcán', 'Huracán', 'Titán', 'Águila', 'Lobo', 'Tiburón', 'Cobra', 'Mamba', 'Bólido', 'Saeta', 'Flecha', 'Centella'];

const clampI = (v, a, b) => Math.max(a, Math.min(b, Math.round(+v) || 0));
const fin = v => (v === v && v !== Infinity && v !== -Infinity) ? v : 0;          // un número roto (NaN) nunca debe llegar a los jugadores: dañaría el mensaje completo
const r1 = v => Math.round(fin(v) * 10) / 10, r2 = v => Math.round(fin(v) * 100) / 100, r3 = v => Math.round(fin(v) * 1000) / 1000, r5 = v => Math.round(fin(v) * 1e5) / 1e5;
const cleanName = (s, max = 18) => String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f<>&"]/g, '').replace(/\s+/g, ' ').trim().slice(0, max);
const rid = n => { const b = crypto.getRandomValues(new Uint8Array(n)); let s = ''; for (const x of b) s += '0123456789abcdef'[x & 15]; return s; };
// ---- autos personalizados (solo estético: el servidor guarda lo que mandó cada jugador y se lo muestra a los demás) ----
const CAR_MODELS = 10;                 // los modelos del garaje del juego
const hexc = (v, d) => /^#?[0-9a-f]{6}$/i.test(String(v)) ? String(v).replace('#', '').toLowerCase() : d;
function cleanCar(o) {
  if (!o || typeof o !== 'object') return null;
  return { m: Number.isInteger(o.m) && o.m >= 0 && o.m < CAR_MODELS ? o.m : 0, c1: hexc(o.c1, 'e63946'), c2: hexc(o.c2, 'ffffff'), s: [0, 1, 2, 3].includes(o.s) ? o.s : 0 };
}
const PAINT_MAX = 240000;              // la pintura viaja como imagen (texto base64): como máximo ~240 mil caracteres
const paintOk = u => typeof u === 'string' && u.length <= PAINT_MAX && /^data:image\/(png|webp);base64,[A-Za-z0-9+\/=]+$/.test(u);
const carPub = c => c ? { m: c.m, c1: c.c1, c2: c.c2, s: c.s, pv: c.pv | 0 } : 0;     // pv: versión de la pintura (0 = sin pintura)
const key = s => String(s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');

export class Room {
  constructor(ctx, env) {
    this.ctx = ctx; this.env = env;
    this.cfg = null;                 // {title, n, laps, track, level, boxes, nodeath, layout}
    this.seats = [];                 // [{name, secret, sock, q, last, recvSeq, ack}]
    this.socks = new Set();          // todas las conexiones
    this.phase = 'lobby';            // lobby | race | end
    this.world = null; this.timer = null; this.tStart = 0; this.tickN = 0; this.evBuf = []; this.race = null;
    this.endTimer = null; this.idleTimer = null;
    ctx.blockConcurrencyWhile(async () => {
      this.cfg = (await ctx.storage.get('cfg')) || null;      // los asientos no se guardan: si el servidor se reinicia, los jugadores vuelven a entrar solos
    });
  }
  newSeat(name, secret) { return { name, secret, sock: null, q: [], last: { st: 0, th: 0, br: 0, use: 0 }, recvSeq: 0, ack: 0, car: null, pvc: 0, carT: 0 }; }
  async save() {
    await this.ctx.storage.put('cfg', this.cfg);
    await this.ctx.storage.setAlarm(Date.now() + ROOM_TTL);
  }
  async alarm() {                    // sala abandonada: se borra
    if (!this.cfg) return;
    if (this.socks.size === 0) { this.stopLoop(); await this.ctx.storage.deleteAlarm(); await this.ctx.storage.deleteAll(); this.cfg = null; this.seats = []; }
    else await this.ctx.storage.setAlarm(Date.now() + ROOM_TTL);
  }

  /* ---------------- entradas HTTP / WebSocket ---------------- */
  async fetch(req) {
    const url = new URL(req.url);
    if (req.headers.get('Upgrade') === 'websocket') return this.upgrade();
    if (url.pathname === '/init' && req.method === 'POST') {
      if (this.cfg) return json({ ok: false, error: 'exists' }, 409);
      this.cfg = this.cleanCfg(await req.json(), {});
      this.seats = []; await this.save();
      return json({ ok: true, cfg: this.cfg });
    }
    if (!this.cfg) return json({ ok: false, error: 'no_room' }, 404);
    if (url.pathname === '/info') return json(this.info());
    if (url.pathname === '/op' && req.method === 'POST') return this.op(await req.json());
    if (url.pathname === '/car') return req.method === 'POST' ? this.carSave(await req.text()) : this.carGet(url);
    return json({ ok: false, error: 'not_found' }, 404);
  }
  cleanCfg(o, old) {
    const n = clampI(o.n === undefined ? (old.n || 8) : o.n, 2, MAX_SEATS);
    return {
      title: cleanName(o.title === undefined ? (old.title || '') : o.title, 40),
      n, laps: clampI(o.laps === undefined ? (old.laps || 4) : o.laps, 1, 8),
      track: (o.track === undefined ? old.track : o.track) === 'straight' ? 'straight' : 'circ',
      level: LEVEL[o.level === undefined ? old.level : o.level] ? (o.level === undefined ? old.level : o.level) : 'normal',
      boxes: (o.boxes === undefined ? old.boxes : o.boxes) === 'muchas' ? 'muchas' : 'normal',        // sin decir nada: «normal» (así una página vieja y el servidor nuevo siguen entendiéndose)
      nodeath: [true, 1, '1', 'true'].includes(o.nodeath === undefined ? old.nodeath : o.nodeath),
      layout: (id => CORE.LAYOUT_IDS.includes(id) ? id : 'oval')(o.layout === undefined ? old.layout : o.layout)      // forma de la pista (sin decir nada: el óvalo de siempre)
    };
  }
  info() {
    return {
      ok: true, cfg: this.cfg, phase: this.phase, spec: this.socks.size - this.seats.filter(s => s.sock).length,
      seats: this.seats.map(s => ({ name: s.name, on: !!s.sock, away: !!s.away, car: carPub(s.car) }))
    };
  }
  carSave(txt) {                                     // un jugador manda su auto (modelo, colores y, si la hay, la pintura)
    if (txt.length > PAINT_MAX + 2000) return json({ ok: false, error: 'big', msg: 'La pintura pesa demasiado.' }, 413);
    let b; try { b = JSON.parse(txt); } catch (e) { return json({ ok: false, error: 'bad' }, 400); }
    if (!b || typeof b !== 'object') return json({ ok: false, error: 'bad' }, 400);
    if (this.phase !== 'lobby') return json({ ok: false, error: 'busy', msg: 'La carrera ya empezó: tu auto nuevo se verá en la próxima.' }, 409);
    const sec = String(b.secret || '');
    const s = sec ? this.seats.find(x => x.secret === sec) : null;
    if (!s) return json({ ok: false, error: 'no_seat', msg: 'Primero entra a la sala.' }, 404);
    const now = Date.now();
    if (now - s.carT < 600) return json({ ok: false, error: 'fast', msg: 'Espera un momento antes de guardar otra vez.' }, 429);
    const st = cleanCar(b.st);
    if (!st) return json({ ok: false, error: 'bad' }, 400);
    let p = s.car ? s.car.p : '', pv = s.car ? s.car.pv : 0;
    if (b.p !== undefined) {                          // sin «p»: la pintura que ya tenía se queda igual
      const np = b.p ? String(b.p) : '';
      if (np && !paintOk(np)) return json({ ok: false, error: 'paint', msg: 'La pintura no es válida.' }, 400);
      if (np !== p) { p = np; pv = np ? ++s.pvc : 0; }
    }
    s.carT = now;
    s.car = Object.assign(st, { p, pv });
    this.sendLobby();
    return json({ ok: true, car: carPub(s.car) });
  }
  carGet(url) {                                      // la pintura de un asiento (los demás jugadores la piden por separado: pesa más que el resto)
    const i = clampI(url.searchParams.get('i'), 0, 99), v = (+url.searchParams.get('v')) | 0, s = this.seats[i];
    if (!s || !s.car || !s.car.p || s.car.pv !== v) return json({ ok: false, error: 'gone' }, 404);
    return json({ ok: true, p: s.car.p });
  }
  async op(m) {
    if (m.op === 'start' || m.op === 'again') {
      if (this.phase === 'race') return json({ ok: false, error: 'busy', msg: 'Ya hay una carrera en marcha.' }, 409);
      if (!this.seats.some(s => s.sock)) return json({ ok: false, error: 'empty', msg: 'No hay jugadores conectados.' }, 409);
      this.startRace(); return json({ ok: true });
    }
    if (m.op === 'cfg') {
      if (this.phase === 'race') return json({ ok: false, error: 'busy', msg: 'No se puede cambiar durante una carrera.' }, 409);
      const c = this.cleanCfg(m, this.cfg);
      if (c.n < this.seats.length) return json({ ok: false, error: 'seats', msg: `Ya hay ${this.seats.length} jugadores: no puede haber menos autos.` }, 409);
      this.cfg = c; await this.save(); this.sendLobby(); return json({ ok: true, cfg: c });
    }
    if (m.op === 'kick') {
      const i = clampI(m.seat, 0, 99), s = this.seats[i];
      if (!s) return json({ ok: false, error: 'no_seat' }, 404);
      if (this.phase === 'race') { if (s.sock) { this.world.setHuman(i, false); s.sock.ws.close(4003, 'expulsado'); } }
      else { if (s.sock) s.sock.ws.close(4003, 'expulsado'); this.seats.splice(i, 1); this.seats.forEach(x => { if (x.sock) x.sock.seat = this.seats.indexOf(x); }); await this.save(); }
      this.sendLobby(); return json({ ok: true });
    }
    if (m.op === 'close') {
      this.stopLoop(); this.bcast({ t: 'closed' });
      for (const k of [...this.socks]) try { k.ws.close(4004, 'sala cerrada'); } catch (e) { }
      if (this.endTimer) { clearTimeout(this.endTimer); this.endTimer = null; }
      await this.ctx.storage.deleteAlarm(); await this.ctx.storage.deleteAll(); this.cfg = null; this.seats = []; this.world = null; this.phase = 'lobby'; this.race = null;
      return json({ ok: true });
    }
    return json({ ok: false, error: 'bad_op' }, 400);
  }
  upgrade() {
    if (!this.cfg) return new Response('no_room', { status: 404 });
    if (this.socks.size >= MAX_CONN) return new Response('full', { status: 503 });
    const pair = new WebSocketPair(), client = pair[0], server = pair[1];
    server.accept();
    const sock = { ws: server, seat: -1, joined: false, n: 0, t0: Date.now(), nt: Date.now(), lm: Date.now() };
    this.socks.add(sock);
    if (!this.sweepTimer) this.sweepTimer = setInterval(() => this.sweep(), 5000);
    server.addEventListener('message', ev => { try { this.onMessage(sock, ev.data); } catch (e) { } });
    server.addEventListener('close', ev => {                      // se contesta el cierre (si no, el navegador queda esperando «cerrando…»)
      const c = ev && ev.code;
      try { server.close(c === 1000 || (c >= 3000 && c <= 4999) ? c : 1000, ''); } catch (e) { }
      this.onClose(sock);
    });
    server.addEventListener('error', () => { try { server.close(1011, 'error'); } catch (e) { } this.onClose(sock); });
    setTimeout(() => { if (!sock.joined) try { server.close(4000, 'sin saludo'); } catch (e) { } }, 10000);
    return new Response(null, { status: 101, webSocket: client });
  }
  send(sock, o) { try { sock.ws.send(typeof o === 'string' ? o : JSON.stringify(o)); } catch (e) { } }
  bcast(o) { const s = JSON.stringify(o); for (const k of this.socks) if (k.joined) this.send(k, s); }

  /* ---------------- mensajes del jugador ---------------- */
  sweep() {
    const now = Date.now();
    for (const k of [...this.socks]) if (now - k.lm > 20000) { try { k.ws.close(4002, 'sin señal'); } catch (e) { } this.onClose(k); }
    if (!this.socks.size && this.sweepTimer) { clearInterval(this.sweepTimer); this.sweepTimer = null; }
  }
  onMessage(sock, data) {
    sock.lm = Date.now();
    if (typeof data !== 'string' || data.length > 6000) return;
    const now = Date.now();
    if (now - sock.nt > 1000) { sock.nt = now; sock.n = 0; }
    if (++sock.n > 80) return;                                     // no más de 80 mensajes por segundo
    let m; try { m = JSON.parse(data); } catch (e) { return; }
    if (!m || typeof m !== 'object') return;
    if (m.t === 'in') return this.input(sock, m);
    if (m.t === 'ping') return this.send(sock, { t: 'pong', c: m.c, k: this.tickN });
    if (m.t === 'away' || m.t === 'back') return this.setAway(sock, m.t === 'away');
    if (m.t === 'hello') return this.hello(sock, m);
  }
  hello(sock, m) {
    if (sock.joined && sock.seat >= 0) return;                      // ya tiene asiento
    if (sock.joined && (m.spec || this.phase !== 'lobby')) return;  // un espectador solo puede pedir asiento en la sala de espera
    let seat = -1, secret = '';
    if (m.secret) {
      const i = this.seats.findIndex(s => s.secret === String(m.secret));
      if (i >= 0) { seat = i; secret = this.seats[i].secret; }
    }
    if (seat >= 0) {                                                // vuelve a su asiento
      const s = this.seats[seat];
      if (s.sock && s.sock !== sock) { const old = s.sock; s.sock = null; old.seat = -1; try { old.ws.close(4001, 'otra pestaña'); } catch (e) { } }
      s.sock = sock; s.away = false; s.q.length = 0; s.recvSeq = 0; sock.seat = seat; s.last = { st: 0, th: 0, br: 0, use: 0 };
      this.seats.forEach((x, i) => { if (x.sock) x.sock.seat = i; });
      if (this.phase === 'race' && this.world) this.world.setHuman(seat, true);
    } else if (!m.spec && this.phase === 'lobby' && this.seats.length < this.cfg.n) {   // asiento nuevo
      let name = cleanName(m.name) || 'Jugador', base = name, k = 2;
      const taken = () => this.seats.some(s => key(s.name) === key(name)) || AI_NAMES.some(a => key(a) === key(name));
      while (taken()) name = (base.slice(0, 15) + ' ' + k++);
      secret = rid(16);
      const s = this.newSeat(name, secret); s.sock = sock; this.seats.push(s); seat = this.seats.length - 1; sock.seat = seat;
      this.save();
    }
    sock.joined = true; sock.name = seat >= 0 ? this.seats[seat].name : '';
    this.send(sock, {
      t: 'welcome', v: 1, you: seat, secret, name: sock.name, cfg: this.cfg, phase: this.phase, tick: this.tickN,
      seats: this.seats.map(s => ({ name: s.name, on: !!s.sock, car: carPub(s.car) })), race: this.phase === 'race' || this.phase === 'end' ? this.race : null
    });
    this.sendLobby();
    if (this.phase === 'race' && this.world) this.send(sock, this.snapshotFor(sock));
    this.touch();
  }
  setAway(sock, away) {
    const s = sock.seat >= 0 ? this.seats[sock.seat] : null;
    if (!s || s.sock !== sock || !!s.away === away) return;
    s.away = away; s.q.length = 0; s.recvSeq = 0; s.last = { st: 0, th: 0, br: 0, use: 0 };
    if (this.phase === 'race' && this.world) this.world.setHuman(sock.seat, !away);
    this.sendLobby();
  }
  touch() { this.ctx.storage.setAlarm(Date.now() + ROOM_TTL).catch(() => { }); if (this.idleTimer && this.seats.some(s => s.sock)) { clearTimeout(this.idleTimer); this.idleTimer = null; } }
  input(sock, m) {
    const s = sock.seat >= 0 ? this.seats[sock.seat] : null;
    if (!s || s.sock !== sock || !Array.isArray(m.s)) return;
    for (const it of m.s.slice(0, 12)) {
      if (!Array.isArray(it)) continue;
      const seq = it[0] | 0;
      if (seq <= s.recvSeq) continue;
      s.recvSeq = seq;
      s.q.push({ seq, st: clampI(it[1], -100, 100), th: clampI(it[2], 0, 100), br: clampI(it[3], 0, 100), use: it[4] ? 1 : 0 });
    }
  }
  onClose(sock) {
    if (!this.socks.delete(sock)) return;
    if (sock.seat >= 0) {
      const s = this.seats[sock.seat];
      if (s && s.sock === sock) {
        s.sock = null; s.q.length = 0;
        if (this.phase === 'race' && this.world) this.world.setHuman(sock.seat, false);        // el auto sigue solo (lo maneja la computadora)
        else if (this.phase === 'lobby') { this.seats.splice(sock.seat, 1); this.seats.forEach((x, i) => { if (x.sock) x.sock.seat = i; }); this.save(); }
      }
    }
    this.sendLobby();
    if (this.phase === 'race' && !this.seats.some(s => s.sock) && !this.idleTimer) {
      this.idleTimer = setTimeout(() => { this.idleTimer = null; if (!this.seats.some(s => s.sock)) this.abortRace(); }, IDLE_ABORT);
    }
  }
  sendLobby() {
    this.bcast({ t: 'lobby', cfg: this.cfg, phase: this.phase, seats: this.seats.map(s => ({ name: s.name, on: !!s.sock, away: !!s.away, car: carPub(s.car) })), spec: this.socks.size - this.seats.filter(s => s.sock).length });
    for (const k of this.socks) if (k.joined) this.send(k, { t: 'you', you: k.seat });
  }

  /* ---------------- la carrera ---------------- */
  startRace() {
    if (this.endTimer) { clearTimeout(this.endTimer); this.endTimer = null; }
    this.stopLoop();
    const cfg = this.cfg, humans = this.seats.map(s => s.name);
    const used = new Set(humans.map(key)), names = humans.slice();
    for (const a of AI_NAMES) { if (names.length >= cfg.n) break; if (!used.has(key(a))) { names.push(a); used.add(key(a)); } }
    const seed = crypto.getRandomValues(new Uint32Array(1))[0];
    const circ = cfg.track !== 'straight', layout = circ && CORE.LAYOUT_IDS.includes(cfg.layout) ? cfg.layout : 'oval';
    this.race = { seed, names, circ, laps: cfg.laps, level: cfg.level, humans: humans.length, bx: cfg.boxes || 'normal', nd: cfg.nodeath ? 1 : 0, ly: layout, cars: this.seats.map(s => carPub(s.car)) };
    this.world = CORE.createWorld({ seed, circ, laps: cfg.laps, players: names.map((n, i) => ({ name: n, human: i < humans.length && !!this.seats[i].sock })), aiLevel: LEVEL[cfg.level] || .95, boxes: cfg.boxes || 'normal', nodeath: !!cfg.nodeath, layout });
    for (const s of this.seats) { s.q.length = 0; s.recvSeq = 0; s.ack = 0; s.last = { st: 0, th: 0, br: 0, use: 0 }; }
    this.phase = 'race'; this.tickN = 0; this.evBuf = []; this.tStart = Date.now(); this.stat = { sv: 0, dr: 0 };
    for (const k of this.socks) if (k.joined) this.send(k, Object.assign({ t: 'start', you: k.seat }, this.race));
    this.sendLobby();
    this.timer = setInterval(() => this.pump(), 8);
    this.pump();
  }
  stopLoop() { if (this.timer) { clearInterval(this.timer); this.timer = null; } }
  abortRace() {
    this.stopLoop(); this.world = null; this.phase = 'lobby'; this.race = null;
    this.seats = this.seats.filter(s => s.sock); this.socks.forEach(k => { k.seat = this.seats.findIndex(s => s.sock === k); });
    this.bcast({ t: 'aborted' }); this.sendLobby();
  }
  pump() {
    if (!this.world) return;
    let due = Math.floor((Date.now() - this.tStart) / FIXED_MS) - this.tickN;
    if (due > 8) { this.tStart += (due - 8) * FIXED_MS; due = 8; }      // si el servidor se atrasó mucho, no intenta recuperar todo de golpe
    for (let i = 0; i < due && this.world; i++) this.stepOnce();
  }
  stepOnce() {
    const w = this.world, ins = [];
    for (let i = 0; i < this.seats.length; i++) {
      const s = this.seats[i];
      if (!s.sock || s.away) continue;
      if (s.q.length > QHI) { const d = s.q.shift(); this.stat.dr++; if (d.use) s.q[0].use = 1; }      // el «usar objeto» de una entrada descartada no se pierde
      const it = s.q.length ? s.q.shift() : null;
      if (it) { s.last = it; s.ack = it.seq; } else if (w.state === 'race') this.stat.sv++;          // sin entrada nueva: se repite la anterior
      ins[i] = { st: s.last.st, th: s.last.th, br: s.last.br, use: it && it.use ? 1 : 0 };
    }
    w.step(ins);
    this.tickN++;
    for (const e of w.events) this.evBuf.push(e);
    if (this.tickN % SNAP_EVERY === 0) this.broadcastSnap();
    if (w.over) this.finish();
  }
  flags(c) { return (c.dead ? 1 : 0) | (c.boost > 0 ? 2 : 0) | (c.shield > 0 ? 4 : 0) | (c.slow > 0 ? 8 : 0) | (c.stun > 0 ? 16 : 0) | (c.human ? 32 : 0); }
  sharedPart() {
    const w = this.world;
    const o = {
      k: this.tickN, st: w.state === 'count' ? 0 : w.state === 'race' ? 1 : 2, cd: r2(w.cd), tm: r2(w.t),
      c: w.cars.map(c => [r2(c.x), r2(c.d), r3(c.psi), r1(c.speed), c.hp, ITEM_CODE[c.item || ''] || 0, this.flags(c)]),
      bx: w.boxes.map(b => b.cd > 0 ? r1(b.cd) : 0),
      hz: w.hazards.map(h => [h.id, h.type === 'mine' ? 0 : 1, r2(h.x), r2(h.d), r1(h.age)]),
      pj: w.projs.map(p => [p.id, r2(p.x), r2(p.d), r3(p.ux || 1), r3(p.ud || 0), r1(p.age)]),
      ev: this.evBuf, win: w.winner
    };
    this.evBuf = [];
    return JSON.stringify(o).slice(1, -1);
  }
  personal(i) {
    const c = this.world.cars[i], s = this.seats[i];
    return '[' + [s ? s.ack : 0, r5(c.x), r5(c.d), r5(c.X), r5(c.Z), r5(c.th), r5(c.wvx), r5(c.wvz), r5(c.st), r5(c.speed), r5(c.psi), r3(c.boost), r3(c.slow), r3(c.stun), r3(c.shield), r3(c.ang), c.hp, ITEM_CODE[c.item || ''] || 0, c.dead ? 1 : 0, c.human ? 1 : 0, c.prevUse ? 1 : 0].join(',') + ']';
  }
  broadcastSnap() {
    const shared = this.sharedPart();
    this.lastShared = shared;
    for (const k of this.socks) {
      if (!k.joined) continue;
      this.send(k, k.seat >= 0 ? `{"t":"s",${shared},"me":${this.personal(k.seat)}}` : `{"t":"s",${shared}}`);
    }
  }
  snapshotFor(sock) {
    const shared = this.lastShared || this.sharedPart();
    return sock.seat >= 0 ? `{"t":"s",${shared},"me":${this.personal(sock.seat)}}` : `{"t":"s",${shared}}`;
  }
  finish() {
    this.broadcastSnap();
    const w = this.world, rk = w.ranking();
    const res = { t: 'end', winner: w.winner, note: w.winNote, time: r2(w.t), stat: this.stat, rank: rk.map(c => ({ i: c.i, name: c.name, dead: !!c.dead })) };
    this.stopLoop(); this.phase = 'end'; this.world = null;
    this.bcast(res); this.sendLobby();
    this.endTimer = setTimeout(() => { this.endTimer = null; if (this.phase === 'end') { this.phase = 'lobby'; this.race = null; this.seats = this.seats.filter(s => s.sock); this.socks.forEach(k => { k.seat = this.seats.findIndex(s => s.sock === k); }); this.sendLobby(); } }, END_HOLD);
  }
}
const json = (o, st) => new Response(JSON.stringify(o), { status: st || 200, headers: { 'content-type': 'application/json; charset=utf-8' } });
