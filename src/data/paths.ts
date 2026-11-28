import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";

/**
 * Raíz de los fixtures. El día de la prueba: copia la carpeta `fixtures/` entregada
 * encima de la de este repo, o apunta FIXTURES_DIR a donde la descomprimiste.
 */
export const FIXTURES_DIR = resolve(process.env.FIXTURES_DIR ?? "fixtures");
export const OUT_DIR = process.env.OUT_DIR ?? "out";
mkdirSync(OUT_DIR, { recursive: true });

export const fx = (...p: string[]) => join(FIXTURES_DIR, ...p);
export const out = (...p: string[]) => {
  const f = join(OUT_DIR, ...p);
  mkdirSync(join(f, ".."), { recursive: true });
  return f;
};
