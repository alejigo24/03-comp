import { existsSync } from "node:fs";
import { out } from "../data/paths.js";
import { readJson, writeJson } from "../data/io.js";

/**
 * Puerto hacia SAP. El agente solo conoce esta interfaz; en producción se cambia
 * MockSapAdapter por un adaptador real (OData API_PURCHASEORDER_PROCESS_SRV en S/4HANA
 * o BAPI_PO_CREATE1 vía RFC en ECC). Ver SOLUCION.md › Adaptador SAP real.
 */
export interface PoItem { item: number; material?: string; descripcion: string; cantidad: number; precioUnitario: number; indicadorIva: string; centroCosto: string }
export interface PoRequest {
  idempotencyKey: string; // = id de la solicitud: evita OC duplicadas por reintentos
  proveedorNit: string; sociedad: string; orgCompras: string; grupoCompras: string; moneda: string;
  condicionPago: string; items: PoItem[]; textoCabecera?: string;
  retroactiva?: boolean; justificacionExcepcion?: string; aprobadoPor: string; creadoPor: string;
}
export interface PurchaseOrder extends PoRequest { numero: string; fechaCreacion: string; total: number; estado: "CREADA" }

export interface SapAdapter {
  createPurchaseOrder(req: PoRequest): Promise<{ numero: string; duplicada: boolean; po: PurchaseOrder }>;
  getPurchaseOrder(numero: string): Promise<PurchaseOrder | undefined>;
  findByIdempotencyKey(key: string): Promise<PurchaseOrder | undefined>;
  list(): Promise<PurchaseOrder[]>;
}

export class MockSapAdapter implements SapAdapter {
  private file = out("sap", "ordenes-compra.json");
  private load(): PurchaseOrder[] { return existsSync(this.file) ? readJson(this.file) : []; }
  private save(x: PurchaseOrder[]) { writeJson(this.file, x); }

  async createPurchaseOrder(req: PoRequest) {
    const all = this.load();
    const prev = all.find((p) => p.idempotencyKey === req.idempotencyKey);
    if (prev) return { numero: prev.numero, duplicada: true, po: prev };
    const numero = String(4500000001 + all.length); // rango típico de OC en SAP
    const total = req.items.reduce((a, i) => a + i.cantidad * i.precioUnitario, 0);
    const po: PurchaseOrder = { ...req, numero, total, fechaCreacion: new Date().toISOString(), estado: "CREADA" };
    all.push(po); this.save(all);
    return { numero, duplicada: false, po };
  }
  async getPurchaseOrder(numero: string) { return this.load().find((p) => p.numero === numero); }
  async findByIdempotencyKey(key: string) { return this.load().find((p) => p.idempotencyKey === key); }
  async list() { return this.load(); }
  reset() { this.save([]); }
}

export const sap = new MockSapAdapter();
