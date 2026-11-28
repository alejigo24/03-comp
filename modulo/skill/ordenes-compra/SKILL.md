---
name: ordenes-compra
description: Conocimiento del proceso de órdenes de compra de Periferia (reglas de control RC1–RC10, datos SAP, OC retroactivas). Úsalo al validar o crear una OC.
---

# Proceso de órdenes de compra — conocimiento

## Qué llega
Cada compra llega por correo a Compras con tres piezas: la **solicitud** (Excel), la **cotización** del proveedor y el **correo de aprobación** del líder. A veces llega también la **factura** (señal de compra retroactiva).

## Actores
- **Solicitante**: pide la compra. **Líder aprobador**: aprueba por correo con la palabra "Aprobado".
- **Analista administrativa**: crea la OC en SAP (usuaria del agente).
- **Contabilidad / Auditoría**: consume `out/control.csv`.

## Reglas de control (PRD 7.3)
| Regla | Qué verifica | Tipo |
|---|---|---|
| RC1 | Proveedor existe en el maestro (por NIT; sin NIT, por nombre) y está activo | Bloqueo |
| RC2 | Aprobación existe, dice "Aprobado" y viene de un aprobador del centro de costo | Bloqueo |
| RC3 | Valor total ≤ tope del aprobador en ese centro | Bloqueo |
| RC4 | La subárea pertenece al centro de costo | Bloqueo |
| RC5 | Cotización vs solicitud: diferencia ≤ 2 % (sin cotización → confirmar) | Confirmación |
| RC6 | Indicador de IVA ausente → se toma el del proveedor y se confirma | Confirmación + derivado |
| RC7 | Condiciones de pago ausentes → se toman del proveedor | Derivado (informativo) |
| RC8 | Factura con fecha anterior a la solicitud → OC retroactiva | Confirmación + registro |
| RC9 | Fecha de aprobación ≥ fecha de solicitud | Confirmación |
| RC10 | cantidad × valor unitario = valor total (± 1) | Bloqueo |

## Acciones sugeridas típicas
- Proveedor inexistente/inactivo → pedir a Compras crear o reactivar el proveedor (RUT, certificación bancaria).
- Aprobador sin autoridad o sin tope → pedir la aprobación al aprobador correcto del centro o escalar.
- Diferencia de cotización → confirmar con el solicitante cuál valor rige; la OC se emite por el valor **aprobado en la solicitud**, y la excepción queda registrada.

## SAP
- Sociedad y organización de compras: **1000**. Texto breve de posición: **máx. 40 caracteres**.
- Unidades: `UN` (unidades), `H` (horas), `MES` (meses).
- Indicadores de IVA: C0 (excluido), C1 (19 %), C2 (5 %). Condiciones de pago: Z000, Z015, Z030, Z060.
- Las OC se numeran desde 4500000001. Crear dos veces la misma solicitud devuelve el número existente.

## OC retroactivas
Una OC es retroactiva cuando la factura es anterior a la solicitud: la compra se hizo sin cotización/aprobación previa y la OC solo "legaliza". La dirección quiere **medir** este desvío: el agente no las rechaza, las crea con confirmación y las marca `retroactiva = true` en `out/control.csv`.
