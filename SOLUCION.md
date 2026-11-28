# SOLUCIÓN — Reto 3: Agente de Órdenes de Compra

> Agente conversacional en TypeScript (Node 20+) que lee solicitudes de compra recibidas por correo, aplica una matriz de controles determinista y crea órdenes de compra en un SAP simulado, siempre con confirmación humana antes de escribir.

- **URL pública:** https://03-comp-production.up.railway.app (código de acceso: se entrega a los evaluadores)
- **Repositorio:** https://github.com/alejigo24/03-comp (privado; acceso para evaluadores bajo solicitud)
- **Verificación sin LLM:** `npm run demo`

---

## 1. Arquitectura

```
┌──────────── Frontend (public/index.html) ────────────┐
│ Chat · tarjetas de tool calls · tarjeta de           │
│ confirmación humana (Aprobar / Rechazar) · costo     │
└───────────────┬──────────────────────────────────────┘
                │ POST /api/chat · POST /api/confirm
┌───────────────▼──────────── Backend (Hono) ──────────┐
│ src/server.ts           API HTTP + estáticos         │
│ src/core/agent.ts       Ciclo del agente (Claude)    │
│ src/core/tool.ts        Herramientas zod → JSON Schema│
│ agent/prompt.md         System prompt (separado)     │
├──────────────────────────────────────────────────────┤
│ src/tools/oc.ts         8 herramientas tipadas (zod) │
├──────────────────────────────────────────────────────┤
│ src/domain/             Lógica de negocio pura       │
│   maestros.ts           Adaptador de maestros        │
│   documentos.ts         Parser de solicitud/cotización/factura │
│   controles.ts          Matriz de controles C01–C18  │
│   sap.ts                Puerto SapAdapter + Mock     │
├──────────────────────────────────────────────────────┤
│ fixtures/reto-03/       Maestros y 6 solicitudes     │
│ out/                    OC creadas, auditoría, reportes│
└──────────────────────────────────────────────────────┘
```

**Principio central: el LLM orquesta y explica; el código decide.** Los controles, montos, dictámenes e idempotencia viven en funciones deterministas. El modelo no puede crear una OC que la matriz bloquea: `crear_orden_compra` vuelve a evaluar los controles dentro de la herramienta aunque el modelo diga otra cosa.

| Capa | Responsabilidad | ¿Usa LLM? |
|---|---|---|
| `agent/prompt.md` | Rol, flujo, reglas, formato | — |
| `src/core/agent.ts` | Bucle de herramientas, pausa para confirmación, costo | Sí |
| `src/tools/oc.ts` | Contrato zod de cada acción, auditoría | No |
| `src/domain/*` | Reglas de negocio y adaptadores | No |

## 2. Ciclo del agente

1. El usuario escribe → `POST /api/chat`.
2. `Agent.loop` llama al modelo (Claude `claude-opus-5-5` con thinking adaptativo, o Gemini según `LLM_PROVIDER` o el selector del chat) con el system prompt (en caché) y las herramientas.
3. Si Claude pide herramientas:
   - **De solo lectura** (`listar_solicitudes`, `leer_solicitud`, `validar_solicitud`, `consultar_*`, `redactar_respuesta`, `reporte_desvios`): se validan con zod, se ejecutan y su resultado vuelve al modelo.
   - **Con efecto** (`crear_orden_compra`, `requiresConfirmation: true`): el bucle **se detiene**, guarda el turno pendiente y el frontend muestra una tarjeta resaltada con el resumen (proveedor, total, dictamen, si es retroactiva).
4. El humano aprueba o rechaza → `POST /api/confirm`. Si aprueba, se ejecuta; si rechaza, se devuelve un `tool_result` de error con su comentario y el modelo debe replantear.
5. El ciclo continúa hasta `end_turn` (límite de 15 iteraciones). Cada respuesta reporta tokens y costo acumulado.

Manejo de errores: entrada inválida → error zod legible devuelto al modelo (se autocorrige); errores de la API (429, 401, 5xx) → mensaje claro sin perder el historial; `refusal` → `fallbacks: "default"` del servidor.

## 3. Herramientas

