import { z } from "zod";
import type { AnyTool } from "../core/tool.js";

/**
 * Capa de proveedor LLM. El bucle del agente (agent.ts) no sabe si habla con Claude o con Gemini:
 * solo ve texto, llamadas a herramientas normalizadas y uso de tokens.
 */
export interface ToolCall { id: string; name: string; input: unknown }
export interface ToolOutcome { id: string; name: string; ok: boolean; content: string }
export interface Usage { input: number; output: number; cacheRead: number }
export type Stop = "end" | "tool_use" | "max_tokens" | "refusal" | "pause";
export interface StepResult { texts: string[]; toolCalls: ToolCall[]; stop: Stop; usage: Usage; raw: unknown }

export class LLMError extends Error {
  constructor(message: string, readonly retryable = false) { super(message); }
}

/** Interfaz propia del proveedor: enviar(mensajes, herramientas) → respuesta (PRD 6.1). Cambiar de proveedor no toca el ciclo del agente. */
export interface LLMProvider {
  readonly id: "anthropic" | "gemini";
  readonly model: string;
  readonly price: { in: number; out: number; cacheRead: number; label?: string };
  newHistory(): unknown[];
  pushUser(h: unknown[], text: string): void;
  /** Una llamada al modelo con el historial actual. No modifica el historial. */
  step(h: unknown[]): Promise<StepResult>;
  /** Agrega el turno del asistente (raw) y, si hay, los resultados de herramientas. */
  pushTurn(h: unknown[], raw: unknown, results?: ToolOutcome[]): void;
}


// Esquema JSON a partir de zod (compartido por todos los proveedores)
export function jsonSchema(t: AnyTool): Record<string, unknown> {
  const s = z.toJSONSchema(t.schema, { target: "draft-7" }) as Record<string, unknown>;
  delete s.$schema;
  return s;
}
export const describe = (t: AnyTool) => t.description + (t.requiresConfirmation ? " (Requiere confirmación humana: el sistema pausará y pedirá aprobación antes de ejecutar.)" : "");
