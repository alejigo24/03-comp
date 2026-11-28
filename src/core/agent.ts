import { existsSync, readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { executeTool, type AnyTool, type ToolResult } from "./tool.js";
import { pendientesDe, procesarMensajeUsuario } from "./confirmaciones.js";
import { registrarLog } from "../domain/orden.js";
import { availableProviders, createProvider, defaultProvider, LLMError, type LLMProvider, type ProviderId, type ToolCall, type ToolOutcome } from "../llm/index.js";

/** Eventos que el backend devuelve al front para pintar el ciclo del agente. */
export type AgentEvent =
  | { type: "user"; text: string }
  | { type: "text"; text: string }
  | { type: "tool_call"; id: string; name: string; input: unknown }
  | { type: "tool_result"; id: string; name: string; ok: boolean; output: unknown }
  | { type: "confirmation_required"; id: string; name: string; caso: string; summary: string }
  | { type: "error"; message: string }
  | { type: "usage"; provider: string; model: string; input_tokens: number; output_tokens: number; cache_read_input_tokens: number; costUSD: number; priceLabel?: string };

interface Session { id: string; provider: ProviderId; history: unknown[]; events: AgentEvent[]; usage: { input: number; output: number; cacheRead: number } }

export interface AgentConfig { promptPath: string; knowledgePaths?: string[]; tools: AnyTool[]; directory?: string }

const num = (v: string | undefined, d: number) => (Number(v) > 0 ? Number(v) : d);

export class Agent {
  private sessions = new Map<string, Session>();
  private providers = new Map<ProviderId, LLMProvider>();
  private system: string;
  readonly maxIterations = num(process.env.MAX_ITERACIONES, 25);
  readonly maxTokensSesion = num(process.env.MAX_TOKENS_SESION, 300_000);
  private directory: string;

  constructor(private cfg: AgentConfig) {
    // Comportamiento (agent/prompt.md) + conocimiento del proceso (src/knowledge/*.md), separados del código.
    const conocimiento = (cfg.knowledgePaths ?? []).filter((p) => existsSync(p)).map((p) => readFileSync(p, "utf8"));
    this.system = [readFileSync(cfg.promptPath, "utf8"), ...conocimiento.map((k) => `\n\n---\n# Conocimiento del proceso\n\n${k}`)].join("");
    this.directory = cfg.directory ?? process.cwd();
  }

  private provider(id: ProviderId): LLMProvider {
    let p = this.providers.get(id);
    if (!p) { p = createProvider(id, this.system, this.cfg.tools); this.providers.set(id, p); }
    return p;
  }

  info() {
    const av = availableProviders();
    const def = defaultProvider();
    return {
      provider: def,
      model: this.provider(def).model,
      default: def,
      providers: (["anthropic", "gemini"] as ProviderId[]).map((id) => ({ id, available: av.includes(id), model: this.provider(id).model })),
      limites: { maxIteraciones: this.maxIterations, maxTokensSesion: this.maxTokensSesion },
    };
  }

  newSession(provider?: ProviderId): { sessionId: string; provider: ProviderId; model: string } {
    const id = randomUUID();
    const p = provider ?? defaultProvider();
    this.sessions.set(id, { id, provider: p, history: this.provider(p).newHistory(), events: [], usage: { input: 0, output: 0, cacheRead: 0 } });
    return { sessionId: id, provider: p, model: this.provider(p).model };
  }

  /** GET /api/sessions/:id — historial visible completo (mensajes, herramientas, confirmaciones). */
  historial(id: string) {
    const s = this.sessions.get(id);
    return s ? { sessionId: s.id, provider: s.provider, usage: s.usage, events: s.events } : null;
  }

  static readonly LOST = "Esta conversación ya no existe en el servidor (se reinició o se volvió a desplegar). Pulsa «Nueva» y repite la solicitud; no se ejecutó ninguna acción.";

  /** Mensaje del usuario → corre el ciclo hasta responder. Las confirmaciones viajan como mensajes (CA3). */
  async chat(sessionId: string, text: string): Promise<AgentEvent[]> {
    const s = this.sessions.get(sessionId);
    if (!s) return [{ type: "error", message: Agent.LOST }];
    s.events.push({ type: "user", text });
    if (!availableProviders().includes(s.provider)) return this.emit(s, [{ type: "error", message: s.provider === "gemini" ? "Falta GEMINI_API_KEYS en el servidor." : "Falta ANTHROPIC_API_KEY en el servidor." }]);
    if (s.usage.input + s.usage.output >= this.maxTokensSesion) return this.emit(s, [{ type: "error", message: `Se alcanzó el tope de ${this.maxTokensSesion.toLocaleString("es-CO")} tokens de esta sesión. Pulsa «Nueva» para continuar.` }]);

    // Solo un mensaje del usuario puede confirmar un caso pendiente (el modelo no puede auto-confirmarse).
    const confirmados = procesarMensajeUsuario(sessionId, text);
    const p = this.provider(s.provider);
    const mark = s.history.length;
    p.pushUser(s.history, confirmados.length ? `${text}\n\n[Sistema: el usuario confirmó ${confirmados.join(", ")}. Ya puedes llamar oc_crear con confirmado=true para esos casos.]` : text);
    const events = await this.loop(s);
    // Si el primer paso falló por la API, se deshace el mensaje para poder reintentar limpio (CA5: la sesión no muere).
    if (events.length && events.every((e) => e.type === "error") && s.history.length === mark + 1) s.history.length = mark;
    // CA3: si el turno termina con casos pendientes de confirmación, el front debe resaltarlo.
    const yaMostrados = new Set(events.flatMap((e) => (e.type === "confirmation_required" ? [e.caso] : [])));
    for (const caso of pendientesDe(sessionId)) {
      if (yaMostrados.has(caso)) continue;
      events.push({ type: "confirmation_required", id: `pend-${caso}`, name: "oc_crear", caso, summary: resumenConfirmaciones(events, caso) });
    }
    return this.emit(s, events);
  }

  private emit(s: Session, events: AgentEvent[]) { s.events.push(...events); return events; }

  private async loop(s: Session): Promise<AgentEvent[]> {
    const p = this.provider(s.provider);
    const events: AgentEvent[] = [];
    const ctx = { directory: this.directory, sessionId: s.id };
    for (let i = 0; i < this.maxIterations; i++) {
      let step;
      try { step = await p.step(s.history); }
      catch (e) { events.push({ type: "error", message: e instanceof LLMError ? e.message : String(e) }); return events; }

      s.usage.input += step.usage.input; s.usage.output += step.usage.output; s.usage.cacheRead += step.usage.cacheRead;
      const costUSD = (s.usage.input * p.price.in + s.usage.output * p.price.out + s.usage.cacheRead * p.price.cacheRead) / 1e6;
      events.push({ type: "usage", provider: p.id, model: p.model, input_tokens: s.usage.input, output_tokens: s.usage.output, cache_read_input_tokens: s.usage.cacheRead, costUSD: +costUSD.toFixed(4), priceLabel: p.price.label });
      for (const t of step.texts) events.push({ type: "text", text: t });

      if (step.stop === "refusal") { events.push({ type: "error", message: "El modelo declinó la solicitud (filtro de seguridad)." }); return events; }
      if (step.stop === "pause") { p.pushTurn(s.history, step.raw); continue; }
      if (!step.toolCalls.length) {
        p.pushTurn(s.history, step.raw);
        if (step.stop === "max_tokens") events.push({ type: "error", message: "Respuesta truncada por límite de tokens." });
        return events;
      }

      const done: ToolOutcome[] = [];
      for (const tc of step.toolCalls) {
        events.push({ type: "tool_call", id: tc.id, name: tc.name, input: tc.input });
        const r = await executeTool(this.cfg.tools, tc.name, tc.input, ctx);
        events.push({ type: "tool_result", id: tc.id, name: tc.name, ok: r.ok, output: r.ok ? r.data : r });
        registrarLog(this.directory, { sessionId: s.id, herramienta: tc.name, args: tc.input, ok: r.ok, resumen: r.ok ? "ok" : String(r.error).slice(0, 200) });
        const conf = pideConfirmacion(r);
        if (conf) events.push({ type: "confirmation_required", id: tc.id, name: tc.name, caso: conf.caso, summary: conf.resumen });
        done.push(outcome(tc, r));
      }
      p.pushTurn(s.history, step.raw, done);
      if (s.usage.input + s.usage.output >= this.maxTokensSesion) { events.push({ type: "error", message: "Se alcanzó el tope de tokens de la sesión." }); return events; }
    }
    events.push({ type: "error", message: `Se alcanzó el tope de ${this.maxIterations} iteraciones en este turno. Pide al agente que resuma lo que tiene y lo que falta.` });
    return events;
  }
}

/** Toma las confirmaciones del último oc_validar / oc_construir_payload del caso en este turno. */
function resumenConfirmaciones(events: AgentEvent[], caso: string): string {
  const llamadas = new Map(events.flatMap((e) => (e.type === "tool_call" ? [[e.id, e.input] as const] : [])));
  for (const e of [...events].reverse()) {
    if (e.type !== "tool_result" || !e.ok) continue;
    const input = llamadas.get(e.id) as { caso?: string } | undefined;
    if (!input?.caso || !input.caso.toLowerCase().includes(caso.replace("sol-", ""))) continue;
    const out = e.output as { confirmaciones?: { codigo: string; detalle: string }[]; confirmaciones_pendientes?: { codigo: string; detalle: string }[] };
    const lista = out.confirmaciones ?? out.confirmaciones_pendientes;
    if (lista?.length) return lista.map((c) => `${c.codigo}: ${c.detalle}`).join("\n");
  }
  return "El caso tiene excepciones que requieren tu confirmación antes de crear la OC.";
}

function pideConfirmacion(r: ToolResult): { caso: string; resumen: string } | null {
  if (r.ok || r.requiere_confirmacion !== true) return null;
  const confs = Array.isArray(r.confirmaciones) ? (r.confirmaciones as { codigo: string; detalle: string }[]) : [];
  return { caso: String(r.caso ?? ""), resumen: confs.map((c) => `${c.codigo}: ${c.detalle}`).join("\n") };
}

function outcome(tc: ToolCall, r: ToolResult): ToolOutcome {
  return r.ok ? { id: tc.id, name: tc.name, ok: true, content: JSON.stringify(r.data, null, 2) } : { id: tc.id, name: tc.name, ok: false, content: JSON.stringify(r) };
}
