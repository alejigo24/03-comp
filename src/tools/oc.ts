/**
 * Herramientas del agente de Órdenes de Compra (PRD 6.2). Cada export → `oc_<export>`.
 * Son la ÚNICA fuente de valores que el agente puede afirmar. Importables desde demo.ts sin servidor.
 */
import { readdirSync } from "node:fs";
import { z } from "zod";
import { errJson, okJson, tool } from "../core/tool.js";
import { estaConfirmado, marcarPendiente } from "../core/confirmaciones.js";
import { dirCasos, leerPaquete, resolverCaso } from "../domain/paquete.js";
import { cargarMaestros, validar as aplicarReglas } from "../domain/controles.js";
import { construirPayload as armarPayload, generarEvidencia as escribirEvidencia, registrarControl } from "../domain/orden.js";
import { OrdenCompraSchema } from "../sap/adapter.js";
import { MockSapAdapter } from "../sap/mock.js";

const caso = z.string().describe('Carpeta del caso en fixtures/reto-03/solicitudes/ (p. ej. "sol-001")');
const paqueteOpcional = z.unknown().optional().describe("Paquete devuelto por oc_leer_paquete (opcional: se relee de fixtures para no confiar en datos modificados)");

/** Lee + valida un caso desde fixtures (fuente de verdad, nunca los datos que mande el modelo). */
function evaluar(directory: string, c: string) {
  const p = leerPaquete(directory, c);
  if (!p.ok) return p;
  return { ok: true as const, paquete: p.data, validacion: aplicarReglas(p.data, cargarMaestros(directory)) };
}

const codigos = (h: { codigo: string }[]) => h.map((x) => x.codigo);

export const listar = tool({
  description: "Lista los casos de solicitud disponibles en fixtures/reto-03/solicitudes/.",
  args: {},
  async execute(_args, ctx) {
    try { return okJson({ casos: readdirSync(dirCasos(ctx.directory)).filter((d) => d.startsWith("sol-")).sort() }); }
    catch (e) { return errJson(`No se pudo listar los casos: ${e instanceof Error ? e.message : String(e)}`); }
  },
});

export const leer_paquete = tool({
  description: "Lee el correo, la solicitud, la cotización, la aprobación y la factura (si existe) de un caso y los devuelve normalizados.",
  args: { caso },
  async execute({ caso: c }, ctx) {
    const p = leerPaquete(ctx.directory, c);
    return p.ok ? okJson(p.data) : errJson(p.error);
  },
});

export const validar = tool({
  description: "Aplica las reglas de control RC1–RC10 a un caso y devuelve apta, bloqueos, confirmaciones, derivados y si es retroactiva.",
  args: { caso, paquete: paqueteOpcional },
  async execute({ caso: c }, ctx) {
    const r = evaluar(ctx.directory, c);
    if (!r.ok) return errJson(r.error);
    const v = r.validacion;
    const existente = await new MockSapAdapter(ctx.directory).buscarOrdenPorReferencia(r.paquete.solicitud.solicitud_id);
    const fila = { solicitud_id: r.paquete.solicitud.solicitud_id, retroactiva: v.retroactiva, bloqueos: codigos(v.bloqueos), confirmaciones: codigos(v.confirmaciones) };
    // HU-5 / O4: un intento bloqueado o pendiente queda en control aunque el agente (correctamente) no llame oc_crear.
    if (!v.apta) registrarControl(ctx.directory, { ...fila, resultado: "BLOQUEADA", numero_oc: "" });
    else if (v.confirmaciones.length && !existente) {
      registrarControl(ctx.directory, { ...fila, resultado: "PENDIENTE_CONFIRMACION", numero_oc: "" });
      marcarPendiente(ctx.sessionId, resolverCaso(c)); // el próximo "confirmo" del usuario lo habilita
    }
    // HU-2: `derivados` reporta solo lo completado desde maestros (no lo que ya venía en la solicitud).
    const derivados = Object.fromEntries(Object.entries(v.derivados).filter(([, d]) => d && d.fuente !== "solicitud"));
    return okJson({ ...v, derivados, ...(existente ? { oc_existente: existente.numero_oc } : {}) });
  },
});

export const construir_payload = tool({
  description: "Construye la orden de compra exactamente como quedaría en SAP (esquema 7.4) y guarda su trazabilidad en out/<caso>/trazabilidad.json.",
  args: { caso, paquete: paqueteOpcional, derivados: z.unknown().optional().describe("Derivados devueltos por oc_validar (opcional: se recalculan)") },
  async execute({ caso: c }, ctx) {
    const r = evaluar(ctx.directory, c);
    if (!r.ok) return errJson(r.error);
    if (!r.validacion.apta) return errJson(`El caso tiene bloqueos (${codigos(r.validacion.bloqueos).join(", ")}): no se construye la OC.`, { bloqueos: r.validacion.bloqueos });
    const id = resolverCaso(c);
    // Una OC ya creada no vuelve a quedar pendiente de confirmación.
    const yaCreada = await new MockSapAdapter(ctx.directory).buscarOrdenPorReferencia(r.paquete.solicitud.solicitud_id);
    if (r.validacion.confirmaciones.length && !yaCreada) marcarPendiente(ctx.sessionId, id);
    const out = armarPayload(ctx.directory, id, r.paquete, r.validacion.derivados, r.validacion.confirmaciones, null);
    return out.ok ? okJson({ ...out.data, confirmaciones_pendientes: r.validacion.confirmaciones }) : errJson(out.error);
  },
});

