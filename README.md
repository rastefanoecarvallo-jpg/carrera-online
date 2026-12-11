# 🏎️ Carrera en línea — servidor

Servidor gratuito (Cloudflare) para el **Modo online** del juego «Carrera Sorteo 3D»:
cada persona maneja su auto desde su computador o celular, en la misma carrera y en tiempo real.
Los autos sin jugador los maneja la computadora. **Gana quien mejor maneja** (no es un sorteo).

> La guía completa, paso a paso y en español simple, es el PDF **guia-carrera-online.pdf**, que viene aparte de este paquete.

## Instalar (resumen)

1. Este repositorio debe estar en **tu** GitHub y ser **público**.
2. Abre este enlace (cambia `TU-USUARIO` por tu usuario de GitHub):

   `https://deploy.workers.cloudflare.com/?url=https://github.com/TU-USUARIO/carrera-online`

3. Inicia sesión en Cloudflare y autoriza tu GitHub. Cuando pida **ADMIN_KEY**, escribe tu **clave de organizador**
   (una frase larga que solo tú sepas; mínimo 8 caracteres, mejor 15 o más).
4. Al terminar, Cloudflare te da la dirección de tu servidor (termina en `.workers.dev`). Ábrela: aparece el juego.
5. Prueba: abre esa dirección con `/api/ping` al final. Debe decir `"admin":true`.

Si no te pidió la clave: Cloudflare → Workers & Pages → tu servidor → Settings → Variables and Secrets → Add →
tipo **Secret**, nombre `ADMIN_KEY`, tu clave → Deploy.

## Qué contiene

| Archivo | Para qué sirve |
|---|---|
| `public/index.html` | El juego completo (se entrega desde el mismo servidor, gratis). |
| `src/index.js` | La «puerta de entrada»: entrega la página, crea salas (solo con tu clave) y conecta a cada jugador con su sala. |
| `src/room.js` | Cada sala de carreras (un *Durable Object*): recibe lo que aprietan los jugadores y calcula la carrera. |
| `src/core.mjs` | La física de los autos, compartida con el juego para que se sienta fluido. |
| `wrangler.jsonc` | Configuración de Cloudflare (no hace falta tocarla). |
| `.dev.vars.example` | Ejemplo de dónde va la clave de organizador. **La clave de ejemplo no funciona.** |

## Límites del plan gratuito de Cloudflare (resumen)

- 100.000 solicitudes por día en total. Cada jugador gasta cerca de 1 por segundo de carrera
  (Cloudflare cuenta 20 mensajes como 1 solicitud). La página del juego no cuenta.
- Una sala con gente conectada usa tiempo del servidor (unas 28 horas de sala abierta al día en total). Cierra la sala al terminar.
- Si se acaba el cupo, deja de responder hasta las 00:00 UTC. No se cobra.

## Seguridad

- Quien conozca tu clave de organizador puede crear y cerrar salas: **no la compartas**.
- Quien tenga el enlace de una sala puede entrar a ella. Cada sala se borra sola tras 24 horas sin uso.
- El servidor no guarda datos personales: solo el nombre que cada persona escribe, mientras está en la sala.
