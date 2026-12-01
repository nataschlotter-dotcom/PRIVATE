# POS Nata & Schlott

Punto de venta para las tiendas de Nata & Schlott: **tomar pedidos en el mostrador, cobrar y cuadrar la caja**.
Es un proyecto **separado** del Sistema de producción y logística, con su propia base de datos.
El stock vive en ese sistema: el POS **descuenta los ingredientes de cada venta** (recetas de venta), **muestra el stock de la tienda**
y permite **tomar inventario** para dejar el stock igual a lo contado.

- Se adapta al tamaño de la pantalla (celular, tablet vertical u horizontal, computador y TV), con botones de al menos 44 px para el dedo:
  - **Celular**: las pestañas se deslizan de lado; al vender, el pedido se abre desde la barra de abajo, que muestra siempre el total;
    las ventanas (cobro, cierre de caja, perfiles…) ocupan toda la pantalla con los botones fijos abajo; las tablas se ven como tarjetas.
  - **Tablet y computador**: productos y pedido lado a lado; las pestañas van en su propia fila (si no caben, en dos líneas).
  - **Monitor de cocina**: las tarjetas se acomodan al ancho; en pantallas grandes o TV la letra crece para leer de lejos.
- Cobro al tomar el pedido, con **varios medios en una misma venta** (pago mixto) y **cálculo de vuelto** en efectivo.
- Medios de pago configurables: efectivo, débito, crédito, transferencia y los que agregues (Pluxee, Junaeb, etc.).
- **Caja por turno**: apertura con fondo inicial y cierre con cuadre por medio de pago.
- **Monitor de cocina**: los pedidos por preparar, en orden de llegada, con el tiempo de espera y aviso sonoro.
  - **Estado por producto:** en un pedido con más de un producto, cada línea tiene sus botones **Listo** y **Entregar**. Por ejemplo, se entrega la galleta mientras se prepara el café.
    - Lo entregado se ve tachado con "✓ Entregado". El pedido sigue al producto más atrasado y queda entregado, y sale del monitor, cuando se entrega el último.
    - Los botones del pedido completo siguen igual, pero no devuelven lo que ya se entregó.
    - La cuenta de cocina puede marcar productos listos, no entregarlos. Cada cambio queda en el historial del pedido (`POST /api/pedidos/<id>/item-estado`).

## Cómo abrirlo en el computador

1. Haz doble clic en **`iniciar.bat`**.
2. Se abre una ventana negra (no la cierres mientras lo uses) y el navegador en **http://localhost:8090**.
3. La primera vez te pide crear el **usuario administrador**: tu nombre, un usuario y una clave que solo tú conozcas.

Para cerrarlo, cierra la ventana negra. El sistema principal usa el puerto 8080 y este POS el **8090**: puedes tener los dos abiertos.

## Primeros pasos (como administrador)

El menú **Mantenimiento** agrupa cuatro pestañas: **Tiendas**, **Usuarios**, **Listas de precios** y **Perfiles**. Cada perfil ve solo las que tiene permitidas.

1. **Mantenimiento → Tiendas** → crea cada punto de venta.
2. **Productos y recetas** → crea las categorías y los productos con su precio (ese es el precio de la *Lista general*).
   Si alguna tienda vende con otros precios, crea su lista en **Mantenimiento → Listas de precios** y asígnala en **Tiendas**.
3. **Mantenimiento → Perfiles** → revisa los perfiles (vienen 4 listos) y ajústalos o crea otros.
4. **Mantenimiento → Usuarios** → un usuario por persona, con su **perfil** y su **tienda**.
5. **Configuración** → revisa los medios de pago (puedes agregar otros) y, si quieres descontar stock, configura la conexión (ver más abajo).
   Cada medio de pago se puede usar en **todas las tiendas** (lo normal, por ejemplo Mercado Pago o Fidelización) o **solo en
   algunas**: en *Editar*, elige "Solo en estas tiendas" y márcalas. Al cobrar, cada tienda ve solo sus medios, y el servidor
   rechaza un medio que no esté habilitado en esa tienda. Una venta hecha sin conexión con ese medio igual entra, pero queda para
   revisar. El efectivo está siempre en todas.

## Propina

- **Al cobrar:** la ventana de cobro tiene **Propina**, con los botones **Sin propina**, los porcentajes sugeridos
  (ej. **10%**) y **Otra**. En Otra se elige porcentaje o pesos y se escribe el valor.
- **Cómo se calcula:** el porcentaje se calcula sobre el total ya con descuentos y se redondea al peso.
- **Qué se cobra:** el total a cobrar pasa a ser venta + propina, y el monto del medio de pago se ajusta solo. Con la
  máquina Mercado Pago se envía el total con la propina, en un solo cobro.
- **Cuándo se puede cambiar:** hasta que la máquina apruebe un pago. Después queda fija.
- **Dónde se ve:**
  - En la venta y en el ticket: "Total $3.800 + propina $500 = $4.300".
  - En **Pedidos del día** y en la **Caja** las propinas aparecen aparte. El total vendido no las incluye, pero lo esperado
    por medio de pago sí, porque es dinero que entró.
- **Configuración → Propina:** activa o desactiva la propina y define hasta 4 porcentajes sugeridos. Viene activa, con 10%.
  Una venta hecha sin conexión con propina, cuando estaba desactivada, igual entra, pero queda para revisar.

## Descuentos

Se puede descontar **por producto** o **al total**, en **porcentaje** o en **pesos**.

- **Por producto:** en el carro, toca **Descuento** bajo el producto.
- **Al total:** toca **Descuento al total**, sobre el Total.
- **Cómo se aplica:**
  - Siempre se elige un **tipo de descuento** (el motivo), por ejemplo Cliente frecuente, Colaborador, Promoción,
    Producto con detalle o Cortesía.
  - El tipo puede traer un valor sugerido (ej. Cliente frecuente 10%), que se puede cambiar.
  - El porcentaje es entero (1 a 100) y se redondea al peso. Un descuento en pesos no puede ser mayor que lo que se
    descuenta.
  - El descuento al total se calcula sobre el total ya rebajado por los descuentos de cada producto.
- **Dónde se ve:** el carro, la venta, el ticket y Pedidos del día muestran el precio original, cada descuento y su tipo.
  El total cobrado, la caja y los informes usan el total con descuento.
- **Quién puede:** aplicar descuentos queda para el Administrador y el Encargado de tienda (permiso "Descuentos" en
  **Perfiles**). Los vendedores no lo ven, salvo que se les dé el permiso. Una venta hecha sin conexión con descuento de
  alguien sin permiso igual entra, pero queda para revisar.
- **Tipos de descuento:** se crean, editan, ordenan y desactivan en **Configuración → Tipos de descuento**. Crearlos y
  editarlos es solo del Administrador. Un tipo que ya se usó en ventas no se elimina: se desactiva.

## Clientes con cuenta (pagar después)

Para clientes que consumen durante el mes y pagan todo junto, por ejemplo una oficina o una clínica.

1. **Vender a cuenta.**
   - En **Vender**, escribe el cliente en el campo **Cliente** y elígelo de la lista.
   - Si no está registrado, toca **Registrarlo**: nombre, y RUT, teléfono o nota si quieres.
   - Al cobrar, toca **Cuenta cliente (pagar después)**. Ese botón se habilita solo con un cliente registrado y con internet.
   - Se puede pagar una parte ahora (por ejemplo en efectivo) y dejar el resto a cuenta.
2. **Cobrar.**
   - En la pestaña **Clientes** se puede filtrar por **rango de fechas**: "Ventas desde" y "Hasta", más los botones
     **Este mes** y **Todas las fechas**. Con un rango, la lista muestra cuánto debe cada cliente en ese período, junto a la
     deuda total.
   - Toca **Cobrar / ver cuenta**. Se ve cuánto debe en total y por mes. La cuenta abre con el rango filtrado o, si no
     hay rango, con el mes actual.
   - Ajusta las fechas, o toca un mes o "Todo lo pendiente". Vienen marcadas todas las ventas del rango, y puedes
     desmarcar alguna. Los pagos anteriores también se filtran por esas fechas.
   - Toca **Cobrar $…**. El total se cobra **en un solo pago**: con la máquina Mercado Pago aparece una sola vez en la
     máquina. También se puede pagar con otro medio, o con varios.
3. **Comprobante.**
   - Queda un **Pago de cuenta N° 000001** (folio correlativo), con cómo se pagó y el **detalle de cada venta**: fecha,
     N°, tienda y quién vendió; cada producto con cantidad, precio y nota; los descuentos y la propina; el total de la
     venta; y, si se pagó una parte al vender, cuánto quedó a cuenta.
     Se puede imprimir. La boleta la emite el medio de pago (o tu sistema de boletas) por el total cobrado.

Además:
- Cualquier vendedor puede vender a cuenta y crear clientes. Editar y eliminar clientes queda para el administrador:
  módulo "Clientes y cuentas" en **Perfiles**. No hay tope de deuda.
- En **Pedidos del día**, cada venta a cuenta dice "por cobrar" o "pagada (pago de cuenta N°…)".
- Una venta a cuenta aún no pagada se puede anular, y así sale de la deuda. Una ya pagada no se anula ni se le cambia el pago.
- **Caja:** lo vendido a cuenta no es dinero en caja, y se muestra aparte como "Vendido a cuenta (por cobrar)". Lo cobrado
  de cuentas suma en el medio con que se pagó, en la caja de la tienda donde se cobró.
- En **Cobros Mercado Pago**, el cobro aparece como "Pago de cuenta N°… · cliente".

## Opciones de productos (tipo de leche, sabor del syrup…)

Para preguntar algo al vender, cobrar su precio y **descontar del stock lo que realmente se usó**. Ejemplo de los
cafés con leche, con precio base de $2.490:

| Opción "Tipo de leche" | Artículo que descuenta | Medida | Precio | Café latte cuesta |
|---|---|---|---|---|
| Leche sin lactosa (**por defecto**) | Leche sin lactosa | 250 ml | +$1.000 | $3.490 |
| Leche vegetal | Leche vegetal | 250 ml | +$1.800 | $4.290 |

1. **Crear los grupos** en **Productos y recetas → Opciones de productos → Nuevo grupo de opciones**.
   - Cada grupo tiene un nombre (lo que se pregunta) y una lista de opciones. Cada opción tiene su **precio**, que se
     suma al precio base del producto (0 = sin costo).
   - Cada opción puede tener un **artículo que descuenta** (se busca entre los artículos del sistema de producción) y su
     **medida**. La medida va en **ml** si el artículo se mide en litros, por ejemplo 250 ml = 0,25 lt; si no, en la
     unidad del artículo.
   - Al vender se descuenta del stock de la tienda la medida de la opción elegida. Por eso **la receta del café con
     leche no debe incluir la leche**, solo el café, el vaso, etc.: la leche la agrega la opción.
   - Una opción puede ser **por defecto**; para que ninguna lo sea, doble clic sobre la marcada.
   - El grupo puede ser **obligatorio**. Si no tiene opción por defecto, el vendedor tiene que elegir (ej. Sabor syrup).
   - Lo mismo sirve para los syrups: cada sabor con su artículo y su medida en ml.
