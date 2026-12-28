# Sistema de producción y logística de Nata & Schlott

## Iniciar

Requiere Python 3.10 o superior; no hay nada más que instalar. Haz doble clic en `iniciar.bat`, o ejecuta:

```bash
python app.py
```

Abre http://localhost:8080. La primera vez se crea la cuenta del administrador.

## Datos

- Todo se guarda en `nata_schlott.db`. En este equipo el programa está en OneDrive y la base de datos **fuera de OneDrive**, en `%USERPROFILE%\Datos Nata Schlott\nata_schlott.db`: `iniciar.bat` la indica con `NS_DB` y no arranca si no la encuentra. OneDrive puede dañar una base SQLite si la sincroniza con el sistema abierto. Sin `NS_DB`, la base se busca junto a `app.py`.
- Para respaldar, usa **Configuración → Respaldo** o copia ese archivo y sus acompañantes `-wal` y `-shm` con el sistema detenido. Los respaldos de `vaciar_datos` quedan en la carpeta `respaldos`, junto al programa.
- Para quitar los datos de ejemplo y conservar usuarios e IVA, cierra el sistema y ejecuta `vaciar_datos.bat`. Pide confirmación y guarda antes un respaldo en la carpeta `respaldos`. También conserva el logo, los perfiles, las categorías, las unidades y los motivos de merma.
- Para partir de cero por completo, detén el sistema y borra esos archivos.

## Impresora térmica (Xprinter XP-80)

- **Mantenimiento → Configuración de impresoras**: papel (80 o 58 mm), tamaño de letra, negrita, copias, espacio al final y ajuste lateral, con vista previa, **Imprimir prueba** y los pasos para Windows 10 y 11. Se guarda en cada computador (`localStorage`, clave `ns_impresora`). La impresora se elige en la ventana de impresión: el navegador no permite que la página la escoja.
- En **Ver guía**, el botón **Imprimir en térmica (80 mm)** imprime la guía en formato ticket: 80 mm de ancho, el largo justo, solo texto negro.
- **Impresión directa, sin la ventana de Chrome:** ejecuta una vez `acceso_directo_impresion.bat`. Crea en el Escritorio el acceso **"Sistema Nata y Schlott (imprime directo)"**, que abre `abrir_impresion_directa.bat`:
  - inicia el sistema si no está abierto;
  - lo abre en una ventana propia de Chrome con `--kiosk-printing` y un perfil aparte (`%LocalAppData%\Sistema-Nata-Schlott-Chrome`). La primera vez hay que ingresar con usuario y clave.
- Esa ventana imprime **todo** directo en la **impresora predeterminada de Windows**: deja la XP-80 como predeterminada. Para imprimir en hoja carta (compras, reportes), usa `iniciar.bat` o el Chrome normal, que sí muestran la ventana de impresión.

## Uso desde otros equipos

`NS_HOST=0.0.0.0` lo abre a la red local y `NS_PORT` cambia el puerto. El sistema no incluye HTTPS: para usarlo desde internet, publícalo detrás de un proxy con HTTPS y define `NS_CLAVE_INSTALACION` para proteger el primer inicio.

## Publicar en Render

`render.yaml` crea el servicio, un disco para la base de datos y la clave de instalación. Sube a un repositorio privado de GitHub solo el contenido de `publicar_en_github` (nunca `nata_schlott.db` ni `respaldos`) y crea un Blueprint en Render desde ese repositorio. La clave queda en las variables de entorno del servicio. Descarga respaldos desde **Configuración → Respaldo**.

## Unidad de receta de los insumos de punto de venta

Los insumos de punto de venta (café, leches, azúcar…) también pueden tener **Unidad en recetas** (*Artículos → Puntos de
venta → Editar*). Ej.: el café se compra en kg y la receta se escribe en g (1 kg = 1000 g). Esa unidad la usa el **POS**
para sus recetas de venta: `GET /api/pos/articulos` entrega `unidad_receta` y `factor_receta` (solo los insumos de punto de
venta; los demás van con su unidad y factor 1). `GET /api/pos/stock` y `GET /api/pos/movimientos` también los entregan: el POS cuenta su toma de
inventario en esa unidad y envía el conteo convertido. El stock, los consumos y los inventarios del sistema siguen en la
unidad del artículo (kg).

