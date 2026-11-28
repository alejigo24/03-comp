// Genera fixtures SIMULADOS del reto 3 (solo para preparación; se reemplazan por los oficiales).
const fs = require("fs");
const S = "fixtures/reto-03/solicitudes";
const w = (id, f, d) => { fs.mkdirSync(`${S}/${id}`, { recursive: true }); fs.writeFileSync(`${S}/${id}/${f}`, typeof d === "string" ? d : JSON.stringify(d, null, 2)); };
const fmt = (n) => n.toLocaleString("es-CO");
function cot({ prov, nit, num, fecha, validez, items, iva, cond }) {
  const sub = items.reduce((a, i) => a + i.cantidad * i.valor_unitario, 0), iv = Math.round(sub * iva), tot = sub + iv;
  return `COTIZACIÓN No. ${num}
${prov}
NIT: ${nit}
Fecha: ${fecha}
Validez de la oferta: ${validez} días

Cliente: Periferia IT Group S.A.S.

ITEM | DESCRIPCIÓN | CANT | VALOR UNITARIO | VALOR TOTAL
${items.map((i, k) => `${k + 1} | ${i.descripcion} | ${i.cantidad} | $ ${fmt(i.valor_unitario)} | $ ${fmt(i.cantidad * i.valor_unitario)}`).join("\n")}

Subtotal: $ ${fmt(sub)}
IVA (${Math.round(iva * 100)}%): $ ${fmt(iv)}
TOTAL: $ ${fmt(tot)}

Condiciones de pago: ${cond}
`;
}
const P = "@periferiaitgroup.com";
const cases = [
  { id: "sol-001", desc: "Caso feliz → OC creada",
    correo: { de: "juan.perez" + P, para: "compras" + P, asunto: "Solicitud de compra - Portátiles equipo desarrollo", fecha: "2026-05-12T09:14:00-05:00", adjuntos: ["solicitud.json", "cotizacion.pdf", "aprobacion.msg"] },
    sol: { id: "sol-001", solicitante: { nombre: "Juan Pérez", email: "juan.perez" + P }, fecha_solicitud: "2026-05-12", centro_costo: "CC-1010", subarea: "Desarrollo", proveedor: { nit: "900123456-7", nombre: "Tecnología Andina S.A.S." }, condicion_pago: "N30", indicador_iva: "I1", moneda: "COP", items: [{ descripcion: "Portátil Dell Latitude 5450 i7 16GB", cantidad: 3, valor_unitario: 4200000 }], justificacion: "Renovación de equipos para nuevos desarrolladores" },
    cot: { prov: "Tecnología Andina S.A.S.", nit: "900.123.456-7", num: "TA-2026-0412", fecha: "2026-05-08", validez: 30, items: [{ descripcion: "Portátil Dell Latitude 5450 i7 16GB", cantidad: 3, valor_unitario: 4200000 }], iva: 0.19, cond: "30 días" },
    apr: { aprobador: { nombre: "Laura Méndez", email: "laura.mendez" + P }, fecha: "2026-05-12T11:02:00-05:00", decision: "APROBADO", monto_aprobado: 14994000, centro_costo: "CC-1010", comentario: "Aprobado, presupuesto Q2" } },
  { id: "sol-002", desc: "Monto supera tope del líder → escalar",
    correo: { de: "maria.lopez" + P, para: "compras" + P, asunto: "Compra licencias anuales", fecha: "2026-05-14T15:40:00-05:00", adjuntos: ["solicitud.json", "cotizacion.pdf", "aprobacion.msg"] },
    sol: { id: "sol-002", solicitante: { nombre: "María López", email: "maria.lopez" + P }, fecha_solicitud: "2026-05-14", centro_costo: "CC-1010", subarea: "Infraestructura", proveedor: { nit: "900777888-2", nombre: "Licencias y Software S.A.S." }, condicion_pago: "N30", indicador_iva: "I1", moneda: "COP", items: [{ descripcion: "Licencia anual suite ofimática", cantidad: 120, valor_unitario: 210000 }, { descripcion: "Licencia anual antivirus corporativo", cantidad: 120, valor_unitario: 45000 }], justificacion: "Renovación anual de licenciamiento" },
    cot: { prov: "Licencias y Software S.A.S.", nit: "900777888-2", num: "LS-5531", fecha: "2026-05-10", validez: 15, items: [{ descripcion: "Licencia anual suite ofimática", cantidad: 120, valor_unitario: 210000 }, { descripcion: "Licencia anual antivirus corporativo", cantidad: 120, valor_unitario: 45000 }], iva: 0.19, cond: "Neto 30 días" },
    apr: { aprobador: { nombre: "Laura Méndez", email: "laura.mendez" + P }, fecha: "2026-05-14T17:00:00-05:00", decision: "APROBADO", monto_aprobado: 36414000, centro_costo: "CC-1010", comentario: "OK" } },
  { id: "sol-003", desc: "Proveedor bloqueado → rechazo",
    correo: { de: "pedro.ruiz" + P, para: "compras" + P, asunto: "Consultoría migración cloud", fecha: "2026-05-18T08:05:00-05:00", adjuntos: ["solicitud.json", "cotizacion.pdf", "aprobacion.msg"] },
    sol: { id: "sol-003", solicitante: { nombre: "Pedro Ruiz", email: "pedro.ruiz" + P }, fecha_solicitud: "2026-05-18", centro_costo: "CC-1010", subarea: "Infraestructura", proveedor: { nit: "901555222-3", nombre: "Consultores Cloud Partners S.A.S." }, condicion_pago: "N30", indicador_iva: "I1", moneda: "COP", items: [{ descripcion: "Consultoría migración a nube (80 horas)", cantidad: 80, valor_unitario: 150000 }], justificacion: "Proyecto de migración" },
    cot: { prov: "Consultores Cloud Partners S.A.S.", nit: "901555222-3", num: "CCP-099", fecha: "2026-05-15", validez: 30, items: [{ descripcion: "Consultoría migración a nube (80 horas)", cantidad: 80, valor_unitario: 150000 }], iva: 0.19, cond: "30 días" },
    apr: { aprobador: { nombre: "Laura Méndez", email: "laura.mendez" + P }, fecha: "2026-05-18T10:00:00-05:00", decision: "APROBADO", monto_aprobado: 14280000, centro_costo: "CC-1010" } },
  { id: "sol-004", desc: "Cotización inconsistente (precio unitario e IVA distintos) → revisión",
    correo: { de: "sofia.vargas" + P, para: "compras" + P, asunto: "Papelería y suministros", fecha: "2026-05-20T10:30:00-05:00", adjuntos: ["solicitud.json", "cotizacion.pdf", "aprobacion.msg"] },
    sol: { id: "sol-004", solicitante: { nombre: "Sofía Vargas", email: "sofia.vargas" + P }, fecha_solicitud: "2026-05-20", centro_costo: "CC-3030", subarea: "Servicios Generales", proveedor: { nit: "830987654-1", nombre: "Suministros de Oficina Bogotá Ltda." }, condicion_pago: "N15", indicador_iva: "I5", moneda: "COP", items: [{ descripcion: "Resma papel carta", cantidad: 100, valor_unitario: 18000 }, { descripcion: "Tóner impresora HP 58A", cantidad: 10, valor_unitario: 260000 }], justificacion: "Abastecimiento trimestral" },
    cot: { prov: "Suministros de Oficina Bogotá Ltda.", nit: "830987654-1", num: "SOB-7781", fecha: "2026-05-19", validez: 10, items: [{ descripcion: "Resma papel carta", cantidad: 100, valor_unitario: 18000 }, { descripcion: "Tóner impresora HP 58A", cantidad: 10, valor_unitario: 285000 }], iva: 0.19, cond: "15 días" },
    apr: { aprobador: { nombre: "Jorge Pardo", email: "jorge.pardo" + P }, fecha: "2026-05-20T12:00:00-05:00", decision: "APROBADO", monto_aprobado: 4620000, centro_costo: "CC-3030" } },
  { id: "sol-005", desc: "Compra retroactiva: factura anterior a solicitud y aprobación → desvío",
    correo: { de: "andrea.gomez" + P, para: "compras" + P, asunto: "URGENTE legalizar OC capacitación ya realizada", fecha: "2026-05-25T16:20:00-05:00", adjuntos: ["solicitud.json", "cotizacion.pdf", "aprobacion.msg", "factura.pdf"] },
    sol: { id: "sol-005", solicitante: { nombre: "Andrea Gómez", email: "andrea.gomez" + P }, fecha_solicitud: "2026-05-25", centro_costo: "CC-2020", subarea: "Formación", proveedor: { nit: "860111333-9", nombre: "Capacitaciones Empresariales S.A." }, condicion_pago: "N45", indicador_iva: "I0", moneda: "COP", items: [{ descripcion: "Taller liderazgo ágil (25 personas)", cantidad: 1, valor_unitario: 8500000 }], justificacion: "Capacitación líderes realizada el 5 de mayo" },
    cot: { prov: "Capacitaciones Empresariales S.A.", nit: "860111333-9", num: "CE-2026-31", fecha: "2026-04-20", validez: 30, items: [{ descripcion: "Taller liderazgo ágil (25 personas)", cantidad: 1, valor_unitario: 8500000 }], iva: 0, cond: "45 días" },
    apr: { aprobador: { nombre: "Carlos Rojas", email: "carlos.rojas" + P }, fecha: "2026-05-25T18:00:00-05:00", decision: "APROBADO", monto_aprobado: 8500000, centro_costo: "CC-2020", comentario: "Aprobado para legalizar" },
    fac: `FACTURA ELECTRÓNICA DE VENTA No. FE-88213
Capacitaciones Empresariales S.A.
NIT: 860.111.333-9
Fecha de expedición: 06/05/2026
Fecha de vencimiento: 20/06/2026
Adquiriente: Periferia IT Group S.A.S.

Descripción: Taller liderazgo ágil (25 personas) - realizado 05/05/2026
Subtotal: $ 8.500.000
IVA (0%): $ 0
TOTAL A PAGAR: $ 8.500.000
CUFE: 3f9a1c7e5b
` },
  { id: "sol-006", desc: "Correo externo, subárea inválida, aprobador no autorizado, condición de pago distinta → rechazo/revisión",
    correo: { de: "camilo.torres@gmail.com", para: "compras" + P, asunto: "Fwd: compra sillas ergonómicas", fecha: "2026-05-27T07:50:00-05:00", adjuntos: ["solicitud.json", "cotizacion.pdf", "aprobacion.msg"] },
    sol: { id: "sol-006", solicitante: { nombre: "Camilo Torres", email: "camilo.torres" + P }, fecha_solicitud: "2026-05-27", centro_costo: "CC-3030", subarea: "Bienestar", proveedor: { nit: "830987654-1", nombre: "Suministros de Oficina Bogotá Ltda." }, condicion_pago: "N00", indicador_iva: "I1", moneda: "COP", items: [{ descripcion: "Silla ergonómica ejecutiva", cantidad: 6, valor_unitario: 650000 }], justificacion: "Sillas para sala de trabajo" },
    cot: { prov: "Suministros de Oficina Bogotá Ltda.", nit: "830987654-1", num: "SOB-7802", fecha: "2026-05-26", validez: 10, items: [{ descripcion: "Silla ergonómica ejecutiva", cantidad: 6, valor_unitario: 650000 }], iva: 0.19, cond: "Contado" },
    apr: { aprobador: { nombre: "Sofía Vargas", email: "sofia.vargas" + P }, fecha: "2026-05-27T09:00:00-05:00", decision: "APROBADO", monto_aprobado: 4641000, centro_costo: "CC-3030", comentario: "Dale" } },
];
for (const c of cases) {
  w(c.id, "correo.json", c.correo); w(c.id, "solicitud.json", c.sol); w(c.id, "cotizacion.txt", cot(c.cot)); w(c.id, "aprobacion.json", c.apr);
  if (c.fac) w(c.id, "factura.txt", c.fac);
}
fs.writeFileSync("fixtures/reto-03/ESPERADO.md", "# Fixtures SIMULADOS (preparación)\n\n" + cases.map((c) => `- **${c.id}**: ${c.desc}`).join("\n") + "\n\nReemplazar por los fixtures oficiales el día de la prueba.\n");
console.log("ok");
