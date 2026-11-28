import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { executeTool, type AnyTool } from "./tool.js";
import { availableProviders, createProvider, defaultProvider, LLMError, type LLMProvider, type ProviderId, type ToolCall, type ToolOutcome } from "./llm.js";

/** Eventos que el backend devuelve al frontend para pintar el ciclo del agente. */
export type AgentEvent =
  | { type: "text"; text: string }
  | { type: "tool_call"; id: string; name: string; input: unknown }
  | { type: "tool_result"; id: string; name: string; ok: boolean; output: unknown }
  | { type: "confirmation_required"; id: string; name: string; input: unknown; summary: string }
  | { type: "error"; message: string }
  | { type: "usage"; provider: string; model: string; input_tokens: number; output_tokens: number; cache_read_input_tokens: number; costUSD: number; priceLabel?: string };

interface Pending { raw: unknown; done: ToolOutcome[]; waiting: ToolCall[] }
interface Session { id: string; provider: ProviderId; history: unknown[]; pending?: Pending; usage: { input: number; output: number; cacheRead: number } }

export interface AgentConfig { promptPath: string; tools: AnyTool[]; maxIterations?: number }

export class Agent {
  private sessions = new Map<string, Session>();
  private providers = new Map<ProviderId, LLMProvider>();
  private system: string;
  private maxIterations: number;

  constructor(private cfg: AgentConfig) {
    this.system = readFileSync(cfg.promptPath, "utf8");
    this.maxIterations = cfg.maxIterations ?? 15;
  }

  private provider(id: ProviderId): LLMProvider {
    let p = this.providers.get(id);
    if (!p) { p = createProvider(id, this.system, this.cfg.tools); this.providers.set(id, p); }
    return p;
  }

  info() {
    const av = availableProviders();
    return {
      default: defaultProvider(),
      providers: (["anthropic", "gemini"] as ProviderId[]).map((id) => ({ id, available: av.includes(id), model: this.provider(id).model })),
    };
  }

  newSession(provider?: ProviderId): { sessionId: string; provider: ProviderId; model: string } {
    const id = randomUUID();
    const p = provider ?? defaultProvider();
    this.sessions.set(id, { id, provider: p, history: this.provider(p).newHistory(), usage: { input: 0, output: 0, cacheRead: 0 } });
    return { sessionId: id, provider: p, model: this.provider(p).model };
  }

  private get(id: string): Session {
    let s = this.sessions.get(id);
    if (!s) { s = { id, provider: defaultProvider(), history: [], usage: { input: 0, output: 0, cacheRead: 0 } }; this.sessions.set(id, s); }
    return s;
  }

  /** Las sesiones viven en memoria: un reinicio o redespliegue del servidor las borra. */
  private lost(id: string) { return !this.sessions.has(id); }
  static readonly LOST = "Esta conversación ya no existe en el servidor (se reinició o se volvió a desplegar). Pulsa «Nueva» y repite la solicitud; no se ejecutó ninguna acción.";

  hasPending(id: string) { return !!this.sessions.get(id)?.pending; }

  /** Mensaje del usuario → corre el ciclo hasta terminar o hasta necesitar confirmación humana. */
  async chat(sessionId: string, text: string): Promise<AgentEvent[]> {
    if (this.lost(sessionId)) return [{ type: "error", message: Agent.LOST }];
    const s = this.get(sessionId);
    if (s.pending) return [{ type: "error", message: "Hay una acción pendiente de confirmación. Apruébala o recházala primero." }];
    if (!availableProviders().includes(s.provider)) {
      return [{ type: "error", message: s.provider === "gemini" ? "Falta GEMINI_API_KEYS en el servidor." : "Falta ANTHROPIC_API_KEY en el servidor." }];
    }
    const p = this.provider(s.provider);
    const mark = s.history.length;
    p.pushUser(s.history, text);
    const events = await this.loop(s);
    // Si el primer paso falló por la API, se deshace el mensaje para poder reintentar limpio
    if (events.length && events.every((e) => e.type === "error") && s.history.length === mark + 1) s.history.length = mark;
    return events;
  }

  /** Decisión humana sobre las herramientas pausadas. */
  async confirm(sessionId: string, approved: boolean, comment?: string): Promise<AgentEvent[]> {
    if (this.lost(sessionId)) return [{ type: "error", message: Agent.LOST }];
    const s = this.get(sessionId);
    const pend = s.pending;
    if (!pend) return [{ type: "error", message: "No hay acciones pendientes." }];
    s.pending = undefined;
    const events: AgentEvent[] = [];
    const results = [...pend.done];
    for (const tc of pend.waiting) {
      if (approved) {
        const r = await executeTool(this.cfg.tools, tc.name, tc.input);
        events.push({ type: "tool_result", id: tc.id, name: tc.name, ok: r.ok, output: r.ok ? r.data : r.error });
        results.push(outcome(tc, r));
      } else {
        const msg = `El usuario RECHAZÓ la acción ${tc.name}.${comment ? ` Comentario: ${comment}` : ""} No la ejecutes de nuevo sin una nueva instrucción.`;
        events.push({ type: "tool_result", id: tc.id, name: tc.name, ok: false, output: msg });
        results.push({ id: tc.id, name: tc.name, ok: false, content: msg });
      }
    }
    this.provider(s.provider).pushTurn(s.history, pend.raw, inRequestOrder(results, pend));
    return [...events, ...(await this.loop(s))];
  }

  private async loop(s: Session): Promise<AgentEvent[]> {
    const p = this.provider(s.provider);
    const events: AgentEvent[] = [];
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

      // Lectura → se ejecuta ya; efecto → pausa para el humano
      const done: ToolOutcome[] = [];
      const waiting: ToolCall[] = [];
      for (const tc of step.toolCalls) {
        events.push({ type: "tool_call", id: tc.id, name: tc.name, input: tc.input });
        const def = this.cfg.tools.find((t) => t.name === tc.name);
        if (def?.requiresConfirmation) {
          waiting.push(tc);
          let summary = tc.name;
          try { const parsed = def.schema.safeParse(tc.input); if (parsed.success && def.confirmationSummary) summary = def.confirmationSummary(parsed.data); } catch { /* opcional */ }
          events.push({ type: "confirmation_required", id: tc.id, name: tc.name, input: tc.input, summary });
        } else {
          const r = await executeTool(this.cfg.tools, tc.name, tc.input);
          events.push({ type: "tool_result", id: tc.id, name: tc.name, ok: r.ok, output: r.ok ? r.data : r.error });
          done.push(outcome(tc, r));
        }
      }
      if (waiting.length) { s.pending = { raw: step.raw, done, waiting }; return events; }
      p.pushTurn(s.history, step.raw, done);
    }
    events.push({ type: "error", message: `Se alcanzó el máximo de ${this.maxIterations} iteraciones del agente.` });
    return events;
  }
}

function outcome(tc: ToolCall, r: { ok: true; data: unknown } | { ok: false; error: string }): ToolOutcome {
  return r.ok ? { id: tc.id, name: tc.name, ok: true, content: JSON.stringify(r.data, null, 2) } : { id: tc.id, name: tc.name, ok: false, content: r.error };
}

/** Devuelve los resultados en el mismo orden en que el modelo pidió las herramientas (Gemini empareja por orden). */
function inRequestOrder(results: ToolOutcome[], pend: Pending): ToolOutcome[] {
  const ids = (pend.raw as { _ids?: string[] })?._ids ?? [...pend.done, ...pend.waiting].map((x) => x.id);
  return [...results].sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
}
