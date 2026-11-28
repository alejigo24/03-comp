/**
 * HU-3 payload + trazabilidad · HU-4 evidencia de aprobación · HU-5 log de control.
 * Todo valor del payload sale de solicitud / cotización / maestros / derivados; nunca del modelo.
 */
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { OrdenCompraSchema, type OrdenCompra } from "../sap/adapter.js";
import type { Paquete } from "./paquete.js";
import type { Derivados, Hallazgo } from "./controles.js";

const outDir = (directory: string, ...p: string[]) => {
  const d = join(directory, process.env.OUT_DIR ?? "out", ...p);
  mkdirSync(d, { recursive: true });
  return d;
};

// ---------- HU-4 · Evidencia ----------
export function textoEvidencia(p: Paquete): string | null {
  const a = p.aprobacion;
  if (!a) return null;
  return [`De: ${a.de}`, `Para: ${a.para}`, `Fecha: ${a.fecha}`, `Asunto: ${a.asunto}`, "", a.texto].join("\n");
}
export const sha256 = (t: string) => createHash("sha256").update(t, "utf8").digest("hex");

/** PDF de una página (Helvetica: se reemplazan caracteres fuera de WinAnsi). */
async function escribirPdf(ruta: string, titulo: string, contenido: string) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([595, 842]);
  const seguro = (s: string) => s.replace(/[^\x20-\x7E -ÿ]/g, "?");
  page.drawText(seguro(titulo), { x: 50, y: 790, size: 14, font });
  let y = 760;
  for (const l of contenido.split("\n").flatMap((x) => x.match(/.{1,90}/g) ?? [""])) {
    page.drawText(seguro(l), { x: 50, y, size: 10, font });
    y -= 14;
  }
  writeFileSync(ruta, await pdf.save());
}

export async function generarEvidencia(directory: string, caso: string, p: Paquete) {
  const texto = textoEvidencia(p);
  if (!texto) return null;
  const hash = sha256(texto);
  const dir = outDir(directory, caso);
  const txt = join(dir, "aprobacion.txt");
  writeFileSync(txt, `${texto}\n\nsha256: ${hash}\n`);
  const pdf = join(dir, "aprobacion.pdf");
  await escribirPdf(pdf, `Evidencia de aprobación · ${p.solicitud.solicitud_id}`, `${texto}\n\nsha256: ${hash}`);
  const rel = (f: string) => f.slice(directory.length).replace(/^[\\/]/, "").replace(/\\/g, "/");
  return { ruta: rel(txt), ruta_pdf: rel(pdf), sha256: hash };
}

// ---------- HU-3 · Payload + trazabilidad ----------
function unidad(descripcion: string): "UN" | "H" | "MES" {
  if (/\bhoras?\b/i.test(descripcion)) return "H";
  // "vigencia 12 meses" describe la vigencia, no la unidad de compra: MES solo si se compra por mes.
  if (/\b(mensual(es)?|por mes|x mes)\b/i.test(descripcion)) return "MES";
  return "UN";
}
const recortar = (s: string, n = 40) => (s.length <= n ? s : s.slice(0, n - 1).trimEnd() + "…");

