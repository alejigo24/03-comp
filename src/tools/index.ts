import type { AnyTool } from "../core/tool.js";
import { ocTools } from "./oc.js";

export const tools = ocTools as unknown as AnyTool[];

export const APP = {
  title: "Agente de Órdenes de Compra",
  subtitle: "Reto 3 · Periferia IT Group — lectura, controles y creación de OC en SAP (simulado)",
  suggestions: [
    "¿Qué solicitudes hay pendientes?",
    "Valida la sol-001 y crea la OC si cumple",
    "Procesa todas las solicitudes y dame un resumen",
    "¿Por qué la sol-005 es un desvío del proceso?",
    "Genera el reporte de desvíos",
  ],
};
