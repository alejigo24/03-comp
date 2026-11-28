# SOLUCIÓN — Reto 03 · Agente conversacional "Órdenes de Compra SAP"

- **Link de prueba:** https://03-comp-production.up.railway.app (código de acceso en el [README](README.md))
- **Repositorio:** https://github.com/alejigo24/03-comp
- **Verificación sin modelo:** `npm install && npm run demo`

---

## 1. Problema en una frase

La analista administrativa digita a mano en SAP cada OC (proveedor, centro de costo, IVA, aprobador, condiciones de pago) y valida "de memoria" que el aprobador pueda aprobar ese monto en ese centro: esto le duele a **Administración** (tiempo y errores que se corrigen en cierre), a **Contabilidad/Auditoría** (control no sistemático) y a la **Dirección** (no sabe cuántas OC son retroactivas).

## 2. Arquitectura

```
┌───────────────────────┐   HTTP (JSON)   ┌──────────────────────────────────────────────────────┐
│ Front: public/        │ ──────────────▶ │ Backend: src/server.ts (Hono, Node 20+)              │
│ - historial del chat  │ ◀────────────── │  ├─ src/core/agent.ts   ciclo del agente (tope 25)   │
│ - tarjeta por tool    │                 │  ├─ src/llm/            adaptador LLM (interfaz +    │
│   call (args/result)  │                 │  │                      Gemini + Claude)             │
│ - tarjeta naranja de  │                 │  ├─ src/core/confirmaciones.ts  CA3 (doble barrera)  │
│   confirmación        │                 │  ├─ src/core/guard.ts   código de acceso + límites   │
└───────────────────────┘                 │  └─ src/tools/oc.ts     herramientas oc_* (zod)      │
                                          │        ├─ src/domain/   paquete, RC1–RC10, payload,  │
                                          │        │                evidencia, control           │
                                          │        └─ src/sap/      SapAdapter + mock            │
                                          └──────────┬─────────────────────────┬────────────────┘
                                                     │                         │
                                        fixtures/reto-03 (solo lectura)   out/ (escritura)
                                                                          ├─ sap/ordenes.jsonl
                                                                          ├─ control.csv · log.jsonl
                                                                          └─ <caso>/trazabilidad.json,
                                                                             aprobacion.txt/.pdf
```

| Qué | Dónde | Por qué ahí |
|---|---|---|
| **Comportamiento** (rol, reglas del agente, formato) | `agent/prompt.md` | Se ajusta el tono o el flujo sin tocar código. |
| **Conocimiento** del proceso (RC1–RC10, SAP, retroactivas) | `src/knowledge/ordenes-compra.md` | Un cambio de reglas de negocio se documenta sin tocar el servidor; se concatena al system prompt. |
| **Ejecución** (lo único que produce valores) | `src/tools/oc.ts` → `src/domain/*`, `src/sap/*` | Determinista, importable desde `demo.ts` sin servidor ni modelo. |

API (documentada en el README): `POST /api/session`, `POST /api/chat` → `{ reply, toolCalls[], needsConfirmation, events[] }`, `GET /api/sessions/:id`, `GET /api/health` → `{ ok, provider, model }` (sin claves).

## 3. Ciclo del agente

`Agent.chat()` (src/core/agent.ts):

1. Guarda el mensaje del usuario y pasa por `procesarMensajeUsuario`: si hay casos **pendientes de confirmación** y el mensaje confirma ("confirmo", "sí", "procede"…), esos casos pasan a confirmados.
2. Bucle **modelo → herramientas → modelo** con **tope de 25 iteraciones** por turno (`MAX_ITERACIONES`) y **tope de tokens por sesión** (`MAX_TOKENS_SESION`, 300 000). Al llegar al tope responde con lo que tiene.
3. Cada `tool_call` se valida con **zod** antes de ejecutar; un error de validación vuelve al modelo como texto para que se corrija. Las herramientas devuelven siempre `{ ok, data | error }` como string y **nunca lanzan**.
4. Toda llamada queda en el historial visible (tarjetas en el chat), en `GET /api/sessions/:id` y en `out/log.jsonl` (CA4).
5. Errores del proveedor (429, 503, timeout) se muestran en lenguaje claro y **la sesión no muere** (CA5); el mensaje fallido se deshace para poder reintentar.