2. **Asignar a cada producto:** en *Editar* producto, marca qué preguntar en "Al vender, preguntar". El precio del
   producto es el precio base.
   - Junto a cada grupo marcado va la **cantidad de dosis** de ese grupo en ese producto (por defecto 1). Ejemplo: el
     syrup de vainilla mide 15 ml; el *Latte chico* lleva 1 dosis (15 ml) y el *Latte grande* 2 dosis (30 ml). Las dosis
     multiplican lo que se descuenta del stock y el costo; **no cambian el precio extra** de la opción.
   - Con más de una dosis, la opción se ve como "Vainilla x2 30 ml" (en el ticket, "Vainilla x2"), y al vender el grupo
     muestra "(2 dosis)".
   - **Costo del producto** (lista de productos y ventana *Receta*): receta + el **promedio** de lo que cuestan los insumos
     de las opciones de cada grupo, por sus dosis. Ejemplo: 250 ml de leche sin lactosa $400 y de leche vegetal $750 →
     el grupo suma $575 al latte. Las opciones sin artículo no entran al promedio. El informe de rentabilidad, en
     cambio, usa la opción que realmente se eligió en cada venta.
3. **Al vender:** la tarjeta muestra "desde $3.490", que es el precio con las opciones por defecto. Al tocar el
   producto se abre una ventana con las opciones, su medida y su precio (la por defecto ya marcada), el precio base y el
   precio final. "Agregar al pedido" lo suma con lo elegido. Si el mismo producto se pide con otras opciones, queda en otra
   línea.
4. **Dónde se ve:**
   - En el carro y en Pedidos del día, con la medida y el extra. Ejemplo: "Leche vegetal 250 ml (+$1.800)".
   - En el **ticket** y el **comprobante de pago de cuenta** (lo que recibe el cliente), solo el nombre: "Leche vegetal".
     El precio del producto en el ticket ya incluye el extra.
   - En la **comanda** y el **monitor de cocina**, con la medida y sin precios: "Leche vegetal 250 ml".
- **Cambios y eliminación:** si cambias o eliminas un grupo, las ventas ya hechas conservan lo que se eligió.
- **Stock:** cada venta descuenta la receta del producto más el artículo de cada opción elegida, por la cantidad
  vendida. Ejemplo: 2 lattes con sin lactosa = 0,5 lt de leche sin lactosa.

## Subcategorías

Una categoría puede tener **subcategorías**, de un solo nivel. Por ejemplo, Galletones › Chocolate y Galletones ›
Clásicos.

- **Crear:** en **Productos y recetas**, toca **Agregar subcategoría** en la categoría principal. También puedes editar
  una categoría y elegir en **"Es subcategoría de"** su categoría principal, o "Ninguna" para que vuelva a ser principal.
- **Asignar productos:** en el formulario del producto, la lista de categorías muestra "Galletones › Chocolate". Un
  producto puede quedar en la categoría principal o en una de sus subcategorías.
- **Al vender:** arriba aparecen las categorías principales. Al tocar una que tiene subcategorías, aparece una segunda
  fila con **"Todo Galletones"** y cada subcategoría. Los productos se agrupan con el título "Galletones › Chocolate".
- **Reglas:**
  - Una subcategoría no puede tener subcategorías.
  - Una categoría con subcategorías no se puede convertir en subcategoría, ni eliminar mientras las tenga.
  - Si se desactiva la categoría principal, sus subcategorías tampoco se venden.
  - Los nombres no se repiten entre categorías y subcategorías.

## Composición de los productos

Para saber de qué está hecho un producto mientras se vende (ej. *"Espresso doble, leche entera vaporizada y espuma"*).

- **Ingresarla:** en **Productos y recetas → Nuevo producto** o **Editar**, campo **Composición** (opcional, hasta 300
  caracteres). Para borrarla, deja el campo vacío y guarda.
- **Verla al vender:** los productos con composición muestran un botón **ⓘ** arriba a la izquierda de su tarjeta.
  - **Tablet (touch):** toca la **ⓘ**: se abre una ventana con la composición y el precio, y el botón **Agregar al pedido**.
    Tocar el resto de la tarjeta agrega el producto como siempre. La ⓘ tiene un área de toque de 40 px, cómoda con el dedo.
  - **Computador (mouse):** clic en la **ⓘ** abre la misma ventana; además, al dejar el puntero sobre la tarjeta aparece
    la composición como aviso. Con teclado: Tab hasta la ⓘ y Enter.
  - En los productos con opciones (tipo de leche, syrup…), la composición también aparece arriba en la ventana de opciones.
- Se ve solo en pantalla: **no sale en el ticket ni en la comanda**.

## Fotos de los productos

Cada producto puede tener una foto, que se ve en **Vender**: cada tarjeta muestra la foto arriba y el nombre y el precio abajo.
El precio es el de la lista de la tienda.

- **Subir**: en **Productos y recetas**, toca *Editar* en el producto (o *Nuevo producto*). Luego toca **Subir foto**, elige
  la foto (en el celular puedes sacarla con la cámara) y toca **Guardar**.
- **Cambiar o quitar**: en el mismo formulario están **Cambiar foto** y **Quitar foto**. Nada cambia hasta tocar **Guardar**.
- La foto se achica sola en el equipo antes de subirla (lado mayor de 600 px, casi siempre menos de 150 KB). Así, una foto
  grande de la cámara sube en segundos. Se aceptan JPG, PNG y WebP.
- Los productos sin foto muestran sus iniciales en un recuadro del mismo tamaño, así la grilla queda pareja.
- Solo pueden subir, cambiar o quitar fotos los perfiles que pueden **editar productos**. Los vendedores solo las ven.
- **Sin internet** se ven las fotos que el equipo ya guardó. Al abrir *Vender* con internet, el equipo guarda todas las fotos
  del catálogo (hasta 400). Si una foto no está guardada, se ven las iniciales.

## Listas de precios

Sirven para que cada punto de venta tenga sus propios precios (por ejemplo, un local en un mall más caro, o delivery).

- **Lista general**: son los precios base de los productos (los que se ponen en *Productos y recetas*). Ya existe y tiene
  todos los precios de antes. La usan las tiendas que no tienen una lista asignada.
- **Otras listas**: guardan solo los precios que cambian. Si un producto **no tiene precio en la lista**, esa tienda lo vende
  al precio de la Lista general (así, al crear un producto nuevo, se vende en todas las tiendas sin tener que agregarlo en cada lista).
- **Asignar**: en **Tiendas** → *Editar* → *Lista de precios*. Cada tienda tiene una lista; al vender se usan sus precios
  (en la pantalla de venta aparece "Precios: nombre de la lista").

En la pestaña **Listas de precios**:
- *Nueva lista*: vacía (todo al precio general) o partiendo de los precios de otra lista.
- *Duplicar*: crea una copia de una lista con otro nombre.
- *Nombre / estado*: cambiar el nombre o desactivar (una lista asignada a una tienda no se puede desactivar).
- *Eliminar*: solo listas que no estén asignadas y sin ventas; si ya tienen ventas, se desactivan.
- *Editar precios*: tabla con buscador y filtro por categoría. Escribe el precio de cada producto (en blanco = usa el general).
  - **Ajuste masivo**: un porcentaje (ej. `5` o `-10`) que se aplica a los productos que se ven en la tabla, redondeando a $1, $10,
    $50 o $100. Para subir solo una categoría, primero fíltrala.
  - **Usar precio general**: deja en blanco los productos visibles.
  - **Copiar precios de otra lista**: reemplaza todos los precios de esta lista por los de otra.
  - Los cambios quedan marcados en celeste hasta que tocas **Guardar cambios**.
- Cambiar precios **no modifica las ventas ya hechas** (cada venta guarda el precio del momento). Una venta hecha sin conexión
  con un precio que cambió mientras tanto queda marcada "Revisar".
- Permisos: módulo **Listas de precios** en la matriz de perfiles (ver / agregar / modificar / eliminar). El perfil Administrador
  lo recibe automáticamente.

## Perfiles de usuario

Cada usuario tiene un **perfil**, que dice qué puede ver y hacer. La pestaña **Perfiles** muestra una tabla
(matriz) con cada módulo del POS en una fila y cuatro columnas: **Ver, Agregar, Modificar, Eliminar**. Marca las casillas
que correspondan; donde aparece "—" esa acción no existe para ese módulo. Debajo de cada casilla se explica qué permite.

| Módulo | Ver | Agregar | Modificar | Eliminar |
|---|---|---|---|---|
| Vender y cobrar | pantalla de venta | registrar y cobrar | — | — |
| Pedidos del día | pedidos e historial | — | cambiar estado | **anular pedidos pendientes (eliminar ticket)** |
| Corrección de pagos | — | — | cambiar medio de pago | — |
| Total de ventas | totales vendidos y por medio | — | — | — |
| Caja | caja y turnos | abrir caja | cerrar caja | — |
| Monitor de cocina | ver monitor | — | marcar en preparación / listo | — |
| Stock de la tienda | ver stock | — | — | — |
| Toma de inventario | ver tomas | comenzar | contar | descartar |
| Productos y categorías, Medios de pago, Tiendas, Usuarios, Perfiles | ver | crear | editar | eliminar |
| Recetas de venta | ver | — | armar / cambiar | — |
| Conexión y sincronización | ver | — | cambiar conexión y reenviar descuentos | — |

**Permisos especiales** (una sola casilla cada uno):
- *Trabajar con todas las tiendas*: sin él, el usuario solo ve y opera su propia tienda.
- *Anular pedidos ya preparados o entregados* (además de los pendientes).
- *Modificar pedidos de días anteriores*.
- *Confirmar la toma de inventario* (es lo que ajusta el stock).

Atajos en la matriz: "todos" marca una columna completa y "todo" una fila. Al marcar Agregar/Modificar/Eliminar se marca
también Ver; al quitar Ver se quita todo el módulo. *Copiar* crea un perfil nuevo a partir de otro.

**Perfiles que vienen listos** (equivalen a los roles de antes; los usuarios existentes se pasaron solos al perfil equivalente):

| Perfil | Qué puede hacer |
|---|---|
| Administrador | Todo, en todas las tiendas. |
| Encargado de tienda | Vender, pedidos (incluye anular cualquier pedido y días anteriores), corregir pagos, totales, caja, cocina, stock e inventario (incluye confirmar). |
| Vendedor | Vender, pedidos (anula solo pendientes del día), corregir pagos, totales, caja, cocina, stock y contar inventario. |
| Cocina | Solo el monitor de cocina: marcar en preparación o listo. |

**Protecciones**
- Siempre debe quedar al menos **un usuario activo que pueda modificar perfiles** (un administrador).
- Nadie puede quitarse a sí mismo el acceso a los perfiles, desactivarse ni eliminar su propio usuario.
- Un perfil con usuarios asignados no se puede eliminar (primero cámbialos de perfil).
- Los permisos se revisan en el servidor en cada acción, no solo ocultando botones. Los cambios rigen de inmediato.

**Eliminar registros**: productos, categorías, medios de pago, tiendas y usuarios se pueden eliminar solo si **no tienen historia**
(ventas, pagos, cajas, inventarios). Si ya la tienen, el POS lo explica y lo correcto es **desactivarlos**, para no perder los registros.

## Uso diario

**1. Abrir la caja** (pestaña **Caja**): anota el fondo inicial en efectivo y toca *Abrir caja*. Sin caja abierta no se puede cobrar.

