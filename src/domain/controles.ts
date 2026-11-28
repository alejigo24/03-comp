import { digits, norm, parseDate } from "../data/io.js";
import type { CasoCompra } from "./documentos.js";
import { findCentro, findIva, findPago, findProveedor } from "./maestros.js";

/**
 * MATRIZ DE CONTROLES. Cada control es determinista y auditable.
 * Severidad:
 *  - BLOQUEANTE: impide crear la OC (rechazo o devolución al solicitante).
 *  - REVISION:   la OC solo puede crearse con justificación + confirmación humana (excepción documentada).
 *  - INFO:       advertencia que queda en el registro de auditoría.
 */
export type Severidad = "BLOQUEANTE" | "REVISION" | "INFO";
export type Estado = "OK" | "FALLA" | "N/A";
export interface ResultadoControl { id: string; control: string; severidad: Severidad; estado: Estado; detalle: string }
export type Dictamen = "APTA_PARA_OC" | "REQUIERE_REVISION" | "BLOQUEADA";

export const DOMINIO_CORPORATIVO = (process.env.DOMINIO_CORPORATIVO ?? "periferiaitgroup.com").toLowerCase();
export const TOLERANCIA = Number(process.env.TOLERANCIA_MONTOS ?? 0.01); // 1%

const money = (n?: number) => (n == null ? "—" : `$${Math.round(n).toLocaleString("es-CO")}`);
const near = (a?: number, b?: number, tol = TOLERANCIA) => a != null && b != null && Math.abs(a - b) <= Math.max(1, Math.abs(b) * tol);

export interface Evaluacion {
  id: string; dictamen: Dictamen; resumen: string;
  montos: { subtotalSolicitud: number; tasaIva: number; ivaCalculado: number; totalCalculado: number; totalCotizacion?: number; montoAprobado?: number };
  controles: ResultadoControl[];
  retroactiva: boolean;
  aprobadorRequerido?: string;
}