## Fecha y hora

Las fechas y horas (movimientos, compras, despachos, inventarios, informes y la fecha "hoy" que se propone) se registran
según la **zona horaria del dispositivo** que se usa: el navegador la manda en cada solicitud (`X-Zona-Horaria`, ej.
`America/Santiago`, y `X-Zona-Offset`, la diferencia con UTC en minutos, como respaldo). El POS manda la zona de la tienda
al informar ventas, cambios, transferencias e inventarios. Así no importa en qué país esté el servidor (Render está en
EE.UU.). Si un equipo tiene mal la hora o la zona, lo que registre queda con esa hora: conviene dejar la fecha y hora del
equipo en "automática". Las tareas sin dispositivo usan la zona del último que se conectó; sin ninguno, `America/Santiago`.

Lo que llega del POS (ventas, cambios, anulaciones, recepciones de guías, transferencias e inventarios) trae su
**fecha y hora de la tienda** (`fecha_hora`, `AAAA-MM-DD HH:MM:SS`): los movimientos quedan con la hora en que ocurrió en la
tienda, no con la hora en que llegó al sistema (por ejemplo, una venta hecha sin internet que se envía después).
Si no viene (POS antiguo), se usa la fecha del documento con la hora actual.

## Reglas de negocio

- Todo cambio de stock queda en el historial, y ningún saldo puede quedar negativo. La única excepción son las ventas del POS: ya se cobraron, así que descuentan aunque falte stock. El saldo de la tienda queda negativo hasta que llegue un despacho o se haga un inventario.
- **Códigos de artículos:** se asignan al crear y no se editan: `P` productos, `SP` subproductos, `IN` insumos, `IPV` insumos de puntos de venta e `IDA` desechables y aseo, con 4 dígitos correlativos. Parten desde el mayor existente de cada prefijo. Cambiar la clasificación de un artículo no cambia su código.
- **Categorías:** cada una es de productos, para productos y subproductos, o de no productos, para insumos, desechables y aseo e insumos de puntos de venta. Su tipo no se puede cambiar si tiene artículos.
- **Valorización: último precio de compra.** Todo lo que se valoriza usa el costo unitario vigente, sin IVA:
  - **Insumos** (de receta, de puntos de venta, desechables y aseo): el último precio de compra a proveedores. Lo actualiza cada compra; si se edita el precio a mano, se usa ese.
  - **Productos y subproductos:** el costo de su receta con los ingredientes a su último precio de compra. Si no tienen receta, se usa su costo de producción.
  - Se usa para el inventario (*Bodegas*, panel, *Stock por tienda*), las mermas, los consumos y devoluciones internas, el costo de cada producción, las diferencias de las tomas de inventario, la reposición sugerida y el costo que recibe el POS para su CMV.
  - El costo promedio ponderado se sigue calculando internamente, pero ya no se usa para valorizar.
