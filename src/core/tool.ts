import { z } from "zod";

/**
 * Definición de herramienta del agente.
 * - `schema` (zod) valida SIEMPRE la entrada antes de ejecutar: el LLM propone, el código decide.
 * - `requiresConfirmation`: herramientas con efecto (escribir, registrar, crear, enviar) se detienen
 *   y esperan aprobación humana explícita desde el chat antes de ejecutarse.
 * - `run` es determinista y no llama al LLM: así demo.ts puede invocarla directamente.
 */
export interface ToolDef<S extends z.ZodObject<any> = z.ZodObject<any>, R = unknown> {
  name: string;
  description: string;
  schema: S;
  requiresConfirmation?: boolean;
  /** Texto corto que verá el humano en la tarjeta de confirmación. */
  confirmationSummary?: (input: z.infer<S>) => string;
  run: (input: z.infer<S>) => Promise<R> | R;
}

export function defineTool<S extends z.ZodObject<any>, R>(def: ToolDef<S, R>): ToolDef<S, R> {
  return def;
}

export type AnyTool = ToolDef<z.ZodObject<any>, unknown>;

// La conversión a cada formato de proveedor (Claude / Gemini) vive en llm.ts.

/** Ejecuta una herramienta validando la entrada con zod. Nunca lanza: devuelve {ok,data|error}. */
export async function executeTool(
  tools: AnyTool[],
  name: string,
  rawInput: unknown,
): Promise<{ ok: true; data: unknown } | { ok: false; error: string }> {
  const tool = tools.find((t) => t.name === name);
  if (!tool) return { ok: false, error: `Herramienta desconocida: ${name}` };
  const parsed = tool.schema.safeParse(rawInput);
  if (!parsed.success) {
    return { ok: false, error: `Entrada inválida para ${name}: ${z.prettifyError(parsed.error)}` };
  }
  try {
    return { ok: true, data: await tool.run(parsed.data) };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}