| Herramienta | Tipo | Qué hace |
|---|---|---|
| `listar_solicitudes` | lectura | Buzón: remitente, asunto, adjuntos, OC existente |
| `leer_solicitud` | lectura | Correo + solicitud + cotización/factura parseadas (+ campos no detectados) + aprobación |
| `consultar_maestro` | lectura | Proveedores, centros de costo, IVA, condiciones de pago |
| `validar_solicitud` | lectura | Matriz de controles → `APTA_PARA_OC` / `REQUIERE_REVISION` / `BLOQUEADA` |
| `crear_orden_compra` | **escritura + confirmación** | Re-valida, exige justificación si hay excepción, crea OC idempotente |
| `consultar_orden_compra` | lectura | OC por número o por solicitud |
| `redactar_respuesta` | lectura | Borrador de correo al solicitante (no envía) |
| `reporte_desvios` | lectura | Reporte markdown con dictámenes y retroactivas |

## 4. Matriz de controles implementada

| ID | Control | Severidad | Fuente |
|---|---|---|---|
| C01 | Proveedor existe en el maestro (NIT con/sin DV) | Bloqueante | proveedores.json |
| C02 | Proveedor activo / no bloqueado | Bloqueante | proveedores.json |
| C03 | NIT de la cotización = proveedor | Bloqueante | cotizacion.txt |
| C04 | Centro de costo válido | Bloqueante | centros-costo.json |
| C05 | Subárea pertenece al centro | Bloqueante | centros-costo.json |
| C06 | Indicador de IVA válido | Bloqueante | indicadores-iva.json |
| C07 | Tasa IVA cotización = indicador | Revisión | cotización vs maestro |
| C08 | Ítems (cantidad, precio) = cotización | Revisión | solicitud vs cotización |
| C09 | Total solicitud = total cotización (±1%) | Revisión | cálculo |
| C10 | Cotización vigente a la fecha | Revisión | validez de la oferta |
| C11 | Existe aprobación explícita | Bloqueante | aprobacion.json |
| C12 | Aprobador = líder o escalamiento del centro | Bloqueante | centros-costo.json |
| C13 | Monto ≤ tope del aprobador | Bloqueante | tope por líder |
| C14 | Monto aprobado cubre el total | Revisión | aprobacion.json |
| C15 | Condición de pago válida | Bloqueante | condiciones-pago.json |
| C16 | Condición de pago = default del proveedor | Info | proveedores.json |
| C17 | Correo desde dominio corporativo | Revisión | correo.json |
| C18 | Sin factura anterior a la OC (no retroactiva) | Revisión | factura.txt |

**Dictamen:** cualquier bloqueante en falla → `BLOQUEADA`; si no, cualquier revisión en falla → `REQUIERE_REVISION` (OC solo con justificación + confirmación); si no → `APTA_PARA_OC`.

### Resultado de `demo.ts`

| Solicitud | Dictamen | Controles en falla | OC |
|---|---|---|---|
| sol-001 | APTA_PARA_OC | — | creada |
| sol-002 | BLOQUEADA | C13 (excede tope del líder → escalar) | — |
| sol-003 | BLOQUEADA | C02 (proveedor bloqueado) | — |
| sol-004 | REQUIERE_REVISION | C07, C08, C09 (IVA y precio distintos) | — |
| sol-005 | REQUIERE_REVISION · retroactiva | C18 | creada con excepción |
| sol-006 | BLOQUEADA | C05, C12, C16, C17 | — |

> `<<actualizar esta tabla con la salida real de npm run demo sobre los fixtures oficiales>>`

`demo.ts` también prueba: que una OC bloqueada no se puede crear, la idempotencia (un reintento no duplica) y que zod rechaza entradas inválidas.

## 5. Decisiones de diseño

- **Controles en código, no en el prompt.** Son auditables, testeables y reproducibles; el prompt solo indica cuándo usarlos. Cambiar un tope es cambiar un dato, no reentrenar un prompt.
- **Doble barrera para escribir.** (1) confirmación humana en la UI; (2) la herramienta re-evalúa los controles. Ni un prompt injection en una cotización ni un error del modelo pueden crear una OC bloqueada.
- **Idempotencia por id de solicitud.** Evita OC duplicadas por reintentos del modelo, de la red o del usuario.
- **Adaptador de datos tolerante (`pick`).** Los maestros se leen con alias de campos (p. ej. `nit|NIT|id_fiscal`), así que un cambio de nombres en los fixtures no rompe la lógica.
- **Parser determinista con "campos no detectados".** Si la cotización viene en otro formato, el parser declara qué no encontró y el modelo puede leer el texto original, pero no inventa valores.
- **Puerto `SapAdapter`.** El agente no sabe si habla con un mock o con SAP real.
- **Auditoría.** Cada validación y creación se registra en `out/auditoria.jsonl` (quién, qué, dictamen, justificación).
- **Prompt caching.** El system prompt y las herramientas se cachean; en conversaciones largas las lecturas de caché cuestan una fracción de la entrada normal.

