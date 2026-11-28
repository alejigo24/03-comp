import { z } from "zod";
import { appendFileSync, writeFileSync } from "node:fs";
import { defineTool } from "../core/tool.js";
import { out } from "../data/paths.js";
import { cargarCaso, listarCasos } from "../domain/documentos.js";
import { evaluar, type Evaluacion } from "../domain/controles.js";
import { findCentro, findIva, findPago, findProveedor, maestros } from "../domain/maestros.js";
import { sap, type PoRequest } from "../domain/sap.js";

const SolicitudId = z.string().min(1).describe("Id de la carpeta de la solicitud, p.ej. 'sol-001'");
const money = (n?: number) => (n == null ? "—" : `$${Math.round(n).toLocaleString("es-CO")}`);

function auditar(evento: string, data: Record<string, unknown>) {
  appendFileSync(out("auditoria.jsonl"), JSON.stringify({ ts: new Date().toISOString(), evento, ...data }) + "\n");
}

export const listarSolicitudes = defineTool({
  name: "listar_solicitudes",
  description: "Lista las solicitudes de compra del buzón con remitente, asunto, archivos adjuntos y si ya tienen OC creada.",
  schema: z.object({}),
  run: async () => Promise.all(listarCasos().map(async (id) => {
    const c = cargarCaso(id);
    const oc = await sap.findByIdempotencyKey(id);
    return { id, asunto: c.correo?.asunto, de: c.correo?.de, solicitante: c.solicitud.solicitante.nombre, archivos: c.archivos, oc: oc?.numero ?? null };
  })),
});

export const leerSolicitud = defineTool({
  name: "leer_solicitud",
  description: "Lee una solicitud completa: correo, solicitud estructurada, cotización y factura (texto + campos extraídos) y evidencia de aprobación. Úsala para entender el caso antes de validar.",
  schema: z.object({ id: SolicitudId }),
  run: ({ id }) => cargarCaso(id),
});

export const consultarMaestro = defineTool({
  name: "consultar_maestro",
  description: "Consulta los maestros corporativos (proveedores, centros de costo, indicadores de IVA, condiciones de pago). 'filtro' busca por NIT, código o nombre.",
  schema: z.object({
    maestro: z.enum(["proveedores", "centros_costo", "indicadores_iva", "condiciones_pago"]),
    filtro: z.string().optional(),
  }),
  run: ({ maestro, filtro }) => {
    const m = maestros();
    if (filtro) {
      const hit = maestro === "proveedores" ? findProveedor(filtro) : maestro === "centros_costo" ? findCentro(filtro) : maestro === "indicadores_iva" ? findIva(filtro) : findPago(filtro);
      return hit ?? { encontrado: false, filtro };
    }
    return { proveedores: m.proveedores, centros_costo: m.centros, indicadores_iva: m.iva, condiciones_pago: m.pagos }[maestro];
  },
});

export const validarSolicitud = defineTool({
  name: "validar_solicitud",
  description: "Ejecuta la matriz de controles determinista sobre una solicitud y devuelve el dictamen (APTA_PARA_OC | REQUIERE_REVISION | BLOQUEADA), los montos calculados y el detalle de cada control. Siempre valida antes de proponer crear una OC.",
  schema: z.object({ id: SolicitudId }),
  run: ({ id }) => {
    const ev = evaluar(cargarCaso(id));
    auditar("validacion", { id, dictamen: ev.dictamen });
    return ev;
  },
});

export function construirPo(id: string, justificacion?: string): { ev: Evaluacion; req?: PoRequest; error?: string } {
  const caso = cargarCaso(id);
  const ev = evaluar(caso);
  if (ev.dictamen === "BLOQUEADA") return { ev, error: `No se puede crear la OC: dictamen BLOQUEADA. ${ev.resumen}` };
  if (ev.dictamen === "REQUIERE_REVISION" && !justificacion?.trim())
    return { ev, error: "La solicitud REQUIERE_REVISION: para crear la OC como excepción debes registrar 'justificacion_excepcion' y obtener confirmación humana." };
  const s = caso.solicitud;
  const prov = findProveedor(s.proveedorNit ?? s.proveedorNombre)!;
  const iva = findIva(s.indicadorIva ?? prov.defaults.indicadorIva)!;
  const pago = findPago(s.condicionPago)!;
  return {
    ev,
    req: {
      idempotencyKey: id,
      proveedorNit: prov.nit, sociedad: "1000", orgCompras: "1000", grupoCompras: "001",
      moneda: s.moneda ?? prov.defaults.moneda ?? "COP",
      condicionPago: pago.codigo,
      items: s.items.map((it, k) => ({ item: (k + 1) * 10, descripcion: it.descripcion, cantidad: it.cantidad, precioUnitario: it.valorUnitario, indicadorIva: iva.codigo, centroCosto: s.centroCosto! })),
      textoCabecera: `Solicitud ${id} · ${s.justificacion ?? ""}`.trim(),
      retroactiva: ev.retroactiva,
      justificacionExcepcion: justificacion?.trim() || undefined,
      aprobadoPor: caso.aprobacion?.aprobadorEmail ?? caso.aprobacion?.aprobadorNombre ?? "?",
      creadoPor: "agente-oc",
    },
  };
}

