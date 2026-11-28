import "./core/env.js";
import { Hono } from "hono";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { z } from "zod";
import { Agent } from "./core/agent.js";
import { tools, APP } from "./tools/index.js";
const OUT_DIR = process.env.OUT_DIR ?? "out";
import { guardConfig, isAuthorized, login, rateLimitLogin, rateLimitMessages, rateLimitSessions, requireAccess } from "./core/guard.js";

const agent = new Agent({ promptPath: "agent/prompt.md", knowledgePaths: ["src/knowledge/ordenes-compra.md"], tools });
const app = new Hono();

const STARTED_AT = new Date().toISOString();
app.get("/api/health", (c) => { const i = agent.info(); return c.json({ ok: true, provider: i.provider, model: i.model, startedAt: STARTED_AT, uptimeSec: Math.round(process.uptime()) }); });
app.get("/api/meta", (c) => {
  const g = guardConfig();
  return c.json({
    ...APP, llm: agent.info(), tools: tools.map((t) => ({ name: t.name, requiresConfirmation: !!t.requiresConfirmation })),
    access: { required: g.accessRequired, authorized: isAuthorized(c), perIpPerHour: g.perIpPerHour },
  });
});

// Código de acceso (solo si ACCESS_CODE está definido) → cookie firmada.
const AccessBody = z.object({ code: z.string().min(1).max(200) });
app.post("/api/access", rateLimitLogin, async (c) => {
  const body = AccessBody.safeParse(await c.req.json().catch(() => null));
  if (!body.success || !login(c, body.data.code)) return c.json({ error: "Código incorrecto." }, 401);
  return c.json({ ok: true });
});

// Todo lo que consume el modelo o genera archivos exige acceso y tiene límite de uso.
app.use("/api/session", requireAccess);
app.use("/api/chat", requireAccess, rateLimitMessages);
app.use("/api/sessions/*", requireAccess);
app.use("/out/*", requireAccess);

const SessionBody = z.object({ provider: z.enum(["anthropic", "gemini"]).optional() }).catch({});
app.post("/api/session", rateLimitSessions, async (c) => c.json(agent.newSession(SessionBody.parse(await c.req.json().catch(() => ({}))).provider)));

const ChatBody = z.object({ sessionId: z.string().min(1), message: z.string().min(1).max(4000) });
app.post("/api/chat", async (c) => {
  const body = ChatBody.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: "Body inválido" }, 400);
  const events = await agent.chat(body.data.sessionId, body.data.message);
  // Forma de referencia del PRD (6.4) + los eventos completos para pintar el ciclo en el front.
  const reply = events.flatMap((e) => (e.type === "text" ? [e.text] : [])).join("\n\n");
  const toolCalls = events.flatMap((e) => (e.type === "tool_call" ? [{ name: e.name, args: e.input }] : []));
  const needsConfirmation = events.some((e) => e.type === "confirmation_required");
  return c.json({ reply, toolCalls, needsConfirmation, events });
});

app.get("/api/sessions/:id", (c) => {
  const h = agent.historial(c.req.param("id"));
  return h ? c.json(h) : c.json({ error: "Sesión no encontrada" }, 404);
});


// Archivos generados por las herramientas (formularios, reportes, paquetes).
app.use("/out/*", serveStatic({ root: OUT_DIR, rewriteRequestPath: (p) => p.replace(/^\/out/, "") }));
app.use("/*", serveStatic({ root: "./public" }));

const port = Number(process.env.PORT ?? 3000);
const info = agent.info();
serve({ fetch: app.fetch, port }, () =>
  console.log(`▶ ${APP.title} en http://localhost:${port} · proveedor por defecto: ${info.default} · ${info.providers.map((p) => `${p.id}=${p.available ? p.model : "sin key"}`).join(" · ")}` +
    ` · acceso: ${guardConfig().accessRequired ? "con código" : "abierto"} · límite: ${guardConfig().perIpPerHour} msg/h por IP`));