## 6. Análisis de costos del modelo

Supuestos por solicitud procesada en chat: ~4 llamadas al modelo, ~6.000 tokens de entrada por llamada (prompt + herramientas + historial, ~60 % servidos desde caché) y ~700 de salida por llamada.

| Modelo | Entrada $/MTok | Salida $/MTok | Costo aprox. por solicitud | 1.000 solicitudes/mes |
|---|---|---|---|---|
| Claude Opus 5.5 (actual) | 4,00 | 20,00 | ≈ $0,10 | ≈ $100 |
| Claude Sonnet 5.5 | 2,00 | 10,00 | ≈ $0,05 | ≈ $50 |
| Claude Haiku 5.5 | 0,10 | 0,50 | ≈ $0,003 | ≈ $3 |
| Gemini 4 Hydrogen (tier pago) | 1,50 | 7,50 | ≈ $0,04 | ≈ $38 |
| Gemini 3.5 Flash-Lite (tier pago) | 0,30 | 2,50 | ≈ $0,01 | ≈ $10 |
| Gemini (tier gratuito de AI Studio, el configurado) | 0 | 0 | $0 (con límites de tasa) | $0 |

**Proveedor alternativo: Gemini.** El agente funciona igual con Google Gemini (`LLM_PROVIDER=gemini`), que se elige por conversación en el selector del chat. La capa `src/core/llm.ts` abstrae el proveedor: las herramientas, la confirmación humana y el frontend no cambian. Con el tier gratuito de AI Studio el costo es $0 (precios de referencia en tier pago, según aistudio.google.com/docs/pricing a noviembre de 2026: `gemini-4-hydrogen` $1,50 · $7,50; `gemini-3.8-flash` $0,75 · $3,75 hasta el 31-dic-2026; `gemini-3.5-flash-lite` $0,30 · $2,50; los Gemini 4 más caros, Carbon/Argon $2 · $10, que suben a $4 · $20 desde el 1-dic-2026, y Neon $3 · $15, no están en el tier gratuito y no se usan), a cambio de límites de solicitudes por minuto y por día (por eso las keys rotan ante un 429) y de que Google puede usar los datos del tier gratuito para mejorar sus productos. En producción con datos reales de clientes, conviene un tier pago o Vertex AI, o Claude con un acuerdo empresarial.

- El costo real se ve en vivo en el encabezado del chat (tokens y USD acumulados por sesión).
- Como la validación es determinista, se puede bajar a Sonnet o Haiku con poco riesgo; el modelo solo orquesta y redacta. Recomendación: medir con los 6 casos y elegir el modelo más barato que mantenga la calidad de las explicaciones.
- El procesamiento masivo sin conversación (lotes nocturnos) no necesita LLM: es `demo.ts` como job.

## 7. Diseño técnico del adaptador SAP real (producción)

**Interfaz:** se implementa `SapAdapter` (`createPurchaseOrder`, `getPurchaseOrder`, `findByIdempotencyKey`) sin tocar herramientas ni prompt.

| Aspecto | S/4HANA (recomendado) | ECC |
|---|---|---|
| API | OData v2 `API_PURCHASEORDER_PROCESS_SRV` (`A_PurchaseOrder` + `to_PurchaseOrderItem` + `to_AccountAssignment`) | RFC `BAPI_PO_CREATE1` + `BAPI_TRANSACTION_COMMIT` |
| Conectividad | SAP BTP Destination / Cloud Connector o API Management | SAP Gateway/RFC con `node-rfc` o middleware (CPI/MuleSoft) |
| Autenticación | OAuth2 client credentials (usuario técnico) | Usuario técnico RFC con rol mínimo (ME21N) |
| CSRF | `GET` con `x-csrf-token: fetch` antes del `POST` | N/A |

**Mapeo de campos:** `CompanyCode`←sociedad, `PurchasingOrganization`/`PurchasingGroup`, `Supplier`←número de acreedor SAP (no NIT: se resuelve con `A_Supplier` filtrando `TaxNumber1`), `PaymentTerms`←condición de pago, `DocumentCurrency`, ítems con `PurchaseOrderQuantity`, `NetPriceAmount`, `TaxCode`←indicador IVA, `AccountAssignmentCategory = K` y `CostCenter`.