**2. Vender**: toca los productos (cada toque suma uno), ajusta con − y +, agrega notas si hace falta y toca **Cobrar**.
En la ventana de cobro:
- Toca el medio de pago. Se completa con el total.
- **Efectivo**: escribe cuánto te entregaron o toca un billete sugerido; el sistema muestra el **vuelto**.
- **Pago mixto**: baja el monto del primer medio (ej. $5.000 en efectivo) y toca otro medio; se completa con lo que falta.
- Cuando dice *Pago completo ✓*, toca **Confirmar cobro**. Aparece el **número del pedido** y el vuelto,
  con botones para imprimir la **comanda** (cocina, sin precios) y el **ticket** (cliente, con pagos y vuelto; no es boleta).

**Monitor de cocina** (pestaña **Cocina**): tres columnas — *Nuevos*, *En preparación* y *Listos para entregar* —
con el pedido más antiguo arriba, los productos en grande y las notas destacadas. Cada tarjeta muestra los **minutos de espera**
(amarillo desde 8 minutos, rojo desde 15). Botones grandes: *Empezar*, *Listo* y *Volver*. Se actualiza solo cada 5 segundos
y suena un aviso cuando llega un pedido nuevo (se puede silenciar; algunos navegadores piden tocar la pantalla una vez para permitir sonido).
*Pantalla completa* deja el monitor ocupando toda la tablet. Cuando en el mostrador se marca *Entregado*, el pedido sale del monitor.

**3. Pedidos del día**: estados **Pendiente → En preparación → Listo → Entregado**, o **Anulado** (pide motivo).
Al anular, el pedido deja de sumar en la caja y se devuelve el stock de su receta. Si te equivocaste de medio de pago,
usa *corregir* junto al pago. Anular y corregir solo se puede mientras la caja de ese pedido siga abierta.

**Cambiar un producto ya pagado** (el cliente pide otro después de pagar). Solo para productos marcados **"Se puede cambiar después de pagado"**, en *Productos y recetas → Editar* (salen con la etiqueta *Cambiable*).
1. En **Pedidos del día**, toca **Cambiar producto** en el pedido.
2. Elige qué línea cambiar y la cantidad, si eran varios.
3. Elige el producto nuevo y sus opciones (leche, syrup…). La ventana muestra lo pagado, lo nuevo y la diferencia:
   - **Más caro:** se cobra la **diferencia** con la ventana de cobro de siempre (efectivo, tarjeta, máquina Mercado Pago, a cuenta). Ese pago suma en la caja abierta.
   - **Mismo precio:** se cambia sin cobro.
   - **Más barato:** se cambia **sin devolver dinero**. La línea nueva queda con el precio que se pagó.
- El descuento que tenía la línea pasa al producto nuevo (en proporción, si se cambia solo una parte).
- **Stock:** lo que el cliente devolvió **entra** a la tienda y lo nuevo **sale**. Cada insumo de la receta (y de la opción elegida) tiene su movimiento: *Entrada por cambio de producto* y *Salida por cambio de producto*. Se ven en *Stock → Movimientos* y en el historial de producción.
  - La venta original no se toca.
  - Si un insumo lo usan los dos productos (ej. el vaso), tiene una entrada y una salida.
  - Si después se anula la venta, se revierten la venta y sus cambios.
- El cambio queda en el **Historial** del pedido, con lo que entra y sale del stock. Por ejemplo: *"Cambio: 1 × Espresso → 1 × Latte; diferencia pagada $1.000 (Efectivo); stock: entra 0,018 kg Café, 1 un Vaso; sale 0,018 kg Café, 0,25 lt Leche, 1 un Vaso"*.
- Requiere que el sistema de producción tenga la versión con *cambios de producto* (`/api/pos/cambios`). Si no la tiene, el envío queda con error en *Configuración → Descuentos de stock enviados* hasta actualizarlo, y ahí se puede reintentar.
- Solo se puede mientras la caja de ese pedido siga abierta, y no en ventas anuladas ni ya pagadas en un pago de cuenta de cliente.
- Permiso: *Pedidos del día → Cambiar un producto ya pagado*. Lo tienen los perfiles que pueden cambiar el estado de los pedidos.

**4. Cerrar la caja** (pestaña **Caja** → *Cerrar caja*): el sistema muestra lo **esperado** por cada medio
(en efectivo = fondo inicial + ventas en efectivo; el vuelto ya está descontado). Escribe lo **contado**
(el efectivo de la gaveta y, para tarjetas, el total del cierre del terminal) y verás la **diferencia**. Se puede imprimir.
Puede haber varios turnos al día; abajo aparecen los turnos de la fecha elegida.

## Informes de gestión

Pestaña **Informes**. La ven el administrador y el encargado (permiso *Informes de gestión*). El encargado ve solo su tienda.

- Elige el período con las fechas o con los botones *Hoy*, *Ayer*, *Últimos 7 días*, *Este mes* y *Mes anterior* (hasta 400 días). El administrador también elige la tienda.
- **Categoría:** filtra por categoría o subcategoría. Una categoría principal ("Cafés (todas)") incluye sus subcategorías.
  - Con este filtro, los informes muestran solo lo vendido de esa categoría: el mix, los días y las horas, los descuentos, y las tiendas y cajeros.
  - Los **medios de pago**, las **propinas** y las **ventas anuladas** no se muestran, porque se pagan por la venta completa y no se pueden separar por categoría.
- En la tabla del mix no aparecen las columnas de categoría y subcategoría, para que se lea mejor en el celular. Para ver por categoría, usa el filtro o la tabla *Ventas por categoría y subcategoría*.
- Arriba se ven la **venta bruta** (con IVA), la **venta neta** (sin IVA) y el IVA, los **tickets**, el **ticket promedio**, las **unidades**, la **venta promedio por día**, los **descuentos**, las **propinas** y las **ventas anuladas**.
- Hay cinco informes. Cada uno tiene gráficos (al pasar el dedo o el mouse sobre una barra se ve el detalle) y tablas:
  - **Mix de productos:** cuenta las unidades, los tickets, el valor sin descuentos, los descuentos, la venta bruta, la venta neta y el % de cada producto. También muestra el ranking y la **clase ABC**: A es el 80% de la venta, B el 15% siguiente y C el 5% final. Además resume las ventas por categoría y subcategoría.
    Debajo de cada producto con opciones va **una línea más adentro por cada opción elegida al vender** (por ejemplo *↳ Leche vegetal · Tipo de leche*). Cada línea trae sus unidades, tickets, valor sin descuentos, descuentos, venta bruta, venta neta y % de la venta.
    - En el celular, cada opción es una tarjeta más angosta, solo con unidades, venta neta y %.
    - Las opciones salen con el nombre que tenían al momento de la venta. En la descarga a Excel van como filas bajo el producto.
    - Las líneas de opción no se suman al total: cada grupo (leche, syrup…) vuelve a repartir las mismas unidades del producto.
  - **Productos y rentabilidad:** tiene sus propios filtros.
    - *Productos y modificadores* elige qué mostrar: solo productos, productos y modificadores, o solo modificadores. Un modificador es una opción elegida al vender, como la leche vegetal. Con *Productos y modificadores*, el precio extra de cada opción y lo que consume pasan a su propia línea; el total no cambia.
    - *Turno* filtra por una caja (apertura y cierre). *Cantidad* muestra el Top 5, 10 o 20, o todos. *Buscar producto* filtra por nombre.
    - Arriba muestra estas cifras:
      - **Total de productos vendidos**, comparado con el período anterior del mismo largo.
      - **Venta bruta** (con IVA) y **venta neta** (sin IVA).
      - **CMV** (costo de mercadería vendida) y su % de la venta neta.
      - **Margen bruto** = venta neta − CMV.
      - Qué parte de la venta hacen los **3 productos que más venden**.
    - Debajo vienen cinco secciones:
      - **Productos por cantidad de ventas**: se ordena por cantidad o por venta.
      - **Evolución de ventas por producto**: columnas apiladas por hora (si eliges un día), por día o por mes, en *Gráfico* o *Tabla*. Los 8 primeros productos tienen su color; el resto va junto en *Otros*.
      - **Ventas por categoría** y **por subcategoría**, con su %.
      - **Rentabilidad**: cantidad, venta neta, costo unitario (el de su receta), CMV %, costo total, margen y markup de cada producto. Se ordena por cantidad, venta, margen, CMV % o markup.
    - El costo sale de las **recetas de venta** del POS y de las opciones elegidas, valorizadas con el costo de cada artículo en el sistema de producción.
      - Los insumos van al **último precio de compra** a proveedores. Los productos elaborados van según su receta en producción, con los ingredientes a ese último precio.
      - Se usan las recetas y los costos vigentes, no los del día de la venta.
      - El POS guarda los costos y los renueva cada 15 segundos. Si el sistema de producción no responde, usa los últimos guardados y lo avisa.
      - Un producto sin receta muestra *Sin receta* y no tiene costo ni margen.
      - Los costos van sin IVA, así que se comparan con la venta neta: CMV % = costo ÷ venta neta; margen = venta neta − costo; markup = margen ÷ costo.
  - **Ventas por día y hora:** cada día del período, el promedio por día de la semana y cada hora (las horas peak).
  - **Medios, descuentos y propinas:** lo cobrado por cada medio de pago (incluye propinas), los descuentos por motivo y por usuario, y las propinas por cajero.
  - **Tiendas y cajeros:** venta, tickets, ticket promedio, unidades, descuentos y propinas de cada tienda y cada cajero.
- **Descargar (Excel)** baja las tablas del informe abierto en un archivo CSV que se abre en Excel. **Imprimir** lo imprime o lo guarda en PDF.
- **Venta bruta** = lo cobrado por los productos, con IVA y ya con los descuentos, sin la propina. **Venta neta** = venta bruta sin IVA (19%): venta bruta ÷ 1,19. **Sin descuentos** = el valor a precio de lista, antes de descuentos. Los gráficos de venta muestran la venta bruta. Las ventas anuladas no se cuentan (aparecen aparte). Si una venta tiene un descuento al total, ese descuento se reparte entre sus productos según su valor.

## Recetas de venta y descuento de stock

El stock de ingredientes vive en el **sistema de producción y logística**. Cada producto del POS puede tener una receta
(por ejemplo, *Café con leche* = 0,018 kg de café + 0,2 lt de leche + 1 vaso). Al cobrar una venta, el POS envía al
sistema de producción lo que se consumió para que lo descuente del stock de esa tienda; si la venta se anula, envía la devolución.

- **Unidad de receta:** las cantidades se escriben en la **unidad de receta** que tiene cada insumo de punto de venta en el
  sistema de producción (*Artículos → Puntos de venta → Unidad en recetas*). Por ejemplo, el café se compra y se lleva en
  stock en **kg**, pero la receta dice **18 g**. El POS guarda la cantidad en la unidad del artículo (0,018 kg) y descuenta
  eso del stock. La columna Unidad muestra la equivalencia (1 kg = 1000 g) y el costo unitario va por unidad de receta.
  - Los artículos sin unidad de receta (y los desechables y productos) siguen en su unidad de siempre.
  - Si producción cambia la equivalencia, las recetas guardadas se ponen al día solas al consultar los artículos: lo que
    se descuenta del stock no cambia.
  - **Toma de inventario:** esos insumos se **cuentan en la unidad de receta** (ej. 750 g de café). El stock del sistema,
    el conteo y la diferencia se ven en g; al confirmar, el POS envía a producción el conteo convertido (0,75 kg), así el
    stock queda igual en los dos sistemas. La fila muestra la equivalencia (1 kg = 1000 g).
  - **Stock:** se ve en la unidad de receta (1.500 g) con la del artículo debajo (1,5 kg). Las transferencias y la recepción
    de despachos siguen en la unidad del artículo, igual que en producción.
