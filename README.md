# Agente de Órdenes de Compra (SAP simulado) — Reto técnico 03

Agente conversacional que lee el paquete de una solicitud de compra, lo valida contra los maestros (reglas RC1–RC10), construye la OC, genera la evidencia de aprobación y crea la OC en un SAP simulado, pidiendo confirmación humana en las excepciones.

## Link de prueba

- **URL:** https://03-comp-production.up.railway.app
- **Código de acceso:** `<<CODIGO_DE_ACCESO>>`
- Prompt sugerido (sesión nueva): `Procesa la solicitud "sol-004". Muéstrame la OC como quedaría en SAP, qué validaciones pasó y cuáles no, y no la crees hasta que yo lo confirme.` y luego `confirmo`.

## Levantar en local (un comando)

Requisitos: Node 20+ (o Bun).

```bash
npm install && cp .env.example .env   # pon tu GEMINI_API_KEYS (o ANTHROPIC_API_KEY)
npm run dev                            # http://localhost:3000 (front + backend)
```

Con Docker: `docker build -t agente-oc . && docker run -p 3000:3000 --env-file .env agente-oc`.

## Verificación sin modelo

```bash
npm run demo        # = npx tsx demo.ts  (también: bun run demo.ts)
```

Procesa los 6 casos llamando directamente a las herramientas, muestra la idempotencia (sol-001 dos veces), la confirmación explícita de sol-004 (y sol-005/006), y el `out/control.csv` resultante. No necesita ninguna clave. `out/` se limpia al inicio.

## Variables de entorno (`.env.example`)

| Variable | Uso |
|---|---|
| `LLM_PROVIDER` | `gemini` o `anthropic` |
| `GEMINI_API_KEYS` | Una o varias keys de Google AI Studio separadas por coma (rotan ante 429) |
| `GEMINI_MODEL` · `GEMINI_FALLBACK_MODELS` | Modelo principal (`gemini-4-hydrogen`) y respaldos ante saturación |
| `ANTHROPIC_API_KEY` · `ANTHROPIC_MODEL` | Alternativa Claude |
| `MAX_ITERACIONES` · `MAX_TOKENS_SESION` | Tope de iteraciones por turno (25) y de tokens por sesión |
| `ACCESS_CODE` | Si se define, el chat pide este código |
| `RATE_LIMIT_PER_HOUR` · `RATE_LIMIT_GLOBAL_PER_HOUR` · `SESSION_LIMIT_PER_HOUR` | Límites de uso del link público |
| `PORT` | Puerto HTTP (3000) |

Las claves solo se leen de variables de entorno del backend: nunca aparecen en el repositorio, el front, los logs ni las respuestas de la API.

## API

| Método | Ruta | Cuerpo / respuesta |
|---|---|---|
| `POST` | `/api/session` | `{ provider? }` → `{ sessionId, provider, model }` |
| `POST` | `/api/chat` | `{ sessionId, message }` → `{ reply, toolCalls[], needsConfirmation, events[] }` |
| `GET` | `/api/sessions/:id` | Historial completo de la sesión (mensajes, tool calls, confirmaciones) |
| `GET` | `/api/health` | `{ ok: true, provider, model }` sin exponer claves |
| `POST` | `/api/access` | `{ code }` → cookie de acceso (solo si `ACCESS_CODE` está definido) |

## Herramientas (`src/tools/oc.ts`)

`oc_listar`, `oc_leer_paquete`, `oc_validar`, `oc_construir_payload`, `oc_generar_evidencia`, `oc_crear`. Cada una es `{ description, args (zod), execute(args, ctx) → string JSON {ok,data|error} }` y nunca lanza.

## Estructura

```
agent/prompt.md                 comportamiento (system prompt)
src/knowledge/ordenes-compra.md conocimiento del proceso
src/tools/oc.ts                 herramientas oc_*
src/domain/                     paquete, controles RC1–RC10, payload/evidencia/control
src/sap/adapter.ts · mock.ts    interfaz SapAdapter y SAP simulado (out/sap/ordenes.jsonl)
src/llm/                        adaptador LLM: interfaz + Gemini + Claude
src/core/                       ciclo del agente, confirmaciones (CA3), contrato de tools, acceso/límites
src/server.ts                   API HTTP
public/                         front de chat
demo.ts                         verificación sin modelo
modulo/                         bonus: agente empaquetado reutilizable
```

Detalle de la solución, decisiones y diseño del adaptador SAP real: [SOLUCION.md](SOLUCION.md).
