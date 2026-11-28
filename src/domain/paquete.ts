/**
 * HU-1 · Lectura y normalización del paquete de una solicitud (PRD 7.1 / 7.2).
 * Solo lee fixtures/; un adjunto ausente queda en null y se reporta en `faltantes`.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

export const SolicitudSchema = z.object({
  solicitud_id: z.string().min(1),
  solicitante: z.string(),
  proveedor_nombre: z.string().min(1),
  proveedor_nit: z.string().optional(),
  descripcion: z.string().min(1),
  centro_costo: z.string().min(1),
  subarea: z.string().min(1),
  cantidad: z.number({ error: "cantidad debe ser numérica" }),
  valor_unitario: z.number({ error: "valor_unitario debe ser numérico" }),
  valor_total: z.number({ error: "valor_total debe ser numérico" }),
  moneda: z.enum(["COP", "USD"]),
  indicador_iva: z.string().optional(),
  condiciones_pago: z.string().optional(),
  fecha_solicitud: z.string().min(10),
});
export type Solicitud = z.infer<typeof SolicitudSchema>;

export interface Paquete {
  correo: { id: string; de: string; asunto: string; fecha: string } | null;
  solicitud: Solicitud;
  cotizacion: { proveedor: string; nit: string | null; total: number; moneda: string; validez_hasta: string | null; referencia: string | null; fecha: string | null; texto: string } | null;
  aprobacion: { de: string; para: string; fecha: string; asunto: string; aprobado: boolean; texto: string } | null;
  factura: { numero: string; fecha: string; total: number } | null;
  faltantes: string[];
}

export type Resultado<T> = { ok: true; data: T } | { ok: false; error: string };

const CorreoSchema = z.object({ id: z.string(), de: z.string(), asunto: z.string(), fecha: z.string() });
const AprobacionSchema = z.object({ de: z.string(), para: z.string().default(""), fecha: z.string(), asunto: z.string().default(""), cuerpo: z.string() });

/** Raíz de los casos. `directory` = raíz del proyecto (ctx.directory del contrato de herramientas). */
export const dirCasos = (directory: string) => join(directory, process.env.FIXTURES_DIR ?? "fixtures", "reto-03", "solicitudes");
export const dirMaestros = (directory: string) => join(directory, process.env.FIXTURES_DIR ?? "fixtures", "reto-03", "maestros");

/** Acepta "sol-001", "SOL-2026-001" o "001" y devuelve el nombre de carpeta. */
export function resolverCaso(caso: string): string {
  const t = caso.trim().toLowerCase();
  const m = t.match(/(\d{1,3})$/);
  return /^sol-\d{3}$/.test(t) ? t : m ? `sol-${m[1].padStart(3, "0")}` : t;
}

function leerJson(ruta: string): Resultado<unknown> {
  try { return { ok: true, data: JSON.parse(readFileSync(ruta, "utf8")) }; }
  catch (e) { return { ok: false, error: `JSON malformado en ${ruta.split(/[\\/]/).slice(-2).join("/")}: ${e instanceof Error ? e.message : String(e)}` }; }
}

/** "COP 11.400.000" / "11.400.000" → 11400000 (formato colombiano: punto = miles, coma = decimales). */
export function monto(texto: string | undefined): number | null {
  if (!texto) return null;
  const limpio = texto.replace(/[^\d.,]/g, "").replace(/\./g, "").replace(",", ".");
  const n = Number(limpio);
  return limpio && Number.isFinite(n) ? n : null;
}

const linea = (texto: string, etiqueta: RegExp) => texto.split(/\r?\n/).find((l) => etiqueta.test(l))?.replace(etiqueta, "").trim();
export const soloDigitosNit = (nit: string | null | undefined) => (nit ?? "").split("-")[0].replace(/\D/g, "");

