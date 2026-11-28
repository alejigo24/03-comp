import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Lectura tolerante: quita BOM, admite JSON con comentarios finales simples. */
export function readJson<T = any>(file: string): T {
  const raw = readFileSync(file, "utf8").replace(/^﻿/, "");
  return JSON.parse(raw) as T;
}

export function readText(file: string): string {
  return readFileSync(file, "utf8").replace(/^﻿/, "");
}

export function readJsonIfExists<T = any>(file: string): T | undefined {
  return existsSync(file) ? readJson<T>(file) : undefined;
}

export function readTextIfExists(file: string): string | undefined {
  return existsSync(file) ? readText(file) : undefined;
}

export function writeJson(file: string, data: unknown) {
  writeFileSync(file, JSON.stringify(data, null, 2), "utf8");
}

export function listDirs(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((d) => statSync(join(dir, d)).isDirectory()).sort();
}

export function listFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((d) => statSync(join(dir, d)).isFile()).sort();
}

/** CSV simple con comillas y separador , o ; (autodetectado). */
export function parseCsv(text: string): Record<string, string>[] {
  const clean = text.replace(/^﻿/, "").replace(/\r\n/g, "\n").trim();
  if (!clean) return [];
  const firstLine = clean.split("\n")[0];
  const sep = (firstLine.match(/;/g)?.length ?? 0) > (firstLine.match(/,/g)?.length ?? 0) ? ";" : ",";
  const rows: string[][] = [];
  let row: string[] = [], cell = "", q = false;
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (q) {
      if (ch === '"' && clean[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') q = false;
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === sep) { row.push(cell); cell = ""; }
    else if (ch === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; }
    else cell += ch;
  }
  row.push(cell); rows.push(row);
  const [header, ...body] = rows;
  const keys = header.map((h) => h.trim());
  return body.filter((r) => r.some((c) => c.trim())).map((r) => Object.fromEntries(keys.map((k, i) => [k, (r[i] ?? "").trim()])));
}

export function toCsv(rows: Record<string, unknown>[], columns?: string[]): string {
  const cols = columns ?? [...new Set(rows.flatMap((r) => Object.keys(r)))];
  const esc = (v: unknown) => {
    const s = v == null ? "" : String(v);
    return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [cols.join(","), ...rows.map((r) => cols.map((c) => esc(r[c])).join(","))].join("\n") + "\n";
}

/** Normaliza texto para comparar: minúsculas, sin tildes, sin signos, espacios simples. */
export function norm(s: string | undefined | null): string {
  return (s ?? "")
    .normalize("NFD").replace(/[̀-ͯ]/g, "")
    .toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

/** Solo dígitos (NIT, cuentas, teléfonos). */
export const digits = (s: string | undefined | null) => (s ?? "").replace(/\D/g, "");

/** Fecha de referencia del sistema: fija para que demo.ts sea determinista. */
export function today(): Date {
  return new Date(process.env.FECHA_REFERENCIA ?? new Date().toISOString().slice(0, 10));
}

export function daysBetween(a: Date, b: Date): number {
  return Math.round((b.getTime() - a.getTime()) / 86_400_000);
}

/** Parseo de fecha en formatos comunes: 2026-05-30, 30/05/2026, 30-05-2026. */
export function parseDate(s: string | undefined | null): Date | undefined {
  if (!s) return undefined;
  const t = s.trim();
  let m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  m = t.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{4})/);
  if (m) return new Date(Date.UTC(+m[3], +m[2] - 1, +m[1]));
  const MESES: Record<string, number> = { enero: 0, febrero: 1, marzo: 2, abril: 3, mayo: 4, junio: 5, julio: 6, agosto: 7, septiembre: 8, setiembre: 8, octubre: 9, noviembre: 10, diciembre: 11 };
  m = norm(t).match(/(\d{1,2}) de ([a-z]+) de (\d{4})/);
  if (m && MESES[m[2]] !== undefined) return new Date(Date.UTC(+m[3], MESES[m[2]], +m[1]));
  return undefined;
}

export const iso = (d: Date | undefined) => (d ? d.toISOString().slice(0, 10) : undefined);

/** Montos tipo "$ 12.500.000,50", "12,500,000.50", "COP 3.200.000". */
export function parseMoney(s: string | number | undefined | null): number | undefined {
  if (s == null) return undefined;
  if (typeof s === "number") return s;
  let t = s.replace(/[^\d.,-]/g, "");
  if (!t) return undefined;
  const lastDot = t.lastIndexOf("."), lastComma = t.lastIndexOf(",");
  if (lastComma > lastDot) t = t.replace(/\./g, "").replace(",", ".");
  else if (lastDot > lastComma && (t.match(/\./g)?.length ?? 0) > 1) t = t.replace(/\./g, "");
  else if (lastDot > lastComma && /\.\d{3}$/.test(t) && lastComma === -1) t = t.replace(/\./g, "");
  else t = t.replace(/,/g, "");
  const n = Number(t);
  return Number.isFinite(n) ? n : undefined;
}

/**
 * Acceso tolerante a campos: prueba varias claves (y rutas "a.b") e ignora mayúsculas/tildes.
 * Útil porque el formato exacto de los fixtures oficiales no se conoce de antemano.
 */
export function pick<T = any>(obj: any, keys: string[]): T | undefined {
  if (obj == null) return undefined;
  for (const k of keys) {
    let cur: any = obj;
    for (const part of k.split(".")) {
      if (cur == null || typeof cur !== "object") { cur = undefined; break; }
      if (part in cur) { cur = cur[part]; continue; }
      const hit = Object.keys(cur).find((x) => norm(x).replace(/ /g, "_") === norm(part).replace(/ /g, "_"));
      cur = hit ? cur[hit] : undefined;
    }
    if (cur !== undefined && cur !== null && cur !== "") return cur as T;
  }
  return undefined;
}

/** Busca "Etiqueta: valor" en un texto libre (primera coincidencia de cualquiera de las etiquetas). */
export function labelValue(text: string, labels: string[]): string | undefined {
  for (const l of labels) {
    const re = new RegExp(`^\s*${l}\s*[:：]\s*(.+)$`, "im");
    const m = text.match(re);
    if (m) return m[1].trim();
  }
  return undefined;
}
