/**
 * demo.ts — Verificación determinista SIN modelo de lenguaje.
 * Recorre las 6 solicitudes llamando directamente a las herramientas (las mismas que usa el agente)
 * y simula la decisión humana: aprueba OC solo para APTA_PARA_OC y, para REQUIERE_REVISION,
 * registra una excepción justificada (como haría un analista).
 *
 *   npx tsx demo.ts            # ejecución normal
 *   npx tsx demo.ts --json     # salida JSON para pruebas automatizadas
 */
import { executeTool } from "./src/core/tool.js";
import { tools } from "./src/tools/index.js";
import { sap } from "./src/domain/sap.js";
import type { Evaluacion } from "./src/domain/controles.js";

process.env.FECHA_REFERENCIA ??= "2026-05-30";
const JSON_OUT = process.argv.includes("--json");
const log = (...a: unknown[]) => { if (!JSON_OUT) console.log(...a); };
const call = async <T = any>(name: string, input: unknown = {}): Promise<T> => {
  const r = await executeTool(tools, name, input);
  if (!r.ok) throw new Error(r.error);
  return r.data as T;
};

sap.reset();
const resultados: any[] = [];
const solicitudes = await call<any[]>("listar_solicitudes");
log(`\n📥 ${solicitudes.length} solicitudes en el buzón\n`);

for (const s of solicitudes) {
  const ev = await call<Evaluacion>("validar_solicitud", { id: s.id });
  const fallas = ev.controles.filter((c) => c.estado === "FALLA");
  log(`── ${s.id} · ${s.asunto}`);
  log(`   Dictamen: ${ev.dictamen}${ev.retroactiva ? "  ⚠ RETROACTIVA" : ""}   Total: $${ev.montos.totalCalculado.toLocaleString("es-CO")}`);
  fallas.forEach((f) => log(`   ✗ ${f.id} [${f.severidad}] ${f.control} — ${f.detalle}`));

  let oc: any = null;
  // Decisión humana simulada (en el chat la toma una persona con el botón Aprobar/Rechazar)
  if (ev.dictamen === "APTA_PARA_OC") oc = await call("crear_orden_compra", { id: s.id });
  else if (ev.dictamen === "REQUIERE_REVISION" && ev.retroactiva)
    oc = await call("crear_orden_compra", { id: s.id, justificacion_excepcion: "Legalización de compra retroactiva autorizada por Gerencia; se reporta como desvío." });

  // Intento de crear OC bloqueada: debe fallar (prueba de robustez)
  if (ev.dictamen === "BLOQUEADA") {
    const r = await executeTool(tools, "crear_orden_compra", { id: s.id });
    log(`   ↳ Intento de OC bloqueado por el sistema: ${r.ok ? "NO (¡error!)" : "sí"}`);
  }
  if (oc) log(`   ✓ OC ${oc.numero_oc} creada${oc.duplicada ? " (duplicada)" : ""}`);
  const borrador = await call("redactar_respuesta", { id: s.id });
  resultados.push({ id: s.id, dictamen: ev.dictamen, retroactiva: ev.retroactiva, total: ev.montos.totalCalculado, fallas: fallas.map((f) => f.id), oc: oc?.numero_oc ?? null, respuestaA: borrador.para });
  log("");
}

// Idempotencia: repetir la creación no debe duplicar
const primera = resultados.find((r) => r.oc);
if (primera) {
  const rep = await call("crear_orden_compra", { id: primera.id });
  log(`🔁 Reintento sobre ${primera.id}: duplicada=${rep.duplicada} (misma OC ${rep.numero_oc})`);
}
// Entrada inválida: zod la rechaza
const inval = await executeTool(tools, "validar_solicitud", { id: 123 });
log(`🛡  Entrada inválida rechazada por zod: ${!inval.ok}`);

const rep = await call("reporte_desvios");
log(`📄 Reporte: ${rep.archivo}\n`);
if (!JSON_OUT) console.table(resultados.map(({ respuestaA, ...r }) => ({ ...r, fallas: r.fallas.join(",") })));
else console.log(JSON.stringify(resultados, null, 2));
