/* ============================================================================
   Carrera en línea · Cloudflare Worker (la «puerta de entrada»)
   · Entrega la página del juego.
   · Crea salas y las maneja (solo con la clave del organizador).
   · Pasa a cada jugador a su sala (un Durable Object por sala).
   Lo prepara el programa: no hace falta entenderlo ni editarlo.
   ============================================================================ */
import { Room } from './room.js';
export { Room };

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET,POST,OPTIONS',
  'access-control-allow-headers': 'content-type,authorization',
  'access-control-max-age': '86400'
};
const J = (o, st) => new Response(JSON.stringify(o), { status: st || 200, headers: Object.assign({ 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }, CORS) });
const okRoom = s => /^[0-9a-f]{8}$/.test(s || '');
const rid = () => { const b = crypto.getRandomValues(new Uint8Array(4)); return [...b].map(x => x.toString(16).padStart(2, '0')).join(''); };
function sameKey(a, b) {                                  // comparación en tiempo constante
  a = String(a || ''); b = String(b || '');
  let d = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) d |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return d === 0;
}
// una clave sirve si tiene al menos 8 caracteres y no es el texto de ejemplo que trae el paquete (que es público)
const goodKey = k => { k = String(k || ''); return k.length >= 8 && !/^escribe-aqui/i.test(k) && k.toLowerCase() !== 'cambia-esta-clave'; };
function isAdmin(req, env) {
  const k = String(env.ADMIN_KEY || '');
  if (!goodKey(k)) return false;                           // sin clave configurada (o muy corta, o la de ejemplo) nadie es organizador
  const h = req.headers.get('authorization') || '';
  return sameKey(h.replace(/^Bearer\s+/i, ''), k);
}
const stub = (env, room) => env.ROOM.get(env.ROOM.idFromName(room));

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    if (url.pathname === '/ws') {
      const room = url.searchParams.get('room');
      if (!okRoom(room)) return new Response('sala no válida', { status: 400 });
      if (req.headers.get('Upgrade') !== 'websocket') return new Response('se esperaba una conexión WebSocket', { status: 426 });
      return stub(env, room).fetch(req);
    }
    if (url.pathname.startsWith('/api/')) {
      try { return await api(req, env, url); } catch (e) { return J({ ok: false, error: 'internal', msg: String(e && e.message || e) }, 500); }
    }
    if (env.ASSETS) return env.ASSETS.fetch(req);
    return new Response('Carrera en línea: servidor activo.', { status: 200 });
  }
};

async function api(req, env, url) {
  const p = url.pathname;
  if (p === '/api/ping') return J({ ok: true, admin: goodKey(env.ADMIN_KEY), v: 1 });
  if (p === '/api/info') {
    const room = url.searchParams.get('room');
    if (!okRoom(room)) return J({ ok: false, error: 'bad_room' }, 400);
    const r = await stub(env, room).fetch('https://room/info');
    return new Response(r.body, { status: r.status, headers: Object.assign({ 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }, CORS) });
  }
  if (p === '/api/car') {                                  // el auto de un jugador (lo valida la propia sala con el «secreto» de su asiento)
    const room = url.searchParams.get('room');
    if (!okRoom(room)) return J({ ok: false, error: 'bad_room' }, 400);
    let r;
    if (req.method === 'POST') {
      const txt = await req.text();
      if (txt.length > 245000) return J({ ok: false, error: 'big', msg: 'La pintura pesa demasiado.' }, 413);
      r = await stub(env, room).fetch('https://room/car', { method: 'POST', body: txt });
    } else r = await stub(env, room).fetch('https://room/car?i=' + encodeURIComponent(url.searchParams.get('i') || '') + '&v=' + encodeURIComponent(url.searchParams.get('v') || ''));
    return new Response(r.body, { status: r.status, headers: Object.assign({ 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }, CORS) });
  }
  // lo que sigue es solo para el organizador
  if (!isAdmin(req, env)) return J({ ok: false, error: 'auth', msg: 'Clave del organizador incorrecta.' }, 401);
  if (p === '/api/create' && req.method === 'POST') {
    const body = await req.json().catch(() => ({}));
    for (let k = 0; k < 4; k++) {
      const room = rid();
      const r = await stub(env, room).fetch('https://room/init', { method: 'POST', body: JSON.stringify(body) });
      if (r.status === 409) continue;
      const d = await r.json();
      return J({ ok: true, room, cfg: d.cfg });
    }
    return J({ ok: false, error: 'busy' }, 503);
  }
  if (p === '/api/op' && req.method === 'POST') {
    const room = url.searchParams.get('room');
    if (!okRoom(room)) return J({ ok: false, error: 'bad_room' }, 400);
    const r = await stub(env, room).fetch('https://room/op', { method: 'POST', body: await req.text() });
    return new Response(r.body, { status: r.status, headers: Object.assign({ 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }, CORS) });
  }
  return J({ ok: false, error: 'not_found' }, 404);
}