export function evaluar(caso: CasoCompra): Evaluacion {
  const r: ResultadoControl[] = [];
  const add = (id: string, control: string, severidad: Severidad, ok: boolean | null, detalle: string) =>
    r.push({ id, control, severidad, estado: ok === null ? "N/A" : ok ? "OK" : "FALLA", detalle });
  const { solicitud: s, cotizacion: q, aprobacion: a, factura: f, correo } = caso;

  // --- Proveedor
  const prov = findProveedor(s.proveedorNit ?? s.proveedorNombre);
  add("C01", "Proveedor existe en el maestro", "BLOQUEANTE", !!prov, prov ? `${prov.razonSocial} (${prov.nit})` : `NIT ${s.proveedorNit ?? "?"} no encontrado en proveedores`);
  add("C02", "Proveedor activo / no bloqueado", "BLOQUEANTE", prov ? prov.activo : null, prov ? `Estado: ${prov.estado}${prov.motivoEstado ? ` — ${prov.motivoEstado}` : ""}` : "Sin proveedor");
  const nitCot = digits(q?.nit);
  add("C03", "NIT de la cotización coincide con el proveedor", "BLOQUEANTE",
    q && nitCot && prov ? digits(prov.nit).startsWith(nitCot.slice(0, 9)) : q ? false : null,
    q ? `Cotización: ${q.nit ?? "no detectado"} · Maestro: ${prov?.nit ?? "—"}` : "Sin cotización adjunta");

  // --- Centro de costo
  const cc = findCentro(s.centroCosto);
  add("C04", "Centro de costo válido", "BLOQUEANTE", !!cc, cc ? `${cc.codigo} ${cc.nombre}` : `Centro ${s.centroCosto ?? "?"} no existe`);
  const subOk = cc ? !s.subarea || cc.subareas.some((x) => norm(x) === norm(s.subarea)) : null;
  add("C05", "Subárea pertenece al centro de costo", "BLOQUEANTE", subOk,
    cc ? `Subárea "${s.subarea ?? "—"}"; válidas: ${cc.subareas.join(", ")}` : "Sin centro de costo");

  // --- IVA y montos
  const iva = findIva(s.indicadorIva ?? prov?.defaults.indicadorIva);
  add("C06", "Indicador de IVA válido", "BLOQUEANTE", !!iva, iva ? `${iva.codigo} = ${(iva.tasa * 100).toFixed(0)}%` : `Indicador ${s.indicadorIva ?? "?"} no existe`);
  const tasa = iva?.tasa ?? 0;
  const ivaCalc = Math.round(s.subtotal * tasa);
  const totalCalc = s.subtotal + ivaCalc;
  if (q) {
    const tasaCot = q.tasaIva ?? (q.subtotal && q.iva != null ? q.iva / q.subtotal : undefined);
    add("C07", "Tasa de IVA de la cotización = indicador de la solicitud", "REVISION", tasaCot == null ? null : Math.abs(tasaCot - tasa) < 0.005,
      `Cotización ${tasaCot == null ? "?" : (tasaCot * 100).toFixed(0) + "%"} vs solicitud ${(tasa * 100).toFixed(0)}%`);
    const difItems = s.items.filter((si) => {
      const qi = q.items.find((x) => norm(x.descripcion) === norm(si.descripcion)) ?? q.items[s.items.indexOf(si)];
      return !qi || qi.cantidad !== si.cantidad || !near(qi.valorUnitario, si.valorUnitario, 0.001);
    });
    add("C08", "Ítems (cantidad y precio) cuadran con la cotización", "REVISION", difItems.length === 0,
      difItems.length ? `Diferencias en: ${difItems.map((d) => d.descripcion).join("; ")}` : `${s.items.length} ítem(s) coinciden`);
    add("C09", "Total de la solicitud = total de la cotización (±1%)", "REVISION", near(totalCalc, q.total),
      `Solicitud ${money(totalCalc)} vs cotización ${money(q.total)}`);
    const fs_ = parseDate(s.fecha); const venc = parseDate(q.vencimiento);
    add("C10", "Cotización vigente a la fecha de la solicitud", "REVISION", fs_ && venc ? fs_ <= venc : null,
      `Vence ${q.vencimiento ?? "?"} · solicitud ${s.fecha ?? "?"}`);
  } else {
    add("C07", "Cotización adjunta", "BLOQUEANTE", false, "No se encontró cotización");
  }

  // --- Aprobación
  const aprobado = !!a && /aprob|approved|si|ok/i.test(norm(a.decision ?? "aprobado"));
  add("C11", "Existe aprobación explícita", "BLOQUEANTE", aprobado, a ? `Decisión: ${a.decision ?? "?"} por ${a.aprobadorNombre ?? a.aprobadorEmail ?? "?"}` : "Sin evidencia de aprobación");
  const email = norm(a?.aprobadorEmail), nombre = norm(a?.aprobadorNombre);
  const esLider = !!cc && (email ? norm(cc.lider.email) === email : norm(cc.lider.nombre) === nombre);
  const esEscal = !!cc?.escalamiento && (email ? norm(cc.escalamiento.email) === email : norm(cc.escalamiento.nombre) === nombre);
  const topeAprobador = esLider ? cc!.tope : esEscal ? cc!.escalamiento!.tope ?? Infinity : 0;
  add("C12", "Aprobador autorizado para el centro de costo", "BLOQUEANTE", cc && a ? esLider || esEscal : null,
    cc ? `Aprobó: ${a?.aprobadorNombre ?? "?"} · Líder: ${cc.lider.nombre}${cc.escalamiento ? ` · Escalamiento: ${cc.escalamiento.nombre}` : ""}` : "Sin centro de costo");
  const dentroTope = totalCalc <= topeAprobador;
  const aprobadorRequerido = cc ? (totalCalc <= cc.tope ? cc.lider.nombre : cc.escalamiento?.nombre ?? "Nivel superior") : undefined;
  add("C13", "Monto dentro del tope de aprobación del aprobador", "BLOQUEANTE", cc && a && (esLider || esEscal) ? dentroTope : null,
    cc ? `Total ${money(totalCalc)} · tope ${Number.isFinite(topeAprobador) ? money(topeAprobador) : "sin tope"}${!dentroTope ? ` → requiere aprobación de ${aprobadorRequerido}` : ""}` : "—");
  add("C14", "Monto aprobado cubre el total", "REVISION", a?.montoAprobado != null ? a.montoAprobado >= totalCalc * (1 - TOLERANCIA) : null,
    `Aprobado ${money(a?.montoAprobado)} vs total ${money(totalCalc)}`);

  // --- Condición de pago
  const pago = findPago(s.condicionPago);
  add("C15", "Condición de pago válida", "BLOQUEANTE", !!pago, pago ? `${pago.codigo} ${pago.descripcion ?? ""}` : `Condición ${s.condicionPago ?? "?"} no existe`);
  const def = prov?.defaults.condicionPago;
  add("C16", "Condición de pago = default del proveedor", "INFO", pago && def ? norm(pago.codigo) === norm(def) : null,
    `Solicitud ${pago?.codigo ?? "?"} · default proveedor ${def ?? "?"}`);

  // --- Origen del correo
  const dom = (correo?.de ?? "").toLowerCase().split("@")[1];
  add("C17", "Correo recibido desde dominio corporativo", "REVISION", correo?.de ? dom === DOMINIO_CORPORATIVO : null, `Remitente ${correo?.de ?? "?"}`);

  // --- Secuencia temporal (detección de compras retroactivas)
  const fSol = parseDate(s.fecha), fApr = parseDate(a?.fecha), fFac = parseDate(f?.fecha);
  const retro = !!f && !!fFac && (!!(fApr && fFac < fApr) || !!(fSol && fFac < fSol));
  add("C18", "Sin factura previa a la OC (no retroactiva)", "REVISION", f ? !retro : true,
    f ? `Factura ${f.numero ?? ""} del ${f.fecha ?? "?"} es ${retro ? "ANTERIOR" : "posterior"} a la solicitud/aprobación → ${retro ? "compra retroactiva (desvío de proceso)" : "ok"}` : "Sin factura adjunta");

  const fallas = r.filter((x) => x.estado === "FALLA");
  const dictamen: Dictamen = fallas.some((x) => x.severidad === "BLOQUEANTE") ? "BLOQUEADA" : fallas.some((x) => x.severidad === "REVISION") ? "REQUIERE_REVISION" : "APTA_PARA_OC";
  const resumen = fallas.length
    ? fallas.map((x) => `${x.id} [${x.severidad}] ${x.control}: ${x.detalle}`).join(" | ")
    : "Todos los controles en OK.";
  return {
    id: caso.id, dictamen, resumen, controles: r, retroactiva: retro, aprobadorRequerido,
    montos: { subtotalSolicitud: s.subtotal, tasaIva: tasa, ivaCalculado: ivaCalc, totalCalculado: totalCalc, totalCotizacion: q?.total, montoAprobado: a?.montoAprobado },
  };
}