export function construirPayload(directory: string, caso: string, p: Paquete, d: Derivados, confirmaciones: Hallazgo[], confirmadoPor: string | null) {
  const s = p.solicitud;
  if (!d.proveedor) return { ok: false as const, error: "No hay proveedor válido (RC1): no se puede construir el payload." };
  if (!d.aprobador || !p.aprobacion) return { ok: false as const, error: "No hay aprobador válido (RC2): no se puede construir el payload." };
  const texto = textoEvidencia(p);
  const orden: OrdenCompra = {
    referencia: { solicitud_id: s.solicitud_id, correo_id: p.correo?.id ?? `${caso}-correo`, cotizacion_ref: p.cotizacion?.referencia ?? null },
    sociedad: "1000",
    organizacion_compras: "1000",
    proveedor: { codigo_sap: d.proveedor.codigo_sap, nit: d.proveedor.nit, nombre: d.proveedor.nombre },
    moneda: s.moneda,
    condiciones_pago: d.condiciones_pago?.valor ?? "",
    aprobador: { email: d.aprobador.email, fecha_aprobacion: p.aprobacion.fecha, evidencia_sha256: texto ? sha256(texto) : "" },
    posiciones: [{
      numero: 10,
      descripcion: recortar(s.descripcion),
      cantidad: s.cantidad,
      unidad: unidad(s.descripcion),
      precio_unitario: s.valor_unitario,
      centro_costo: s.centro_costo,
      subarea: s.subarea,
      indicador_iva: d.indicador_iva?.valor ?? "",
    }],
    excepciones: confirmaciones.map((c) => ({ codigo: c.codigo, detalle: c.detalle, confirmado_por: confirmadoPor })),
  };
  const v = OrdenCompraSchema.safeParse(orden);
  if (!v.success) return { ok: false as const, error: `El payload no cumple el esquema OrdenCompra: ${v.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}` };

  const trazabilidad: Record<string, string> = {
    "referencia.solicitud_id": "solicitud", "referencia.correo_id": "correo", "referencia.cotizacion_ref": p.cotizacion ? "cotizacion" : "sin cotización",
    sociedad: "constante (PRD 7.4)", organizacion_compras: "constante (PRD 7.4)",
    "proveedor.*": "maestro.proveedores", moneda: "solicitud",
    condiciones_pago: d.condiciones_pago?.fuente ?? "—",
    "aprobador.email": "aprobacion + maestro.centros-costo", "aprobador.fecha_aprobacion": "aprobacion", "aprobador.evidencia_sha256": "derivado (sha256 de la evidencia)",
    "posiciones[0].descripcion": s.descripcion.length > 40 ? "solicitud (recortada a 40 caracteres)" : "solicitud",
    "posiciones[0].cantidad": "solicitud", "posiciones[0].unidad": "derivado (de la descripción)", "posiciones[0].precio_unitario": "solicitud",
    "posiciones[0].centro_costo": "solicitud", "posiciones[0].subarea": "solicitud",
    "posiciones[0].indicador_iva": d.indicador_iva?.fuente ?? "—",
    excepciones: "derivado (confirmaciones RC5/RC6/RC8/RC9)",
  };
  const ruta = join(outDir(directory, caso), "trazabilidad.json");
  writeFileSync(ruta, JSON.stringify({ solicitud_id: s.solicitud_id, trazabilidad, payload: v.data }, null, 2));
  return { ok: true as const, data: { orden: v.data, trazabilidad: `${process.env.OUT_DIR ?? "out"}/${caso}/trazabilidad.json`, total: s.valor_total } };
}

// ---------- HU-5 · Log de control ----------
export type ResultadoControl = "CREADA" | "IDEMPOTENTE" | "BLOQUEADA" | "PENDIENTE_CONFIRMACION";
export function registrarControl(directory: string, fila: { solicitud_id: string; resultado: ResultadoControl; numero_oc: string; retroactiva: boolean; bloqueos: string[]; confirmaciones: string[] }) {
  const f = join(outDir(directory), "control.csv");
  const cols = ["solicitud_id", "resultado", "numero_oc", "retroactiva", "bloqueos", "confirmaciones", "ts"];
  if (!existsSync(f)) writeFileSync(f, cols.join(",") + "\n");
  // Validar y crear pueden registrar el mismo intento: no se repite la fila consecutiva idéntica.
  const previas = readFileSync(f, "utf8").trim().split("\n").filter((l) => l.startsWith(`${fila.solicitud_id},`));
  if (previas.at(-1)?.startsWith(`${fila.solicitud_id},${fila.resultado},`)) return;
  const celda = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const vals = [fila.solicitud_id, fila.resultado, fila.numero_oc, String(fila.retroactiva), fila.bloqueos.join("|"), fila.confirmaciones.join("|"), new Date().toISOString()];
  appendFileSync(f, vals.map(celda).join(",") + "\n");
}

/** CA4 · cada llamada a herramienta queda en out/log.jsonl. */
export function registrarLog(directory: string, entrada: { sessionId: string; herramienta: string; args: unknown; ok: boolean; resumen: string }) {
  appendFileSync(join(outDir(directory), "log.jsonl"), JSON.stringify({ ts: new Date().toISOString(), ...entrada }) + "\n");
}
