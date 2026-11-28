/**
 * Protección del despliegue público contra abuso de la cuota del modelo.
 *
 *  - ACCESS_CODE (opcional): si está definido, el chat pide un código antes de usarse.
 *    Al validarlo se entrega una cookie HttpOnly firmada (HMAC) que también cubre /out/*.
 *    Sin ACCESS_CODE la app queda abierta (útil en local).
 *  - Límite por IP: RATE_LIMIT_PER_HOUR mensajes (chat + confirmaciones) por hora y visitante.
 *  - Límite global: RATE_LIMIT_GLOBAL_PER_HOUR mensajes por hora entre todos los visitantes,
 *    para que ni muchas IPs juntas agoten la cuota diaria de las keys.
 *  - Sesiones: SESSION_LIMIT_PER_HOUR sesiones nuevas por IP y hora.
 *
 * Las keys nunca salen del servidor: estos controles limitan el USO del chat, que es el único
 * vector por el que un tercero podría consumir la cuota.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import type { Context, MiddlewareHandler } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { getConnInfo } from "@hono/node-server/conninfo";

const COOKIE = "acceso";
const num = (v: string | undefined, d: number) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d);

export const guardConfig = () => ({
  accessRequired: !!process.env.ACCESS_CODE,
  perIpPerHour: num(process.env.RATE_LIMIT_PER_HOUR, 30),
  globalPerHour: num(process.env.RATE_LIMIT_GLOBAL_PER_HOUR, 300),
  sessionsPerHour: num(process.env.SESSION_LIMIT_PER_HOUR, 30),
});

// ---------- Código de acceso ----------
const token = (code: string) => createHmac("sha256", code).update("periferia-acceso-v1").digest("hex");

function safeEqual(a: string, b: string) {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export function isAuthorized(c: Context): boolean {
  const code = process.env.ACCESS_CODE;
  if (!code) return true;
  const t = getCookie(c, COOKIE);
  return !!t && safeEqual(t, token(code));
}

/** Valida el código; si es correcto deja la cookie (7 días). Penaliza intentos con el límite de IP. */
export function login(c: Context, intento: string): boolean {
  const code = process.env.ACCESS_CODE;
  if (!code) return true;
  if (!safeEqual(intento.trim(), code)) return false;
  setCookie(c, COOKIE, token(code), {
    httpOnly: true, sameSite: "Lax", path: "/", maxAge: 7 * 24 * 3600,
    secure: c.req.header("x-forwarded-proto") === "https" || new URL(c.req.url).protocol === "https:",
  });
  return true;
}

export const requireAccess: MiddlewareHandler = async (c, next) => {
  if (!isAuthorized(c)) return c.json({ error: "Se requiere el código de acceso.", accessRequired: true }, 401);
  await next();
};

// ---------- Límite de tasa (ventana deslizante en memoria) ----------
const HOUR = 3600_000;
const buckets = new Map<string, number[]>();

export function clientIp(c: Context): string {
  // Railway/Render ponen la IP real del visitante como primer valor de x-forwarded-for.
  const fwd = c.req.header("x-forwarded-for")?.split(",")[0]?.trim();
  if (fwd) return fwd;
  try { return getConnInfo(c).remote.address ?? "local"; } catch { return "local"; }
}

/** Registra un uso si hay cupo; si no, devuelve los segundos que faltan para que se libere uno. */
function take(key: string, limit: number, now = Date.now()): { ok: true } | { ok: false; retryAfter: number } {
  const hits = (buckets.get(key) ?? []).filter((t) => now - t < HOUR);
  if (hits.length >= limit) {
    buckets.set(key, hits);
    return { ok: false, retryAfter: Math.ceil((hits[0] + HOUR - now) / 1000) };
  }
  hits.push(now);
  buckets.set(key, hits);
  return { ok: true };
}

const mins = (s: number) => Math.max(1, Math.ceil(s / 60));

function limited(c: Context, retryAfter: number, error: string) {
  c.header("Retry-After", String(retryAfter));
  return c.json({ error, retryAfter }, 429);
}

/** Límite para mensajes al modelo (chat y confirmaciones): por IP y global. */
export const rateLimitMessages: MiddlewareHandler = async (c, next) => {
  const cfg = guardConfig();
  const ip = clientIp(c);
  const perIp = take(`msg:${ip}`, cfg.perIpPerHour);
  if (!perIp.ok) return limited(c, perIp.retryAfter, `Alcanzaste el límite de ${cfg.perIpPerHour} mensajes por hora. Intenta de nuevo en ${mins(perIp.retryAfter)} min.`);
  const global = take("msg:*", cfg.globalPerHour);
  if (!global.ok) return limited(c, global.retryAfter, `El servicio alcanzó su límite de uso por hora. Intenta de nuevo en ${mins(global.retryAfter)} min.`);
  await next();
};

/** Límite para crear sesiones (evita llenar la memoria del servidor). */
export const rateLimitSessions: MiddlewareHandler = async (c, next) => {
  const cfg = guardConfig();
  const r = take(`ses:${clientIp(c)}`, cfg.sessionsPerHour);
  if (!r.ok) return limited(c, r.retryAfter, `Demasiadas conversaciones nuevas. Intenta de nuevo en ${mins(r.retryAfter)} min.`);
  await next();
};

/** Límite para intentos de código de acceso (10 por hora e IP). */
export const rateLimitLogin: MiddlewareHandler = async (c, next) => {
  const r = take(`login:${clientIp(c)}`, 10);
  if (!r.ok) return limited(c, r.retryAfter, `Demasiados intentos. Intenta de nuevo en ${mins(r.retryAfter)} min.`);
  await next();
};

// Limpieza periódica para que el mapa no crezca sin control.
setInterval(() => {
  const now = Date.now();
  for (const [k, hits] of buckets) {
    const vivos = hits.filter((t) => now - t < HOUR);
    if (vivos.length) buckets.set(k, vivos); else buckets.delete(k);
  }
}, 10 * 60_000).unref();
