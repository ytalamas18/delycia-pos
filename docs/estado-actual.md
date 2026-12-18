# Estado actual de la app — 02/11/2026

194 tests pasando (`npm test`), lint y typecheck limpios. Último trabajo: **mejoras v2** (`docs/spec-mejoras-v2.md`).
Antes: usuarios y roles; compras, inventario y recetas (fases 1 a 6, `docs/spec-compras-inventario.md`).

## Mejoras v2 (02-03/11/2026) — desplegado el 02/11 (alivios: 03/11)

1. **Envío automático a cocina:** Guardar y Cobrar envían lo pendiente (Cobrar, antes de abrir la ventana de
   cobro). Sin botón "Enviar a cocina" en el POS ni en "cobrada"; queda solo en "Pagadas, esperando cocina" para
   órdenes viejas con algo sin enviar.
2. **Retiros de efectivo:** botón en la barra superior (permiso `cash.withdraw`, Caja y Admin; migración
   `retiros_de_efectivo` lo agrega al rol Caja). Monto + motivo, anulable con motivo el mismo día. Cierre (pantalla,
   resumen, PDF y 80 mm): sección Retiros, resta del esperado.
3. **Pagos a proveedores:** cuenta de origen (por defecto según método) y n° de comprobante. El cierre resta lo
   que salió de la cuenta Efectivo. Migración `pagos_cuenta_y_referencia` completa los pagos existentes.
4. **Reporte "Pagos a proveedores"** (Reportes → Compras) con filtros método/cuenta, totales y anulados aparte; PDF/Excel.
5. **Libro de caja y bancos** (`/caja-bancos`, solo Admin): Efectivo / Banco / ATC-PeYa con saldo acumulado,
   traspasos con comisión automática, saldos iniciales y diferencia de arqueo; PDF/Excel. Migración `libro_caja_bancos`.
6. **Alivios y depósitos:** el retiro puede ser "Alivio" (quién se lleva la plata) o "Retiro del dueño". Los alivios
   pasan a la cuenta "Por depositar"; Admin registra el depósito marcando los alivios que cubre (diferencia con
   motivo). Migración `alivios_y_depositos`.
7. **Compra en efectivo desde caja** (reemplaza "Retiro del dueño") y **cambiar platos** de una orden por pagar
   mientras cocina no los marque listos (aviso "PLATO CAMBIADO" en cocina). Migración `compra_caja_y_editar_platos`.
- 03/11: el deploy falló por **disco lleno** en la EC2 (imágenes viejas de cada despliegue); `deploy.sh` ahora las
  limpia antes de bajar las nuevas (98 % → 35 %). Producción no se cayó.
- 05/11: **buscador de ítems** (`components/ui/search-select.tsx`: escribir para filtrar, sin tildes ni mayúsculas,
  flechas + Enter) en Nueva compra, Compra en efectivo, receta, ingreso a inventario y salida rápida.
- 05/11 (en rama, **sin desplegar** a pedido de Yasser): ítem **"Refrigerio"** pide "¿Qué se compró?" (obligatorio)
  en Nueva compra y Compra en efectivo; se guarda en `PurchaseLine.detail` y se ve como "Refrigerio: …" en el
  detalle, la lista de compras, el reporte de pagos y el libro. Migración `detalle_linea_compra`.
- 05/11 (en rama, **sin desplegar**): Reportes → **Compras** trae la tabla **Detalle** (fecha, compra #, proveedor,
  ítem + aclaración, cantidad y total; una fila por ítem de cada compra) en pantalla, Excel y PDF.
- 17/12: **horario de la EC2** (`infra/terraform/scheduler.tf`): se apaga 00:30 y se prende 15:00 (La Paz). El export a
  cerebro pasa de 01:00 a 00:10. Falta: `terraform apply` (Yasser, desde su PC) y correr una vez Actions → "Setup agente"
  para reinstalar el timer del export.
- **Pendiente en producción:** cargar los saldos iniciales de Efectivo, Banco y ATC/PeYa (Admin → Caja y bancos).
- Pendiente de decidir: traspasos **hacia** Efectivo (hoy bloqueados); dar el libro a otro rol (Harumi) desde Roles.

## Usuarios y roles (30/10/2026) — listo en código, falta desplegar

- Admin/Caja/Cocina pasan a ser **roles**; los usuarios son personas con nombre completo, usuario (único, sin
  mayúsculas), PIN y un rol. Pantallas `/usuarios` (crear, editar, cambiar rol, resetear PIN, desactivar) y
  `/usuarios/roles` (crear, renombrar, desactivar, permisos con casillas agrupados por pantalla). Permiso
  `users.manage` (solo Admin por defecto). El cambio de PIN salió de Ajustes.
