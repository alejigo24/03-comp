/**
 * SAP simulado sobre archivos (PRD HU-5): out/sap/ordenes.jsonl, numeración secuencial desde 4500000001.
 * La idempotencia la garantiza buscarOrdenPorReferencia (clave = solicitud_id).
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { soloDigitosNit } from "../domain/paquete.js";
import { cargarMaestros } from "../domain/controles.js";
import type { OrdenCompra, SapAdapter } from "./adapter.js";

interface Registro { numero_oc: string; fecha: string; solicitud_id: string; orden: OrdenCompra }

export class MockSapAdapter implements SapAdapter {
  private archivo: string;
  constructor(private directory: string, outDir = process.env.OUT_DIR ?? "out") {
    const dir = join(directory, outDir, "sap");
    mkdirSync(dir, { recursive: true });
    this.archivo = join(dir, "ordenes.jsonl");
  }

  private leer(): Registro[] {
    if (!existsSync(this.archivo)) return [];
    return readFileSync(this.archivo, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Registro);
  }

  async consultarProveedor(nit: string) {
    const p = cargarMaestros(this.directory).proveedores.find((x) => soloDigitosNit(x.nit) === soloDigitosNit(nit));
    return p ? { codigo_sap: p.codigo_sap, activo: p.activo } : null;
  }

  async buscarOrdenPorReferencia(solicitud_id: string) {
    const r = this.leer().find((x) => x.solicitud_id === solicitud_id);
    return r ? { numero_oc: r.numero_oc } : null;
  }

  async crearOrden(orden: OrdenCompra) {
    const previas = this.leer();
    const numero_oc = String(4500000001 + previas.length);
    const fecha = new Date().toISOString();
    appendFileSync(this.archivo, JSON.stringify({ numero_oc, fecha, solicitud_id: orden.referencia.solicitud_id, orden }) + "\n");
    return { numero_oc, fecha };
  }

  /** Fecha de creación de una OC existente (para responder idempotente con el dato original). */
  fechaDe(numero_oc: string): string | null {
    return this.leer().find((x) => x.numero_oc === numero_oc)?.fecha ?? null;
  }
}