- **Insumos clave:** en la receta, la columna **Clave** marca los insumos sin los que el producto no se puede vender. Por ejemplo, en el galletón es clave la galleta, pero no la bolsa ni la servilleta.
  - En **Vender**, un producto cuyo insumo clave no alcanza en el stock de la tienda, según el sistema de producción, se ve **en rojo** con la etiqueta *"Sin stock: …"*.
  - Igual se puede vender: al tocarlo aparece un aviso.
  - Se consulta al entrar a Vender y cada 30 segundos. El servidor guarda la respuesta 20 segundos por tienda, para no consultar a producción desde cada caja.
  - Sin conexión no se marca nada, porque no se sabe el stock (`GET /api/faltantes?tienda_id=`).

- **En línea cada 15 segundos.** Cada venta se envía apenas se cobra. Además, cada 15 segundos el POS:
  - reenvía lo que haya quedado pendiente;
  - trae los costos de los artículos (para recetas e informes).

  La pantalla **Stock actual** vuelve a consultar el stock cada 15 segundos mientras está abierta. Se puede cambiar el intervalo con la variable `POS_SYNC_CADA` (en segundos, mínimo 5).
- La venta **nunca se bloquea**: si el sistema de producción no responde, el descuento queda *por enviar* y se reintenta solo cada 15 segundos.
- **Falta de stock:** si a la tienda le falta un insumo, el sistema de producción descuenta igual y deja el saldo **negativo**. Se cuadra con el próximo despacho o inventario.
- Si el sistema lo rechaza (por ejemplo, una tienda sin vincular o un artículo inactivo), queda **con error** en
  *Configuración → Descuentos de stock enviados*, donde el administrador puede **reintentar** (después de corregir) o **descartar**.

**Para activarlo** (como administrador, en **Configuración**):
1. En *Conexión*, escribe la dirección del sistema de producción (ej. `https://nata-schlott.onrender.com`) y un **token**:
   una clave larga (mínimo 16 caracteres) que debe ser **la misma** que se configure en el sistema de producción.
   Inventa una nueva solo para esto; no la compartas por chat ni correo.
2. Toca *Probar conexión*.
3. En *Tiendas vinculadas*, elige para cada tienda del POS su tienda en el sistema de producción.
4. En **Productos y recetas** → *Receta*, busca los ingredientes (vienen del sistema de producción) y escribe la cantidad por unidad vendida.
   Solo aparecen los artículos que tienen stock en tienda: **productos (P)** e **insumos de punto de venta o desechables (IPV / IDA)**.
   Un insumo de producción (harina, por ejemplo) no aparece; si algo que se usa en la tienda no sale en la lista, márcalo como de punto de venta o desechable en el sistema de producción.

**Costo de la receta:** cada ingrediente muestra su costo unitario (sin IVA, del sistema de producción) y su costo = cantidad × costo unitario. Abajo se ven:
- El **costo del producto**: la suma de los ingredientes.
- El precio de venta con IVA y el **precio neto** sin IVA.
- El **margen** (precio neto − costo) y el **CMV %** (costo ÷ precio neto).

El costo se recalcula al cambiar las cantidades. Lo que consume la opción elegida al vender (por ejemplo, la leche) se suma aparte, en los informes. En la lista de *Productos y recetas*, cada producto con receta muestra su costo y su CMV %; un `*` indica que falta el costo de algún ingrediente. Los informes de *Productos y rentabilidad* usan ese mismo costo.

El token se genera en el sistema de producción (*Configuración → Conexión con el POS*); se muestra **una sola vez**, así que cópialo de inmediato en el POS.
Los descuentos que quedaron con error por "stock insuficiente" antes de este cambio se aplican al tocar **Reintentar**. Esto requiere el sistema de producción actualizado.

> Esto requiere que el sistema de producción tenga habilitada la conexión con el POS (rutas `/api/pos/...`).
> El detalle técnico está más abajo, en *Contrato con el sistema de producción*.

## Sin internet (modo sin conexión)

Si se corta internet en la tienda, **se puede seguir vendiendo** en la tablet, el celular o el PC:

- Arriba a la derecha hay un indicador: **En línea** / **Sin conexión**, y cuántas ventas quedan **por enviar**.
  Al tocarlo se ven las ventas guardadas en el equipo.
- Sin conexión, al cobrar, la venta se guarda **en ese equipo** con un **número provisorio** (letra del equipo + número,
  por ejemplo **K-7**). Se imprime la comanda y el ticket igual que siempre (dicen "provisorio").
- Cuando vuelve internet, las ventas se **envían solas** (cada 20 segundos se revisa la conexión) y reciben su **número normal
  del día**. En *Pedidos del día* quedan con la nota "Hecho sin conexión (provisorio K-7)", y en el indicador se ve qué
  número final recibió cada provisorio. Se cuentan en la caja y descuentan stock igual que las demás.
- Una venta hecha sin conexión que **todavía no se envía** se puede **anular** desde el indicador (con motivo): llega anulada
  al sistema para que quede registro y no descuenta stock.
- Si el navegador se cierra o se recarga sin internet, la aplicación vuelve a abrir con la última sesión del equipo
  (queda guardada en el equipo la primera vez que se abre con internet). Conviene **instalarla**: en Chrome, menú ⋮ → *Instalar
  aplicación* o *Agregar a la pantalla de inicio*.
- También funciona cuando el **wifi está conectado pero no hay internet** (el caso más común en la tienda): si el servidor no
  contesta en unos segundos, la aplicación abre con lo guardado en el equipo (unos 6 segundos) en vez de quedarse esperando.
- Requisito: el equipo tiene que haber abierto el POS **con internet al menos una vez** y haber entrado a *Vender*
  con la caja abierta (así guarda el catálogo, los medios de pago y la caja). No se debe usar **Salir** antes de quedarse
  sin internet: sin conexión no se puede ingresar.

**Qué funciona y qué no sin internet**

| Funciona sin internet | Necesita internet |
|---|---|
| Vender y cobrar (con la caja que estaba abierta) | Abrir y cerrar caja |
| Imprimir comanda y ticket | Ver *Pedidos del día* y cambiar estados |
| Anular ventas aún no enviadas | Anular ventas ya enviadas, corregir pagos |
| | Monitor de cocina (**no ve las ventas sin conexión hasta que se envíen: entrega la comanda impresa**) |
| | Stock, inventario, productos, usuarios, perfiles, configuración |
| | Ingresar con otro usuario |

**Qué pasa al enviar**
- El servidor manda: no duplica una venta aunque se envíe dos veces, y revisa los permisos del usuario en ese momento.
- La venta ya ocurrió, así que **no se rechaza** por cambios hechos mientras no había internet (precio distinto, producto o
  medio de pago desactivado, caja cerrada): se registra con lo que se cobró y queda marcada **"Revisar"** con el detalle.
- Si al volver internet **no hay ninguna caja abierta** en la tienda, las ventas esperan en el equipo hasta que alguien abra la caja.
- Si el servidor rechaza una venta (por ejemplo, el usuario ya no tiene permiso para vender), queda **"con problema"** en el
  indicador, con el motivo y los botones *Reintentar* o *Descartar*.
- Las ventas quedan guardadas por usuario: si en el equipo entra otra persona, las ventas pendientes del primero se envían
  cuando él vuelva a ingresar ahí. Al presionar *Salir* con ventas pendientes, el POS avisa.

> No uses el navegador en modo incógnito/privado en las tablets de la tienda: ahí no se pueden guardar ventas en el equipo.

## Stock de la tienda

En el menú, **Stock** agrupa cuatro pestañas: **Stock actual**, **Movimientos**, **Inventario** y **Transferencias**. Cada perfil ve solo las que tiene permitidas.

**Stock actual** muestra el stock de los **insumos** de la tienda según el sistema de producción. Para el POS, todos son insumos:
- los productos de producción (P), como una torta entera;
- los insumos de punto de venta (IPV);
- los desechables (IDA).

Los productos del POS (los de la lista de precios) no tienen stock propio: al venderse, su receta descuenta estos insumos.
- El filtro **Categoría** usa las categorías del sistema de producción, incluidas las de los productos P. Cada una muestra cuántos insumos tiene.
- También hay un buscador y el filtro *Solo bajo mínimo*.
- La pantalla se actualiza sola cada 15 segundos y conserva los filtros. Si hay ventas que aún no se descuentan allá (sin conexión o con error), lo avisa arriba.
Requiere la conexión configurada y la tienda vinculada.

### Historial de movimientos

En **Stock → Movimientos** se ve todo lo que entró y salió de la tienda en un rango de fechas, tal como lo registra el
sistema de producción. Incluye ventas, recepciones desde la central, devoluciones, mermas, tomas de inventario,
transferencias y anulaciones.
- Por defecto muestra los últimos 7 días. Se puede elegir el rango, hasta un año.
- Se puede filtrar por **categoría** (las del sistema de producción, incluidas las de los productos P; la lista de artículos se acota a esa categoría), por **artículo**, por tipo de **movimiento**, por **sentido** (entradas o salidas) y con el buscador.
- Cada fila muestra la cantidad que entró o salió, el **saldo** que quedó y el detalle: hacia o desde qué tienda,
  observación y usuario.
- Desde la tabla de stock, el botón **Movimientos** de cada artículo abre el historial de ese artículo de los últimos
  30 días, con el total de entradas, el total de salidas y el saldo.
- Las ventas aparecen cuando ya se descontaron en el sistema de producción. Si están pendientes de envío, aún no se ven.
- **Documento de cada movimiento:** al tocar un movimiento, se abre **a la derecha** el documento que lo originó.
  En una tablet o un celular se abre como un panel sobre la pantalla. Muestra tipo y número, fecha, estado, datos
  (desde/hacia, motivo, quién lo registró, guía…), observación y sus líneas, con el artículo del movimiento resaltado.
  - Ventas y transferencias del POS se muestran con los datos del POS: productos, pagos y total, o quién la envió y la recibió.
  - Despachos, mermas, salidas, devoluciones y tomas de inventario se piden al sistema de producción. Solo se muestran
    las líneas de esa tienda, y nunca documentos de otra tienda.
  - Requiere el permiso **"Documentos de los movimientos → Ver"** del perfil (pestaña Perfiles). Por defecto lo tienen
    Administrador y Encargado de tienda; el Vendedor ve los movimientos, pero no puede abrir sus documentos.

## Toma de inventario

**Stock → Inventario**:
1. Escribe el **motivo** (obligatorio) y toca *Comenzar a contar*. Se sugieren los mismos motivos que en la toma de inventario del sistema de producción (*Inventario mensual, Inventario semanal, Cierre de mes, Control aleatorio, Recuento por diferencia*), y también se puede escribir otro. El motivo llega a producción con la toma y sale en la lista de tomas y en el documento impreso.
   Aparte hay un **Comentario** opcional, para anotar lo que se quiera. Se puede escribir al comenzar o mientras se cuenta, y se guarda solo.
   Sale en la lista de tomas, en el detalle y en el documento. Como producción tiene un solo campo, recibe *motivo · comentario*. Se carga la lista de artículos de la tienda (P, IPV e IDA), cada uno con su categoría del sistema de producción. El filtro **Categoría** permite contar por categoría (por ejemplo, primero Lácteos y después Desechables). Las tomas iniciadas antes de este cambio muestran sus artículos como *Sin categoría*.
