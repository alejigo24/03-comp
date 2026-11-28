/**
 * CA3 · Confirmación humana con doble barrera.
 * 1. oc_crear sin confirmación devuelve `requiere_confirmacion` y el caso queda PENDIENTE en la sesión.
 * 2. Solo un mensaje del USUARIO (no del modelo) que confirme pasa el caso a CONFIRMADO.
 * 3. oc_crear con confirmado=true verifica aquí que el usuario de verdad confirmó.
 * Así el modelo no puede "auto-confirmarse" pasando confirmado=true por su cuenta.
 */
const pendientes = new Map<string, Set<string>>();
const confirmados = new Map<string, Set<string>>();

const set = (m: Map<string, Set<string>>, k: string) => {
  let s = m.get(k);
  if (!s) { s = new Set(); m.set(k, s); }
  return s;
};

export function marcarPendiente(sessionId: string, caso: string) {
  set(pendientes, sessionId).add(caso);
}

export function estaConfirmado(sessionId: string, caso: string): boolean {
  return confirmados.get(sessionId)?.has(caso) ?? false;
}

export function pendientesDe(sessionId: string): string[] {
  return [...(pendientes.get(sessionId) ?? [])];
}

// Confirmación explícita: el mensaje EMPIEZA afirmando ("sí", "confirmo", "procede"…) o contiene "confirmo" / "confirmado".
// Una pregunta ("¿qué monto fue aprobado?") o un "ok, muéstrame…" no confirma nada.
const SI_INICIO = /^\s*(s[ií]|confirmo|confirmado|apruebo|procede|proceder|adelante|cr[eé]ala|cr[eé]alas|reg[ií]stralo|env[ií]alo|dale)(?![a-záéíóúñ])/i;
const SI_EXPLICITO = /\b(confirmo|confirmado)\b/i;
// Negación al inicio del mensaje ("no", "no confirmo", "rechazo…"); "sí, no hay problema" sigue siendo un sí.
const NO = /^\s*(no\b|no confirmo|rechaz|cancel|detente|espera)/i;

/**
 * Procesa el mensaje del usuario. Si confirma (y no niega), los casos pendientes que menciona
 * —o todos si no menciona ninguno— pasan a confirmados. Devuelve los casos confirmados.
 */
export function procesarMensajeUsuario(sessionId: string, texto: string): string[] {
  const pend = pendientes.get(sessionId);
  if (!pend?.size) return [];
  if (NO.test(texto)) { pend.clear(); return []; }
  if (texto.includes("?") || !(SI_INICIO.test(texto) || SI_EXPLICITO.test(texto))) return [];
  const mencionados = [...pend].filter((c) => texto.toLowerCase().includes(c) || texto.includes(c.replace("sol-", "")));
  const elegidos = mencionados.length ? mencionados : [...pend];
  for (const c of elegidos) { set(confirmados, sessionId).add(c); pend.delete(c); }
  return elegidos;
}

/** Para demo.ts: simula que el usuario escribió "confirmo" en el chat. */
export function confirmarComoUsuario(sessionId: string, caso: string) {
  pendientes.get(sessionId)?.delete(caso);
  set(confirmados, sessionId).add(caso);
}