**Confirmación humana (CA3) con doble barrera:**
- Si `oc_validar`/`oc_crear` detectan confirmaciones, el caso queda **pendiente en la sesión** y el agente **termina el turno con una pregunta explícita**; el front muestra una tarjeta naranja.
- Solo el **siguiente mensaje del usuario** puede confirmar (los botones "Confirmo / No confirmo" envían ese mensaje).
- `oc_crear(confirmado=true)` verifica en el servidor que el usuario realmente confirmó. Si el modelo intenta pasar `confirmado=true` por su cuenta, la herramienta lo rechaza (demo.ts lo demuestra).

## 4. Elección del modelo

| | |
|---|---|
| **Proveedor por defecto** | Google Gemini · `gemini-4-hydrogen` (tier gratuito de AI Studio), con respaldo automático a `gemini-3.5-flash-lite` y `gemini-3.8-flash` ante saturación (503) y rotación de varias keys ante 429. |
| **Alternativo** | Anthropic Claude (`claude-opus-5-5`), seleccionable en el chat. Cambiar de proveedor no toca el ciclo del agente (interfaz `LLMProvider` en `src/llm/adapter.ts`). |
| **Por qué** | Buen uso de herramientas y razonamiento con costo cero en el tier gratuito para la prueba; la lógica pesada es determinista, así que el modelo solo orquesta y redacta. |

**Costo medido** (sol-001 de punta a punta: 6 pasos del modelo, ≈ 13 000 tokens de entrada y ≈ 1 900 de salida acumulados):

| Modelo | USD / 1M tokens (entrada · salida) | Por caso | 1 000 casos/mes |
|---|---|---|---|
| gemini-4-hydrogen (tier gratuito, el configurado) | 0 · 0 | $0 (con límites de tasa) | $0 |
| gemini-4-hydrogen (tier pago) | 1,50 · 7,50 | ≈ $0,034 | ≈ $34 |
| gemini-3.5-flash-lite (tier pago) | 0,30 · 2,50 | ≈ $0,009 | ≈ $9 |
| Claude Opus 5.5 | 4 · 20 | ≈ $0,09 | ≈ $90 |

Con datos reales de clientes se usaría un tier pago (el gratuito puede usar los datos para mejorar productos de Google).

## 5. Matriz de controles (RC1–RC10)

Implementadas en `src/domain/controles.ts` (`validar()`), devuelven `{ apta, bloqueos[], confirmaciones[], derivados, retroactiva }`; cada hallazgo trae código, detalle, **acción sugerida** y valores.

| Regla | Implementación | Tipo | Caso que la dispara |
|---|---|---|---|
| RC1 | Proveedor por NIT (sin dígito de verificación: `900.555.111-2` = `900555111`); sin NIT, por **nombre normalizado** (sin tildes ni sufijos S.A.S./Ltda.); debe estar `activo` | Bloqueo | sol-002 (no existe) · sol-006 se identifica por nombre |
| RC2 | Aprobación existe, contiene "Aprobado" (palabra completa) y `de` ∈ aprobadores del centro; si es aprobador de otro centro, se dice cuál | Bloqueo | sol-003 (fvargas es de CC-3030) |
| RC3 | `valor_total` ≤ tope del aprobador; si el aprobador no es del centro, se evalúa contra el **tope máximo del centro** | Bloqueo | sol-003 (74 M > 30 M) |
| RC4 | Centro existe y la subárea le pertenece | Bloqueo | — |
| RC5 | `|cotización − solicitud| / solicitud ≤ 2 %`; sin cotización → confirmación | Confirmación | sol-004 (26,5 M vs 25 M = 6 %) |
| RC6 | IVA ausente → `indicador_iva_default` del proveedor + confirmación | Confirmación + derivado | sol-006 (C1) |
| RC7 | Condiciones de pago ausentes → default del proveedor, solo se informa | Derivado | sol-006 (Z030) |
| RC8 | `factura.fecha < fecha_solicitud` → `retroactiva = true` + confirmación + registro en control | Confirmación | sol-005 |
| RC9 | Fecha de aprobación ≥ fecha de solicitud | Confirmación | — |
| RC10 | `|cantidad × valor_unitario − valor_total| ≤ 1` | Bloqueo | — |