export const crearOrdenCompra = defineTool({
  name: "crear_orden_compra",
  description: "Crea la orden de compra en SAP (simulado). Re-ejecuta los controles: rechaza si el dictamen es BLOQUEADA; si es REQUIERE_REVISION exige 'justificacion_excepcion'. Idempotente por id de solicitud (no duplica OC).",
  schema: z.object({
    id: SolicitudId,
    justificacion_excepcion: z.string().max(1000).optional().describe("Obligatoria si el dictamen es REQUIERE_REVISION: por qué se acepta la excepción y quién la autoriza."),
  }),
  requiresConfirmation: true,
  confirmationSummary: ({ id, justificacion_excepcion }) => {
    try {
      const { ev, req, error } = construirPo(id, justificacion_excepcion);
      if (error) return `**${id}** — ${error}`;
      return `Crear OC en SAP para **${id}** · proveedor ${req!.proveedorNit} · ${req!.items.length} posición(es) · total con IVA **${money(ev.montos.totalCalculado)}** · dictamen **${ev.dictamen}**${ev.retroactiva ? " · ⚠ RETROACTIVA" : ""}${justificacion_excepcion ? `\nJustificación: ${justificacion_excepcion}` : ""}`;
    } catch (e) { return `Crear OC para ${id}`; }
  },
  run: async ({ id, justificacion_excepcion }) => {
    const { ev, req, error } = construirPo(id, justificacion_excepcion);
    if (error) { auditar("oc_rechazada", { id, motivo: error }); throw new Error(error); }
    const r = await sap.createPurchaseOrder(req!);
    auditar(r.duplicada ? "oc_duplicada_evitada" : "oc_creada", { id, numero: r.numero, dictamen: ev.dictamen, retroactiva: ev.retroactiva, justificacion: justificacion_excepcion });
    return { numero_oc: r.numero, duplicada: r.duplicada, total_con_iva: ev.montos.totalCalculado, dictamen: ev.dictamen, retroactiva: ev.retroactiva };
  },
});

export const consultarOrdenCompra = defineTool({
  name: "consultar_orden_compra",
  description: "Consulta una OC en SAP por número, o por id de solicitud. Sin parámetros lista todas las OC creadas.",
  schema: z.object({ numero: z.string().optional(), id_solicitud: z.string().optional() }),
  run: async ({ numero, id_solicitud }) =>
    numero ? (await sap.getPurchaseOrder(numero)) ?? { encontrada: false } : id_solicitud ? (await sap.findByIdempotencyKey(id_solicitud)) ?? { encontrada: false } : sap.list(),
});

export const redactarRespuesta = defineTool({
  name: "redactar_respuesta",
  description: "Genera el BORRADOR del correo de respuesta al solicitante (no lo envía) a partir del dictamen y la OC si existe.",
  schema: z.object({ id: SolicitudId }),
  run: async ({ id }) => {
    const caso = cargarCaso(id); const ev = evaluar(caso); const oc = await sap.findByIdempotencyKey(id);
    const fallas = ev.controles.filter((c) => c.estado === "FALLA");
    const cuerpo = oc
      ? `Hola ${caso.solicitud.solicitante.nombre ?? ""},\n\nSe creó la orden de compra ${oc.numero} por ${money(ev.montos.totalCalculado)} (IVA incluido) para el proveedor ${oc.proveedorNit}.${ev.retroactiva ? "\n\nNota: la compra se registró como RETROACTIVA (factura previa a la OC). Recuerda que el proceso exige OC antes de recibir bienes/servicios." : ""}\n\nSaludos,\nCompras`
      : `Hola ${caso.solicitud.solicitante.nombre ?? ""},\n\nTu solicitud ${id} no pudo convertirse en orden de compra. Motivos:\n${fallas.map((f) => `- ${f.control}: ${f.detalle}`).join("\n")}\n${ev.aprobadorRequerido ? `\nAprobador requerido según monto: ${ev.aprobadorRequerido}.` : ""}\n\nPor favor corrige y reenvía.\n\nSaludos,\nCompras`;
    return { para: caso.solicitud.solicitante.email ?? caso.correo?.de, asunto: `RE: ${caso.correo?.asunto ?? id}`, cuerpo, enviado: false };
  },
});

export const reporteDesvios = defineTool({
  name: "reporte_desvios",
  description: "Evalúa todas las solicitudes y genera un reporte (markdown en /out/reportes/) con dictámenes, compras retroactivas y controles fallidos más frecuentes.",
  schema: z.object({}),
  run: () => {
    const evs = listarCasos().map((id) => evaluar(cargarCaso(id)));
    const conteo: Record<string, number> = {};
    evs.forEach((e) => e.controles.filter((c) => c.estado === "FALLA").forEach((c) => (conteo[`${c.id} ${c.control}`] = (conteo[`${c.id} ${c.control}`] ?? 0) + 1)));
    const md = [
      "# Reporte de controles y desvíos", "",
      "| Solicitud | Dictamen | Total | Retroactiva | Fallas |", "|---|---|---|---|---|",
      ...evs.map((e) => `| ${e.id} | ${e.dictamen} | ${money(e.montos.totalCalculado)} | ${e.retroactiva ? "SÍ" : "no"} | ${e.controles.filter((c) => c.estado === "FALLA").map((c) => c.id).join(", ") || "—"} |`),
      "", "## Controles que más fallan", "", ...Object.entries(conteo).sort((a, b) => b[1] - a[1]).map(([k, v]) => `- ${k}: ${v}`),
    ].join("\n");
    const file = out("reportes", "desvios.md"); writeFileSync(file, md);
    return { archivo: "/out/reportes/desvios.md", resumen: evs.map((e) => ({ id: e.id, dictamen: e.dictamen, retroactiva: e.retroactiva })), markdown: md };
  },
});

export const ocTools = [listarSolicitudes, leerSolicitud, consultarMaestro, validarSolicitud, crearOrdenCompra, consultarOrdenCompra, redactarRespuesta, reporteDesvios];
