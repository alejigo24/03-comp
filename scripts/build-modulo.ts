/**
 * Genera modulo/ (bonus PRD 9.4) a partir de las MISMAS fuentes que usa la app:
 *   agent/prompt.md                  → modulo/agent.md (frontmatter + system prompt)
 *   src/knowledge/ordenes-compra.md  → modulo/skill/ordenes-compra/SKILL.md
 *   src/tools/oc.ts                  → modulo/tools/oc.ts (re-export, no copia)
 *   npx tsx scripts/build-modulo.ts           genera
 *   npx tsx scripts/build-modulo.ts --check   falla si modulo/ quedó desactualizado (lo usa demo.ts)
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const root = process.cwd();
const leer = (p: string) => readFileSync(join(root, p), "utf8").replace(/\r\n/g, "\n");

export function piezasModulo(): Record<string, string> {
  return {
    "modulo/agent.md": `---
description: Agente de órdenes de compra — lee el paquete de una solicitud, aplica RC1–RC10, construye la OC, genera la evidencia y la crea en SAP con confirmación humana.
mode: primary
permission:
  edit: deny
  bash: deny
---

${leer("agent/prompt.md")}`,
    "modulo/skill/ordenes-compra/SKILL.md": `---
name: ordenes-compra
description: Conocimiento del proceso de órdenes de compra de Periferia (reglas de control RC1–RC10, datos SAP, OC retroactivas). Úsalo al validar o crear una OC.
---

${leer("src/knowledge/ordenes-compra.md")}`,
    "modulo/tools/oc.ts": `/**
 * Herramientas del agente, importables sin el servidor.
 * Es un re-export de src/tools/oc.ts: la app y el módulo usan exactamente el mismo código.
 * Cada export es { description, args (zod), execute(args, ctx) → string JSON }.
 */
export * from "../../src/tools/oc.js";
`,
  };
}

if (process.argv[1]?.includes("build-modulo")) {
  const check = process.argv.includes("--check");
  let desactualizado = false;
  for (const [ruta, contenido] of Object.entries(piezasModulo())) {
    const f = join(root, ruta);
    const actual = existsSync(f) ? readFileSync(f, "utf8").replace(/\r\n/g, "\n") : null;
    if (actual === contenido) continue;
    desactualizado = true;
    if (!check) { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, contenido); console.log(`✓ ${ruta}`); }
    else console.log(`✗ ${ruta} desactualizado (npx tsx scripts/build-modulo.ts)`);
  }
  if (check && desactualizado) process.exit(1);
  if (!desactualizado) console.log("modulo/ al día con agent/prompt.md, src/knowledge y src/tools");
}