**Resultado de `demo.ts` con los fixtures entregados:**

| Caso | Apta | Retroactiva | Resultado |
|---|---|---|---|
| sol-001 | ✅ | no | OC 4500000001 sin intervención; 2.ª ejecución → mismo número (idempotente) |
| sol-002 | ⛔ | no | Bloqueada RC1: proveedor inexistente → crear proveedor en SAP |
| sol-003 | ⛔ | no | Bloqueada RC2 + RC3: aprobador de otro centro y monto sobre el tope del centro |
| sol-004 | ✋ | no | Confirmación RC5 → tras "confirmo", OC 4500000002 |
| sol-005 | ✋ | **sí** | Confirmación RC8 → OC 4500000003, `retroactiva=true` en `out/control.csv` |
| sol-006 | ✋ | no | Confirmación RC6 (IVA C1 derivado), RC7 informa Z030 → OC 4500000004 |

**La más difícil: RC1.** El NIT llega en tres formatos (`900555111`, `900.555.111-2`, ausente) y sin NIT hay que cruzar por nombre sin falsos positivos. Se normaliza quitando el dígito de verificación y, por nombre, se eliminan tildes, puntuación y sufijos societarios antes de comparar exacto (no difuso, para no "adivinar" un proveedor).

## 6. Diseño del adaptador SAP real

La interfaz obligatoria vive en `src/sap/adapter.ts` (`consultarProveedor`, `crearOrden`, `buscarOrdenPorReferencia`); `src/sap/mock.ts` la implementa sobre `out/sap/`. La implementación real solo cambia esa clase.

**Opción elegida (viabilidad no confirmada):** OData **`API_PURCHASEORDER_PROCESS_SRV`** si la empresa está en S/4HANA (API estándar, publicada en API Business Hub, sin ABAP a medida), expuesta vía **SAP Integration Suite / API Management** para no abrir el ERP directamente. Si es ECC, **RFC `BAPI_PO_CREATE1` + `BAPI_TRANSACTION_COMMIT`** detrás del mismo middleware. La carga por archivo queda como Plan B.

**Mapeo del payload 7.4:**

| Payload | OData `A_PurchaseOrder` | BAPI_PO_CREATE1 |
|---|---|---|
| `sociedad` | `CompanyCode` | `POHEADER-COMP_CODE` |
| `organizacion_compras` | `PurchasingOrganization` (+ `PurchasingGroup` por configuración) | `POHEADER-PURCH_ORG` |
| `proveedor.codigo_sap` | `Supplier` (resuelto con `A_Supplier` por `TaxNumber1` = NIT) | `POHEADER-VENDOR` |
| `moneda` · `condiciones_pago` | `DocumentCurrency` · `PaymentTerms` | `POHEADER-CURRENCY` · `PMNTTRMS` |
| `referencia.solicitud_id` | `CorrespondncExternalReference` (clave de idempotencia) | `POHEADER-REF_1` |
| `posiciones[].numero/descripcion/cantidad/unidad/precio_unitario` | `to_PurchaseOrderItem`: `PurchaseOrderItem`, `PurchaseOrderItemText`, `OrderQuantity`, `PurchaseOrderQuantityUnit`, `NetPriceAmount` | `POITEM-PO_ITEM/SHORT_TEXT/QUANTITY/PO_UNIT/NET_PRICE` |
| `indicador_iva` | `TaxCode` | `POITEM-TAX_CODE` |
| `centro_costo` (+ subárea como orden interna o texto) | `AccountAssignmentCategory = K`, `to_AccountAssignment.CostCenter` | `POACCOUNT-COSTCENTER`, `ACCTASSCAT = K` |
| `aprobador` + `evidencia_sha256` | Nota de cabecera + adjunto (GOS / Attachment Service) con el PDF | Texto de cabecera + `BAPI_DOCUMENT` / GOS |
| `excepciones` | Nota de cabecera estructurada | Texto de cabecera |

