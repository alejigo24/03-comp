/**
 * Prueba OFFLINE del ciclo del agente con Gemini simulado (sin red ni keys reales):
 * rotación de keys ante 429, herramientas de lectura, pausa de confirmación, aprobación y respuesta final.
 *   npx tsx scripts/test-agente-mock.ts
 */
process.env.GEMINI_API_KEYS = "fake-key-1,fake-key-2";
process.env.LLM_PROVIDER = "gemini";
import { ApiError } from "@google/genai";
import { Agent } from "../src/core/agent.js";
import { tools } from "../src/tools/index.js";
import { sap } from "../src/domain/sap.js";

sap.reset();
const agent = new Agent({ promptPath: "agent/prompt.md", tools });
const { sessionId, provider } = agent.newSession();
const prov: any = (agent as any).provider("gemini");

const guion = [
  { parts: [{ functionCall: { name: "validar_solicitud", args: { id: "sol-001" } }, thoughtSignature: "sig-1" }] },
  { parts: [{ text: "La sol-001 está APTA_PARA_OC. Propongo crear la OC." }, { functionCall: { name: "crear_orden_compra", args: { id: "sol-001" } } }] },
  { parts: [{ text: "Listo: OC creada." }] },
];
const vistos: any[] = [];
let paso = 0;
const ok = { models: { generateContent: async (req: any) => { vistos.push(structuredClone(req.contents)); const c = guion[paso++]; return { candidates: [{ content: { role: "model", ...c }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 50 } }; } } };
const limitada = { models: { generateContent: async () => { throw new ApiError({ message: "RESOURCE_EXHAUSTED", status: 429 }); } } };
prov.clients = [limitada, ok];

const check = (c: boolean, m: string) => { console.log(`${c ? "✓" : "✗"} ${m}`); if (!c) process.exitCode = 1; };
check(provider === "gemini", "sesión creada con proveedor gemini");

const e1 = await agent.chat(sessionId, "Valida la sol-001 y crea la OC");
check(e1.some((e) => e.type === "tool_result" && e.name === "validar_solicitud" && e.ok), "rotó de key (429) y ejecutó validar_solicitud");
check(e1.some((e) => e.type === "confirmation_required" && e.name === "crear_orden_compra"), "pausó crear_orden_compra para confirmación humana");
check(agent.hasPending(sessionId), "queda acción pendiente");
check((await sap.list()).length === 0, "no se creó la OC antes de aprobar");

const e2 = await agent.confirm(sessionId, true);
check(e2.some((e) => e.type === "tool_result" && e.name === "crear_orden_compra" && e.ok), "tras aprobar se ejecutó crear_orden_compra");
check(e2.some((e) => e.type === "text" && /OC creada/.test(e.text)), "el modelo recibió el resultado y respondió");
check((await sap.list()).length === 1, "OC creada en SAP simulado");

const ultimo = vistos.at(-1);
const fr = ultimo.at(-1).parts[0].functionResponse;
check(fr?.name === "crear_orden_compra" && fr.response?.output?.numero_oc, "functionResponse enviado con el resultado de la herramienta");
check(ultimo.some((c: any) => c.role === "model" && c.parts.some((p: any) => p.thoughtSignature === "sig-1")), "se conservó thoughtSignature en el historial");
const usage = e2.filter((e) => e.type === "usage").at(-1) as any;
check(usage?.priceLabel === "free tier" && usage.model, `uso reportado (${usage?.model}, ${usage?.input_tokens}↑ ${usage?.output_tokens}↓, ${usage?.priceLabel})`);
