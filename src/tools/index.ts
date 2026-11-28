import { registrar } from "../core/tool.js";
import * as oc from "./oc.js";

/** Cada export de src/tools/oc.ts queda registrado como oc_<export>. */
export const tools = registrar("oc", oc);

export const APP = {
  title: process.env.APP_TITLE ?? "Agente de Órdenes de Compra",
  subtitle: process.env.APP_SUBTITLE ?? "Lectura del paquete, controles RC1–RC10 y creación de OC en SAP (simulado)",
  suggestions: [
    "¿Qué solicitudes hay?",
    "Procesa la solicitud sol-001",
    'Procesa la solicitud "sol-004". Muéstrame la OC como quedaría en SAP, qué validaciones pasó y cuáles no, y no la crees hasta que yo lo confirme.',
    "¿Por qué no se puede crear la sol-003?",
    "Procesa la sol-005 y explícame por qué es retroactiva",
  ],
};