**Robustez:**
- **Idempotencia:** guardar `idempotencyKey` en un campo de referencia (p. ej. `PurchaseOrder.YourReference` o un campo Z) y consultarlo antes de crear; además, una tabla propia `solicitud → OC` con bloqueo transaccional.
- **Reintentos:** solo ante 5xx o timeouts, con backoff exponencial y verificando por idempotencia antes de reintentar. 4xx de negocio (`BAPIRET2` tipo E) → se devuelven al agente como error explicable, sin reintento.
- **Validación previa en SAP:** opcionalmente `testrun = X` (BAPI) para simular antes de confirmar.
- **Observabilidad:** correlation id por solicitud en logs, métricas de latencia y errores por tipo, alertas.
- **Seguridad:** secretos en un vault, usuario técnico con mínimo privilegio, sin credenciales en el prompt ni en el contexto del modelo.
- **Estrategias de liberación:** la OC se crea con el estado de liberación que defina SAP; el agente no la libera.

## 8. Análisis crítico: desvío en órdenes retroactivas

**Qué pasa:** en sol-005 la factura (06/05/2026) es anterior a la solicitud (25/05) y a la aprobación (25/05). El servicio ya se prestó y se pide la OC "para legalizar". Es una OC *after the fact*: la OC deja de ser un control preventivo y se vuelve un trámite administrativo.

**Riesgos:**
- Compromisos sin presupuesto ni aprobación previa (el aprobador solo "firma" un hecho cumplido).
- Elusión de topes de aprobación y de la selección de proveedores (sin competencia ni cotizaciones comparables).
- Riesgo fiscal y contable: causación tardía, gasto en el periodo equivocado, posible rechazo del IVA descontable.
- Riesgo de fraude: facilita pagos a proveedores sin validación previa.
- Si el agente automatiza esto sin fricción, **normaliza el desvío**: "eficientiza" un mal proceso.

**Cómo lo trata la solución:**
1. Lo detecta de forma determinista (C18: fecha de factura < solicitud o aprobación).
2. No lo bloquea a ciegas (el proveedor debe cobrar), pero exige **justificación explícita + confirmación humana** y lo marca `retroactiva: true` en la OC y en la auditoría.
3. Lo reporta en `reporte_desvios` para gestión.

**Recomendaciones de proceso:**
- KPI de **% de OC retroactivas por área y por aprobador**, revisado mensualmente.
- Política: la retroactiva requiere un aprobador superior (escalamiento) y no solo el líder; por encima de un umbral, Auditoría.
- Causa raíz: si un área siempre compra antes de pedir OC (p. ej. capacitaciones), crear contratos marco u OC abiertas para que el flujo previo sea el camino fácil.
- En SAP: bloquear la contabilización de facturas sin OC previa (three-way match: OC → entrada de mercancía/servicio → factura) para cortar el desvío en origen.

## 9. Consideraciones de producción

- **Protección del despliegue público:** las keys solo viven en variables del servidor (nunca llegan al navegador ni al repositorio). Para que un tercero no agote la cuota usando el chat: límite de mensajes por IP y global por hora (`RATE_LIMIT_PER_HOUR`, `RATE_LIMIT_GLOBAL_PER_HOUR`), límite de sesiones nuevas, mensajes de máximo 4.000 caracteres y código de acceso opcional (`ACCESS_CODE`) que entrega una cookie HttpOnly firmada con HMAC y también protege los archivos de `/out`. Implementado en `src/core/guard.ts`.
- Persistir sesiones y pendientes (Redis/Postgres) en lugar de memoria; hoy un reinicio pierde la conversación (no las OC).
- Autenticación del chat (SSO corporativo) y autorización por rol: solo Compras puede aprobar creación de OC.
- Ingesta real: Microsoft Graph para leer el buzón; PDF/Excel de cotizaciones con extracción (el LLM con visión o un OCR) y **validación cruzada** contra el parser.
- Evaluación continua: los casos de `demo.ts` como pruebas de regresión en CI; un set de conversaciones de referencia para medir el comportamiento del agente al cambiar prompt o modelo.
- Límites: rate limit por usuario, tope de iteraciones (ya existe) y presupuesto de tokens.

## 10. Cómo ejecutar

```bash
npm install
cp .env.example .env    # poner ANTHROPIC_API_KEY
npm run demo            # verificación determinista, sin LLM
npm run dev             # http://localhost:3000
```

Despliegue: Render → New Web Service → repo → Build `npm ci` · Start `npx tsx src/server.ts` · variable `ANTHROPIC_API_KEY` (o usar `render.yaml` / `Dockerfile`).