2. Escribe lo contado en cada artículo (acepta decimales con coma: `1,5`). **Se guarda solo**, así que se puede contar entre
   varias personas o retomar después. Lo que no cuentes no se ajusta. Por defecto no muestra el stock del sistema para no
   influir en el conteo; se puede activar *Mostrar stock del sistema*.
3. Quien tenga el permiso *Confirmar la toma de inventario* (por defecto, encargado y administrador) toca **Revisar y confirmar**: ve las diferencias estimadas y confirma. El sistema de producción deja el stock
   **igual a lo contado** y registra la toma en su historial de inventarios.

- Hay una sola toma en curso por tienda. Se puede *Descartar* si no se ha confirmado.
- Antes de confirmar, el POS envía las ventas pendientes; si alguna no se pudo descontar, no deja confirmar hasta resolverla
  (para que el ajuste no quede descuadrado).
- Conviene contar con la tienda sin ventas (antes de abrir o después de cerrar).
- Las tomas confirmadas quedan en *Tomas anteriores* con el detalle de diferencias.

> El stock y la toma de inventario necesitan que el sistema de producción tenga las rutas `/api/pos/stock` y `/api/pos/inventarios`.

## Documentos con folio correlativo

Los **traspasos entre tiendas** y las **tomas de inventario** generan un documento con **número correlativo**
(N° 000001, 000002, …). Cada tipo tiene su propia numeración, compartida por todas las tiendas.
- **Cabecera:** número, fecha, estado, desde/hacia (o tienda), quién lo armó, envió, recibió o confirmó, y observación.
- **Detalle:** cada artículo con código, unidad y cantidad, más lo recibido o el conteo y la diferencia.
- Se abre con **Ver** y se imprime con **Imprimir documento** en hoja carta/A4, con espacio para firmas de quien entrega y quien recibe.
- **Traspaso:** recibe su número al enviarlo, y ese número llega también al historial del sistema de producción.
  Si el envío falla (por ejemplo, por falta de stock), el borrador conserva su número para reintentarlo. Si después
  se descarta, no se borra: queda **anulado**, para que la numeración no tenga saltos.
- **Toma de inventario:** recibe su número al confirmarse. Los borradores descartados no gastan número.
- Ningún número se repite ni se salta. Los documentos que ya existían se numeraron en orden de fecha al actualizar.

## Borrar ventas (de prueba)

En **Configuración → Borrar ventas** (solo el perfil Administrador):
1. Elige **desde**, **hasta** y la **tienda** (o todas).
2. Toca **Ver qué se borra**. Muestra cuántas ventas hay (y cuántas anuladas), el total vendido, cuántos envíos de stock ya se aplicaron en producción y cuántos turnos de caja se borrarán.
3. Escribe **BORRAR** y confirma.

Qué se borra:
- **En el POS:** las ventas con sus líneas, pagos, cambios, historial y envíos de stock. También los turnos de caja **cerrados** que queden sin ventas; la caja abierta se mantiene. Los cobros de la máquina Mercado Pago quedan en *Cobros Mercado Pago*, sin venta.
- **En el sistema de producción:** todos los movimientos de stock de esas ventas: ventas, entradas y salidas por cambio, y sus anulaciones. El stock de cada tienda vuelve a como estaba antes de esas ventas, y el saldo del historial de esos artículos se recalcula.

Condiciones:
- Primero se borra en producción. Si no hay conexión o producción no tiene esta función, **no se borra nada** y se puede reintentar.
- Se borran **con cualquier medio de pago**: efectivo, tarjeta, máquina Mercado Pago o a cuenta del cliente.
  - Si una venta a cuenta ya se pagó en un **pago de cuenta** y ese pago solo cubría ventas borradas, el pago de cuenta también se borra.
  - Si además pagó ventas fuera del período, se conserva y solo pierde las ventas borradas. La vista previa lo indica.
- **No se puede deshacer.**

## Mermas

**Stock → Mermas** registra lo que se pierde en la tienda: productos (P), insumos de punto de venta (IPV) y desechables (IDA) vencidos, rotos o caídos.
- **Registrar merma:** busca los artículos (por categoría o texto, con su stock), y escribe la cantidad, el **motivo** (los mismos motivos de producción) y una observación opcional. Se pueden registrar varios artículos a la vez.
  - El stock de la tienda baja de inmediato en el sistema de producción. Como en las ventas, puede quedar negativo, porque la merma ya ocurrió.
  - En el historial aparece como *Merma*, con "POS · quién la registró · observación".
- La lista muestra las mermas del rango de fechas (por defecto, los últimos 30 días) con su valor a costo, y el total vigente.
- **Anular** (con motivo): el stock vuelve a la tienda. Queda anulada también en producción.
- Necesita conexión. Si no hay, no se registra nada y se puede reintentar; un reintento nunca descuenta dos veces.
- **Permisos** (módulo *Mermas de la tienda*): ver y registrar los tienen Vendedor, Encargado y Administrador; anular, solo Encargado y Administrador.
- Producción: `GET /api/pos/mermas?tienda_id=&desde=&hasta=` (motivos y mermas), `POST /api/pos/mermas` (`{referencia, tienda_id, responsable, fecha_hora, items: [{articulo_id, cantidad, motivo_id, obs}]}`, todo o nada, idempotente por referencia) y `POST /api/pos/mermas/anular` (`{tienda_id, merma_id, motivo, responsable}`).

## Recepciones

**Stock → Recepciones** reúne todo lo que llega a la tienda.

- **Despachos de la central:** son las guías de despacho que emite el sistema de producción.
  - Si en producción la tienda tiene marcado *"Recibe los despachos en el POS"* (Tiendas → Editar), la central descuenta al despachar y la guía queda **En camino**.
  - El stock entra a la tienda cuando alguien la recibe aquí. Para eso toca **Recibir**, revisa lo que llegó (se puede filtrar por categoría) y corrige lo que llegó en menor cantidad o no llegó.
  - Lo que falta **vuelve a la bodega central** y queda registrado como faltante. Producción lo ve en la guía (*Recibida con faltantes*, con la columna *Recibido*) y en su historial (*Faltante de despacho*).
  - No se puede recibir más de lo despachado. Si llegó de más, hay que avisar a la central.
  - Recibir necesita conexión: si el sistema de producción no responde, no se recibe nada y se puede reintentar. Un reintento nunca suma dos veces.
  - Si la tienda no tiene la opción marcada, sus guías entran al stock al despacharlas, como siempre, y esta sección lo explica.
  - **Corregir una guía ya recibida:** en las guías recibidas aparece **Editar**. Se cambia lo que realmente llegó de cada artículo (nunca más de lo despachado) y se escribe el motivo, que es obligatorio.
    - Si llegó más de lo anotado, la diferencia pasa de la central a la tienda. Si llegó menos, sale de la tienda y vuelve a la central; la tienda puede quedar negativa si ya vendió lo anotado de más.
    - En el historial aparece como *Corrección de recepción*. Cada corrección queda en **Ver** de la guía, y producción la ve en las *Modificaciones* de la guía.
    - Requiere el permiso especial **"Corregir lo recibido en guías de despacho ya recibidas"** (Perfiles). Por defecto lo tienen Administrador y Encargado de tienda, no el Vendedor.
    - Un reintento del mismo envío no se aplica dos veces.
- **Transferencias de otras tiendas:** son los traspasos en camino a esta tienda. Se reciben igual (ver *Transferencias entre tiendas*).
- Se muestran las guías en camino y las recibidas en los últimos 60 días, más las últimas transferencias recibidas. La pantalla se actualiza sola cada 15 segundos.
- Permisos: ver usa *Transferencias y recepciones → Ver*, y recibir usa *→ Modificar* (*Recibir transferencias y despachos de la central*).

## Transferencias entre tiendas

Para mover insumos o productos de una tienda a otra (por ejemplo, prestar leche a otra tienda que se quedó sin stock).
El stock se mueve en el sistema de producción, igual que con las ventas y el inventario.

1. **La tienda que envía** entra a **Transferencias → Nueva transferencia**, elige la tienda de destino y escribe la
   cantidad de cada artículo. Ve cuánto hay en su tienda; si no alcanza, aparece "no alcanza".
   La lista se puede filtrar por **categoría** (las del sistema de producción, incluidas las de los productos P) y con el buscador.
2. **Enviar ahora** descuenta el stock de la tienda que envía. La transferencia queda **En camino**.
   También se puede **guardar como borrador** y enviar después. Si el sistema dice que no hay stock suficiente, lo armado
   queda como borrador para corregirlo.
3. **La tienda que recibe** ve el aviso "transferencia en camino". Cuando llega la mercadería, presiona **Recibir** y
   revisa las cantidades. Si algo llegó incompleto, corrige el número: la diferencia queda registrada como **faltante**.
   Al confirmar, lo recibido se suma al stock de esa tienda.
4. Mientras no se recibe, la tienda que envía puede **anularla** con un motivo, y el stock vuelve a su tienda.
   Solo puede hacerlo quien tiene el permiso de anular transferencias (por defecto, el encargado).

Permisos (pestaña Perfiles, módulo "Transferencias entre tiendas"): ver, armar y enviar (agregar), recibir (modificar),
anular (eliminar). Ambas tiendas deben estar vinculadas a su tienda del sistema de producción (Configuración).

> Necesita que el sistema de producción publicado tenga las llamadas de transferencias (ya están hechas; súbelo a
> Render junto con el POS). Si no las tiene, el POS muestra "El sistema de producción todavía no tiene la función de transferencias".

## Impresión

Funciona con cualquier impresora; está configurada para la térmica **Xprinter XP-80** (papel de 80 mm, 72 mm
imprimibles, 203 dpi):

- El ticket y la comanda miden **72 mm de ancho**, centrados en el papel, con letra en negrita (en papel térmico la letra
  delgada sale pálida). Los nombres largos pasan a la línea siguiente y los montos quedan alineados a la derecha.
- El **largo de la página se calcula para cada ticket** (ej. 116 mm un ticket con varios productos), así la impresora no
  bota papel en blanco. **Mínimo 90 mm**: si la página quedara más corta que su ancho (80 mm), Chrome la toma como
  horizontal y el ticket sale impreso girado 90°. Al terminar de imprimir se vuelve al tamaño normal.
- Si aun así sale girado: en la ventana de impresión de Chrome, en *Diseño*, elige **Vertical**; y en Windows, en
  *Preferencias de impresión* de la XP-80, orientación **Vertical**.
- Los documentos de stock (transferencias, inventarios, guías) se siguen imprimiendo en hoja A4.

### Instalar la XP-80 en un computador con Windows (USB)
1. Instala el driver de Xprinter (viene en el CD o en la página de Xprinter: "XP-80 driver"). Conecta la impresora por USB
   y enciéndela; debe aparecer como **XP-80** (o "XP-80C") en *Configuración → Impresoras*.