- **Compra:** aumenta la bodega central y actualiza el precio del insumo al último pagado, que pasa a ser su costo de valorización.
- **Guía de despacho de proveedor:** es un tipo de documento de compra. Suma el stock al recibirla y queda pendiente de factura. En **Compras → Guías por facturar**, **Registrar factura** netea una o varias guías del mismo proveedor con su factura: la factura no mueve stock ni se suma a los reportes de compras, y si su neto no coincide con el de las guías se muestra la diferencia. Una guía neteada no se puede anular; primero se anula la factura y la guía vuelve a quedar pendiente.
- **Devolución a proveedor:** saca insumos, insumos de puntos de venta, desechables y aseo de la bodega central, con proveedor y motivo. Productos y subproductos no se devuelven. No recalcula el costo promedio ni el último precio, y no se descuenta de los reportes de compras.
- **Desechables y aseo:** además de despacharse a tiendas, una tienda puede devolverlos a la bodega central, y la central puede registrar su consumo interno. Ambos exigen motivo y se valorizan al último precio de compra.
- **Producción:** descuenta los ingredientes en proporción al rendimiento de la receta. Si falta alguno, no se descuenta nada.
- **Bodega central:** se divide en bodega de insumos, de insumos puntos de venta, de desechables y aseo, y de productos y subproductos. Cada artículo queda en la que corresponde a su clasificación, y la toma de inventario puede hacerse por sección.
- **Insumos puntos de venta:** son los artículos con clasificación café, chocolate, leches, té, agua, utensilios para café, utensilios de aseo o azúcar. Se compran y se despachan a tiendas, y no entran en recetas.
- **Despacho:** una misma guía puede llevar productos terminados, desechables e insumos de puntos de venta, de la bodega central a la tienda. Los insumos de receta no se despachan.
- **Editar compras y guías de despacho:** con las acciones críticas **Editar compras** y **Editar guías**, que tiene el Administrador y los demás perfiles solo si se las das, se puede cambiar el encabezado y, por ítem, la cantidad y el precio, además de quitar o agregar líneas.
  - El stock se mueve solo por la diferencia de cada artículo, con movimientos "Edición de compra" o "Edición de guía". En una guía, la diferencia va entre la central y la tienda; si va en camino, solo la central.
  - En compras se recalculan el último precio y el costo promedio: se deshace la línea anterior y se aplica la nueva sobre el stock actual. Además, el historial de precios se actualiza en su lugar.
  - Cada edición queda en la tabla `ediciones` y se ve en **Modificaciones** del documento.
  - No se edita lo anulado, una guía de proveedor neteada con su factura ni una guía recibida en el POS. Tampoco se puede cambiar la tienda de una guía.
- **Anulaciones:** revierten el stock con un movimiento visible, solo si ese stock sigue disponible. Se revierte el **neto** de cada artículo en cada bodega (un documento editado tiene varios movimientos del mismo artículo). El costo promedio no se recalcula.
- **Eliminar artículos:** solo se puede si no tienen stock, recetas ni registros asociados, y no se puede deshacer. Los que tienen historial se dejan inactivos.
- **Actualizar stock:** solo el perfil Administrador, sin tienda asociada, puede fijar el stock de la bodega central y de las tiendas. Exige motivo, queda en el historial y no recalcula el costo promedio.
- **Toma de inventario:** al cerrarla, ajusta los artículos contados según el stock de ese momento.
- **Bodegas (valor del stock):** la tabla muestra el **Costo unitario** y el **Valor a costo**.
  - El costo unitario es el último precio de compra, sin IVA (productos: su receta a esos precios).
  - Valor a costo = stock × costo unitario.
  - Un artículo sin precio ni costo se marca **Sin costo** y vale $0.
- **Unidad de receta:** cada insumo o subproducto tiene su **unidad de medida**, que es la de compra, stock, costo e informes (ej. kg). Además puede tener una **unidad en recetas** (ej. g) con su **equivalencia** (1 kg = 1.000 g).
  - Las recetas se escriben y se muestran en la unidad de receta, y se guardan convertidas a la unidad de medida (`receta_items.cantidad`, en kg).
  - Por eso la producción, el costo teórico, las anulaciones y los informes no cambian: todo sigue en kg.
  - La producción, la impresión de órdenes y los mensajes de faltantes muestran ambas unidades (ej. 1.500 g · 1,5 kg).
  - Si se corrige la equivalencia sin cambiar la unidad de receta, las recetas conservan lo escrito (ej. 250 g). Si se quita la unidad de receta, conservan la cantidad real en kg.
  - La unidad de medida no se puede cambiar en la ficha si el artículo tiene movimientos.
