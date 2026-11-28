import { fx } from "../data/paths.js";
import { iso, labelValue, listDirs, listFiles, parseDate, parseMoney, pick, readJsonIfExists, readTextIfExists } from "../data/io.js";
import { join } from "node:path";

export interface Item { descripcion: string; cantidad: number; valorUnitario: number; total: number }

export interface Solicitud {
  id: string; fecha?: string; solicitante: { nombre?: string; email?: string };
  centroCosto?: string; subarea?: string; proveedorNit?: string; proveedorNombre?: string;
  condicionPago?: string; indicadorIva?: string; moneda?: string; items: Item[]; subtotal: number; justificacion?: string;
}
export interface DocTexto {
  numero?: string; nit?: string; proveedor?: string; fecha?: string; validezDias?: number; vencimiento?: string;
  items: Item[]; subtotal?: number; iva?: number; tasaIva?: number; total?: number; condicionPago?: string;
  camposNoDetectados: string[]; texto: string;
}
export interface Aprobacion { aprobadorNombre?: string; aprobadorEmail?: string; fecha?: string; decision?: string; montoAprobado?: number; centroCosto?: string; comentario?: string }
export interface Correo { de?: string; para?: string; asunto?: string; fecha?: string; adjuntos?: string[] }
export interface CasoCompra { id: string; correo?: Correo; solicitud: Solicitud; cotizacion?: DocTexto; aprobacion?: Aprobacion; factura?: DocTexto; archivos: string[] }

const SOL_DIR = () => fx("reto-03", "solicitudes");
export const listarCasos = () => listDirs(SOL_DIR());

function items(raw: any[] | undefined): Item[] {
  return (raw ?? []).map((i) => {
    const cantidad = Number(pick(i, ["cantidad", "qty", "cant"]) ?? 1);
    const valorUnitario = parseMoney(pick(i, ["valor_unitario", "precio_unitario", "precio", "valorUnitario", "unit_price"])) ?? 0;
    const total = parseMoney(pick(i, ["total", "valor_total", "subtotal"])) ?? cantidad * valorUnitario;
    return { descripcion: String(pick(i, ["descripcion", "description", "item", "nombre"]) ?? ""), cantidad, valorUnitario, total };
  });
}

