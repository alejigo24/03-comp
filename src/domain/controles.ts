/**
 * HU-2 · Reglas de control RC1–RC10 (PRD 7.3). Deterministas: el modelo no decide si una OC es apta.
 *  - bloqueo        → impide crear la OC.
 *  - confirmación   → solo se crea con confirmación explícita del usuario en el chat.
 *  - derivado       → valor completado desde maestros que el agente debe informar.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { dirMaestros, soloDigitosNit, type Paquete } from "./paquete.js";

const ProveedorSchema = z.object({ codigo_sap: z.string(), nit: z.string(), nombre: z.string(), condiciones_pago_default: z.string(), indicador_iva_default: z.string(), activo: z.boolean() });
const CentroSchema = z.object({ centro_costo: z.string(), nombre: z.string().optional(), subareas: z.array(z.string()), aprobadores: z.array(z.object({ email: z.string(), nombre: z.string().optional(), tope: z.number() })) });
const IvaSchema = z.object({ codigo: z.string(), descripcion: z.string(), tasa: z.number() });
const PagoSchema = z.object({ codigo: z.string(), descripcion: z.string(), dias: z.number() });

export type Proveedor = z.infer<typeof ProveedorSchema>;
export interface Maestros { proveedores: Proveedor[]; centros: z.infer<typeof CentroSchema>[]; iva: z.infer<typeof IvaSchema>[]; pagos: z.infer<typeof PagoSchema>[] }

export function cargarMaestros(directory: string): Maestros {
  const leer = <T>(f: string, s: z.ZodType<T>) => z.array(s).parse(JSON.parse(readFileSync(join(dirMaestros(directory), f), "utf8")));
  return {
    proveedores: leer("proveedores.json", ProveedorSchema),
    centros: leer("centros-costo.json", CentroSchema),
    iva: leer("indicadores-iva.json", IvaSchema),
    pagos: leer("condiciones-pago.json", PagoSchema),
  };
}

export interface Hallazgo { codigo: string; detalle: string; accion?: string; valores?: Record<string, number | string> }
export interface Derivados {
  proveedor?: { codigo_sap: string; nit: string; nombre: string; fuente: "maestro.proveedores" };
  aprobador?: { email: string; tope: number; fuente: "maestro.centros-costo" };
  indicador_iva?: { valor: string; fuente: "solicitud" | "derivado (maestro.proveedores)" };
  condiciones_pago?: { valor: string; fuente: "solicitud" | "derivado (maestro.proveedores)" };
}
export interface Validacion { apta: boolean; bloqueos: Hallazgo[]; confirmaciones: Hallazgo[]; derivados: Derivados; retroactiva: boolean; informativos: Hallazgo[] }

/** Nombre normalizado: sin tildes, minúsculas, sin puntuación ni sufijos societarios. */
export const nombreNormalizado = (s: string) =>
  s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\b(s\.?a\.?s|s\.?a|ltda|limitada)\b\.?/g, "").replace(/[^a-z0-9]+/g, " ").trim();

const fecha = (s: string) => s.slice(0, 10);
const cop = (n: number) => `$${Math.round(n).toLocaleString("es-CO")}`;

