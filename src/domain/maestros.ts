import { fx } from "../data/paths.js";
import { digits, norm, pick, readJson } from "../data/io.js";

/** Modelos normalizados. El ADAPTADOR (funciones load*) absorbe el formato real de los fixtures. */
export interface Proveedor { nit: string; razonSocial: string; estado: string; activo: boolean; motivoEstado?: string; email?: string; defaults: { condicionPago?: string; indicadorIva?: string; moneda?: string }; raw: any }
export interface Persona { nombre?: string; email?: string }
export interface CentroCosto { codigo: string; nombre: string; subareas: string[]; lider: Persona; tope: number; escalamiento?: Persona & { tope?: number }; raw: any }
export interface IndicadorIva { codigo: string; tasa: number; descripcion?: string }
export interface CondicionPago { codigo: string; dias?: number; descripcion?: string }

const M = (f: string) => fx("reto-03", "maestros", f);
const asArray = (x: any, keys: string[]): any[] => (Array.isArray(x) ? x : (pick<any[]>(x, keys) ?? Object.values(x ?? {})));

let cache: { proveedores: Proveedor[]; centros: CentroCosto[]; iva: IndicadorIva[]; pagos: CondicionPago[] } | undefined;

export function maestros() {
  if (cache) return cache;
  const provRaw = asArray(readJson(M("proveedores.json")), ["proveedores", "items", "data"]);
  const proveedores: Proveedor[] = provRaw.map((p) => {
    const estado = String(pick(p, ["estado", "status", "state"]) ?? (pick(p, ["activo", "active"]) === false ? "INACTIVO" : "ACTIVO"));
    const d = pick<any>(p, ["defaults", "valores_por_defecto", "default"]) ?? {};
    return {
      nit: String(pick(p, ["nit", "NIT", "id_fiscal", "documento"]) ?? ""),
      razonSocial: String(pick(p, ["razon_social", "nombre", "name", "razonSocial"]) ?? ""),
      estado: estado.toUpperCase(),
      activo: /^(activo|active|habilitado|vigente|true)$/i.test(norm(estado)),
      motivoEstado: pick(p, ["motivo_estado", "motivo", "observacion"]),
      email: pick(p, ["email", "correo"]),
      defaults: {
        condicionPago: pick(d, ["condicion_pago", "condicionPago", "payment_terms"]) ?? pick(p, ["condicion_pago"]),
        indicadorIva: pick(d, ["indicador_iva", "indicadorIva", "iva"]) ?? pick(p, ["indicador_iva"]),
        moneda: pick(d, ["moneda", "currency"]) ?? pick(p, ["moneda"]),
      },
      raw: p,
    };
  });
  const ccRaw = asArray(readJson(M("centros-costo.json")), ["centros", "centros_costo", "items", "data"]);
  const centros: CentroCosto[] = ccRaw.map((c) => {
    const lider = pick<any>(c, ["lider", "responsable", "aprobador"]) ?? {};
    const esc = pick<any>(c, ["escalamiento", "aprobador_superior", "escalar_a"]);
    const subs = pick<any[]>(c, ["subareas", "sub_areas", "subAreas"]) ?? [];
    return {
      codigo: String(pick(c, ["codigo", "id", "centro_costo", "code"]) ?? ""),
      nombre: String(pick(c, ["nombre", "name", "descripcion"]) ?? ""),
      subareas: subs.map((s: any) => (typeof s === "string" ? s : String(pick(s, ["nombre", "codigo", "name"]) ?? ""))),
      lider: typeof lider === "string" ? { nombre: lider } : { nombre: pick(lider, ["nombre", "name"]), email: pick(lider, ["email", "correo"]) },
      tope: Number(pick(c, ["tope_aprobacion", "tope", "monto_maximo", "limite_aprobacion", "lider.tope_aprobacion", "lider.tope"]) ?? Infinity),
      escalamiento: esc ? { nombre: pick(esc, ["nombre"]), email: pick(esc, ["email", "correo"]), tope: Number(pick(esc, ["tope_aprobacion", "tope"]) ?? Infinity) } : undefined,
      raw: c,
    };
  });
  const iva = asArray(readJson(M("indicadores-iva.json")), ["indicadores", "items", "data"]).map((i) => {
    let tasa = Number(pick(i, ["tasa", "porcentaje", "rate", "valor"]) ?? 0);
    if (tasa > 1) tasa = tasa / 100; // admite 19 o 0.19
    return { codigo: String(pick(i, ["codigo", "code", "id"])), tasa, descripcion: pick(i, ["descripcion", "nombre"]) };
  });
  const pagos = asArray(readJson(M("condiciones-pago.json")), ["condiciones", "items", "data"]).map((c) => ({
    codigo: String(pick(c, ["codigo", "code", "id"])),
    dias: Number(pick(c, ["dias", "plazo", "days", "plazo_dias"]) ?? NaN),
    descripcion: pick<string>(c, ["descripcion", "nombre"]),
  }));
  cache = { proveedores, centros, iva, pagos };
  return cache;
}

export const findProveedor = (nitOrName?: string) => {
  if (!nitOrName) return undefined;
  const d = digits(nitOrName);
  const { proveedores } = maestros();
  // NIT con o sin dígito de verificación
  return proveedores.find((p) => d && (digits(p.nit) === d || digits(p.nit).slice(0, -1) === d || digits(p.nit) === d.slice(0, -1)))
    ?? proveedores.find((p) => norm(p.razonSocial) === norm(nitOrName));
};
export const findCentro = (codigo?: string) => maestros().centros.find((c) => norm(c.codigo) === norm(codigo) || norm(c.nombre) === norm(codigo));
export const findIva = (codigo?: string) => maestros().iva.find((i) => norm(i.codigo) === norm(codigo));
export const findPago = (codigoODias?: string | number) => {
  const { pagos } = maestros();
  if (codigoODias == null) return undefined;
  const byCode = pagos.find((p) => norm(p.codigo) === norm(String(codigoODias)) || norm(p.descripcion) === norm(String(codigoODias)));
  if (byCode) return byCode;
  const n = norm(String(codigoODias));
  const d = /contado/.test(n) ? 0 : Number(n.match(/\d+/)?.[0]);
  return Number.isFinite(d) ? pagos.find((p) => p.dias === d) : undefined;
};