export const generar_evidencia = tool({
  description: "Genera la evidencia del correo de aprobación en out/<caso>/aprobacion.txt y aprobacion.pdf con su sha256.",
  args: { caso },
  async execute({ caso: c }, ctx) {
    const p = leerPaquete(ctx.directory, c);
    if (!p.ok) return errJson(p.error);
    const ev = await escribirEvidencia(ctx.directory, resolverCaso(c), p.data);
    return ev ? okJson(ev) : errJson("El paquete no tiene correo de aprobación: no hay evidencia que generar. Pídela al líder del centro de costo.");
  },
});

export const crear = tool({
  description: "Crea la OC en el SAP simulado si el caso es apto; si tiene confirmaciones exige confirmado=true después de que el usuario confirme en el chat.",
  args: {
    caso,
    payload: z.unknown().optional().describe("Payload devuelto por oc_construir_payload; se verifica contra el recalculado y se rechaza si fue alterado"),
    confirmado: z.boolean().optional().describe("true SOLO si el usuario confirmó explícitamente en su último mensaje"),
  },
  async execute({ caso: c, payload, confirmado }, ctx) {
    const r = evaluar(ctx.directory, c);
    if (!r.ok) return errJson(r.error);
    const id = resolverCaso(c);
    const { validacion: v, paquete: p } = r;
    const sap = new MockSapAdapter(ctx.directory);
    const fila = { solicitud_id: p.solicitud.solicitud_id, retroactiva: v.retroactiva, bloqueos: codigos(v.bloqueos), confirmaciones: codigos(v.confirmaciones) };

    if (!v.apta) {
      registrarControl(ctx.directory, { ...fila, resultado: "BLOQUEADA", numero_oc: "" });
      return errJson(`No se crea la OC: bloqueos ${fila.bloqueos.join(", ")}.`, { bloqueos: v.bloqueos });
    }

    const existente = await sap.buscarOrdenPorReferencia(p.solicitud.solicitud_id);
    if (existente) {
      registrarControl(ctx.directory, { ...fila, resultado: "IDEMPOTENTE", numero_oc: existente.numero_oc });
      return okJson({ numero_oc: existente.numero_oc, fecha: sap.fechaDe(existente.numero_oc), idempotente: true, retroactiva: v.retroactiva });
    }

    if (v.confirmaciones.length && !(confirmado && estaConfirmado(ctx.sessionId, id))) {
      marcarPendiente(ctx.sessionId, id);
      registrarControl(ctx.directory, { ...fila, resultado: "PENDIENTE_CONFIRMACION", numero_oc: "" });
      return errJson(
        confirmado ? "El usuario todavía no ha confirmado en el chat. Termina el turno con una pregunta explícita y espera su respuesta." : "La OC requiere confirmación humana antes de crearse. Termina el turno preguntando al usuario si confirma.",
        { requiere_confirmacion: true, caso: id, confirmaciones: v.confirmaciones },
      );
    }

    const ev = await escribirEvidencia(ctx.directory, id, p);
    const orden = armarPayload(ctx.directory, id, p, v.derivados, v.confirmaciones, v.confirmaciones.length ? "analista (confirmación en chat)" : null);
    if (!orden.ok) return errJson(orden.error);

    // El modelo no puede "arreglar" montos: si mandó un payload, debe coincidir con el recalculado.
    const enviado = OrdenCompraSchema.safeParse(payload);
    if (enviado.success) {
      const clave = (o: typeof orden.data.orden) => JSON.stringify([o.proveedor.codigo_sap, o.moneda, o.condiciones_pago, o.posiciones.map((x) => [x.cantidad, x.precio_unitario, x.centro_costo, x.subarea, x.indicador_iva])]);
      if (clave(enviado.data) !== clave(orden.data.orden)) return errJson("El payload recibido no coincide con el validado (proveedor, montos, centro, IVA o condiciones). No se crea la OC; vuelve a llamar oc_construir_payload.");
    }

    const { numero_oc, fecha } = await sap.crearOrden(orden.data.orden);
    registrarControl(ctx.directory, { ...fila, resultado: "CREADA", numero_oc });
    return okJson({ numero_oc, fecha, idempotente: false, retroactiva: v.retroactiva, evidencia: ev, trazabilidad: orden.data.trazabilidad });
  },
});