- **Mantenimiento → Cambiar unidad de medida** (acción crítica **Mantenimiento**): convierte un artículo con historial a otra unidad, con una equivalencia (1 unidad nueva = N unidades actuales).
  - **Cantidades** (× 1/N): stock por bodega, movimientos (cantidad y saldo), líneas de compras, devoluciones, guías (incluido lo recibido), salidas internas, mermas, salidas de tienda, tomas de inventario, producciones, el rendimiento de su receta y su uso como ingrediente. También el stock mínimo.
  - **Precios y costos unitarios** (× N): compras, devoluciones, guías, historial de precios, costos de movimientos, mermas y salidas, y el precio y costo promedio del artículo. Los totales en pesos no cambian.
  - **Unidad de receta:** si ya tenía una, se conserva con su nueva equivalencia. Si no tenía, opcionalmente la unidad anterior queda como unidad de receta. Así las recetas se siguen viendo con las mismas cantidades.
  - Tiene vista previa (`GET /api/mantenimiento/unidad/<id>`) y cada cambio queda en `ediciones` (doc_tipo `ARTICULO`), visible en el historial de mantenimiento.
  - No se usa con artículos despachados a tiendas que reciben en el POS, porque el POS guarda sus cantidades en la unidad anterior. Los detalles históricos en texto (consumos del POS) no se reescriben.
- **Recetas:** las cantidades van en la unidad de receta de cada ingrediente; sin ella, en su unidad de medida.
- **Usuarios de tienda:** un usuario asociado a una tienda solo ve la información de esa tienda.
- **Guías:** son documentos de control interno y no reemplazan la guía de despacho electrónica del SII.

## Informes

**Gestión → Informes** (perfiles con acceso a Reportes): una pestaña por informe, con filtros de fechas, tienda o bodega, categoría y artículo. Se ven en pantalla, con indicadores, gráfico y tablas, o se descargan con **Descargar Excel**: un `.xlsx` con una hoja Resumen y una hoja por tabla, con encabezado fijo, filtros y fila de totales con fórmula. Lo genera `libro_xlsx`, solo con la biblioteca estándar.

- **Ventas y consumo de tiendas:** lo que consumieron las ventas, valorizado al costo del momento, por tienda, día y artículo. Separa POS (`doc_tipo='POS'`, cambios y anulaciones incluidos) y ventas registradas a mano en Bodegas (`SALIDA` con tipo `VENTA`). No trae montos vendidos, porque el POS no los envía.
- **Inventario valorizado:** stock al cierre de la fecha "Stock al", calculado como el stock actual menos lo movido después, valorizado con `costo_teorico`. Muestra un resumen por bodega y categoría y el detalle por artículo. Con un artículo elegido agrega su **kardex** del período: saldo inicial, entradas, salidas y saldo.
- **Producción y despachos:** producciones vigentes por producto (lotes, cantidad, costo) y despachos por tienda y por artículo.
- **Compras por insumo:** compras vigentes por insumo y proveedor (cantidad, neto, precio promedio y último), variación de precios y guías de despacho pendientes de factura.

API: `GET /api/informes/{ventas|inventario|produccion|compras}?desde&hasta&tienda&categoria&articulo[&formato=xlsx]`.

## Ayuda

El botón **?** (abajo a la derecha), el enlace **Ayuda** del menú o la tecla **F1** abren un panel donde el usuario escribe una pregunta o palabra y recibe los pasos del tema que mejor coincide, con un botón para ir a esa pantalla. Funciona sin internet: los temas están en `static/ayuda.js` y solo se muestran los de módulos a los que el usuario tiene acceso. Para agregar o corregir un tema, edita la lista `TEMAS` de ese archivo.

## Perfiles y acciones críticas

En **Usuarios y perfiles → Perfiles y accesos**, cada perfil define dos cosas:

- **Módulos:** para cada uno se elige sin acceso, ver o editar.
- **Acciones críticas:** cada una necesita su propio permiso, además de "editar" en su módulo.
  - Anular compras, devoluciones a proveedores, producciones, guías, salidas internas y mermas.
  - Cerrar o eliminar tomas de inventario.
  - Eliminar registros.
  - Descargar el respaldo.