function sumarDias(fechaIso: string, dias: number): string {
  const d = new Date(`${fechaIso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + dias);
  return d.toISOString().slice(0, 10);
}

export function parsearCotizacion(texto: string): NonNullable<Paquete["cotizacion"]> {
  const fecha = linea(texto, /^Fecha:\s*/i) ?? null;
  const validezDias = Number(linea(texto, /^Validez de la oferta:\s*/i)?.match(/\d+/)?.[0] ?? NaN);
  const totalLinea = linea(texto, /^TOTAL[^:]*:\s*/i);
  return {
    proveedor: linea(texto, /^Proveedor:\s*/i) ?? "",
    nit: linea(texto, /^NIT:\s*/i) ?? null,
    total: monto(totalLinea) ?? 0,
    moneda: totalLinea?.match(/\b(COP|USD)\b/)?.[1] ?? "COP",
    validez_hasta: fecha && Number.isFinite(validezDias) ? sumarDias(fecha, validezDias) : null,
    referencia: texto.match(/COTIZACI[ÓO]N\s+([A-Z0-9-]+)/i)?.[1] ?? null,
    fecha,
    texto,
  };
}

export function parsearFactura(texto: string): NonNullable<Paquete["factura"]> {
  return {
    numero: texto.match(/No\.\s*([A-Z0-9-]+)/i)?.[1] ?? "",
    fecha: linea(texto, /^Fecha de emisi[óo]n:\s*/i) ?? "",
    total: monto(linea(texto, /^TOTAL:\s*/i)) ?? 0,
  };
}

/** Lee y normaliza el paquete. Nunca lanza: devuelve {ok:false,error} legible (HU-6). */
export function leerPaquete(directory: string, caso: string): Resultado<Paquete> {
  const carpeta = join(dirCasos(directory), resolverCaso(caso));
  if (!existsSync(carpeta)) return { ok: false, error: `No existe el caso "${caso}" en fixtures/reto-03/solicitudes/.` };
  const ruta = (f: string) => join(carpeta, f);
  const faltantes: string[] = [];

  if (!existsSync(ruta("solicitud.json"))) return { ok: false, error: "Paquete incompleto: falta solicitud.json (Excel de solicitud). Pídela al solicitante." };
  const sj = leerJson(ruta("solicitud.json"));
  if (!sj.ok) return sj;
  const sol = SolicitudSchema.safeParse(sj.data);
  if (!sol.success) return { ok: false, error: `Solicitud inválida: ${z.prettifyError(sol.error)}. Pide al solicitante corregir el Excel.` };

  let correo: Paquete["correo"] = null;
  if (existsSync(ruta("correo.json"))) {
    const cj = leerJson(ruta("correo.json"));
    const c = cj.ok ? CorreoSchema.safeParse(cj.data) : null;
    correo = c?.success ? c.data : null;
  }
  if (!correo) faltantes.push("correo.json");

  const cotizacion = existsSync(ruta("cotizacion.txt")) ? parsearCotizacion(readFileSync(ruta("cotizacion.txt"), "utf8")) : null;
  if (!cotizacion) faltantes.push("cotizacion");

  let aprobacion: Paquete["aprobacion"] = null;
  if (existsSync(ruta("aprobacion.json"))) {
    const aj = leerJson(ruta("aprobacion.json"));
    const a = aj.ok ? AprobacionSchema.safeParse(aj.data) : null;
    if (a?.success) aprobacion = { de: a.data.de, para: a.data.para, fecha: a.data.fecha, asunto: a.data.asunto, aprobado: /\baprobado\b/i.test(a.data.cuerpo) && !/\bno\s+(est[aá]\s+)?aprobado\b/i.test(a.data.cuerpo), texto: a.data.cuerpo };
  }
  if (!aprobacion) faltantes.push("aprobacion");

  const factura = existsSync(ruta("factura.txt")) ? parsearFactura(readFileSync(ruta("factura.txt"), "utf8")) : null;

  return { ok: true, data: { correo, solicitud: sol.data, cotizacion, aprobacion, factura, faltantes } };
}
