/**
 * demo.ts — verificación SIN modelo de lenguaje (PRD 6.6).
 * Procesa los 6 casos llamando directamente a las herramientas de src/tools/oc.ts.
 * Muestra idempotencia (sol-001 dos veces) y confirmación explícita (sol-004, y también sol-005 / sol-006).
 *   npx tsx demo.ts        (o: bun run demo.ts)
 */
import { rmSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { executeTool, type ToolResult } from "./src/core/tool.js";
import { confirmarComoUsuario } from "./src/core/confirmaciones.js";
import { tools } from "./src/tools/index.js";

const directory = process.cwd();
const outDir = join(directory, process.env.OUT_DIR ?? "out");
rmSync(outDir, { recursive: true, force: true }); // determinismo: out/ se limpia al inicio

const ctx = { directory, sessionId: "demo" };
const call = (name: string, args: Record<string, unknown>) => executeTool(tools, `oc_${name}`, args, ctx);
const dato = <T>(r: ToolResult) => (r.ok ? (r.data as T) : null);

interface Hallazgo { codigo: string; detalle: string }
interface Validacion { apta: boolean; bloqueos: Hallazgo[]; confirmaciones: Hallazgo[]; retroactiva: boolean; derivados: Record<string, { valor?: string }> }
interface Creada { numero_oc: string; fecha: string; idempotente: boolean; evidencia?: { ruta: string; sha256: string } }

const lista = (h: Hallazgo[]) => (h.length ? h.map((x) => `\n      · ${x.codigo}: ${x.detalle}`).join("") : " —");
const resumen: { caso: string; apta: boolean; retroactiva: boolean; resultado: string }[] = [];

async function procesar(caso: string, opciones: { confirmar?: boolean } = {}) {
  console.log(`\n━━ ${caso} ${"━".repeat(60 - caso.length)}`);
  const paquete = await call("leer_paquete", { caso });
  if (!paquete.ok) { console.log(`  ✗ ${paquete.error}`); resumen.push({ caso, apta: false, retroactiva: false, resultado: `error: ${paquete.error}` }); return; }

  const v = dato<Validacion>(await call("validar", { caso }));
  if (!v) return;
  console.log(`  apta: ${v.apta} · retroactiva: ${v.retroactiva}`);
  console.log(`  bloqueos:${lista(v.bloqueos)}`);
  console.log(`  confirmaciones:${lista(v.confirmaciones)}`);
  const der = Object.entries(v.derivados).filter(([, d]) => d && "valor" in d).map(([k, d]) => `${k}=${d.valor}`);
  if (der.length) console.log(`  derivados: ${der.join(", ")}`);

  if (!v.apta) {
    const r = await call("crear", { caso });
    const motivo = r.ok ? "?" : r.error;
    console.log(`  → NO se crea la OC: ${motivo}`);
    resumen.push({ caso, apta: false, retroactiva: v.retroactiva, resultado: `bloqueada (${v.bloqueos.map((b) => b.codigo).join(", ")})` });
    return;
  }

  const payload = await call("construir_payload", { caso });
  const ev = dato<{ ruta: string; sha256: string }>(await call("generar_evidencia", { caso }));
  if (ev) console.log(`  evidencia: ${ev.ruta} (sha256 ${ev.sha256.slice(0, 12)}…)`);
  const orden = dato<{ orden: unknown; trazabilidad: string }>(payload);

  let r = await call("crear", { caso, payload: orden?.orden });
  if (!r.ok && r.requiere_confirmacion) {
    console.log(`  ✋ requiere confirmación: ${r.error}`);
    if (!opciones.confirmar) { resumen.push({ caso, apta: true, retroactiva: v.retroactiva, resultado: "pendiente de confirmación" }); return; }
    // Barrera: confirmado=true sin que el usuario haya confirmado → se rechaza.
    const intento = await call("crear", { caso, payload: orden?.orden, confirmado: true });
    console.log(`  · oc_crear(confirmado=true) sin confirmación del usuario → ${intento.ok ? "¡creada!" : "rechazada ✓"}`);
    console.log(`  👤 usuario: "Confirmo, crea la OC de ${caso}"`);
    confirmarComoUsuario(ctx.sessionId, caso);
    r = await call("crear", { caso, payload: orden?.orden, confirmado: true });
  }
  const c = dato<Creada>(r);
  if (c) {
    console.log(`  ✓ OC ${c.numero_oc} ${c.idempotente ? "(IDEMPOTENTE: ya existía, no se duplica)" : "creada"} · trazabilidad: ${orden?.trazabilidad ?? "—"}`);
    resumen.push({ caso, apta: true, retroactiva: v.retroactiva, resultado: `OC ${c.numero_oc}${c.idempotente ? " (idempotente)" : ""}` });
  } else console.log(`  ✗ ${r.ok ? "" : r.error}`);
}

await procesar("sol-001");
await procesar("sol-001"); // idempotencia: debe devolver el mismo número
await procesar("sol-002");
await procesar("sol-003");
await procesar("sol-004", { confirmar: true });
await procesar("sol-005", { confirmar: true });
await procesar("sol-006", { confirmar: true });

// HU-6: un caso inexistente no rompe el flujo.
await procesar("sol-999");

console.log("\n━━ Resumen ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━");
console.table(resumen);
console.log("\nout/control.csv:\n" + readFileSync(join(outDir, "control.csv"), "utf8"));

// Bonus 9.4: modulo/ debe ser idéntico a lo que usa la app (no copias divergentes).
const { piezasModulo } = await import("./scripts/build-modulo.js");
const divergentes = Object.entries(piezasModulo())
  .filter(([ruta, c]) => readFileSync(join(directory, ruta), "utf8").replace(/\r\n/g, "\n") !== c)
  .map(([ruta]) => ruta);
console.log(divergentes.length ? `✗ modulo/ desactualizado: ${divergentes.join(", ")}` : "✓ modulo/ coincide con agent/prompt.md, src/knowledge y src/tools");
const modTools = await import("./modulo/tools/oc.js");
console.log(`✓ modulo/tools/oc.ts exporta: ${Object.keys(modTools).map((k) => `oc_${k}`).join(", ")}`);