- Permisos en `core/auth/permissions.ts` (catálogo). `sales.sell` se dividió en POS, cobrar, descuento, anular,
  autorizar anulaciones, historial, cuentas por cobrar y mensajes a cocina; `inventory.manage` en ver, ingreso y
  conteo. Los roles de sistema quedan con lo mismo que podían hacer antes.
- Login con usuario + PIN, error genérico, bloqueo por usuario. Anular desde Caja pide **usuario y PIN** de quien
  autoriza (cualquier rol con "Autorizar anulaciones").
- La sesión se valida contra la base en cada request: desactivar, cambiar rol/permisos o resetear el PIN aplica al
  instante (corrige "cambiar un PIN no cierra las sesiones").
- Migración `usuarios_y_roles` solo agrega: los 3 usuarios quedan `admin`/`caja`/`cocina` con su mismo PIN e id
  (historial intacto). Probado: base creada con el código anterior → migración → login con los PIN de siempre.
- **Al desplegar:** todos tienen que volver a entrar una vez (las cookies viejas no traen la versión de sesión) y
  ahora escriben su usuario. Hacer respaldo antes.
- Pendiente para después: borrar la columna vieja `User.role` (enum `LegacyRole`) cuando producción esté estable.

## En curso: compras, inventario y recetas (`docs/spec-compras-inventario.md`)

- ✅ **Fase 1 (código):** migración `tipos_de_item` (solo agrega; todo queda Normal sin stock), Catálogo con tipo,
  unidad base, check de stock, stock mínimo, último costo, presentaciones de compra y filtro por tipo. El POS
  solo muestra Normal y Preparado. Clasificación aprobada (menú v3: platos → Preparado, bebidas → Normal con stock). Pendiente: backup de producción confirmado antes de desplegar.
- ✅ **Fase 2:** recetas (pestaña "Receta y costo" del ítem): Preparado con condición Siempre / Solo para llevar /
  Solo comer aquí, costo y margen para cada caso; Ingrediente con receta de referencia y rendimiento; lo que
  descuenta cada modificador (con "copiar a todos"). Catálogo marca "Sin receta" en Preparados sin receta.
- ✅ **Fase 3:** módulo `purchases` (`/compras`, solo Admin): proveedores, compra con comprobante y líneas
  (presentación o unidad compatible → unidad base, costo unitario, actualiza último costo), contado / crédito /
  pago parcial con vencimiento, abonos (sin sobrepago, estado Pendiente/Parcial/Pagada, anular con motivo), anular
  compra (exige anular antes los pagos; emite `purchase.cancelled`). Cierre de caja: "Pagos a proveedores"; el
  efectivo resta del esperado (pantalla, PDF y 80 mm).
- ✅ **Fase 4:** módulo `inventory`: kárdex (`StockMovement`, stock = suma), descuento por ventas con el primer
  evento (`order.sent_to_kitchen` u `order.paid`, idempotente por `orderItemId`; PEYA = para llevar; receta +
  modificadores; ignora lo sin stock) y reversa al anular ítem/orden; compras suman y su anulación revierte;
  ingreso a inventario (costo de la receta o escrito); conteo físico (ajuste); salida rápida (Caja y Admin);
  aviso "Stock: N bajo mínimo / en negativo" en la cabecera (Admin); no se cambia la unidad de un ítem con
  movimientos (guarda en `core/hooks/product-guards`).
- ✅ **Fase 5:** Catálogo → "Carga rápida": tabla editable + importar .xlsx/.csv (plantilla descargable con
  ejemplos e instrucciones). Todo o nada con errores por fila; crea categorías que falten; el inventario inicial
  entra al kárdex como "Inventario inicial" (evento `catalog.items_imported`).
- ✅ **Fase 6:** Reportes agrupados (Ventas / Inventario / Compras): stock actual y stock bajo (filtros tipo y
  categoría, valorizado), kárdex por ítem con saldo, mermas y ajustes (valor perdido), compras (por proveedor y
  por ítem) y cuentas por pagar (vencidas resaltadas, abonos, por proveedor). Todos con PDF/Excel.
- **Todas las fases de la spec están listas.** Falta desplegar en la EC2 (con backup antes) y probar con datos reales.

## Hecho