El servidor exige estos permisos, y los botones se ocultan a quien no los tiene. El perfil **Administrador** siempre tiene todas las acciones. Al actualizar el sistema, cada perfil existente recibe las acciones de los módulos que ya podía editar.

## Fudo

La integración con Fudo se eliminó: el sistema ya no tiene pantallas, rutas, permisos ni tablas de Fudo. Al iniciar, una base anterior borra sus tablas (`fudo_tiendas`, `fudo_equivalencias`, `fudo_stock_envios`, `fudo_sincronizaciones`), el ajuste `fudo_activo` y las columnas `fudo_*` de las guías.

## Conexión con el POS

El POS de las tiendas (proyecto aparte) descuenta del stock de cada tienda los ingredientes de cada venta cobrada y los devuelve si la venta se anula. Se activa en **Configuración → Conexión con el POS**, que genera una clave que se muestra una sola vez y se pega en el POS. El sistema guarda solo su huella. En el servidor también se puede definir con la variable `NS_POS_TOKEN`, que tiene prioridad.

Endpoints, todos con la cabecera `X-POS-Token`:
- `GET /api/pos/ping`
- `GET /api/pos/tiendas`
- `GET /api/pos/articulos`: productos, insumos de punto de venta y desechables, con su costo unitario vigente: insumos al último precio de compra, y productos según su receta a esos precios. El POS lo usa para el CMV y la rentabilidad de sus informes.
- `POST /api/pos/consumos`
- `POST /api/pos/consumos/anular`
- `GET /api/pos/stock?tienda_id=N`: stock de la tienda, con la categoría de cada artículo (el POS filtra *Stock actual* por categoría).
- `POST /api/pos/ventas/borrar`: mantención, cuando el administrador del POS borra ventas de prueba.
  - Elimina los consumos y cambios del POS con esas `referencias` y todos sus movimientos (ventas, cambios y anulaciones).
  - Devuelve el stock de la tienda y recalcula el saldo del historial de esos artículos.
  - Las referencias que no existen se ignoran.
- `POST /api/pos/cambios`: cambio de producto hecho en el POS después de pagar.
  - Lo devuelto entra a la tienda (`ENTRADA_CAMBIO`) y lo nuevo sale (`SALIDA_CAMBIO`, que puede dejar stock negativo, como una venta).
  - Es idempotente por `referencia` y todo o nada.
  - Se guarda como un consumo del POS, así que `/api/pos/consumos/anular` también lo revierte.
- `GET /api/pos/despachos?tienda_id=N`: guías de la central a esa tienda, en camino y recibidas en los últimos 60 días, con su detalle.
- `POST /api/pos/despachos/recibir`: la tienda recibe una guía en camino.
  - Entra a su stock lo recibido. Lo que falta vuelve a la central como *Faltante de despacho*.
  - Una guía ya recibida se puede **corregir desde el POS** (`POST /api/pos/despachos/editar-recepcion`): cambia lo recibido por artículo, sin superar lo despachado y con un motivo.
    - La diferencia se mueve entre la tienda y la central como *Corrección de recepción (POS)* (AJUSTE_RECEPCION), en el mismo documento DESPACHO.
    - Es idempotente por referencia (tabla `recepcion_ediciones`). Cada corrección se ve en las *Modificaciones* de la guía.
- **Mermas desde el POS** (`GET/POST /api/pos/mermas`, `POST /api/pos/mermas/anular`): la tienda registra mermas de productos, insumos de punto de venta y desechables.
  - Cada línea crea una merma normal en la bodega de la tienda, que se ve en **Mermas**, con la observación "POS · responsable · obs".
  - El stock baja aunque quede negativo, como en las ventas del POS.
  - Es todo o nada e idempotente por referencia (tabla `pos_mermas`). La anulación devuelve el stock a la tienda.
  - Es idempotente por `referencia` y todo o nada.