export function validar(p: Paquete, m: Maestros): Validacion {
  const s = p.solicitud;
  const bloqueos: Hallazgo[] = [];
  const confirmaciones: Hallazgo[] = [];
  const informativos: Hallazgo[] = [];
  const derivados: Derivados = {};

  // RC1 · proveedor existe (por NIT; sin NIT, por nombre normalizado) y está activo
  const nit = soloDigitosNit(s.proveedor_nit);
  const prov = nit ? m.proveedores.find((x) => soloDigitosNit(x.nit) === nit) : m.proveedores.find((x) => nombreNormalizado(x.nombre) === nombreNormalizado(s.proveedor_nombre));
  if (!prov) bloqueos.push({ codigo: "RC1", detalle: `El proveedor "${s.proveedor_nombre}"${nit ? ` (NIT ${nit})` : ""} no existe en el maestro de proveedores.`, accion: "Solicitar a Compras la creación del proveedor en SAP (RUT, certificación bancaria) antes de emitir la OC." });
  else if (!prov.activo) bloqueos.push({ codigo: "RC1", detalle: `El proveedor ${prov.nombre} (${prov.codigo_sap}) está INACTIVO en el maestro.`, accion: "Pedir a Compras reactivar el proveedor o elegir otro proveedor activo." });
  else {
    derivados.proveedor = { codigo_sap: prov.codigo_sap, nit: prov.nit, nombre: prov.nombre, fuente: "maestro.proveedores" };
    if (!nit) informativos.push({ codigo: "RC1", detalle: `La solicitud no trae NIT; el proveedor se identificó por nombre normalizado → ${prov.nombre} (NIT ${prov.nit}).` });
  }

  // RC4 · subárea pertenece al centro de costo (y el centro existe)
  const centro = m.centros.find((c) => c.centro_costo === s.centro_costo);
  if (!centro) bloqueos.push({ codigo: "RC4", detalle: `El centro de costo ${s.centro_costo} no existe en el maestro.`, accion: "Pedir al solicitante el centro de costo correcto." });
  else if (!centro.subareas.includes(s.subarea)) bloqueos.push({ codigo: "RC4", detalle: `La subárea "${s.subarea}" no pertenece a ${s.centro_costo} (válidas: ${centro.subareas.join(", ")}).`, accion: "Pedir al solicitante corregir centro de costo o subárea." });

  // RC2 · aprobación existe, dice "Aprobado" y viene de un aprobador del centro
  const ap = p.aprobacion;
  const aprobadorCentro = centro?.aprobadores.find((a) => ap && a.email.toLowerCase() === ap.de.toLowerCase());
  if (!ap) bloqueos.push({ codigo: "RC2", detalle: "No hay correo de aprobación del líder.", accion: "Solicitar al líder del centro de costo la aprobación por correo." });
  else if (!ap.aprobado) bloqueos.push({ codigo: "RC2", detalle: `El correo de ${ap.de} no contiene la palabra "Aprobado".`, accion: "Pedir al líder una aprobación explícita." });
  else if (!aprobadorCentro) {
    const otro = m.centros.find((c) => c.aprobadores.some((a) => a.email.toLowerCase() === ap.de.toLowerCase()));
    bloqueos.push({ codigo: "RC2", detalle: `${ap.de} no es aprobador del centro ${s.centro_costo}${otro ? ` (es aprobador de ${otro.centro_costo})` : ""}.`, accion: `Solicitar la aprobación a un aprobador de ${s.centro_costo}: ${centro?.aprobadores.map((a) => `${a.email} (tope ${cop(a.tope)})`).join(", ") ?? "—"}.` });
    // RC3 sobre el centro: aunque llegue la aprobación correcta, ¿algún aprobador del centro tiene tope suficiente?
    const topeMax = Math.max(0, ...(centro?.aprobadores.map((a) => a.tope) ?? []));
    if (centro && s.valor_total > topeMax) bloqueos.push({ codigo: "RC3", detalle: `El valor ${cop(s.valor_total)} supera el tope máximo de los aprobadores de ${s.centro_costo} (${cop(topeMax)}).`, accion: "Escalar a un nivel de aprobación superior o dividir la compra según la política.", valores: { valor_total: s.valor_total, tope_maximo_centro: topeMax } });
  } else {
    derivados.aprobador = { email: aprobadorCentro.email, tope: aprobadorCentro.tope, fuente: "maestro.centros-costo" };
    // RC3 · monto dentro del tope del aprobador para ese centro
    if (s.valor_total > aprobadorCentro.tope) bloqueos.push({ codigo: "RC3", detalle: `El valor ${cop(s.valor_total)} supera el tope de ${aprobadorCentro.email} en ${s.centro_costo} (${cop(aprobadorCentro.tope)}).`, accion: "Escalar la aprobación a un aprobador con tope suficiente.", valores: { valor_total: s.valor_total, tope: aprobadorCentro.tope } });
  }

  // RC10 · cantidad × valor_unitario = valor_total (± 1)
  const calculado = s.cantidad * s.valor_unitario;
  if (Math.abs(calculado - s.valor_total) > 1) bloqueos.push({ codigo: "RC10", detalle: `cantidad × valor_unitario = ${cop(calculado)} no coincide con valor_total ${cop(s.valor_total)}.`, accion: "Pedir al solicitante corregir el Excel de solicitud.", valores: { calculado, valor_total: s.valor_total } });

  // RC5 · cotización vs solicitud (tolerancia 2 %)
  if (!p.cotizacion) confirmaciones.push({ codigo: "RC5", detalle: "No hay cotización del proveedor en el paquete." });
  else {
    const desv = s.valor_total > 0 ? Math.abs(p.cotizacion.total - s.valor_total) / s.valor_total : 1;
    if (desv > 0.02) confirmaciones.push({ codigo: "RC5", detalle: `La cotización (${cop(p.cotizacion.total)}) difiere ${(desv * 100).toFixed(1)} % de la solicitud (${cop(s.valor_total)}); tolerancia 2 %.`, valores: { solicitud: s.valor_total, cotizacion: p.cotizacion.total, desviacion_pct: +(desv * 100).toFixed(2) } });
  }

  // RC6 · indicador de IVA ausente → derivado del proveedor + confirmación
  if (s.indicador_iva) {
    derivados.indicador_iva = { valor: s.indicador_iva, fuente: "solicitud" };
    if (!m.iva.some((i) => i.codigo === s.indicador_iva)) confirmaciones.push({ codigo: "RC6", detalle: `El indicador de IVA ${s.indicador_iva} no existe en el maestro de indicadores.` });
  } else if (prov) {
    const iva = m.iva.find((i) => i.codigo === prov.indicador_iva_default);
    derivados.indicador_iva = { valor: prov.indicador_iva_default, fuente: "derivado (maestro.proveedores)" };
    confirmaciones.push({ codigo: "RC6", detalle: `La solicitud no informa indicador de IVA; se propone ${prov.indicador_iva_default}${iva ? ` (${iva.descripcion})` : ""}, el default del proveedor.` });
  }

  // RC7 · condiciones de pago ausentes → derivadas del proveedor (solo se informa)
  if (s.condiciones_pago) {
    derivados.condiciones_pago = { valor: s.condiciones_pago, fuente: "solicitud" };
    if (!m.pagos.some((x) => x.codigo === s.condiciones_pago)) confirmaciones.push({ codigo: "RC7", detalle: `La condición de pago ${s.condiciones_pago} no existe en el maestro de condiciones de pago.` });
  }
  else if (prov) {
    const cp = m.pagos.find((x) => x.codigo === prov.condiciones_pago_default);
    derivados.condiciones_pago = { valor: prov.condiciones_pago_default, fuente: "derivado (maestro.proveedores)" };
    informativos.push({ codigo: "RC7", detalle: `Condiciones de pago no informadas; se usan las del proveedor: ${prov.condiciones_pago_default}${cp ? ` (${cp.descripcion})` : ""}.` });
  }

  // RC8 · factura anterior a la solicitud → OC retroactiva (confirmación + registro en control)
  const retroactiva = !!p.factura?.fecha && fecha(p.factura.fecha) < fecha(s.fecha_solicitud);
  if (retroactiva && p.factura) confirmaciones.push({ codigo: "RC8", detalle: `OC RETROACTIVA: la factura ${p.factura.numero} (${fecha(p.factura.fecha)}) es anterior a la solicitud (${fecha(s.fecha_solicitud)}). Se registrará retroactiva = true en el log de control.` });

  // RC9 · aprobación con fecha ≥ fecha de solicitud
  if (ap && fecha(ap.fecha) < fecha(s.fecha_solicitud)) confirmaciones.push({ codigo: "RC9", detalle: `La aprobación (${fecha(ap.fecha)}) es anterior a la solicitud (${fecha(s.fecha_solicitud)}).` });

  return { apta: bloqueos.length === 0, bloqueos, confirmaciones, derivados, retroactiva, informativos };
}
