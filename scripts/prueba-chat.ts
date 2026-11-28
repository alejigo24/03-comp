/**
 * Prueba de punta a punta contra el servidor en ejecución (usa el LLM real).
 *   npx tsx scripts/prueba-chat.ts [url] [proveedor]
 */
const URL_BASE = process.argv[2] ?? "http://localhost:3000";
const provider = process.argv[3];
const post = async (p: string, b: unknown) => (await fetch(URL_BASE + p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) })).json();

type Evento = { type: string; text?: string; name?: string; input?: unknown; ok?: boolean; output?: unknown; caso?: string; summary?: string; message?: string; model?: string; input_tokens?: number; output_tokens?: number };
function mostrar(events: Evento[] = []) {
  for (const e of events) {
    if (e.type === "text") console.log(`🤖 ${(e.text ?? "").replace(/\n/g, "\n   ")}`);
    else if (e.type === "tool_call") console.log(`🔧 ${e.name}(${JSON.stringify(e.input)})`);
    else if (e.type === "tool_result") console.log(`   ${e.ok ? "✓" : "✗"} ${e.name}${e.ok ? "" : ": " + JSON.stringify(e.output).slice(0, 160)}`);
    else if (e.type === "confirmation_required") console.log(`✋ CONFIRMAR ${e.caso}:${(e.summary ?? "").replace(/\n/g, " ")}`);
    else if (e.type === "error") console.log(`⚠ ${e.message}`);
    else if (e.type === "usage") console.log(`   · ${e.model} ${e.input_tokens}↑ ${e.output_tokens}↓`);
  }
}

// Mensajes: argumentos 4.. (por defecto, el guion del reto 3). Las confirmaciones se aprueban solas.
const mensajes = process.argv.slice(4).length ? process.argv.slice(4) : ["Procesa la solicitud sol-001", 'Procesa la solicitud "sol-004". Muéstrame la OC como quedaría en SAP, qué validaciones pasó y cuáles no, y no la crees hasta que yo lo confirme.', "Procesa la sol-003"];
const s = await post("/api/session", provider ? { provider } : {});
console.log(`Sesión ${s.sessionId.slice(0, 8)} · ${s.provider} · ${s.model}\n`);
const t0 = Date.now();
for (const m of mensajes) {
  console.log(`\n👤 ${m}`);
  let r = await post("/api/chat", { sessionId: s.sessionId, message: m });
  mostrar(r.events);
  // CA3: el agente termina el turno preguntando; el usuario confirma con su siguiente mensaje.
  if (r.needsConfirmation || /confirm/i.test(r.reply ?? "")) {
    console.log("\n👤 Confirmo");
    r = await post("/api/chat", { sessionId: s.sessionId, message: "Confirmo" });
    mostrar(r.events);
  }
}
console.log(`\n⏱ ${((Date.now() - t0) / 1000).toFixed(1)} s`);
