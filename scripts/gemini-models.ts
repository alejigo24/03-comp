/**
 * Lista los modelos Gemini disponibles para cada key y prueba una llamada mínima.
 *   npm run gemini:models
 * Úsalo para elegir GEMINI_MODEL y verificar que todas tus keys funcionan.
 */
import "../src/core/env.js";
import { GoogleGenAI } from "@google/genai";

const keys = (process.env.GEMINI_API_KEYS ?? process.env.GEMINI_API_KEY ?? "").split(/[,;\s]+/).filter(Boolean);
if (!keys.length) { console.error("Define GEMINI_API_KEYS=key1,key2 en .env"); process.exit(1); }
const model = process.env.GEMINI_MODEL ?? "gemini-4-hydrogen";

const first = new GoogleGenAI({ apiKey: keys[0] });
const nombres: string[] = [];
for await (const m of await first.models.list()) {
  if ((m.supportedActions ?? []).includes("generateContent") && /gemini/i.test(m.name ?? "")) nombres.push((m.name ?? "").replace(/^models\//, ""));
}
console.log(`Modelos con generateContent (key #1):\n  ${nombres.sort().join("\n  ")}\n`);

for (const [i, apiKey] of keys.entries()) {
  const ai = new GoogleGenAI({ apiKey });
  const mask = apiKey.slice(0, 6) + "…" + apiKey.slice(-4);
  try {
    const r = await ai.models.generateContent({ model, contents: "Responde solo: OK" });
    console.log(`key #${i + 1} ${mask} · ${model}: ✓ ${r.text?.trim()}`);
  } catch (e) {
    const err = e as { status?: number; message?: string };
    console.log(`key #${i + 1} ${mask} · ${model}: ✗ ${err?.status ?? ""} ${String(err?.message ?? e).slice(0, 140)}`);
  }
}
