import { z } from "zod";

/**
 * Contrato de herramientas del PRD (6.2):
 *   export const <nombre> = { description, args: { campo: z.…describe() }, async execute(args, ctx) → string }
 * - El nombre que ve el modelo es `<archivo>_<export>` (p. ej. oc_leer_paquete).
 * - `execute` devuelve SIEMPRE un string JSON {ok:true,data} | {ok:false,error} y nunca lanza.
 * - El backend valida `args` con zod antes de ejecutar y devuelve el error al modelo si no cumple.
 */
export interface ToolCtx { directory: string; sessionId: string }

export interface ToolContract<A extends z.ZodRawShape = z.ZodRawShape> {
  description: string;
  args: A;
  execute(args: z.infer<z.ZodObject<A>>, ctx: ToolCtx): Promise<string>;
}

/** Ayudante para tipar cada herramienta sin perder la inferencia de `args`. */
export const tool = <A extends z.ZodRawShape>(t: ToolContract<A>): ToolContract<A> => t;

/** Forma interna registrada para el ciclo del agente y los adaptadores LLM. */
export interface AnyTool {
  name: string;
  description: string;
  schema: z.ZodObject<z.ZodRawShape>;
  requiresConfirmation?: boolean;
  confirmationSummary?: (input: Record<string, unknown>) => string;
  execute(args: Record<string, unknown>, ctx: ToolCtx): Promise<string>;
}

/** Registra los exports de un módulo de herramientas como `<prefijo>_<export>`. */
export function registrar(prefijo: string, modulo: Record<string, ToolContract<z.ZodRawShape>>): AnyTool[] {
  return Object.entries(modulo).map(([exp, t]) => ({
    name: `${prefijo}_${exp}`,
    description: t.description,
    schema: z.object(t.args),
    execute: (args, ctx) => t.execute(args as z.infer<z.ZodObject<z.ZodRawShape>>, ctx),
  }));
}

export const okJson = (data: unknown) => JSON.stringify({ ok: true, data });
export const errJson = (error: string, extra: Record<string, unknown> = {}) => JSON.stringify({ ok: false, error, ...extra });

export type ToolResult = { ok: true; data: unknown } | { ok: false; error: string; [k: string]: unknown };

/** Valida con zod, ejecuta y parsea el string de salida. Nunca lanza. */
export async function executeTool(tools: AnyTool[], name: string, rawInput: unknown, ctx: ToolCtx): Promise<ToolResult> {
  const t = tools.find((x) => x.name === name);
  if (!t) return { ok: false, error: `Herramienta desconocida: ${name}` };
  const parsed = t.schema.safeParse(rawInput ?? {});
  if (!parsed.success) return { ok: false, error: `Argumentos inválidos para ${name}: ${z.prettifyError(parsed.error)}` };
  try {
    const out = JSON.parse(await t.execute(parsed.data, ctx)) as ToolResult;
    return out && typeof out === "object" && "ok" in out ? out : { ok: true, data: out };
  } catch (e) {
    return { ok: false, error: `Error interno en ${name}: ${e instanceof Error ? e.message : String(e)}` };
  }
}
