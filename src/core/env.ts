// Carga .env del proyecto. Sus valores TIENEN PRIORIDAD sobre las variables de Windows/sistema,
// para que cada reto use exactamente las keys de su .env. En el despliegue (Render) no hay .env
// y se usan las variables del servicio.
import { existsSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";

if (existsSync(".env")) {
  const vars = parseEnv(readFileSync(".env", "utf8")) as Record<string, string>;
  for (const [k, v] of Object.entries(vars)) if (v !== "") process.env[k] = v;
}
process.env.FECHA_REFERENCIA ??= "2026-05-30";