/** Parser determinista de cotizaciones/facturas en texto. Lo que no detecta lo reporta (no inventa). */
export function parseDocTexto(texto: string): DocTexto {
  const faltan: string[] = [];
  const get = (name: string, labels: string[]) => { const v = labelValue(texto, labels); if (v === undefined) faltan.push(name); return v; };
  const numero = texto.match(/(?:cotizaci[oó]n|factura[^\n]*?)\s*(?:No\.?|N[°º]|#)\s*([A-Z0-9\-]+)/i)?.[1];
  const nit = get("nit", ["NIT", "Nit", "RUT", "NIT proveedor"])?.replace(/[^\d\-.]/g, "");
  const fechaTxt = get("fecha", ["Fecha", "Fecha de expedici[oó]n", "Fecha de emisi[oó]n", "Fecha cotizaci[oó]n"]);
  const validez = labelValue(texto, ["Validez( de la oferta)?", "Vigencia( de la oferta)?"]);
  const venc = labelValue(texto, ["Fecha de vencimiento", "Vence"]);
  const subtotal = parseMoney(get("subtotal", ["Subtotal", "Sub total", "Base gravable"]));
  const ivaLine = texto.match(/^\s*IVA\s*(?:\((\d+(?:[.,]\d+)?)\s*%\))?\s*[:：]\s*(.+)$/im);
  if (!ivaLine) faltan.push("iva");
  const total = parseMoney(get("total", ["TOTAL A PAGAR", "TOTAL", "Valor total", "Total"]));
  const condicionPago = labelValue(texto, ["Condiciones de pago", "Condici[oó]n de pago", "Forma de pago", "Plazo"]);
  // Líneas de tabla: "n | desc | cant | $ unit | $ total"
  const its: Item[] = [];
  for (const line of texto.split(/\r?\n/)) {
    const cols = line.split("|").map((c) => c.trim());
    if (cols.length >= 4 && /^\d+$/.test(cols[0])) {
      const [, descripcion, cant, unit, tot] = cols;
      const cantidad = Number(cant.replace(/[^\d.]/g, ""));
      const valorUnitario = parseMoney(unit) ?? 0;
      its.push({ descripcion, cantidad, valorUnitario, total: parseMoney(tot) ?? cantidad * valorUnitario });
    }
  }
  if (!its.length) faltan.push("items");
  const primeraLinea = texto.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const proveedor = primeraLinea.find((l, i) => i > 0 && /(s\.?a\.?s?|ltda|s\.a\.|inc|corp)/i.test(l));
  const fecha = iso(parseDate(fechaTxt));
  const validezDias = validez ? Number(validez.match(/\d+/)?.[0]) : undefined;
  let vencimiento = iso(parseDate(venc));
  if (!vencimiento && fecha && validezDias) vencimiento = iso(new Date(new Date(fecha).getTime() + validezDias * 86_400_000));
  return {
    numero, nit, proveedor, fecha, validezDias, vencimiento, items: its, subtotal,
    iva: ivaLine ? parseMoney(ivaLine[2]) : undefined,
    tasaIva: ivaLine?.[1] ? Number(ivaLine[1].replace(",", ".")) / 100 : undefined,
    total, condicionPago, camposNoDetectados: faltan, texto,
  };
}

export function cargarCaso(id: string): CasoCompra {
  const dir = join(SOL_DIR(), id);
  const archivos = listFiles(dir);
  if (!archivos.length) throw new Error(`No existe la solicitud ${id}. Disponibles: ${listarCasos().join(", ")}`);
  const c = readJsonIfExists(join(dir, "correo.json"));
  const s = readJsonIfExists(join(dir, "solicitud.json")) ?? {};
  const a = readJsonIfExists(join(dir, "aprobacion.json"));
  const cotTxt = readTextIfExists(join(dir, "cotizacion.txt"));
  const facTxt = readTextIfExists(join(dir, "factura.txt"));
  const solItems = items(pick(s, ["items", "lineas", "detalle", "posiciones"]));
  const solicitante = pick<any>(s, ["solicitante", "requester", "usuario"]) ?? {};
  return {
    id,
    archivos,
    correo: c && { de: pick(c, ["de", "from", "remitente"]), para: pick(c, ["para", "to"]), asunto: pick(c, ["asunto", "subject"]), fecha: pick(c, ["fecha", "date", "recibido"]), adjuntos: pick(c, ["adjuntos", "attachments"]) },
    solicitud: {
      id: String(pick(s, ["id", "numero", "consecutivo"]) ?? id),
      fecha: iso(parseDate(pick(s, ["fecha_solicitud", "fecha", "created_at"]))),
      solicitante: typeof solicitante === "string" ? { nombre: solicitante } : { nombre: pick(solicitante, ["nombre", "name"]), email: pick(solicitante, ["email", "correo"]) },
      centroCosto: pick(s, ["centro_costo", "centroCosto", "cc", "centro_costo.codigo"]),
      subarea: pick(s, ["subarea", "sub_area", "subArea"]),
      proveedorNit: pick(s, ["proveedor.nit", "nit_proveedor", "nit"]),
      proveedorNombre: pick(s, ["proveedor.nombre", "proveedor.razon_social", "proveedor_nombre", "proveedor"]),
      condicionPago: pick(s, ["condicion_pago", "condicionPago", "plazo_pago"]),
      indicadorIva: pick(s, ["indicador_iva", "indicadorIva", "iva"]),
      moneda: pick(s, ["moneda", "currency"]),
      items: solItems,
      subtotal: solItems.reduce((acc, i) => acc + i.total, 0),
      justificacion: pick(s, ["justificacion", "descripcion", "motivo"]),
    },
    cotizacion: cotTxt ? parseDocTexto(cotTxt) : undefined,
    aprobacion: a && {
      aprobadorNombre: pick(a, ["aprobador.nombre", "aprobador", "nombre_aprobador"]),
      aprobadorEmail: pick(a, ["aprobador.email", "email_aprobador", "de", "from"]),
      fecha: pick(a, ["fecha", "fecha_aprobacion", "date"]),
      decision: pick(a, ["decision", "estado", "resultado"]),
      montoAprobado: parseMoney(pick(a, ["monto_aprobado", "monto", "valor_aprobado"])),
      centroCosto: pick(a, ["centro_costo", "cc"]),
      comentario: pick(a, ["comentario", "observacion"]),
    },
    factura: facTxt ? parseDocTexto(facTxt) : undefined,
  };
}