**Autenticación y credenciales:** usuario técnico con rol mínimo (crear OC, leer acreedores), **OAuth2 client credentials** en Integration Suite (o usuario RFC en ECC). Las credenciales viven en un **vault** (Azure Key Vault / BTP Credential Store) y las lee solo el adaptador del backend; nunca el agente, el prompt ni el front.

**Idempotencia y errores parciales:** antes de crear, `buscarOrdenPorReferencia(solicitud_id)` consulta `CorrespondncExternalReference`; además, una tabla propia `solicitud → OC` con bloqueo transaccional evita carreras. Reintentos solo ante 5xx o timeout, con backoff y **verificando primero por referencia** (una OC pudo crearse aunque la respuesta se perdiera). Errores de negocio (`BAPIRET2` tipo E, 4xx OData) no se reintentan: se devuelven al agente como `{ ok:false, error }` explicable. En BAPI, sin `COMMIT` no queda nada parcial; en OData el deep insert es atómico por OC. Opcional: `TESTRUN = X` para simular antes de confirmar.

**Plan B si la conexión no es viable:** el agente igual elimina la digitación: genera (a) la OC **lista para pegar** en ME21N (tabla campo → valor), (b) un **archivo de carga masiva** (CSV/LSMW o plantilla de *Migration Cockpit*) con las OC aprobadas del día, y (c) el PDF de evidencia para adjuntar. La validación RC1–RC10 y el log de control siguen funcionando igual.

## 7. Lectura del proceso: OC retroactivas

En sol-005 la factura (10-ago) llegó **17 días antes** de la solicitud (27-ago) y la aprobación dice literalmente "ya llegó la factura, por favor crear la OC para poder radicarla". La OC ya no controla nada: **legaliza** un gasto que ocurrió sin aprobación previa. A la Dirección le diría:

- **Es un riesgo de control, no un problema de digitación.** Una OC posterior a la factura elude el tope del aprobador (aprueba un hecho cumplido), la comparación de cotizaciones y el presupuesto; facilita gasto no autorizado y causación en el periodo equivocado.
- **Ahora se puede medir:** cada intento queda en `out/control.csv` con `retroactiva`. El indicador clave es **% de OC retroactivas por centro de costo y por aprobador**, mensual.
- **Propuesta de cambio de proceso:** (1) en SAP, activar *three-way match* y no radicar facturas sin OC previa; (2) política: una OC retroactiva requiere aprobación de un nivel superior (no del mismo líder) y justificación; (3) para compras recurrentes (papelería, licencias) crear **contratos marco u OC abiertas**, para que el camino correcto sea también el fácil; (4) revisar mensualmente a los centros con más retroactivas.

El agente **no las rechaza** (la política no está definida y el proveedor debe cobrar), pero exige confirmación explícita y las marca, para que la decisión de tolerarlas o prohibirlas se tome con datos.

## 8. Decisiones y trade-offs

| Decisión | Alternativa descartada | Por qué |
|---|---|---|
| Reglas RC1–RC10 **deterministas** en código; el modelo solo orquesta y explica | Que el modelo evalúe las reglas leyendo los maestros | Auditables, reproducibles y probables sin modelo (`demo.ts`); evita que el modelo "arregle" un monto. |
| Las herramientas **releen fixtures** y recalculan el payload; `oc_crear` rechaza un payload que no coincida | Confiar en el `paquete`/`payload` que manda el modelo | Riesgo del PRD: el modelo podría alterar montos. Los argumentos se aceptan por contrato pero la fuente de verdad son los archivos. |
| Confirmación por **mensaje del usuario** registrada en el servidor | Botón que ejecuta la herramienta directamente (versión inicial preparada antes de la prueba) | CA3 pide que el turno termine con pregunta y se proceda con el siguiente mensaje; el registro en servidor impide que el modelo se auto-confirme. |
| OC por el **valor de la solicitud** (aprobado) aunque la cotización difiera; la diferencia queda como excepción RC5 | Emitir por el valor de la cotización | El aprobador aprobó el valor de la solicitud ("aprobado por 25 millones"); cambiarlo rompería RC3 sin nueva aprobación. |
| Sesiones **en memoria** | Archivo o base de datos | El PRD lo permite; simplicidad. Un redeploy borra conversaciones (el chat lo informa claramente). |
| Gemini tier gratuito con fallback de modelos y rotación de keys | Un solo modelo pago | Costo cero para la prueba y resiliencia ante 503/429; el adaptador permite cambiar a Claude sin tocar el ciclo. |