Catálogo (CRUD, modificadores, modificador a toda una categoría) · login con usuario + PIN, roles y permisos · pantalla de venta
(canal Local/PEYA, comer aquí/para llevar por ítem, mesa y cliente) · envío a cocina solo de ítems nuevos y
adicionales · KDS en tiempo real (alarma ~6 s, deshacer, imprimir comanda 80 mm, "lista" = entregada) ·
mensajes caja→cocina con "visto" · cobro (descuento, vuelto, pago mixto, ticket 80 mm) · cuentas por cobrar
con abonos · historial con filtros y detalle · apertura de caja (no editable) · cierre con arqueo
efectivo/QR/tarjeta, PDF, CSV y 80 mm · menú real (55 productos) con actualizaciones versionadas ·
**anulaciones** de ítem u orden (motivo obligatorio, usuario y PIN de quien autoriza, aviso en cocina hasta "Entendido",
pagos devueltos, aparte en historial y cierre) · **tema claro/oscuro** por dispositivo (POS claro, Cocina oscuro) ·
**Reportes** (solo Admin): ventas por canal = medio de pago (por día, totales, barras) y productos vendidos
(filtro por categoría, orden por cantidad o monto), **Anulaciones** (detalle, por motivo) y **Cuentas por
cobrar** (por cliente, estado, saldo y método de pago), con atajos Hoy/Ayer/7 días/Este mes; "Dinero cobrado"
(ventas sin fiado + abonos) separado de la venta · **Exportar PDF/Excel** en todos los reportes y el Historial ·
cocina: anulada queda a la vista hasta "Entendido" y luego pasa a Recientes con hora y motivo.

## Pendiente (app)

1. ✅ Anulaciones. Pendiente de decidir: anular una orden cobrada de un día anterior (hoy se bloquea porque esa
   caja ya cerró; haría falta registrar la devolución en la caja del día en que se hace).
2. ✅ Seguridad de login: PIN fuera del repo, usuario + PIN, reseteo en Usuarios (cierra las sesiones abiertas),
   bloqueo tras 5 fallos. Sin HTTPS por decisión.
3. **Respaldo** automático de la base.
4. Precios de **Extra cheddar** y **Extra mozzarella** (Yasser los carga con "+ Modificador a todos").
5. Renombrar "Hamburguesa Onion Doble/Triple" → lo hace Yasser desde Catálogo.
6. ✅ Reportes (ventas, productos, anulaciones, fiados) con exportación. Faltan: tiempos de cocina; luego
   inventario, costos/recetas, clientes (hoy el cliente del fiado es el nombre escrito, sin teléfono).
7. Prueba piloto en el local (impresora 80 mm real, tablet de cocina, sonido, IP fija, firewall). La app ya corre
   en la EC2 de prueba (ver `docs/infra.md`).

## Bugs / limitaciones conocidas

- Inventario: un ítem vendido sin receta no deja movimientos; si después se le carga receta antes de cobrar, descuenta
  al cobrar. Los modificadores se buscan por nombre (la orden guarda solo el nombre).
- Fiados en Reportes: antes no se aplicaban los filtros Estado/Cliente al abrir el link (la página no los pasaba);
  corregido el 24/10.

- Una orden cobrada solo se anula el mismo día; un fiado con abonos no se puede anular.
- Reportes: un pago mixto cuenta en cada canal usado (el total del día cuenta la orden una vez); productos
  agrupados por la **categoría actual** y montos antes del descuento de la orden (igual que el cierre).
- Fiados: el cliente se identifica por el nombre escrito (se agrupa sin mayúsculas/tildes/espacios); dos
  personas con el mismo nombre se juntan. Sin teléfono (decisión de Yasser).
- Exportes: el PDF usa fuentes estándar (Latin-1): emojis u otros símbolos salen como "?".
- El tema se guarda en el navegador: si se borran los datos del navegador vuelve al de por defecto.
- La apertura de caja no se puede corregir ni por Admin (decisión de Yasser); un error requiere tocar la base.
- Cuentas por cobrar agrupadas por **texto** del nombre (no hay entidad Cliente).
- El reporte de productos agrupa por la **categoría actual** del producto (si se renombra/mueve, cambia el
  agrupado histórico) y muestra montos **antes** del descuento de la orden.
- `removeExampleCatalog` borra en cada arranque cualquier producto cuyo nombre termine en "(ejemplo)".
- Sonidos (Web Audio) e impresión 80 mm no probados en dispositivos reales.
- Aviso de hidratación en `/historial` solo aparece con Playwright (inyecta `caret-color` en el input de fecha).

## Deuda técnica

- Hub SSE en memoria → no escala a más de una instancia (cambiar a Postgres `LISTEN/NOTIFY` si hiciera falta).
- `TicketStatus.DELIVERED` quedó solo por compatibilidad (READY es el final).
- `OrderItem.productId` sin FK (a propósito, por los snapshots); no hay borrado real de productos en la UI.
- Los scripts E2E de Playwright usados en las pruebas viven fuera del repo: falta suite E2E versionada.
- No hay tests de componentes UI.
- `.npmrc` con `legacy-peer-deps` por un bug de npm 10.9.
- Algunos commits intermedios pueden no compilar solos (cambios repartidos en varios commits).
- Componentes shadcn escritos a mano (el registry estaba bloqueado); `components.json` queda listo para `npx shadcn add` cuando haya acceso.
