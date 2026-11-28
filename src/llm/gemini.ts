import { ApiError, GoogleGenAI, type Content, type Part } from "@google/genai";
import type { AnyTool } from "../core/tool.js";
import { describe, jsonSchema, LLMError, type LLMProvider, type StepResult, type ToolCall, type ToolOutcome, type Stop } from "./adapter.js";

// ───────────────────────────── Google Gemini ─────────────────────────────
/** Gemini acepta un subconjunto de JSON Schema: se quitan palabras clave que suele rechazar. */
function geminiSchema(s: unknown): unknown {
  if (Array.isArray(s)) return s.map(geminiSchema);
  if (!s || typeof s !== "object") return s;
  const outp: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(s)) {
    if (["$schema", "propertyNames", "additionalProperties"].includes(k) && typeof v !== "object") continue;
    if (k === "propertyNames") continue;
    outp[k] = geminiSchema(v);
  }
  return outp;
}

/** Lista de keys: GEMINI_API_KEYS="k1,k2,k3" (o GEMINI_API_KEY). Se rota ante 429/cuota agotada. */
function geminiKeys(): string[] {
  return (process.env.GEMINI_API_KEYS ?? process.env.GEMINI_API_KEY ?? process.env.GOOGLE_API_KEY ?? "")
    .split(/[,;\s]+/).map((k) => k.trim()).filter(Boolean);
}

export class GeminiProvider implements LLMProvider {
  readonly id = "gemini" as const;
  /** Modelo principal + respaldos ante saturación (503). GEMINI_FALLBACK_MODELS="m1,m2" */
  private models = [...new Set([
    process.env.GEMINI_MODEL ?? "gemini-4-hydrogen",
    ...(process.env.GEMINI_FALLBACK_MODELS ?? "gemini-3.5-flash-lite,gemini-3.8-flash").split(/[,;\s]+/).filter(Boolean),
  ])];
  private currentModel = 0;
  /** Modelo que respondió por última vez (se muestra en el chat). */
  get model() { return this.models[this.currentModel]; }
  readonly price = { in: Number(process.env.GEMINI_PRICE_IN ?? 0), out: Number(process.env.GEMINI_PRICE_OUT ?? 0), cacheRead: 0, label: process.env.GEMINI_PRICE_IN ? undefined : "free tier" };
  private clients: GoogleGenAI[];
  private current = 0;
  private declarations: { name: string; description: string; parametersJsonSchema: unknown }[];
  constructor(private system: string, tools: AnyTool[]) {
    const timeout = Number(process.env.GEMINI_TIMEOUT_MS ?? 60000); // si un modelo tarda más, se prueba el siguiente
    this.clients = geminiKeys().map((apiKey) => new GoogleGenAI({ apiKey, httpOptions: { timeout } }));
    this.declarations = tools.map((t) => ({ name: t.name, description: describe(t), parametersJsonSchema: geminiSchema(jsonSchema(t)) }));
  }
  static available() { return geminiKeys().length > 0; }
  get keyCount() { return this.clients.length; }
  newHistory() { return []; }
  pushUser(h: unknown[], text: string) { h.push({ role: "user", parts: [{ text }] } satisfies Content); }

  async step(h: unknown[]): Promise<StepResult> {
    if (!this.clients.length) throw new LLMError("Gemini: falta GEMINI_API_KEYS (o GEMINI_API_KEY).");
    const errores: string[] = [];
    // Por cada modelo (principal + respaldos): rota keys ante 429 (cuota de la key);
    // ante 503/timeout (modelo saturado) pasa al siguiente modelo.
    // Siempre se intenta primero el modelo principal: las saturaciones (503) suelen durar segundos.
    const modelos = this.models;
    for (const modelo of modelos) {
     let saturado = false;
     for (let intento = 0; intento < this.clients.length && !saturado; intento++) {
      const idx = (this.current + intento) % this.clients.length;
      try {
        const res = await this.clients[idx].models.generateContent({
          model: modelo,
          contents: h as Content[],
          config: {
            systemInstruction: this.system,
            tools: [{ functionDeclarations: this.declarations }],
            automaticFunctionCalling: { disable: true },
            maxOutputTokens: 16000,
          },
        });
        this.current = idx; // la key y el modelo que funcionaron quedan como preferidos
        this.currentModel = this.models.indexOf(modelo);
        const cand = res.candidates?.[0];
        const parts: Part[] = cand?.content?.parts ?? [];
        const calls = parts.filter((p) => p.functionCall).map((p, i) => ({
          id: p.functionCall!.id ?? `gm-${Date.now()}-${i}`,
          name: p.functionCall!.name ?? "",
          input: p.functionCall!.args ?? {},
        }));
        const fr = String(cand?.finishReason ?? "STOP");
        const stop: Stop = calls.length ? "tool_use" : fr === "MAX_TOKENS" ? "max_tokens" : /SAFETY|PROHIBITED|BLOCKLIST|SPII|RECITATION/.test(fr) ? "refusal" : "end";
        const u = res.usageMetadata ?? {};
        const cached = u.cachedContentTokenCount ?? 0;
        return {
          texts: parts.flatMap((p) => (p.text && !p.thought && p.text.trim() ? [p.text] : [])),
          toolCalls: calls, stop,
          // Se guarda el contenido completo (incluye thoughtSignature, obligatorio para seguir el hilo con herramientas)
          raw: { role: "model", parts, _ids: calls.map((c) => c.id) },
          usage: { input: (u.promptTokenCount ?? 0) - cached, output: (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0), cacheRead: cached },
        };
      } catch (e) {
        const status = e instanceof ApiError ? e.status : undefined;
        const msg = (e as Error)?.message ?? String(e);
        console.warn(`[gemini] ${modelo} · key #${idx + 1} → ${status ?? "sin status"}: ${msg.match(/"message":"([^"]{0,120})/)?.[1] ?? msg.slice(0, 120)}`);
        if (status === 429) { errores.push(`${modelo} key #${idx + 1}: 429`); continue; }
        if (status === 503 || status === 500 || status === 504 || /timeout|timed out|aborted/i.test(msg)) { errores.push(`${modelo}: ${status ?? "timeout"}`); saturado = true; continue; }
        if (status === 404) { errores.push(`${modelo}: 404 no disponible`); saturado = true; continue; }
        if (status === 400 || status === 403) throw new LLMError(`Gemini ${status}: ${msg.slice(0, 300)}`);
        throw new LLMError(`Gemini: ${msg.slice(0, 300)}`, true);
      }
     }
    }
    throw new LLMError(`Gemini no respondió con ningún modelo/key en este momento [${errores.join(", ")}]. Suele ser saturación temporal de Google: reintenta en un minuto o cambia a Claude en el selector.`, true);
  }

  pushTurn(h: unknown[], raw: unknown, results?: ToolOutcome[]) {
    const { _ids, ...content } = raw as Content & { _ids?: string[] };
    h.push(content);
    if (results?.length) {
      h.push({
        role: "user",
        parts: results.map((r) => ({
          functionResponse: {
            ...(r.id.startsWith("gm-") ? {} : { id: r.id }),
            name: r.name,
            response: r.ok ? { output: safeJson(r.content) } : { error: r.content },
          },
        })),
      } satisfies Content);
    }
  }
}

function safeJson(s: string): unknown { try { return JSON.parse(s); } catch { return s; } }