### Dependencias y por qué

| Dependencia | Para qué / alternativa descartada |
|---|---|
| `zod` | Obligatorio por el PRD: esquemas de argumentos de herramientas, del paquete/payload y validación antes de ejecutar. |
| `hono + @hono/node-server` | Servidor HTTP mínimo (≈ 15 kB), tipado, con middleware para el código de acceso y límites; corre igual en Node y Bun. Descartado Express (más pesado, sin tipos nativos) y Next.js (innecesario para una API + HTML plano). |
| `@google/genai` | SDK oficial de Gemini (proveedor por defecto, tier gratuito): function calling y manejo de errores tipados (429/503) para rotar keys y modelos. |
| `@anthropic-ai/sdk` | SDK oficial de Claude, proveedor alternativo seleccionable; demuestra que el adaptador `src/llm/` desacopla el proveedor del ciclo. |
| `tsx + typescript` | Ejecutar TypeScript sin paso de compilación (`npm run dev`, `npm run demo`) y `tsc --noEmit` para verificar tipos en modo estricto. |
| `pdf-lib` | Generar `aprobacion.pdf` (HU-4 P1) sin dependencias nativas ni navegador. |

Sin base de datos ni frameworks de agentes: el ciclo del agente son ~150 líneas propias en `src/core/agent.ts`, para poder explicar cada línea.

## 9. Supuestos

- `fecha_solicitud` y fechas de factura/aprobación se comparan por **día** (se ignora la hora y la zona).
- RC2: "Aprobado" se busca como palabra completa, sin distinguir mayúsculas ("Aprobado desde comercial…" cuenta como aprobación; la autoridad la decide el maestro).
- RC3 cuando el aprobador no pertenece al centro: además de RC2 se reporta si **ningún** aprobador del centro tiene tope suficiente (útil para la acción sugerida).
- Unidad de la posición: `H` si la descripción habla de horas, `MES` solo si se compra por mes ("mensual", "por mes"); en otro caso `UN`. "Vigencia 12 meses" no implica unidad MES.
- Una sola posición por OC (las solicitudes traen un ítem). La descripción se recorta a 40 caracteres y la trazabilidad lo indica.
- La evidencia `sha256` se calcula sobre encabezados + cuerpo del correo de aprobación (sin la línea del hash).
- Se generan evidencia y trazabilidad aunque luego el usuario no confirme (son artefactos de revisión, no la OC).

## 10. Cobertura

| HU | Estado | Notas / qué falta para producción |
|---|---|---|
| HU-1 Leer paquete | ✅ Hecho | Adjuntos ausentes → `null` + `faltantes`. Falta: leer `.xlsx`/PDF reales (P1, `oc_leer_excel` no implementada). |
| HU-2 Validar | ✅ Hecho | RC1–RC10 con acción sugerida. Producción: maestros en vivo desde SAP. |
| HU-3 Payload | ✅ Hecho | Zod del esquema 7.4 + `out/<caso>/trazabilidad.json`. |
| HU-4 Evidencia | ✅ Hecho (P0 + P1) | `aprobacion.txt` + `aprobacion.pdf` con sha256. Producción: adjuntar a la OC en SAP (GOS). |
| HU-5 Crear OC | ✅ Hecho | Secuencial desde 4500000001, idempotente, `out/control.csv` por intento. |
| HU-6 Errores | ✅ Hecho | `{ ok:false, error }` legible; un caso malo no detiene el siguiente (demo con `sol-999`). |
| Front / API / CA1–CA5 | ✅ Hecho | Tool calls visibles, confirmación resaltada, `/api/sessions/:id`, topes configurables. |
| Bonus `modulo/` | ✅ Hecho | Ver `modulo/` (mismas piezas que usa la app). |

