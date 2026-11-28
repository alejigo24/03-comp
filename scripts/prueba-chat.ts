/**
 * Prueba de punta a punta contra el servidor en ejecución (usa el LLM real).
 *   npx tsx scripts/prueba-chat.ts [url] [proveedor]
 */
const URL_BASE = process.argv[2] ?? "http://localhost:3000";
const provider = process.argv[3];
const post = async (p: string, b: unknown) => (await fetch(URL_BASE + p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) })).json();

function mostrar(events: any[]) {
  for (const e of events) {
    if (e.type === "text") console.log(`🤖 ${e.text.replace(/\n/g, "\n   ")}`);
    else if (e.type === "tool_call") console.log(`🔧 ${e.name}(${JSON.stringify(e.input)})`);
    else if (e.type === "tool_result") console.log(`   ${e.ok ? "✓" : "✗"} ${e.name}${e.ok ? "" : ": " + String(e.output).slice(0, 160)}`);
    else if (e.type === "confirmation_required") console.log(`✋ CONFIRMAR ${e.name}: ${e.summary.replace(/\n/g, " ")}`);
    else if (e.type === "error") console.log(`⚠ ${e.message}`);
    else if (e.type === "usage") console.log(`   · ${e.model} ${e.input_tokens}↑ ${e.output_tokens}↓`);
  }
}

// Mensajes: argumentos 4.. (por defecto, el guion del reto 3). Las confirmaciones se aprueban solas.
const mensajes = process.argv.slice(4).length ? process.argv.slice(4) : ["Valida la sol-001 y crea la OC si cumple", "¿Por qué la sol-005 es un desvío del proceso? No crees nada."];
const s = await post("/api/session", provider ? { provider } : {});
console.log(`Sesión ${s.sessionId.slice(0, 8)} · ${s.provider} · ${s.model}\n`);
const t0 = Date.now();
for (const m of mensajes) {
  console.log(`\n👤 ${m}`);
  let r = await post("/api/chat", { sessionId: s.sessionId, message: m });
  mostrar(r.events);
  while (r.pending) {
    console.log("\n👤 [Aprobar]");
    r = await post("/api/confirm", { sessionId: s.sessionId, approved: true });
    mostrar(r.events);
  }
}
console.log(`\n⏱ ${((Date.now() - t0) / 1000).toFixed(1)} s`);