2. En *Preferencias de impresión* de la XP-80: papel **80 mm (72 mm)**, y en el corte, **cortar al final del documento**.
3. En el POS, al imprimir la primera vez, en la ventana de Chrome:
   - Destino: **XP-80**.
   - *Más opciones*: Márgenes **Ninguno**, Escala **Predeterminada (100%)**, y **desactiva "Encabezados y pies de página"**.
   Chrome recuerda estas opciones para las siguientes impresiones.
4. **Imprimir sin la ventana** (opcional, para vender más rápido): deja la XP-80 como impresora predeterminada de Windows
   (*Configuración → Impresoras → XP-80 → Establecer como predeterminada*; desactiva "Permitir que Windows administre la
   impresora predeterminada") y ejecuta **`acceso_directo_impresion.bat`** (doble clic). Crea en el Escritorio el acceso
   **"POS Nata y Schlott"**: abre el POS como app, con su propio perfil de Chrome (la primera vez hay que ingresar), e
   imprime directo en la impresora predeterminada con `--kiosk-printing`. El Chrome normal sigue igual.

### Tablet o celular Android (Bluetooth, USB o red)
Android no trae controlador para impresoras térmicas: instala un **servicio de impresión** desde Google Play que soporte
ESC/POS, por ejemplo **RawBT** (o el que recomiende Xprinter para tu modelo). Empareja la XP-80 (Bluetooth) o conéctala
(USB OTG / red), elige papel de **80 mm**. Funciona igual en la app (APK) y en Chrome.

**En Android, el ticket, la comanda, el pago de cuenta y el cierre de caja se envían directo a RawBT** (sin la ventana de
impresión), como texto para impresora térmica: 48 columnas (todo el ancho de 72 mm), letra en negrita y **doble alto**,
montos a la derecha, títulos en tamaño doble, avance de 4 líneas y
**corte al final**. Así sale del largo justo. Con la ventana de impresión de Android no se puede, porque Chrome usa el papel del
servicio de impresión y deja espacio en blanco sin cortar.
- Requiere la app **RawBT** instalada y configurada con la impresora (si no está instalada, se abre Google Play).
- Las tildes y la ñ usan la página de códigos **WPC1252** (n° 16 de la XP-80).
- Para volver a la ventana de impresión en un equipo: *Configuración → Impresión en este equipo (Android)* → desmarcar
  "Imprimir directo con RawBT". Se guarda solo en ese equipo.
- Los documentos de stock en hoja A4 siguen usando la ventana de impresión.
- **Con ESCPrint u otro servicio de impresión** (ventana de impresión): el servicio fija el largo de la página (en ESCPrint,
  *Print Length*, 80–350 mm) y siempre avanza ese largo antes de cortar. En Android el POS no pide tamaño de página, así el
  ticket parte arriba sin espacio en blanco. Para que bote menos papel, baja *Print Length* (ej. 120 mm); un ticket más
  largo que eso se corta en dos. Para el largo justo, usar RawBT.

### Compartir la XP-80 con otros equipos (wifi)
La XP-80 de la tienda está en la red wifi con la IP **192.168.100.40** (puerto 9100). Cada equipo conectado a **la misma
wifi** imprime **directo** en ella; no pasa por otro computador, así que funciona aunque los demás estén apagados.

1. **Fija la IP de la impresora** (una vez): en el router, reserva la IP 192.168.100.40 para la impresora (DHCP
   reservado / IP fija). Si cambia, ningún equipo podrá imprimir hasta volver a configurarlo.
2. **Otro computador con Windows:** instala el driver de la XP-80 y en *Configuración → Impresoras → Agregar impresora →
   La impresora que deseo no está en la lista → Agregar una impresora por dirección TCP/IP*, escribe **192.168.100.40**,
   elige el driver **Xprinter XP-80** y ponle de nombre "XP-80". Luego, igual que en el primer computador: márgenes
   **Ninguno**, sin encabezados, y si quieres impresión directa, `acceso_directo_impresion.bat`.
3. **Tablet o celular Android:** instala **RawBT** (Google Play) → *Configuración → Conexión: Red (Wi-Fi/Ethernet)* →
   IP **192.168.100.40**, puerto **9100** → papel **80 mm** (576 puntos). Al imprimir desde el POS (app o Chrome), elige
   la impresora **RawBT**.
4. **iPad/iPhone:** la XP-80 no es compatible con AirPrint; para usar la impresora desde el POS hace falta un computador
   o una tablet Android.

Los tickets de todos los equipos salen en la misma impresora, uno tras otro.

### Por red (si tu XP-80 tiene puerto LAN)
Asígnale una IP fija (se imprime con la hoja de prueba: mantén apretado el botón FEED al encenderla) y agrégala en Windows
como impresora TCP/IP con el driver de la XP-80. Desde ahí, igual que por USB.

## Usarlo desde las tablets de la tienda

Con `iniciar.bat` el POS solo se abre en ese mismo computador. Para usarlo en tablets y celulares, publícalo en Render
(https://pos-nata-schlott.onrender.com) y usa una de estas formas:

### Android: la app (APK)
- El archivo es **`app-android\POS-Nata-Schlott.apk`** (en este computador). Abre la dirección del POS en Render como una app
  a pantalla completa, con su ícono "POS N&S". Requiere Android 7 o superior.
- Para instalarla en una tablet: copia el APK a la tablet (cable, Drive o correo a ti mismo), ábrelo y acepta
  *"Permitir instalar apps de este origen"*. No necesita Google Play.
- La barra con la dirección se oculta solo cuando Render publica el archivo `/.well-known/assetlinks.json`
  (es `static/assetlinks.json`; viene al subir esta versión a GitHub). Antes de eso la app funciona igual, pero muestra una barra arriba.
- **La llave de firma** (`app-android\pos-nata-schlott.keystore` y `LLAVE-ANDROID-GUARDAR.txt`) es necesaria para cualquier
  actualización futura de la app. **Guárdala en un lugar seguro y no la subas a GitHub** (el `.gitignore` la excluye).
- Las actualizaciones del POS (pantallas, funciones) **no requieren una APK nueva**: la app carga siempre la versión publicada en Render.
  Solo hay que regenerar la APK si cambia la dirección, el nombre o el ícono.
- Alternativa sin APK: en Chrome, menú ⋮ → *Instalar aplicación*.

### iPhone y iPad
Apple no permite instalar APK ni apps fuera del App Store. Para publicar en el App Store se necesita un Mac, una cuenta de
desarrollador de Apple (pagada) y Apple suele rechazar apps que solo muestran una página web. La forma práctica es:
1. Abrir https://pos-nata-schlott.onrender.com en **Safari**.
2. Botón **Compartir** (cuadrado con flecha) → **Agregar a pantalla de inicio** → *Agregar*.
3. Queda el ícono "POS N&S"; se abre a pantalla completa, como una app, y funciona sin conexión igual que en Android.

Notas para iPhone/iPad:
- La app de la pantalla de inicio tiene su **propia sesión**: hay que ingresar con usuario y clave la primera vez dentro de ella
  (no comparte la sesión con Safari).
- Ábrela al menos una vez con internet para que quede guardada en el equipo.
- No uses Safari en modo privado.

## Máquina Mercado Pago (Point)

Cuando un pedido se paga con tarjeta, completo o como parte de un pago mixto, el monto aparece solo en la máquina
Mercado Pago de la tienda. La venta se registra cuando la máquina aprueba el pago.

**Qué se necesita**
- Una máquina Point que admita integración, como la **Point Smart** o la Point Smart 2. Si tienes otro modelo,
  confirma con Mercado Pago que sirve para integrar. Si la máquina no aparece en "Ver máquinas de la cuenta", no sirve.
- La máquina vinculada a la **misma cuenta de Mercado Pago** cuyas credenciales usarás.

**Configurarlo una sola vez (administrador): asistente paso a paso**

Todo se hace en **Configuración → Máquina Mercado Pago (Point) — paso a paso**. Cada paso muestra si está *Hecho* o
*Pendiente*. Solo lo ven y usan los perfiles con permiso de Configuración.

| Paso | Quién lo hace | Qué pasa |
|---|---|---|
| 1. Aplicación y token | **Tú, en Mercado Pago** (no se puede automatizar) | Creas la aplicación y pegas el Access Token en el POS |
| 2. Sucursal y caja | **El POS, automático** | Botón "Crear sucursal y caja en Mercado Pago" por tienda |
| 3. Asociar la máquina | **Tú, en la máquina y la app de Mercado Pago** | Escaneas el QR de la máquina y eliges la sucursal y caja |
| 4. Buscar, PDV y asignar | **El POS, automático** | Botón "Buscar mi máquina" → "Pasar a PDV y asignar" |
| 5. Cobro de prueba | Tú pagas, el POS cobra y devuelve | No crea ninguna venta |

1. **Crear la aplicación (tú):** entra a [Mercado Pago Developers → Tus integraciones](https://www.mercadopago.cl/developers/panel/app)
   con la cuenta que recibe el dinero, presiona **Crear aplicación**, elige **Pagos presenciales** y **Point** (puede pedir
   verificar tu identidad). En *Credenciales de prueba* copia el **Access Token** y pégalo en el paso 1 del asistente.
   Escríbelo **solo ahí**: nunca por chat ni por correo. Queda en el servidor y no vuelve a mostrarse; nunca llega al
   navegador ni a la app. También se puede definir en Render como variable `MP_ACCESS_TOKEN`.
   El asistente muestra a qué cuenta quedó conectado y si es una **cuenta de prueba**.
2. **Sucursal y caja (automático):** en cada tienda presiona **Crear sucursal y caja en Mercado Pago**. El formulario viene
   con la dirección de la tienda; completa **comuna**, **región** y la **ubicación** (latitud y longitud: en Google Maps,
   clic derecho sobre el local y copia los números). Mercado Pago exige datos reales porque se usan para impuestos;
   el POS no inventa coordenadas y rechaza las que no son de Chile.
   Mercado Pago solo acepta la región y la comuna con **sus** nombres (los del catálogo de Mercado Libre Chile, ej.
   "RM (Metropolitana)", "Coihaique"). Por eso la comuna se **elige de la lista** que aparece al escribir, y el POS envía
   esos nombres. Si Mercado Pago rechaza la región, el POS prueba otras formas conocidas ("Región Metropolitana", el nombre
   oficial) antes de mostrar el error.
   Para empezar de cero: en el mismo paso, **Borrar y crear de nuevo** borra en Mercado Pago la caja y la sucursal de esa
   tienda (`DELETE /pos/{id}` y `DELETE /users/{user_id}/stores/{id}`, solo en la cuenta conectada). Si la máquina estaba
   asociada a esa caja, hay que desvincularla primero en la app de Mercado Pago y asociarla de nuevo después.
   Se crea la sucursal "*Tienda*" y la caja
   "*Tienda* Caja 1". Presionar dos veces o reintentar tras un corte **no duplica** nada: el POS busca primero si ya existen.
3. **Asociar la máquina (tú, en la máquina):** enciende la Point Smart 2 → "Inicia sesión en este dispositivo…" → elige
   *Soy el dueño* (o *Soy colaborador*) → escanea el QR de la máquina con la **app de Mercado Pago** (cuenta que recibe
   el dinero) → elige la sucursal y la caja de esa tienda → **Confirmar** → define la clave de la máquina.
4. **Buscar la máquina (automático):** presiona **Buscar mi máquina**. El POS muestra la máquina asociada a esa caja y con
   **Pasar a PDV y asignar** la deja en modo PDV (recibe los montos desde el POS) y asignada a la tienda. **Reiníciala.**
5. **Cobro de prueba:** si no hay un medio de pago que se cobre con la máquina, el asistente ofrece crear
   **"Tarjeta (Mercado Pago Point)"**. Luego **Hacer un cobro de prueba**: paga en la máquina y presiona
   **Devolver el pago de prueba**.
6. **Pasar a producción:** cambia el token por el **Access Token de producción** (empieza con `APP_USR-`). Como es otra
   cuenta que la de prueba, el asistente vuelve a marcar el paso 2 como pendiente: crea la sucursal y caja reales, asocia la
   máquina real y haz un cobro pequeño que después devuelves.

En **Configuración → Medios de pago** también puedes marcar "Débito" y "Crédito" con **"Se cobra con la máquina Mercado
Pago"** y elegir qué tarjetas acepta la máquina con ese medio: **todas** (el cliente elige), **solo débito** o **solo
crédito**. Según Mercado Pago, con "solo débito" la máquina rechaza las de crédito, y al revés. La sección *Todas las máquinas de la cuenta (avanzado)*
lista todas las máquinas y permite pasarlas a PDV; la asignación manual sigue en **Tiendas → Editar**.

**Webhook (recomendado):** en la aplicación de Mercado Pago, ve a *Webhooks → Configurar notificaciones* y, en
   **Modo productivo**, pon la dirección que muestra el POS (`https://<tu-pos>/api/mp/webhook`). Elige el evento
   **Order** y guarda. Copia la **clave secreta** que genera Mercado Pago y pégala en el POS, en "Clave secreta del webhook",
   o en Render como `MP_WEBHOOK_SECRET`. Así Mercado Pago avisa al POS apenas se paga, cancela o devuelve un cobro.
   - El POS revisa la firma de cada aviso y rechaza los que no la traen bien.
   - Cada aviso se **guarda antes de responder** a Mercado Pago, y un aviso repetido no se procesa dos veces.
   - El POS no confía en el contenido del aviso: vuelve a consultar la orden en Mercado Pago y solo la aplica si
     corresponde al cobro (misma referencia, máquina y monto). Si no calza, el cobro queda en **error** y no sirve para una venta.
   - Sin webhook también funciona: el POS consulta cada pocos segundos mientras espera.
   - La dirección debe ser **HTTPS público** (Render lo da). Con el POS en tu PC (`localhost`) Mercado Pago no puede avisar.

**Al cobrar**
- Elige los medios de pago como siempre (por ejemplo, $2.400 en efectivo + $5.000 en débito) y presiona **Confirmar cobro**.
- El POS muestra "Enviando el monto a la máquina…": el monto aparece en la máquina y el cliente paga.
  Si hay dos pagos con tarjeta, van uno tras otro.
- Si se **aprueba**, la venta queda registrada. Si se **rechaza**, el POS dice el motivo (por ejemplo, saldo insuficiente)
  y puedes intentarlo otra vez o cambiar el medio de pago.
- **Cancelar el cobro en la máquina** retira el monto de la máquina. Si el cliente ya está pagando, la cancelación puede
  tardar unos segundos o hacerse en la misma máquina.
- Si la máquina pide **confirmar el resultado**, el POS pregunta "¿Se aprobó?". Mira la pantalla de la máquina y responde.
  El POS lo comprueba con Mercado Pago: si aún no confirma el pago, pide esperar; si Mercado Pago dice que sí se cobró,
  queda aprobado aunque se haya respondido "No".
- Si la ventana de cobro se cierra mientras el cliente pagaba, el pago **no se pierde**: al volver a cobrar en ese equipo,
  el POS retoma el cobro o muestra el pago ya aprobado para usarlo. Si ya no corresponde, presiona **Devolver a la tarjeta**.
- **Sin internet** el medio de la máquina aparece desactivado, porque la máquina también necesita conexión. Cobra en la
  máquina aparte y regístralo con otro medio, o espera a que vuelva internet.
- **No se cobra dos veces:** cada cobro queda ligado a su venta. Un doble clic, o un reintento después de un corte,
  vuelve al mismo cobro en vez de crear otro. Mientras la máquina tenga un cobro en curso, el POS no le envía otro.
- El ticket y la venta muestran los datos que informa Mercado Pago: tipo de tarjeta, cuotas y código de autorización.
- **Informe de cobros** (pestaña **Cobros Mercado Pago**): muestra cada cobro con la máquina, como el listado de la app de
  Mercado Pago. Columnas: fecha, ID del pago (y autorización), N° de venta, forma de pago (marca, crédito/débito y cuotas),
  origen (tienda, venta / cobro de prueba / sin venta asociada, y quién cobró), estado y total.
  - Filtros: desde/hasta (por defecto, hoy), tienda, forma de pago, tarjeta, estado, origen, y búsqueda por ID, N° de venta o
    autorización.
  - Arriba se ven los cobros aprobados, el total aprobado, el total por crédito/débito y lo devuelto.
  - **Descargar (CSV)** baja lo filtrado para abrirlo en Excel.
  - Permiso propio, "Informe de cobros Mercado Pago": lo tienen Administrador y Encargado de tienda. Quien no trabaja con
    todas las tiendas ve solo la suya.
  En **Pedidos del día**, cada venta muestra bajo los pagos la línea de Mercado Pago con la tarjeta y el **estado del cobro**
  (Aprobado, Devuelto…; en color de alerta si no está aprobado). En *Historial* aparece además el N° de pago de Mercado Pago.

**Anular una venta pagada con la máquina**: al anular aparece marcada la opción "Devolver a la tarjeta…", y el POS pide
la devolución a Mercado Pago. Si fallara, el aviso lo indica y la devolución se hace desde la app de Mercado Pago.

## Publicarlo en Render

1. Crea un repositorio **nuevo** en GitHub (por ejemplo `pos-nata-schlott`), separado del sistema principal.
2. Sube: `app.py`, `render.yaml`, `.gitignore`, `README.md`, `test_pos.py` y la carpeta `static/` completa.
   **Nunca subas** `pos_nata_schlott.db` (la base de datos con ventas y cajas).
3. En Render: *New → Blueprint* y elige ese repositorio. `render.yaml` crea un disco para guardar la base de datos.
4. Render genera una **clave de instalación** (`POS_CLAVE_INSTALACION`, en *Environment* del servicio). La primera vez que
   abras la página te la pedirá para crear el administrador.

## Pruebas automáticas

Doble clic en **`probar.bat`** (o `python -m unittest -v test_pos.py`). Usan una base de datos temporal y un sistema de
producción simulado; nunca tocan datos reales.

## Detalles técnicos

- Python 3.13, solo biblioteca estándar (`ThreadingHTTPServer` + `sqlite3` en modo WAL). Interfaz en JavaScript puro (`static/`).
- Base de datos en este equipo: el programa está en OneDrive y la base **fuera de OneDrive**, en
  `%USERPROFILE%\Datos Nata Schlott\pos_nata_schlott.db` (OneDrive puede dañar una base SQLite abierta). `iniciar.bat` la
  indica con `POS_DB` y no arranca si no la encuentra, para no crear una base vacía.
- Variables de entorno: `PORT`/`POS_PORT` (8090), `POS_HOST` (127.0.0.1), `POS_DB` (`pos_nata_schlott.db`), `POS_CLAVE_INSTALACION`,
  y opcionalmente `POS_SISTEMA_URL` / `POS_SISTEMA_TOKEN` (si existen, mandan sobre lo configurado en pantalla).
- Precios y pagos en pesos enteros. El total lo calcula siempre el servidor; los pagos deben sumar exactamente el total
  (solo el efectivo puede recibir más, y la diferencia es el vuelto). Cada línea guarda nombre y precio del momento.
- Una sola caja abierta por tienda. Cada pedido queda asociado a la caja con que se cobró.
- El token del sistema de producción nunca se envía al navegador.
- Mercado Pago Point: API de órdenes (`POST /v1/orders` con `type: point` y el `terminal_id` de la tienda; se consulta
  `GET /v1/orders/{id}` cada 2,5 s; `.../cancel` y `.../refund`). Tabla `mp_cobros`; cada pago con máquina guarda
  `mp_cobro_id` y el servidor exige que esté APROBADO, con el mismo monto y tienda, y que no se use en otra venta.
  El monto va sin decimales (Chile; configurable). Variables opcionales: `MP_ACCESS_TOKEN` y `MP_WEBHOOK_SECRET` (mandan
  sobre lo configurado en pantalla) y `MP_API_URL` (solo para pruebas).
  - Webhook `POST /api/mp/webhook?data.id=<orden>&type=order` (público, sin sesión):
    1. Valida `x-signature` (HMAC-SHA256 de `id:<data.id en minúsculas>;request-id:<x-request-id>;ts:<ts>;`) con
       `MP_WEBHOOK_SECRET` (o la clave guardada en Configuración si la variable no existe). Sin clave → 503; firma mala → 401.
    2. Guarda el aviso en `mp_webhook_eventos` (con commit) y responde 200. `clave` única = `id` de la notificación
       (o `x-request-id`): un reintento de Mercado Pago responde 200 con `duplicado: true` y no se procesa otra vez.
    3. En otro hilo reconsulta `GET /v1/orders/{id}` y aplica el estado solo si la orden calza con el cobro (`id`,
       `external_reference`, `config.point.terminal_id` y monto); si no, el cobro queda en ERROR. Los avisos sin `data.id`,
       de otro tipo o de órdenes ajenas quedan IGNORADO. Si Mercado Pago no responde, el aviso queda PENDIENTE y el
       sincronizador lo reintenta (cada 15 s, hasta 8 veces; los tomados hace más de 2 min sin terminar se retoman).
  - Una venta solo acepta cobros creados para ella (`venta_uuid` = uuid de la venta, o `PED-<id>` al corregir el pago).
  - Idempotencia: `venta_uuid` por venta. Antes de crear una orden se reutiliza la de esa venta si está en curso o aprobada
    sin usar, y se rechaza (409) si la máquina tiene otro cobro en curso. `X-Idempotency-Key` = `external_reference`, única por intento.
  - Con webhook, la consulta de respaldo se hace como máximo cada 10 segundos por cobro.
  - Asistente: `GET /api/mp/asistente` (estado; cuenta vía `GET /users/me`), `POST /api/mp/sucursales` (busca con
    `GET /users/{user_id}/stores/search?external_id=` y `GET /pos?external_id=`; si no existen, `POST /users/{user_id}/stores`
    y `POST /pos` con `store_id` numérico, `fixed_amount: false` y `external_store_id`), `GET /api/mp/sucursales/{tienda}/maquinas` (`/terminals/v1/list?store_id&pos_id`),
    `POST /api/mp/sucursales/{tienda}/asignar` (PATCH `/terminals/v1/setup` a PDV si hace falta + `tiendas.mp_terminal`) y
    `POST /api/mp/medio`. Tabla `mp_sucursales` (tienda + cuenta de Mercado Pago → store_id, pos_id, external_ids, dirección).
    External ids fijos y solo alfanuméricos (Mercado Pago no acepta guiones al buscar): `NSTIENDA<id>` y `NSTIENDA<id>CAJA1`.
- Opciones de producto:
  - Tablas `opcion_grupos`, `opciones` y `producto_grupos`. `opciones` guarda `extra`, `por_defecto`, `activo`,
    `articulo_id`, `medida` y `cantidad`. `cantidad` está en la unidad del artículo (ml → lt si se mide en litros), y
    el nombre y la unidad se toman del sistema de producción.
  - El consumo de la venta suma la receta y `cantidad × unidades` de cada opción elegida.
  - Al vender, cada ítem acepta `opciones: [ids]`. El servidor resuelve una opción por grupo (la elegida o la por
    defecto) y rechaza las ajenas, las repetidas en un grupo y las obligatorias que falten.
  - El precio unitario incluye los extras. En `pedido_items` se guardan `opciones` (JSON) y `opciones_detalle` (texto).
  - Rutas `GET/POST/PUT/DELETE /api/opciones` (cambios: `productos.modificar`). Productos: `grupos` al guardar y
    `grupos` en el catálogo.
- Subcategorías: `categorias.padre_id`, de un solo nivel.
  - `GET /api/catalogo` trae `padre_id` y `padre` (nombre de la principal), y ordena cada subcategoría después de su
    categoría.
  - `POST`/`PUT /api/categorias` aceptan `padre_id` (vacío = principal; sin el campo, se conserva).
- Propina:
  - Se guarda en `pedidos.propina` (pesos) y `propina_detalle`. Al vender se envía `propina: {modo, valor}`.
  - Los pagos deben sumar `total + propina`, también al corregir el pago.
  - Ajustes en `config` (`propina_activa`, `propina_sugerida`), con `GET/PUT /api/propina` (PUT exige
    `configuracion.modificar`).
- Descuentos:
  - Tabla `descuento_tipos` (nombre, `modo` PORCENTAJE/MONTO/vacío, valor sugerido, activo, orden).
  - En `pedido_items`: `descuento` (pesos), `descuento_detalle` y `descuento_tipo_id`. En `pedidos`: `subtotal` (con los
    descuentos por ítem), `descuento`, `descuento_detalle` y `descuento_tipo_id`. `total = subtotal - descuento`.
  - Al vender, cada ítem y el pedido aceptan `descuento: {tipo_id, modo, valor}`. El servidor recalcula siempre, con
    porcentaje `(bruto*pct+50)//100`.
  - Rutas `GET/POST/PUT/DELETE /api/descuentos`. Aplicar requiere `descuentos.agregar`; crear y editar tipos,
    `descuentos.modificar`.
- Clientes con cuenta. Tablas:
  - `clientes`;
  - `pedidos.cliente_id`;
  - medio de sistema `medios_pago.cuenta_cliente=1`;
  - `liquidaciones` (folio `PAGO_CUENTA`, uuid único) con sus `liquidacion_pagos`;
  - `pagos.liquidacion_id` y `mp_cobros.liquidacion_id`.

  Rutas:
  - `GET/POST/PUT/DELETE /api/clientes`;
  - `GET /api/clientes?desde=&hasta=` agrega `deuda_periodo`, y `con_deuda=1` usa ese período;
  - `GET /api/clientes/{id}/cuenta?desde=AAAA-MM-DD&hasta=AAAA-MM-DD` (o `mes=AAAA-MM`): pendientes, deuda por mes y
    pagos anteriores;
  - `POST /api/clientes/{id}/pagar` con `{uuid, tienda_id, pago_ids, pagos}`. Es idempotente por uuid, y un cobro de la
    máquina creado con `venta_uuid = uuid` cubre el total;
  - `GET /api/pagos_cuenta/{id}` (comprobante).
- Medios de pago por tienda: tabla `medio_tiendas` (`medio_id`, `tienda_id`). Si un medio no tiene filas, sirve en todas las
  tiendas. `GET /api/medios_pago` trae `tiendas` (lista de ids); `POST`/`PUT` aceptan `tiendas` (sin el campo, se conservan;
  `[]` = todas). Se valida al vender, al corregir el pago y al crear un cobro con la máquina.
- Informe de cobros Mercado Pago: `GET /api/mp/informe?desde=&hasta=&tienda_id=&tipo=&marca=&estado=&origen=&buscar=`
  (permiso `cobros_mp.ver`). Lee `mp_cobros` con su venta, tienda, medio y usuario. Devuelve `cobros`, `opciones` (valores del
  período para los filtros) y `resumen` (aprobados, total aprobado, por tipo, devuelto).
- Fotos de productos: tabla `producto_fotos` (`producto_id`, `datos` BLOB, `tipo`, `version` = 16 primeros caracteres
  del SHA-256, `bytes`). Están dentro de la base, así quedan en los respaldos y en el disco de Render; se borran junto
  con el producto.
  - `PUT /api/productos/{id}/foto` recibe `{"imagen": "<base64 o data URL>"}`. `DELETE /api/productos/{id}/foto` la quita.
    Ambas exigen `productos.modificar`.
  - El tipo se decide por los primeros bytes (JPEG `FF D8 FF`, PNG `89 50 4E 47…`, WebP `RIFF…WEBP`). Cualquier otra cosa
    (SVG, HTML, GIF) → 415, aunque se declare como imagen. Más de 400 KB → 413.
  - `GET /api/productos/{id}/foto?v=<version>` necesita sesión y `ventas.ver` o `productos.ver`. Responde el `Content-Type`
    guardado con `nosniff` y `CSP sandbox`. Si `v` es la versión actual, `Cache-Control: private, max-age=31536000, immutable`;
    si no, `no-cache`.
  - `GET /api/catalogo` trae `foto` (versión o `null`) en cada producto.
  - El service worker guarda las fotos en la caché `pos-fotos-v1`, que se mantiene al cambiar la versión de la aplicación.
    Primero usa la foto guardada; al llegar una versión nueva borra las anteriores del mismo producto, y guarda hasta 400 fotos.
- **Fecha y hora según la zona horaria del dispositivo** que se usa (tablet, celular o PC). La app manda su zona en cada
  solicitud (cabeceras `X-Zona-Horaria`, ej. `America/Santiago`, y `X-Zona-Offset`, la diferencia con UTC en minutos, como
  respaldo). Con ella se registran ventas, cajas, estados y el "hoy" de los informes y del N° de pedido del día.
  Si un dispositivo tiene mal la hora o la zona, sus ventas quedan con esa hora: hay que revisar la configuración de fecha y
  hora del equipo (lo ideal es "automática"). Las tareas en segundo plano usan la zona del último dispositivo conectado;
  sin ninguno, `America/Santiago`.
- Todo lo que se envía al sistema de producción lleva la **fecha y hora en que ocurrió en la tienda** (`fecha_hora`):
  ventas (incluidas las hechas sin conexión), cambios de producto, anulaciones, recepciones de guías, transferencias e
  inventarios. Así los movimientos de stock quedan con la hora real, aunque se envíen minutos u horas después.

### Contrato con el sistema de producción

El POS llama desde su servidor, con la cabecera `X-POS-Token: <token>`:

| Llamada | Para qué |
|---|---|
| `GET /api/pos/ping` | Probar conexión → `{"ok": true}` |
| `GET /api/pos/tiendas` | `[{"id", "nombre", "activa"}]` para vincular tiendas |
| `GET /api/pos/articulos` | `[{"id", "codigo", "nombre", "tipo", "unidad"}]` para armar recetas |
| `POST /api/pos/consumos` | `{"referencia", "tienda_id", "fecha", "detalle", "items": [{"articulo_id", "cantidad"}]}` descuenta stock aunque quede negativo. Idempotente por `referencia`; todo o nada. 200 = aplicado; 4xx = error que el admin revisa; 5xx o sin respuesta = se reintenta. |
| `POST /api/pos/consumos/anular` | `{"referencia"}` devuelve el stock. Idempotente. |
| `GET /api/pos/stock?tienda_id=N` | `[{"articulo_id", "codigo", "nombre", "tipo", "unidad", "cantidad", "stock_minimo"}]` stock actual de la tienda |
| `POST /api/pos/inventarios` | `{"referencia", "tienda_id", "fecha", "responsable", "obs", "items": [{"articulo_id", "conteo"}]}` ajusta al conteo (crear y cerrar toma). Idempotente; todo o nada; 409 si la tienda tiene una toma abierta en el sistema. Responde `{"ok", "id", "ajustes": [{"articulo_id", "stock_sistema", "conteo", "diferencia"}]}` |

| `POST /api/pos/transferencias` | `{"referencia", "tipo": "SALIDA"\|"ENTRADA", "tienda_id", "contraparte_id", "fecha", "detalle", "items": [{"articulo_id", "cantidad"}]}`: SALIDA descuenta de `tienda_id` y ENTRADA suma. Es idempotente y todo o nada; responde 409 si no hay stock. En el historial aparece como TRANSFERENCIA_SALIDA / TRANSFERENCIA_ENTRADA. |
| `GET /api/pos/movimientos?tienda_id=N&desde=AAAA-MM-DD&hasta=AAAA-MM-DD[&articulo_id=N]` | `[{"id", "fecha", "articulo_id", "codigo", "nombre", "unidad", "tipo", "cantidad", "saldo", "referencia", "obs", "otra_tienda", "usuario"}]`: historial de la bodega de la tienda, del más reciente al más antiguo, con un máximo de 1000 filas. Cada fila trae además `doc_tipo` y `doc_id`. |
| `GET /api/pos/documento?tienda_id=N&doc_tipo=X&doc_id=N` | `{"titulo", "fecha", "estado", "campos": [[etiqueta, valor]], "obs", "lineas": [{"codigo", "nombre", "unidad", "cantidad"}], "lineas_otras_bodegas"}`: documento de origen de un movimiento, solo con las líneas de esa tienda. Responde 404 si no existe o es de otra tienda. |
| `POST /api/pos/despachos/editar-recepcion` | `{"referencia", "tienda_id", "despacho_id", "responsable", "motivo", "fecha_hora", "items": [{"articulo_id", "recibido"}]}` corrige lo recibido de una guía ya recibida: mueve la diferencia entre la tienda y la central (AJUSTE_RECEPCION). Es idempotente por `referencia` (`POSRED-<instalación>-<guía>-<clave>`); 409 si la guía no está recibida o está anulada. Responde `{"ok", "cambios": [...]}`. |
| `POST /api/pos/transferencias/anular` | `{"referencia"}` revierte la SALIDA de una transferencia no recibida. Es idempotente. |

Transferencias: `referencia` = `POSTRF-<id instalación>-<id transferencia>-<6 caracteres al azar>-S` (salida) o `-E` (entrada).
Probado de punta a punta contra el código real del sistema de producción, usando una copia de su base de datos.
`referencia` = `POS-<id de esta instalación>-<id del pedido>` (caracteres `[A-Za-z0-9._:-]`, máx. 60).
Sin token configurado en el sistema responde 503; token incorrecto, 401. En el historial del sistema los movimientos aparecen como VENTA, documento POS.
Probado de punta a punta contra el código real del sistema de producción usando una copia de su base de datos.

### Posibles siguientes pasos
- Retiros e ingresos de efectivo durante el turno.
- Importar productos y precios desde el sistema de producción.
- Monitor de cocina separado por estación (barra / cocina) según la categoría del producto.
