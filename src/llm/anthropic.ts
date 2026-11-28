import Anthropic from "@anthropic-ai/sdk";
import type { AnyTool } from "../core/tool.js";
import { describe, jsonSchema, LLMError, type LLMProvider, type StepResult, type ToolCall, type ToolOutcome, type Stop } from "./adapter.js";

// ───────────────────────────── Anthropic (Claude) ─────────────────────────────
const ANTHROPIC_PRICES: Record<string, { in: number; out: number; cacheRead: number }> = {
  "claude-opus-5-5": { in: 4, out: 20, cacheRead: 0.2 },
  "claude-sonnet-5-5": { in: 2, out: 10, cacheRead: 0.1 },
  "claude-haiku-5-5": { in: 0.1, out: 0.5, cacheRead: 0.01 },
};

export class AnthropicProvider implements LLMProvider {
  readonly id = "anthropic" as const;
  readonly model = process.env.ANTHROPIC_MODEL ?? "claude-opus-5-5";
  readonly price = ANTHROPIC_PRICES[this.model] ?? ANTHROPIC_PRICES["claude-opus-5-5"];
  private client = new Anthropic();
  private apiTools: Anthropic.Beta.BetaTool[];
  constructor(private system: string, tools: AnyTool[]) {
    this.apiTools = tools.map((t) => ({ name: t.name, description: describe(t), input_schema: jsonSchema(t) as Anthropic.Beta.BetaTool.InputSchema }));
  }
  static available() { return !!(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN); }
  newHistory() { return []; }
  pushUser(h: unknown[], text: string) { h.push({ role: "user", content: text }); }

  async step(h: unknown[]): Promise<StepResult> {
    let res: Anthropic.Beta.BetaMessage;
    try {
      res = await this.client.beta.messages.create({
        model: this.model,
        max_tokens: 16000,
        system: [{ type: "text", text: this.system, cache_control: { type: "ephemeral" } }],
        tools: this.apiTools,
        messages: h as Anthropic.Beta.BetaMessageParam[],
        thinking: { type: "adaptive" },
        output_config: { effort: (process.env.ANTHROPIC_EFFORT as "low" | "medium" | "high") ?? "medium" },
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
      });
    } catch (e) {
      if (e instanceof Anthropic.RateLimitError) throw new LLMError("Claude: límite de tasa. Intenta en unos segundos.", true);
      if (e instanceof Anthropic.AuthenticationError) throw new LLMError("Claude: API key inválida o ausente (ANTHROPIC_API_KEY).");
      if (e instanceof Anthropic.APIError) throw new LLMError(`Claude: error de API ${e.status}: ${e.message}`, (e.status ?? 0) >= 500);
      throw e;
    }
    const u = res.usage;
    const toolCalls = res.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use").map((b) => ({ id: b.id, name: b.name, input: b.input }));
    const stop: Stop = res.stop_reason === "refusal" ? "refusal" : res.stop_reason === "pause_turn" ? "pause" : toolCalls.length ? "tool_use" : res.stop_reason === "max_tokens" ? "max_tokens" : "end";
    return {
      texts: res.content.flatMap((b) => (b.type === "text" && b.text.trim() ? [b.text] : [])),
      toolCalls, stop, raw: res.content,
      usage: { input: u.input_tokens + (u.cache_creation_input_tokens ?? 0), output: u.output_tokens, cacheRead: u.cache_read_input_tokens ?? 0 },
    };
  }

  pushTurn(h: unknown[], raw: unknown, results?: ToolOutcome[]) {
    h.push({ role: "assistant", content: raw });
    if (results?.length) {
      h.push({ role: "user", content: results.map((r) => ({ type: "tool_result", tool_use_id: r.id, content: r.content, ...(r.ok ? {} : { is_error: true }) })) });
    }
  }
}