**Para producción falta:** adaptador SAP real, SSO y roles (hoy: código de acceso + límites), persistencia de sesiones, maestros en vivo, lectura de adjuntos binarios, observabilidad (trazas por solicitud) y CI que ejecute `demo.ts`.

## 11. Uso de IA

- **Asistente usado:** Claude Code (modelo Claude Opus 5.5) como par de programación durante todo el desarrollo.
- **Revisión independiente:** Antigravity (agente de IA de Google) para auditar la calidad del código y el cumplimiento frente al PRD, por separado del asistente que construyó: ejecutó typecheck, `demo.ts`, revisión de fixtures, historial Git y pruebas contra el link desplegado. Sus hallazgos se verificaron uno a uno; los válidos se corrigieron (confirmación explícita más estricta, registro de intentos bloqueados/pendientes en `control.csv`, `derivados` reales, casos borde, justificación de dependencias) y quedan en el historial de commits.
- **Antes de la prueba** (con los PDF de instrucciones entregados previamente, sin PRD ni fixtures): se preparó una base propia del agente (ciclo del agente, adaptadores Gemini/Claude, chat, despliegue en Railway, protección con código de acceso). El historial de commits lo muestra.
- **Durante las 2 horas** (desde el commit "Inicio de la prueba (16:00)"): con la IA se adaptó todo al PRD real: contrato de herramientas `oc_*`, reglas RC1–RC10, payload 7.4, trazabilidad, evidencia, control.csv, confirmación CA3, estructura `src/llm` / `src/sap` / `src/knowledge`, demo.ts, esta documentación y el módulo bonus.
- **Qué se descartó de lo propuesto:** (1) la confirmación por botón que ejecutaba la herramienta directamente (no cumple CA3) → se cambió a confirmación por mensaje con registro en servidor; (2) 18 controles genéricos de la base preparada → reemplazados por exactamente RC1–RC10 del PRD; (3) detectar la unidad `MES` por la palabra "meses" (daba `MES` en las licencias de sol-001) → se restringió a compras mensuales; (4) confiar en el payload enviado por el modelo → se recalcula y se compara.
- **Verificación humana:** cada resultado se contrastó con los fixtures (`demo.ts`) y con conversaciones reales contra Gemini.

## 12. Riesgos de producción y mitigación

| Riesgo | Mitigación |
|---|---|
| El modelo altera un monto o inventa un dato | Valores solo desde herramientas (CA2); `oc_crear` recalcula y rechaza payloads alterados; prompt lo prohíbe. |
| El modelo se auto-confirma | Confirmación registrada en servidor solo desde mensajes del usuario. |
| Prompt injection en correos/cotizaciones | Documentos tratados como datos; las decisiones las toman reglas en código, no el texto del documento. |
| Abuso del link / gasto de la clave | Código de acceso, límite de mensajes por IP y global, tope de iteraciones y de tokens por sesión; la clave solo en variables del servidor. |
| Conexión SAP no viable | Plan B (OC lista para pegar / carga masiva) — sección 6. |
| Duplicados por reintentos | Idempotencia por `solicitud_id` en SAP y en tabla propia. |
| Maestros desactualizados | En producción se consultan en SAP en tiempo real (`consultarProveedor`). |
| Datos sensibles en un LLM de tier gratuito | Tier pago / Vertex AI o Claude con acuerdo empresarial; no enviar más datos de los necesarios. |
| Sesiones en memoria se pierden en un redeploy | Persistir sesiones (Redis/Postgres); hoy el chat avisa y no ejecuta nada a medias. |
