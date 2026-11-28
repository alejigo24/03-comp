import type { AnyTool } from "../core/tool.js";
import type { LLMProvider } from "./adapter.js";
import { AnthropicProvider } from "./anthropic.js";
import { GeminiProvider } from "./gemini.js";
export * from "./adapter.js";

// ───────────────────────────── Selección ─────────────────────────────
export type ProviderId = LLMProvider["id"];
export function availableProviders(): ProviderId[] {
  const all: ProviderId[] = [];
  if (AnthropicProvider.available()) all.push("anthropic");
  if (GeminiProvider.available()) all.push("gemini");
  return all;
}
/** LLM_PROVIDER manda; si no, el primero disponible (Claude, luego Gemini). */
export function defaultProvider(): ProviderId {
  const pref = process.env.LLM_PROVIDER as ProviderId | undefined;
  const av = availableProviders();
  if (pref && (av.includes(pref) || !av.length)) return pref;
  return av[0] ?? "anthropic";
}
export function createProvider(id: ProviderId, system: string, tools: AnyTool[]): LLMProvider {
  return id === "gemini" ? new GeminiProvider(system, tools) : new AnthropicProvider(system, tools);
}