**Recepción de despachos en el POS:** en *Tiendas → Editar*, la opción *"Recibe los despachos en el POS"* cambia cómo se despacha a esa tienda.
- Al emitir una guía, la central descuenta y la guía queda **En camino**.
- El stock entra a la tienda cuando la reciben en el POS, con las cantidades que llegaron. Despachos muestra *En camino*, *Recibida* o *Recibida con faltantes*, y la guía muestra la columna *Recibido*.
- Anular una guía, en camino o recibida, deja todo como antes.
- Las tiendas sin la opción siguen igual: el stock entra al despachar.
- `GET /api/pos/movimientos?tienda_id=N&desde=&hasta=[&articulo_id=]`: historial de movimientos de los artículos de tienda, de solo lectura. Devuelve un máximo de 1000 movimientos, del más reciente al más antiguo, e incluye `doc_tipo` y `doc_id`.
- `GET /api/pos/documento?tienda_id=N&doc_tipo=X&doc_id=N`: documento que originó un movimiento, como un despacho, merma, salida, devolución, toma de inventario o venta o transferencia del POS. Muestra solo las líneas de esa tienda, y responde 404 si el documento no movió su bodega.
- `POST /api/pos/transferencias` y `POST /api/pos/transferencias/anular`: transferencias entre tiendas hechas en el POS.
  - Una salida descuenta del stock de la tienda de origen y una entrada suma al de la tienda de destino.
  - Son idempotentes por `referencia` y se aplican completas o nada.
  - En el historial aparecen como "Transferencia enviada a otra tienda" y "Transferencia recibida de otra tienda". No cuentan como venta, merma ni consumo.
- `POST /api/pos/inventarios`: toma de inventario contada en el POS. Se crea y se cierra de inmediato, y ajusta el stock al conteo, solo en los artículos enviados. Es idempotente por `referencia` y se rechaza si la tienda tiene una toma abierta en este sistema. Aparece en **Inventario** con observación "POS · responsable".

- **Compras desde el POS** (`GET/POST /api/pos/compras`, `POST /api/pos/compras/anular`): la tienda compra **insumos de
  punto de venta** a un proveedor. Es una compra normal (tabla `compras`, columna `bodega_id` = la tienda) que entra al
  stock **de la tienda**; en **Compras** se ve con la bodega y la marca *POS*, y la observación "POS tienda · responsable".
  Actualiza el último precio del insumo. Rechaza otros artículos. Idempotente por referencia (tabla `pos_compras`). Las
  compras de la central siguen con `bodega_id` 0.
- **Solicitudes de pedido** (`GET/POST /api/pos/solicitudes`, `POST /api/pos/solicitudes/anular`): la tienda pide
  **productos terminados, insumos de punto de venta y desechables y aseo**. No mueven stock (tablas `solicitudes` y `solicitud_items`).
  - **Logística → Solicitudes de tiendas** (módulo *Despachos*) las muestra con el **stock de la bodega central** de cada
    línea, marca lo que no alcanza, y permite ponerlas *En preparación*, *Atendida* o *Rechazada* (con motivo, que ve la
    tienda). **Crear guía de despacho** abre una guía con la tienda y lo pedido (hasta lo que hay); al emitirla, la
    solicitud queda atendida con esa guía.
  - Mientras haya pendientes, un **aviso fijo arriba a la derecha** y un número en el menú (se revisa cada minuto,
    `GET /api/solicitudes/pendientes`). El aviso se puede cerrar y vuelve si llega otra.
  - La tienda solo puede anular una solicitud *Pendiente*.

Cada consumo es idempotente por `referencia`, es decir, reenviarlo no descuenta dos veces, y se aplica completo o nada. Si una tienda no tiene stock suficiente, la venta se rechaza con 409, como en el resto del sistema. Los movimientos aparecen en el historial como **VENTA** con referencia `POS …`.

## Pruebas

```bash
python test_flujos.py
```

Usa una base de datos temporal y no toca la real.
