import "./core/env.js";
import { Hono } from "hono";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { z } from "zod";
import { Agent } from "./core/agent.js";
import { tools, APP } from "./tools/index.js";
import { OUT_DIR } from "./data/paths.js";

const agent = new Agent({ promptPath: "agent/prompt.md", tools });
const app = new Hono();

app.get("/api/health", (c) => c.json({ ok: true, ...agent.info() }));
app.get("/api/meta", (c) => c.json({ ...APP, llm: agent.info(), tools: tools.map((t) => ({ name: t.name, requiresConfirmation: !!t.requiresConfirmation })) }));

const SessionBody = z.object({ provider: z.enum(["anthropic", "gemini"]).optional() }).catch({});
app.post("/api/session", async (c) => c.json(agent.newSession(SessionBody.parse(await c.req.json().catch(() => ({}))).provider)));

const ChatBody = z.object({ sessionId: z.string().min(1), message: z.string().min(1).max(20000) });
app.post("/api/chat", async (c) => {
  const body = ChatBody.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: "Body inválido" }, 400);
  const events = await agent.chat(body.data.sessionId, body.data.message);
  return c.json({ events, pending: agent.hasPending(body.data.sessionId) });
});

const ConfirmBody = z.object({ sessionId: z.string().min(1), approved: z.boolean(), comment: z.string().max(2000).optional() });
app.post("/api/confirm", async (c) => {
  const body = ConfirmBody.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: "Body inválido" }, 400);
  const events = await agent.confirm(body.data.sessionId, body.data.approved, body.data.comment);
  return c.json({ events, pending: agent.hasPending(body.data.sessionId) });
});

// Archivos generados por las herramientas (formularios, reportes, paquetes).
app.use("/out/*", serveStatic({ root: OUT_DIR, rewriteRequestPath: (p) => p.replace(/^\/out/, "") }));
app.use("/*", serveStatic({ root: "./public" }));

const port = Number(process.env.PORT ?? 3000);
const info = agent.info();
serve({ fetch: app.fetch, port }, () =>
  console.log(`▶ ${APP.title} en http://localhost:${port} · proveedor por defecto: ${info.default} · ${info.providers.map((p) => `${p.id}=${p.available ? p.model : "sin key"}`).join(" · ")}`));
