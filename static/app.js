/* POS Nata & Schlott — interfaz (JavaScript sin dependencias) */
'use strict';

const ESTADOS = {
  PENDIENTE: 'Pendiente',
  EN_PREPARACION: 'En preparación',
  LISTO: 'Listo',
  ENTREGADO: 'Entregado',
  ANULADO: 'Anulado',
};
const SYNC = { PENDIENTE: 'Por enviar', ENVIADO: 'Enviado', ERROR: 'Con error', DESCARTADO: 'Descartado' };

const S = {
  yo: null, hoy: '', tiendas: [], categorias: [], medios: [], caja: null,
  carro: [], cliente: '', nota: '', tiendaPedido: '',
  catSel: 'todas', busca: '',
  filtro: { fecha: '', tienda_id: '', estado: '' },
  fechaCajas: '',
  timer: null, carroAbierto: false,
};

/* ------------------------------------------------------------ utilidades */
const $ = (sel, raiz = document) => raiz.querySelector(sel);
const $$ = (sel, raiz = document) => [...raiz.querySelectorAll(sel)];
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pesos = (n) => (n < 0 ? '−$' : '$') + Math.abs(Math.round(Number(n) || 0)).toLocaleString('es-CL');
const hora = (ts) => (ts || '').slice(11, 16);
const fechaCorta = (f) => (f || '').slice(0, 10).split('-').reverse().join('-');
const cantidad = (n) => Number(n).toLocaleString('es-CL', { maximumFractionDigits: 4 });
const sinTildes = (t) => String(t).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
const fechaLarga = (f) => {
  if (!f) return '';
  const [a, m, d] = f.split('-').map(Number);
  return new Date(a, m - 1, d).toLocaleDateString('es-CL', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
};
const guardarLocal = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* sin almacenamiento */ } };
const leerLocal = (k, def) => { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : def; } catch (e) { return def; } };
/* Permisos del perfil del usuario (el servidor los vuelve a revisar en cada acción) */
const puede = (...permisos) => !!S.yo && permisos.some((p) => S.yo.permisos.includes(p));
const esAdmin = () => puede('especial.todas_tiendas'); // trabaja con todas las tiendas
const entero = (v) => { const n = parseInt(String(v).replace(/\D/g, ''), 10); return Number.isFinite(n) ? n : 0; };

/* Zona horaria del dispositivo: nombre (ej. America/Santiago) y diferencia con UTC en minutos (respaldo) */
function zonaHoraria() {
  const z = {};
  try { const n = Intl.DateTimeFormat().resolvedOptions().timeZone; if (n) z['X-Zona-Horaria'] = n; } catch (e) { /* navegador antiguo */ }
  z['X-Zona-Offset'] = String(new Date().getTimezoneOffset());
  return z;
}

async function api(ruta, opciones = {}) {
  // La hora de ventas, cajas e informes se toma en la zona horaria de este dispositivo
  const init = { method: opciones.method || 'GET', headers: zonaHoraria(), credentials: 'same-origin' };
  if (opciones.body !== undefined) {
    init.method = opciones.method || 'POST';
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(opciones.body);
  }
  let r;
  try {
    // Sin respuesta en 15 s se considera que no hay conexión (internet lento o caído).
    // Si ya se sabe que no hay conexión, se espera menos (wifi conectado pero sin internet: no queda la pantalla en blanco).
    const ctl = new AbortController();
    const reloj = setTimeout(() => ctl.abort(), opciones.espera || (OFF.online ? 15000 : 5000));
    r = await fetch('/api/' + ruta, { ...init, signal: ctl.signal });
    clearTimeout(reloj);
  } catch (e) {
    marcarConexion(false);
    const err = new Error('No hay conexión con el servidor. Revisa internet e inténtalo otra vez.');
    err.sinConexion = true;
    throw err;
  }
  let datos = {};
  try { datos = await r.json(); } catch (e) { /* respuesta vacía o página de error de Render */ }
  // 502/503/504 sin mensaje del POS = Render reiniciándose o caído: igual que sin conexión.
  // Si trae {"error": ...} es el POS avisando que falló Mercado Pago o el sistema de producción: se muestra ese mensaje.
  if (r.status >= 502 && r.status <= 504 && !(datos && typeof datos.error === 'string')) {
    marcarConexion(false);
    const err = new Error('El servidor no responde en este momento. Espera un minuto y vuelve a intentarlo.');
    err.sinConexion = true;
    throw err;
  }
  marcarConexion(true);
  if (r.status === 401 && ruta !== 'login' && ruta !== 'yo') {
    S.yo = null;
    pantallaIngreso('Tu sesión terminó. Vuelve a ingresar.' + (OFF.pendientes ? ' Tus ventas guardadas se enviarán al ingresar.' : ''));
    const err = new Error(datos.error || 'Sesión terminada');
    err.status = 401;
    throw err;
  }
  if (!r.ok) {
    const err = new Error(datos.error || 'Error ' + r.status);
    err.status = r.status;
    err.datos = datos;
    throw err;
  }
  return datos;
}

/* ------------------------------------------------------------ modo sin conexión
   - La aplicación queda guardada en el equipo (sw.js) y abre aunque no haya internet.
   - Catálogo, medios de pago, caja y usuario se guardan en el equipo cada vez que hay conexión.
   - Las ventas sin conexión se guardan en IndexedDB con un identificador único y se envían solas al volver
     la conexión; el servidor no las duplica, recalcula y revisa permisos. */
const OFF = { online: navigator.onLine !== false, pendientes: 0, conflictos: 0, enviando: false, db: null };

function marcarConexion(hay) {
  if (OFF.online === hay) return;
  OFF.online = hay;
  pintarIndicador();
  if (hay) setTimeout(sincronizarVentas, 300);
}

function cacheGuardar(clave, valor) { if (S.yo) guardarLocal(`pos_cache_${S.yo.id}_${clave}`, { valor, cuando: Date.now() }); }
function cacheLeer(clave) { const c = S.yo && leerLocal(`pos_cache_${S.yo.id}_${clave}`, null); return c ? c.valor : null; }

/* Llama a la API y guarda la respuesta; sin conexión devuelve la última copia guardada.
   Si ya se sabe que no hay conexión y hay copia, la usa de inmediato (revisarConexion avisa cuando vuelve internet). */
async function apiConCache(ruta, clave) {
  if (!OFF.online) {
    const c = cacheLeer(clave);
    if (c !== null) return c;
  }
  try {
    const r = await api(ruta);
    cacheGuardar(clave, r);
    return r;
  } catch (e) {
    if (!e.sinConexion) throw e;
    const c = cacheLeer(clave);
    if (c === null) throw e;
    return c;
  }
}

function idb() {
  return new Promise((ok, mal) => {
    if (OFF.db) return ok(OFF.db);
    const r = indexedDB.open('pos_sin_conexion', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('ventas', { keyPath: 'uuid' });
    r.onsuccess = () => { OFF.db = r.result; ok(OFF.db); };
    r.onerror = () => mal(r.error);
  });
}
async function idbOp(modo, fn) {
  const db = await idb();
  return new Promise((ok, mal) => {
    const tx = db.transaction('ventas', modo);
    const req = fn(tx.objectStore('ventas'));
    tx.oncomplete = () => ok(req && req.result);
    tx.onerror = () => mal(tx.error);
  });
}
const ventasLocales = () => idbOp('readonly', (s) => s.getAll()).then((l) => (l || []).sort((a, b) => a.creado.localeCompare(b.creado)));
const ventaGuardar = (v) => idbOp('readwrite', (s) => s.put(v));
const ventaBorrar = (uuid) => idbOp('readwrite', (s) => s.delete(uuid));

function nuevoUuid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  return [...b].map((x, i) => ([4, 6, 8, 10].includes(i) ? '-' : '') + x.toString(16).padStart(2, '0')).join('');
}
function ahoraLocal() {
  const d = new Date(), p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
/* Número provisorio: letra del equipo + correlativo del día en este equipo (ej. K-7). */
function siguienteProvisorio() {
  const hoy = ahoraLocal().slice(0, 10);
  const d = leerLocal('pos_equipo', null) || { letra: 'ABCDEFGHJKLMNPQRSTUVWXYZ'[Math.floor(Math.random() * 24)], fecha: hoy, n: 0 };
  if (d.fecha !== hoy) Object.assign(d, { fecha: hoy, n: 0 });
  d.n += 1;
  guardarLocal('pos_equipo', d);
  return `${d.letra}-${d.n}`;
}

async function contarLocales() {
  try {
    const l = (await ventasLocales()).filter((v) => S.yo && v.usuario_id === S.yo.id);
    OFF.pendientes = l.filter((v) => v.estado === 'PENDIENTE').length;
    OFF.conflictos = l.filter((v) => v.estado === 'CONFLICTO').length;
  } catch (e) { /* sin IndexedDB */ }
  pintarIndicador();
}

function pintarIndicador() {
  const b = $('#b-red');
  if (!b) return;
  const partes = [OFF.online ? 'En línea' : 'Sin conexión'];
  if (OFF.pendientes) partes.push(`${OFF.pendientes} por enviar`);
  if (OFF.conflictos) partes.push(`${OFF.conflictos} con problema`);
  b.textContent = partes.join(' · ');
  b.className = 'red-estado ' + (!OFF.online ? 'sin' : OFF.conflictos ? 'problema' : OFF.pendientes ? 'pendiente' : 'ok');
  document.body.classList.toggle('sin-conexion', !OFF.online);
}

/* Envía las ventas guardadas en el equipo, en orden. Se llama al volver la conexión y cada 20 segundos. */
async function sincronizarVentas() {
  if (OFF.enviando || !S.yo) return;
  OFF.enviando = true;
  let enviadas = 0;
  try {
    const lista = (await ventasLocales()).filter((v) => v.usuario_id === S.yo.id && v.estado === 'PENDIENTE');
    for (const v of lista) {
      try {
        const p = await api('pedidos', { body: {
          uuid: v.uuid, offline: true, tienda_id: v.tienda_id, caja_id: v.caja_id, creado_cliente: v.creado,
          numero_provisorio: v.numero_provisorio, cliente: v.cliente, cliente_id: v.cliente_id || null, nota: v.nota, items: v.items, pagos: v.pagos,
          descuento: v.descuento || null, propina: v.propina || null,
          anulado_motivo: v.anulado_motivo || '' } });
        await ventaBorrar(v.uuid);
        const hechas = leerLocal('pos_enviadas', []);
        hechas.unshift({ provisorio: v.numero_provisorio, numero: p.numero, fecha: p.fecha, revisar: p.revisar, total: p.total });
        guardarLocal('pos_enviadas', hechas.slice(0, 40));
        enviadas += 1;
      } catch (e) {
        if (e.sinConexion || e.status === 401 || (e.status >= 502 && e.status <= 504)) break; // falla pasajera: se reintenta después
        if (e.status === 409 && /caja está cerrada/i.test(e.message)) { // se envía cuando alguien abra la caja
          v.error = e.message;
          await ventaGuardar(v);
          break;
        }
        Object.assign(v, { estado: 'CONFLICTO', error: e.message });
        await ventaGuardar(v);
      }
    }
  } catch (e) { /* IndexedDB no disponible */ }
  OFF.enviando = false;
  await contarLocales();
  if (enviadas) {
    aviso(`${enviadas} venta(s) hecha(s) sin conexión se enviaron al sistema.`);
    if ($('#p-lista')) cargarPedidos(true);
  }
}

async function revisarConexion() {
  if (!S.yo) return;
  if (!OFF.online || OFF.pendientes) {
    try { await api('estado', { espera: 8000 }); } catch (e) { /* sigue sin conexión */ }
  }
  if (OFF.online && OFF.pendientes) sincronizarVentas();
}
window.addEventListener('online', revisarConexion);
window.addEventListener('offline', () => marcarConexion(false));
setInterval(revisarConexion, 20000);

/* Ventana con las ventas guardadas en este equipo */
async function verVentasLocales() {
  const lista = (await ventasLocales()).filter((v) => S.yo && v.usuario_id === S.yo.id);
  const otras = (await ventasLocales()).length - lista.length;
  const enviadas = leerLocal('pos_enviadas', []);
  const f = modal('Ventas guardadas en este equipo', `
    <p class="nota">${OFF.online ? 'Hay conexión: las ventas pendientes se envían solas.' : 'No hay conexión. Puedes seguir vendiendo: las ventas se guardan aquí y se envían solas cuando vuelva internet. La cocina no las ve hasta entonces: entrega la comanda impresa.'}</p>
    ${lista.length ? `<div class="tabla-marco"><table><thead><tr><th>N° provisorio</th><th>Hora</th><th class="n">Total</th><th>Estado</th><th></th></tr></thead><tbody>
      ${lista.map((v) => `<tr><td><b>${esc(v.numero_provisorio)}</b>${v.cliente ? ' · ' + esc(v.cliente) : ''}</td><td>${hora(v.creado)}</td><td class="n">${pesos(v.total)}</td>
        <td>${v.estado === 'CONFLICTO' ? `<span class="etq ANULADO">Con problema</span><br><small>${esc(v.error)}</small>`
          : v.anulado_motivo ? '<span class="etq ANULADO">Anulada (por enviar)</span>' : `<span class="etq PENDIENTE">Por enviar</span>${v.error ? `<br><small>${esc(v.error)}</small>` : ''}`}</td>
        <td class="n"><div class="acciones" style="justify-content:flex-end">
          <button class="btn" data-imp="${v.uuid}">Ticket</button>
          ${v.estado === 'PENDIENTE' && !v.anulado_motivo && puede('pedidos.eliminar') ? `<button class="btn peligro" data-anular="${v.uuid}">Anular</button>` : ''}
          ${v.estado === 'CONFLICTO' ? `<button class="btn" data-reintentar="${v.uuid}">Reintentar</button><button class="btn peligro" data-descartar="${v.uuid}">Descartar</button>` : ''}
        </div></td></tr>`).join('')}</tbody></table></div>` : '<p class="vacio">No hay ventas pendientes en este equipo.</p>'}
    ${otras ? `<p class="nota">Además hay ${otras} venta(s) de otro usuario en este equipo: se envían cuando esa persona vuelva a ingresar aquí.</p>` : ''}
    ${enviadas.length ? `<h3 style="margin:14px 0 6px;font-size:15px">Enviadas recientemente</h3>
      <div class="tabla-marco"><table><thead><tr><th>Provisorio</th><th>N° final</th><th class="n">Total</th><th>Observación</th></tr></thead><tbody>
      ${enviadas.slice(0, 15).map((x) => `<tr><td>${esc(x.provisorio)}</td><td><b>N° ${x.numero}</b> <span class="tenue">${fechaCorta(x.fecha)}</span></td><td class="n">${pesos(x.total)}</td>
        <td>${x.revisar ? `<span class="etq PENDIENTE">Revisar</span> <small>${esc(x.revisar)}</small>` : ''}</td></tr>`).join('')}</tbody></table></div>` : ''}
    <div class="modal-pie"><button type="button" class="btn" data-cerrar>Cerrar</button>
      <button type="button" class="btn primario" id="vl-enviar" ${OFF.online || lista.length ? '' : 'disabled'}>Enviar ahora</button></div>`, null, true);
  const recargar = () => verVentasLocales();
  $('#vl-enviar', f).onclick = async () => { await revisarConexion(); await sincronizarVentas(); recargar(); };
  const buscar = (u) => lista.find((v) => v.uuid === u);
  $$('[data-imp]', f).forEach((b) => b.onclick = () => imprimir(pedidoDesdeLocal(buscar(b.dataset.imp)), 'ticket'));
  $$('[data-anular]', f).forEach((b) => b.onclick = async () => {
    const motivo = prompt('Motivo de la anulación:');
    if (!motivo || !motivo.trim()) return;
    const v = buscar(b.dataset.anular);
    v.anulado_motivo = motivo.trim().slice(0, 200);
    await ventaGuardar(v);
    aviso(`Venta ${v.numero_provisorio} anulada. Se enviará anulada para que quede registro.`);
    recargar();
  });
  $$('[data-reintentar]', f).forEach((b) => b.onclick = async () => {
    const v = buscar(b.dataset.reintentar);
    Object.assign(v, { estado: 'PENDIENTE', error: '' });
    await ventaGuardar(v);
    await sincronizarVentas();
    recargar();
  });
  $$('[data-descartar]', f).forEach((b) => b.onclick = async () => {
    if (!confirm('¿Descartar esta venta? No quedará registrada en el sistema (si se cobró, anótala aparte).')) return;
    await ventaBorrar(b.dataset.descartar);
    await contarLocales();
    recargar();
  });
}

/* Convierte una venta guardada en el equipo al formato que usa la impresión */
function pedidoDesdeLocal(v) {
  return {
    numero: v.numero_provisorio, provisorio: true, tienda: v.tienda, fecha: v.creado.slice(0, 10), creado: v.creado,
    cliente: v.cliente, nota: v.nota, vendedor: v.vendedor, estado: v.anulado_motivo ? 'ANULADO' : 'PENDIENTE', total: v.total,
    items: v.items.map((i) => ({ cantidad: i.cantidad, nombre: i.nombre, nota: i.nota, precio: i.precio, opciones_detalle: i.opciones_detalle || '',
      descuento: i.descuento_monto || 0, descuento_detalle: i.descuento_detalle || '' })),
    descuento: v.descuento_monto || 0, descuento_detalle: v.descuento_detalle || '',
    propina: v.propina_monto || 0, propina_detalle: v.propina_detalle || '',
    pagos: v.pagos.map((x) => {
      const m = S.medios.find((y) => y.id === x.medio_id) || { nombre: '?', efectivo: 0 };
      const recibido = x.recibido === null || x.recibido === undefined ? x.monto : x.recibido;
      return { nombre: m.nombre, efectivo: m.efectivo, monto: x.monto, recibido, vuelto: m.efectivo ? recibido - x.monto : 0 };
    }),
  };
}

function aviso(texto, mal = false) {
  const t = document.createElement('div');
  t.className = 'toast' + (mal ? ' mal' : '');
  t.textContent = texto;
  $('#toasts').appendChild(t);
  setTimeout(() => t.remove(), mal ? 6000 : 3000);
}

function modal(titulo, html, alMontar, ancho = false) {
  cerrarModal();
  const f = document.createElement('div');
  f.className = 'modal-fondo';
  f.innerHTML = `<div class="modal ${ancho ? 'ancho' : ''}" role="dialog" aria-modal="true" aria-label="${esc(titulo)}">
    <div class="modal-cab"><h2>${esc(titulo)}</h2><button type="button" data-cerrar aria-label="Cerrar">×</button></div>
    <div class="modal-cuerpo">${html}</div></div>`;
  f.addEventListener('click', (e) => { if (e.target === f || e.target.closest('[data-cerrar]')) cerrarModal(); });
  document.body.appendChild(f);
  const primero = $('input:not([type=hidden]), select, textarea', f);
  if (primero && window.matchMedia('(pointer: fine)').matches) primero.focus();
  if (alMontar) alMontar(f);
  return f;
}
function cerrarModal() { $$('.modal-fondo').forEach((m) => m.remove()); }

/* En celulares las tablas se muestran como tarjetas: cada celda lleva el nombre de su columna (ver styles.css). */
function etiquetarTablas() {
  $$('.tabla-marco > table:not(.matriz):not(.resp)').forEach((t) => {
    const titulos = $$('thead th', t).map((x) => x.textContent.trim());
    $$('tbody tr', t).forEach((tr) => [...tr.children].forEach((td, i) => td.setAttribute('data-label', titulos[i] || '')));
    t.classList.add('resp');
  });
}
new MutationObserver(etiquetarTablas).observe(document.body, { childList: true, subtree: true });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') cerrarModal(); });

/* Formulario dentro de un modal: envía los campos como objeto */
function formulario(f, enviar) {
  const form = $('form', f);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const datos = {};
    $$('[name]', form).forEach((el) => { datos[el.name] = el.type === 'checkbox' ? el.checked : el.value; });
    const boton = $('button[type=submit]', form);
    const err = $('.error', form);
    boton.disabled = true;
    err.hidden = true;
    try {
      await enviar(datos);
      cerrarModal();
    } catch (ex) {
      err.textContent = ex.message;
      err.hidden = false;
    } finally {
      boton.disabled = false;
    }
  });
}

/* Eliminar un registro (el servidor lo impide si ya tiene historia y sugiere desactivarlo) */
async function borrar(ruta, que, luego) {
  if (!confirm(`¿Eliminar ${que}? Esto no se puede deshacer.`)) return;
  try {
    await api(ruta, { method: 'DELETE' });
    aviso('Eliminado.');
    luego();
  } catch (e) { aviso(e.message, true); }
}

const pieForm = (texto = 'Guardar', clase = 'primario') => `<div class="error" hidden></div>
  <div class="modal-pie"><button type="button" class="btn" data-cerrar>Cancelar</button><button type="submit" class="btn ${clase}">${texto}</button></div>`;

/* ------------------------------------------------------------ inicio y sesión */
async function iniciar() {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => { /* sin modo sin conexión */ });
  const ultimo = leerLocal('pos_ultimo_yo', null);
  try {
    // Al abrir: si no contesta en 6 s, se abre con lo guardado en el equipo (no se queda esperando)
    const est = await api('estado', { espera: 6000 });
    S.hoy = est.hoy;
    if (est.necesita_instalacion) return pantallaInstalacion(est.pide_clave_instalacion);
  } catch (e) {
    // Sin internet: se sigue con la última sesión de este equipo (solo para vender)
    if (e.sinConexion && ultimo) return entrar(ultimo);
    $('#app').innerHTML = `<div class="ingreso"><div class="tarjeta"><p>${esc(e.message)}</p></div></div>`;
    return;
  }
  try {
    const yo = await api('yo');
    await entrar(yo);
  } catch (e) {
    if (e.sinConexion && ultimo) return entrar(ultimo);
    pantallaIngreso();
  }
}

async function entrar(yo) {
  S.yo = yo.usuario;
  S.hoy = OFF.online ? yo.hoy : ahoraLocal().slice(0, 10);
  if (OFF.online) guardarLocal('pos_ultimo_yo', yo);
  [S.tiendas, S.medios] = await Promise.all([apiConCache('tiendas', 'tiendas'), apiConCache('medios_pago', 'medios')]);
  contarLocales().then(() => { if (OFF.online && OFF.pendientes) sincronizarVentas(); });
  const guardado = leerLocal('pos_borrador', null);
  if (guardado && guardado.usuario === S.yo.id) {
    Object.assign(S, { carro: guardado.carro || [], cliente: guardado.cliente || '', nota: guardado.nota || '', descuentoTotal: guardado.descuentoTotal || null });
  }
  S.tiendaPedido = esAdmin() ? String(leerLocal('pos_tienda', '') || '') : String(S.yo.tienda_id);
  if (esAdmin() && !S.tiendas.some((t) => String(t.id) === S.tiendaPedido && t.activa)) {
    const primera = S.tiendas.find((t) => t.activa);
    S.tiendaPedido = primera ? String(primera.id) : '';
  }
  if (!location.hash) location.hash = '#/pedido'; // dispara hashchange -> enrutar
  else enrutar();
}

const marcaHTML = `<div class="marca"><img src="logo.jpg" alt=""><div><strong>Nata &amp; Schlott</strong><small>Punto de venta</small></div></div>`;

function pantallaIngreso(mensaje) {
  pararTimer();
  cerrarModal();
  $('#app').innerHTML = `<div class="ingreso"><div class="tarjeta">${marcaHTML}
    <form id="f-ingreso">
      <label class="campo"><span>Usuario</span><input name="username" autocomplete="username" autocapitalize="none" required></label>
      <label class="campo"><span>Clave</span><input name="clave" type="password" autocomplete="current-password" required></label>
      <button class="btn primario grande" type="submit">Ingresar</button>
      <div class="error" ${mensaje ? '' : 'hidden'}>${esc(mensaje || '')}</div>
    </form></div></div>`;
  const f = $('#f-ingreso');
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = $('.error', f);
    err.hidden = true;
    try {
      await api('login', { body: { username: f.username.value, clave: f.clave.value } });
      await entrar(await api('yo'));
    } catch (ex) {
      err.textContent = ex.message;
      err.hidden = false;
    }
  });
}

function pantallaInstalacion(pideClave) {
  $('#app').innerHTML = `<div class="ingreso"><div class="tarjeta">${marcaHTML}
    <h2 style="margin-bottom:6px">Primera vez</h2>
    <p class="nota">Crea el usuario administrador. Con él podrás agregar tiendas, productos y vendedores.</p>
    <form id="f-inst">
      <label class="campo"><span>Tu nombre</span><input name="nombre" required></label>
      <label class="campo"><span>Usuario</span><input name="username" autocapitalize="none" autocomplete="username" required></label>
      <label class="campo"><span>Clave (mínimo 6 caracteres)</span><input name="clave" type="password" autocomplete="new-password" required minlength="6"></label>
      ${pideClave ? '<label class="campo"><span>Clave de instalación</span><input name="clave_instalacion" type="password" required><small>Está en Render, en las variables de entorno del servicio (POS_CLAVE_INSTALACION).</small></label>' : ''}
      <button class="btn primario grande" type="submit">Crear administrador</button>
      <div class="error" hidden></div>
    </form></div></div>`;
  const f = $('#f-inst');
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('instalar', { body: Object.fromEntries(new FormData(f)) });
      await entrar(await api('yo'));
    } catch (ex) {
      $('.error', f).textContent = ex.message;
      $('.error', f).hidden = false;
    }
  });
}

async function salir() {
  if (OFF.pendientes && !confirm(`Hay ${OFF.pendientes} venta(s) sin enviar en este equipo. Se enviarán cuando vuelvas a ingresar con tu usuario. ¿Salir igual?`)) return;
  try { await api('logout', { body: {} }); } catch (e) { /* igual se sale */ }
  guardarLocal('pos_ultimo_yo', null);
  S.yo = null;
  pantallaIngreso();
}

function cambiarClave() {
  const f = modal('Cambiar mi clave', `<form>
    <div class="campos">
      <label class="campo todo"><span>Clave actual</span><input name="actual" type="password" autocomplete="current-password" required></label>
      <label class="campo todo"><span>Clave nueva (mínimo 6 caracteres)</span><input name="nueva" type="password" autocomplete="new-password" minlength="6" required></label>
    </div>${pieForm()}</form>`);
  formulario(f, async (d) => { await api('cambiar_clave', { body: d }); aviso('Clave actualizada.'); });
}

/* ------------------------------------------------------------ estructura */
const RUTAS = [
  { ruta: '/pedido', nombre: 'Vender', vista: vistaTomar, permiso: ['ventas.ver'] },
  { ruta: '/pedidos', nombre: 'Pedidos del día', vista: vistaPedidos, permiso: ['pedidos.ver'] },
  { ruta: '/cocina', nombre: 'Cocina', vista: vistaCocina, permiso: ['cocina.ver'] },
  { ruta: '/caja', nombre: 'Caja', vista: vistaCaja, permiso: ['caja.ver'] },
  { ruta: '/clientes', nombre: 'Clientes', vista: vistaClientes, permiso: ['clientes.ver'] },
  { ruta: '/informes', nombre: 'Informes', vista: vistaInformes, permiso: ['informes.ver'] },
  { ruta: '/cobros-mp', nombre: 'Cobros Mercado Pago', vista: vistaCobrosMp, permiso: ['cobros_mp.ver'] },
  // Stock agrupa stock actual, movimientos, inventario y transferencias (pestañas dentro de la pantalla)
  { ruta: '/stock', nombre: 'Stock', vista: vistaGrupoStock, permiso: ['stock.ver', 'inventario.ver', 'transferencias.ver', 'mermas.ver'] },
  { ruta: '/mermas', nombre: 'Mermas', vista: vistaMermas, permiso: ['mermas.ver'], grupo: '/stock' },
  { ruta: '/inventario', nombre: 'Inventario', vista: vistaInventario, permiso: ['inventario.ver'], grupo: '/stock' },
  { ruta: '/transferencias', nombre: 'Transferencias', vista: vistaTransferencias, permiso: ['transferencias.ver'], grupo: '/stock' },
  { ruta: '/recepciones', nombre: 'Recepciones', vista: vistaRecepciones, permiso: ['transferencias.ver'], grupo: '/stock' },
  { ruta: '/productos', nombre: 'Productos y recetas', vista: vistaProductos, permiso: ['productos.ver', 'recetas.ver'] },
  // Mantenimiento agrupa tiendas, usuarios, listas de precios y perfiles (pestañas arriba de la pantalla)
  { ruta: '/mantenimiento', nombre: 'Mantenimiento', vista: (v) => vistaPrimeraDelGrupo('/mantenimiento', v), pestanas: true,
    permiso: ['tiendas.ver', 'usuarios.ver', 'listas_precios.ver', 'perfiles.ver'] },
  { ruta: '/tiendas', nombre: 'Tiendas', vista: vistaTiendas, permiso: ['tiendas.ver'], grupo: '/mantenimiento' },
  { ruta: '/usuarios', nombre: 'Usuarios', vista: vistaUsuarios, permiso: ['usuarios.ver'], grupo: '/mantenimiento' },
  { ruta: '/listas', nombre: 'Listas de precios', vista: vistaListas, permiso: ['listas_precios.ver'], grupo: '/mantenimiento' },
  { ruta: '/perfiles', nombre: 'Perfiles', vista: vistaPerfiles, permiso: ['perfiles.ver'], grupo: '/mantenimiento' },
  { ruta: '/config', nombre: 'Configuración', vista: vistaConfig, permiso: ['configuracion.ver', 'medios_pago.ver', 'descuentos.ver'] },
];

/* Entrada de un grupo del menú (ej. Mantenimiento): abre la primera pantalla del grupo que el perfil puede ver */
function vistaPrimeraDelGrupo(grupo, v) {
  const hijo = RUTAS.find((x) => x.grupo === grupo && rutaVisible(x));
  return hijo ? hijo.vista(v) : sinPantallas(v);
}

/* Pestañas de un grupo con "pestanas" (van fuera de #vista, así no se borran cuando la pantalla se vuelve a dibujar) */
function pestanasGrupo(r) {
  const padre = RUTAS.find((x) => x.ruta === (r.grupo || r.ruta));
  if (!padre || !padre.pestanas) return '';
  const hijos = RUTAS.filter((x) => x.grupo === padre.ruta && rutaVisible(x));
  if (hijos.length < 2) return '';
  const actual = r.grupo ? r : hijos[0];
  return `<div class="chips subnav-stock">${hijos.map((x) => `<a class="chip ${x === actual ? 'activo' : ''}" href="#${x.ruta}">${x.nombre}</a>`).join('')}</div>`;
}

/* Cada pantalla aparece solo si el perfil tiene alguno de sus permisos. */
function rutaVisible(x) {
  return puede(...x.permiso);
}

async function sinPantallas(v) {
  v.innerHTML = '<div class="tarjeta vacio">Tu perfil no tiene pantallas habilitadas. Habla con el administrador.</div>';
}

function pararTimer() { if (S.timer) { clearInterval(S.timer); S.timer = null; } }

function enrutar() {
  if (!S.yo) return;
  pararTimer();
  cerrarModal();
  const ruta = location.hash.replace(/^#/, '') || '/pedido';
  const visibles = RUTAS.filter(rutaVisible);
  const r = visibles.find((x) => x.ruta === ruta) || visibles[0] || { ruta: '', vista: sinPantallas };
  const lugar = esAdmin() ? 'Todas las tiendas' : (S.yo.tienda || '');
  $('#app').innerHTML = `<header class="barra">${marcaHTML}
      <nav class="nav">${visibles.filter((x) => !x.grupo)
        .map((x) => `<a href="#${x.ruta}" class="${x === r || r.grupo === x.ruta ? 'activo' : ''}">${x.nombre}</a>`).join('')}</nav>
      <div class="cuenta">${esc(S.yo.nombre)}<small>${esc(S.yo.perfil || 'Sin perfil')} · ${esc(lugar)}</small>
        <button type="button" id="b-clave">Mi clave</button><button type="button" id="b-salir">Salir</button></div>
      <button type="button" id="b-red" class="red-estado" title="Estado de la conexión y ventas guardadas en este equipo"></button>
    </header><main class="principal">${pestanasGrupo(r)}<div id="vista"></div></main>`;
  $('#b-salir').onclick = salir;
  $('#b-clave').onclick = cambiarClave;
  $('#b-red').onclick = verVentasLocales;
  pintarIndicador();
  r.vista($('#vista')).catch((e) => {
    if (e.sinConexion && $('#vista')) {
      $('#vista').innerHTML = `<div class="tarjeta vacio"><b>Sin conexión.</b> Esta pantalla necesita internet.<br>
        ${puede('ventas.agregar') ? 'Puedes seguir <a href="#/pedido">vendiendo</a>: las ventas se guardan en este equipo y se envían solas al volver la conexión.' : ''}</div>`;
    } else aviso(e.message, true);
  });
}
window.addEventListener('hashchange', enrutar);

/* Selector de tienda para el administrador (vender y caja) */
function selectorTienda(id) {
  if (!esAdmin()) return '';
  const activas = S.tiendas.filter((t) => t.activa);
  return `<select id="${id}" aria-label="Tienda">${activas.length ? '' : '<option value="">(crea una tienda primero)</option>'}
    ${activas.map((t) => `<option value="${t.id}" ${String(t.id) === S.tiendaPedido ? 'selected' : ''}>${esc(t.nombre)}</option>`).join('')}</select>`;
}
function alCambiarTienda(sel, luego) {
  if (sel) sel.onchange = (e) => { S.tiendaPedido = e.target.value; guardarLocal('pos_tienda', S.tiendaPedido); luego(); };
}
async function cargarCaja() {
  S.caja = null;
  if (!S.tiendaPedido) return null;
  S.caja = (await apiConCache('caja?tienda_id=' + S.tiendaPedido, 'caja_' + S.tiendaPedido)).caja;
  return S.caja;
}

/* ------------------------------------------------------------ vender */
function guardarBorrador() {
  guardarLocal('pos_borrador', { usuario: S.yo.id, carro: S.carro, cliente: S.cliente, nota: S.nota, descuentoTotal: S.descuentoTotal || null });
}

async function vistaTomar(v) {
  // Precios de la lista asignada a la tienda (se guardan en el equipo por tienda, para vender sin conexión)
  const [r, medios, clientes, descTipos] = await Promise.all([apiConCache('catalogo?tienda_id=' + (S.tiendaPedido || ''), 'catalogo_' + S.tiendaPedido),
    apiConCache('medios_pago', 'medios'), puede('ventas.agregar') ? apiConCache('clientes', 'clientes').catch(() => []) : [],
    puede('descuentos.agregar') ? apiConCache('descuentos', 'descuentos').catch(() => []) : [],
    apiConCache('propina', 'propina').then((x) => { S.propinaAjustes = x; }).catch(() => {}), cargarCaja()]);
  S.descTipos = descTipos;
  S.listaVenta = r.lista;
  if (!v.isConnected) return; // el usuario ya cambió de pantalla
  S.categorias = r.categorias;
  S.medios = medios;
  S.clientes = clientes;
  const disponibles = new Map();
  S.categorias.forEach((c) => c.productos.forEach((p) => disponibles.set(p.id, p)));
  S.carro = S.carro.filter((l) => disponibles.has(l.producto_id))
    .map((l) => {
      const p = disponibles.get(l.producto_id);
      const op = (p.grupos || []).length ? opcionesElegidas(p, l.opciones || []) : null;  // precios y extras vigentes de esta tienda
      return { ...l, nombre: p.nombre, precio: p.precio + (op ? op.extra : 0), opciones: op ? op.ids : [], opciones_detalle: op ? op.detalle : '' };
    });
  if (S.catSel !== 'todas' && !S.categorias.some((c) => c.id === S.catSel)) S.catSel = 'todas';

  v.innerHTML = `<div class="tomar">
    <section>
      <div class="catalogo-cab">${selectorTienda('t-tienda')}
        <input id="t-busca" type="search" placeholder="Buscar producto…" value="${esc(S.busca)}" aria-label="Buscar producto">
        ${S.listaVenta && !S.listaVenta.general ? `<span class="etq LISTO" title="Lista de precios de esta tienda">Precios: ${esc(S.listaVenta.nombre)}</span>` : ''}
      </div>
      <div class="chips categorias" id="t-cats"></div>
      <div class="chips subcategorias" id="t-subcats" hidden></div>
      <div id="t-productos"></div>
    </section>
    <aside class="tarjeta carro" id="carro"></aside>
  </div>
  <div class="barra-carro"><button class="btn primario" id="b-ver-carro"></button></div>`;

  // Otra tienda puede tener otra lista de precios: se recarga todo (el carro toma los precios nuevos)
  alCambiarTienda($('#t-tienda', v), () => vistaTomar(v).catch((e) => aviso(e.message, true)));
  $('#t-busca', v).oninput = (e) => { S.busca = e.target.value; pintarProductos(); };
  $('#b-ver-carro', v).onclick = () => { S.carroAbierto = true; pintarCarro(); };
  pintarCategorias();
  pintarProductos();
  pintarCarro();
  setTimeout(() => precargarFotos(S.categorias), 1500);
  cargarFaltantes();
}

/* Productos con un insumo clave sin stock en la tienda (según el sistema de producción): se marcan en rojo.
   Se consulta al entrar y cada 30 s mientras se está en Vender; sin conexión no se marca nada. */
async function cargarFaltantes() {
  clearInterval(S.timerFaltantes);
  const tienda = S.tiendaPedido;
  const pedir = async () => {
    if (!$('#t-productos')) { clearInterval(S.timerFaltantes); return; }
    if (document.hidden) return;
    try {
      const r = await api('faltantes?tienda_id=' + (tienda || ''));
      if (tienda !== S.tiendaPedido || !$('#t-productos')) return;
      const nuevo = r.disponible ? Object.fromEntries(Object.entries(r.productos).map(([k, v]) => [Number(k), v])) : null;
      if (JSON.stringify(nuevo) !== JSON.stringify(S.faltantes)) { S.faltantes = nuevo; pintarProductos(); }
    } catch (e) { /* sin conexión: se mantiene lo último que se supo */ }
  };
  S.faltantes = null;
  await pedir();
  S.timerFaltantes = setInterval(pedir, 30000);
}

/* Categorías principales arriba; al elegir una que tiene subcategorías, aparece una segunda fila con ellas */
const subcatsDe = (id) => S.categorias.filter((c) => c.padre_id === id);
const catConProductos = (c) => c.productos.length > 0 || subcatsDe(c.id).some((s) => s.productos.length);
function pintarCategorias() {
  const c = $('#t-cats');
  if (!c) return;
  const sel = S.catSel === 'todas' ? null : S.categorias.find((x) => x.id === S.catSel);
  const principal = sel ? (sel.padre_id ? S.categorias.find((x) => x.id === sel.padre_id) : sel) : null;
  const botones = [{ id: 'todas', nombre: 'Todas' }, ...S.categorias.filter((x) => !x.padre_id && catConProductos(x))];
  c.innerHTML = botones.map((x) => `<button type="button" class="chip ${(x.id === 'todas' && !sel) || (principal && principal.id === x.id) ? 'activo' : ''}" data-cat="${x.id}">${esc(x.nombre)}</button>`).join('');
  const subs = principal ? subcatsDe(principal.id).filter((s) => s.productos.length) : [];
  const fila2 = $('#t-subcats');
  fila2.hidden = !subs.length;
  fila2.innerHTML = subs.length ? [{ id: principal.id, nombre: 'Todo ' + principal.nombre }, ...subs]
    .map((x) => `<button type="button" class="chip ${sel && sel.id === x.id ? 'activo' : ''}" data-cat="${x.id}">${esc(x.nombre)}</button>`).join('') : '';
  $$('[data-cat]', $('#t-productos').parentNode).forEach((b) => b.onclick = () => {
    S.catSel = b.dataset.cat === 'todas' ? 'todas' : Number(b.dataset.cat);
    S.busca = '';
    $('#t-busca').value = '';
    pintarCategorias();
    pintarProductos();
  });
}

function pintarProductos() {
  const cont = $('#t-productos');
  if (!cont) return;
  const q = sinTildes(S.busca.trim());
  const enCarro = new Map();
  S.carro.forEach((l) => enCarro.set(l.producto_id, (enCarro.get(l.producto_id) || 0) + l.cantidad));
  // Con composición: botón ⓘ (tocar o clic = ver la composición) y, con mouse, se ve también al dejar el puntero encima
  const falta = (p) => (S.faltantes && S.faltantes[p.id]) || null;  // insumos clave sin stock en la tienda
  const tarjeta = (p) => `<button type="button" class="producto${p.foto ? '' : ' sin-foto'}${p.descripcion ? ' con-info' : ''}${falta(p) ? ' sin-stock' : ''}" data-prod="${p.id}" aria-label="${esc(p.nombre)}, ${pesos(precioTarjeta(p))}${falta(p) ? ', sin stock de ' + esc(falta(p).join(', ')) : ''}"
      ${falta(p) ? `title="Sin stock en el sistema: ${esc(falta(p).join(', '))}"` : p.descripcion ? `title="${esc(p.descripcion)}"` : ''}>
      ${p.descripcion ? `<span class="producto-info" data-info="${p.id}" role="button" tabindex="0" aria-label="Ver composición de ${esc(p.nombre)}"><i>i</i></span>` : ''}
      ${fotoProducto(p)}<span class="producto-texto"><b>${esc(p.nombre)}</b><span>${(p.grupos || []).length ? '<small>desde</small> ' : ''}${pesos(precioTarjeta(p))}</span>${falta(p) ? `<span class="sin-stock-etq">Sin stock: ${esc(falta(p).join(', '))}</span>` : ''}</span>
      ${enCarro.has(p.id) ? `<em class="en-carro">${enCarro.get(p.id)}</em>` : ''}</button>`;
  let cats = S.categorias.filter((c) => c.productos.length);
  // una categoría principal incluye sus subcategorías; una subcategoría, solo lo suyo
  if (!q && S.catSel !== 'todas') cats = cats.filter((c) => c.id === S.catSel || c.padre_id === S.catSel);
  let html = '';
  cats.forEach((c) => {
    const prods = q ? c.productos.filter((p) => sinTildes(p.nombre).includes(q)) : c.productos;
    if (!prods.length) return;
    html += `<h3 class="grupo-titulo">${c.padre_id ? `<span class="tenue-claro">${esc(c.padre)} ›</span> ` : ''}${esc(c.nombre)}</h3><div class="productos">${prods.map(tarjeta).join('')}</div>`;
  });
  if (!html) {
    html = `<div class="tarjeta vacio">${S.categorias.length ? 'No hay productos que coincidan.' :
      (puede('productos.agregar') ? 'Aún no hay productos. Agrégalos en <a href="#/productos">Productos y recetas</a>.' : 'Aún no hay productos cargados. Avísale al administrador.')}</div>`;
  }
  cont.innerHTML = html;
  $$('[data-prod]', cont).forEach((b) => b.onclick = (e) => {
    const info = e.target.closest('[data-info]');
    if (info) { e.preventDefault(); verComposicion(Number(info.dataset.info)); return; } // el ⓘ no agrega
    const sin = S.faltantes && S.faltantes[Number(b.dataset.prod)];
    if (sin) aviso(`Ojo: según el sistema no hay stock de ${sin.join(', ')} en esta tienda.`, true);  // avisa, no impide vender
    agregar(Number(b.dataset.prod));
  });
  $$('[data-info]', cont).forEach((x) => x.onkeydown = (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); verComposicion(Number(x.dataset.info)); }
  });
}

/* Ventana con la composición del producto (botón ⓘ): desde aquí también se puede agregar */
function verComposicion(id) {
  const p = buscarProducto(id);
  if (!p) return;
  const f = modal(p.nombre, `<p class="composicion">${esc(p.descripcion || 'Sin composición registrada.')}</p>
    <div class="cobro-total"><span>${(p.grupos || []).length ? 'Desde' : 'Precio'}</span><strong>${pesos(precioTarjeta(p))}</strong></div>
    <div class="modal-pie"><button type="button" class="btn" data-cerrar>Cerrar</button>
      ${puede('ventas.agregar') ? '<button type="button" class="btn primario" id="vc-agregar">Agregar al pedido</button>' : ''}</div>`);
  const b = $('#vc-agregar', f);
  if (b) b.onclick = () => { cerrarModal(); agregar(p.id); };
}

/* Foto del producto en el botón de venta. Sin foto, el botón muestra solo el nombre y el precio (sin siglas).
   La URL lleva la versión: si cambia la foto, cambia la URL. */
function urlFoto(p) { return `/api/productos/${p.id}/foto?v=${encodeURIComponent(p.foto)}`; }
function inicialesProducto(nombre) {  // solo para el recuadro de la foto en el editor de productos
  return (String(nombre || '').match(/[\p{L}\p{N}]+/gu) || ['?']).slice(0, 2).map((x) => x[0].toUpperCase()).join('');
}
function fotoProducto(p) {
  return p.foto ? `<span class="producto-foto"><img src="${urlFoto(p)}" alt="${esc(p.nombre)}" loading="lazy" decoding="async"></span>` : '';
}
// Si una foto no carga (sin internet y aún no guardada), el botón queda solo con nombre y precio
document.addEventListener('error', (e) => {
  const caja = e.target.tagName === 'IMG' && e.target.parentNode;
  const boton = caja && caja.classList && caja.classList.contains('producto-foto') && caja.closest('.producto');
  if (boton) { caja.remove(); boton.classList.add('sin-foto'); }
}, true);

/* Con conexión, deja guardadas (en el service worker) las fotos que aún no se han visto, para vender sin internet. */
let fotosPrecargadas = new Set();
async function precargarFotos(categorias) {
  if (!('serviceWorker' in navigator) || !navigator.serviceWorker.controller || !navigator.onLine) return;
  const urls = [];
  categorias.forEach((c) => c.productos.forEach((p) => { if (p.foto && !fotosPrecargadas.has(urlFoto(p))) urls.push(urlFoto(p)); }));
  for (const u of urls.slice(0, 300)) {
    try { const r = await fetch(u, { credentials: 'same-origin' }); if (r.ok) fotosPrecargadas.add(u); } catch (e) { return; }
  }
}

function buscarProducto(id) {
  for (const c of S.categorias) for (const p of c.productos) if (p.id === id) return p;
  return null;
}

/* En la comanda y la cocina no hace falta el precio extra: "Leche vegetal (+$800)" → "Leche vegetal" */
const sinPrecioOpciones = (t) => String(t || '').replace(/ \(\+\$[\d.]+\)/g, '');
/* En el ticket del cliente solo el nombre de la opción: "Leche sin lactosa 210 ml (+$1.000)" → "Leche sin lactosa" */
const opcionesTicket = (t) => sinPrecioOpciones(t).replace(/ \d+(?:[.,]\d+)? [A-Za-z]{1,4}(?=,|$)/g, '');

/* Opciones del producto (leche, syrup…): {ids, extra, detalle} a partir de las opciones elegidas */
function opcionesElegidas(p, ids) {
  const sel = [];
  (p.grupos || []).forEach((g) => {
    const o = g.opciones.find((x) => ids.includes(x.id)) || g.opciones.find((x) => x.por_defecto);
    if (o) sel.push(o);
  });
  return { ids: sel.map((o) => o.id), extra: sel.reduce((s, o) => s + o.extra, 0),
    detalle: sel.map((o) => o.nombre + medidaOpcion(o) + (o.extra ? ` (+${pesos(o.extra)})` : '')).join(', ') };
}
const medidaOpcion = (o) => (o.articulo_id && o.medida ? ` ${Number(o.medida)} ${unidadMedida(o.articulo_unidad)}` : '');
/* Precio que se muestra en la tarjeta: el base más las opciones por defecto (ej. café con leche sin lactosa) */
const precioTarjeta = (p) => p.precio + ((p.grupos || []).length ? opcionesElegidas(p, []).extra : 0);

function agregar(id) {
  const p = buscarProducto(id);
  if (!p) return;
  if ((p.grupos || []).length) { elegirOpciones(p); return; }
  sumarAlCarro(p, null);
}

function sumarAlCarro(p, op) {
  const clave = op ? op.ids.join(',') : '';
  const l = S.carro.find((x) => x.producto_id === p.id && !x.nota && (x.opciones || []).join(',') === clave);
  if (l) l.cantidad = Math.min(999, l.cantidad + 1);
  else S.carro.push({ producto_id: p.id, nombre: p.nombre, precio: p.precio + (op ? op.extra : 0), cantidad: 1, nota: '',
    opciones: op ? op.ids : [], opciones_detalle: op ? op.detalle : '' });
  cambioCarro();
}

/* Ventana para elegir una opción por grupo (ej. Tipo de leche y Sabor syrup), cada grupo en una lista desplegable
   para ahorrar espacio; muestra el precio final */
function elegirOpciones(p) {
  const f = modal(p.nombre, `<form>
      ${p.descripcion ? `<p class="composicion composicion-opciones">${esc(p.descripcion)}</p>` : ''}
      ${p.grupos.map((g) => {
        const conDefecto = g.opciones.some((o) => o.por_defecto);
        const vacia = conDefecto ? '' : g.obligatorio ? '<option value="" selected disabled>Elige una…</option>'
          : `<option value="" selected>Sin ${esc(g.nombre.toLowerCase())}</option>`;
        return `<label class="campo grupo-select"><span>${esc(g.nombre)}${g.obligatorio && !conDefecto ? ' <small class="tenue">(obligatorio)</small>' : ''}</span>
          <select name="g${g.id}">${vacia}${g.opciones.map((o) => `<option value="${o.id}" ${o.por_defecto ? 'selected' : ''}>${esc(o.nombre)}${o.extra ? ` (+${pesos(o.extra)})` : ''}</option>`).join('')}</select></label>`;
      }).join('')}
      <p class="tenue">Precio base ${pesos(p.precio)}</p>
      <div class="cobro-total"><span>Precio</span><strong data-precio></strong></div>
      <p class="error" hidden></p>
      <div class="modal-pie"><button type="button" class="btn" data-cerrar>Cancelar</button><button type="submit" class="btn primario">Agregar al pedido</button></div></form>`);
  const form = $('form', f);
  const ids = () => $$('.grupo-select select', f).map((x) => Number(x.value)).filter(Boolean);
  const precio = () => { $('[data-precio]', f).textContent = pesos(p.precio + opcionesElegidas(p, ids()).extra); };
  form.onchange = () => { precio(); $('.error', f).hidden = true; };
  precio();
  form.onsubmit = (e) => {
    e.preventDefault();
    const elegido = ids();
    const falta = p.grupos.find((g) => g.obligatorio && !g.opciones.some((o) => elegido.includes(o.id)));
    if (falta) { const err = $('.error', f); err.textContent = `Elige ${falta.nombre.toLowerCase()}.`; err.hidden = false; return; }
    cerrarModal();
    sumarAlCarro(p, opcionesElegidas(p, elegido));
  };
}

/* Descuentos: {tipo_id, nombre, modo: 'PORCENTAJE'|'MONTO', valor}. Mismo cálculo que el servidor (porcentaje entero,
   redondeado al peso); el servidor siempre recalcula. */
function montoDescuento(bruto, d) {
  if (!d || !(bruto > 0)) return 0;
  return d.modo === 'PORCENTAJE' ? Math.floor((bruto * Number(d.valor) + 50) / 100) : Math.min(Number(d.valor) || 0, bruto);
}
function textoDescuento(d) { return `${d.nombre} ${d.modo === 'PORCENTAJE' ? d.valor + '%' : pesos(d.valor)}`; }
function calculoCarro() {
  const lineas = S.carro.map((l) => { const bruto = l.precio * l.cantidad; const desc = montoDescuento(bruto, l.descuento); return { bruto, desc, neto: bruto - desc }; });
  const subtotal = lineas.reduce((s, x) => s + x.neto, 0);
  const descTotal = montoDescuento(subtotal, S.descuentoTotal);
  return { lineas, bruto: lineas.reduce((s, x) => s + x.bruto, 0), subtotal, descTotal, total: subtotal - descTotal };
}
function totalCarro() { return calculoCarro().total; }
/* Lo que se envía al servidor (un monto fijo nunca mayor que lo que descuenta) */
function descuentoParaEnviar(d, bruto) {
  if (!d) return null;
  return { tipo_id: d.tipo_id, modo: d.modo, valor: d.modo === 'MONTO' ? Math.min(Number(d.valor), bruto) : Number(d.valor) };
}

function modalDescuento(titulo, bruto, actual, alAplicar) {
  const tipos = S.descTipos || [];
  if (!tipos.length) { aviso('No hay tipos de descuento activos. Créalos en Configuración → Tipos de descuento.', true); return; }
  const f = modal(titulo, `<form><div class="campos">
      <p class="nota campo todo">Valor sin descuento: <b>${pesos(bruto)}</b></p>
      <label class="campo todo"><span>Tipo de descuento</span><select name="tipo_id" required><option value="">Elige…</option>
        ${tipos.map((t) => `<option value="${t.id}" ${actual && actual.tipo_id === t.id ? 'selected' : ''}>${esc(t.nombre)}${t.modo && t.valor ? ` (${t.modo === 'PORCENTAJE' ? t.valor + '%' : pesos(t.valor)})` : ''}</option>`).join('')}</select></label>
      <label class="campo"><span>Descontar en</span><select name="modo">
        <option value="PORCENTAJE" ${!actual || actual.modo === 'PORCENTAJE' ? 'selected' : ''}>Porcentaje (%)</option>
        <option value="MONTO" ${actual && actual.modo === 'MONTO' ? 'selected' : ''}>Pesos ($)</option></select></label>
      <label class="campo"><span>Valor</span><input name="valor" inputmode="numeric" pattern="[0-9]*" required value="${actual ? actual.valor : ''}"></label>
      <p class="campo todo cobro-estado" data-vista></p>
      <p class="error campo todo" hidden></p>
    </div><div class="modal-pie">${actual ? '<button type="button" class="btn peligro" data-quitar>Quitar descuento</button>' : ''}
      <button type="button" class="btn" data-cerrar>Cancelar</button><button type="submit" class="btn primario">Aplicar</button></div></form>`);
  const form = $('form', f), err = $('.error', f);
  const leer = () => {
    const t = tipos.find((x) => x.id === Number(form.tipo_id.value));
    return t ? { tipo_id: t.id, nombre: t.nombre, modo: form.modo.value, valor: entero(form.valor.value) } : null;
  };
  const vista = () => {
    const d = leer();
    const m = d && d.valor ? montoDescuento(bruto, d) : 0;
    $('[data-vista]', f).innerHTML = m ? `Descuento <b>−${pesos(m)}</b> · queda en <b>${pesos(bruto - m)}</b>` : '';
  };
  form.tipo_id.onchange = () => {  // el tipo puede traer un valor sugerido
    const t = tipos.find((x) => x.id === Number(form.tipo_id.value));
    if (t && t.modo) { form.modo.value = t.modo; if (t.valor) form.valor.value = t.valor; }
    vista();
  };
  form.modo.onchange = vista;
  form.valor.oninput = vista;
  vista();
  if ($('[data-quitar]', f)) $('[data-quitar]', f).onclick = () => { alAplicar(null); cerrarModal(); };
  form.onsubmit = (e) => {
    e.preventDefault();
    const d = leer();
    let msg = '';
    if (!d) msg = 'Elige el tipo de descuento.';
    else if (!(d.valor > 0)) msg = 'Escribe el valor del descuento.';
    else if (d.modo === 'PORCENTAJE' && d.valor > 100) msg = 'El porcentaje no puede pasar de 100.';
    else if (d.modo === 'MONTO' && d.valor > bruto) msg = `El descuento no puede ser mayor que ${pesos(bruto)}.`;
    if (msg) { err.textContent = msg; err.hidden = false; return; }
    alAplicar(d);
    cerrarModal();
  };
}

function pintarCarro() {
  const c = $('#carro');
  if (!c) return;
  const unidades = S.carro.reduce((s, l) => s + l.cantidad, 0);
  const cajaCerrada = !S.caja;
  const calc = calculoCarro();
  const puedeDesc = puede('descuentos.agregar');
  c.classList.toggle('abierto', S.carroAbierto);
  c.innerHTML = `<div class="carro-cab"><h2>Pedido</h2>
      <div class="acciones">${S.carro.length ? '<button type="button" class="enlace peligro" id="b-vaciar">Vaciar</button>' : ''}
      <button type="button" class="btn" id="b-cerrar-carro" ${S.carroAbierto ? '' : 'hidden'}>Seguir agregando</button></div></div>
    ${cajaCerrada ? `<div class="aviso-caja">La caja está cerrada. <a href="#/caja">Abrir caja</a> para poder cobrar.</div>` : ''}
    <div class="carro-cuerpo">${S.carro.length ? S.carro.map((l, i) => `<div class="linea">
        <div><div class="nombre">${esc(l.nombre)}</div>${l.opciones_detalle ? `<div class="sub opciones-linea">${esc(l.opciones_detalle)}</div>` : ''}<div class="sub">${pesos(l.precio)} c/u · ${calc.lineas[i].desc ? `<s>${pesos(calc.lineas[i].bruto)}</s> <b>${pesos(calc.lineas[i].neto)}</b>` : pesos(calc.lineas[i].bruto)}</div></div>
        <div class="cantidad"><button type="button" data-menos="${i}" aria-label="Quitar uno">−</button><b>${l.cantidad}</b><button type="button" data-mas="${i}" aria-label="Agregar uno">+</button></div>
        ${l.nota ? `<div class="nota-linea">Nota: ${esc(l.nota)}</div>` : ''}
        ${l.descuento ? `<div class="nota-linea desc-linea">Descuento ${esc(textoDescuento(l.descuento))}: −${pesos(calc.lineas[i].desc)}</div>` : ''}
        <div class="mas-acciones"><button type="button" class="enlace" data-nota="${i}">${l.nota ? 'Cambiar nota' : 'Agregar nota'}</button>
          ${puedeDesc || l.descuento ? `<button type="button" class="enlace" data-descuento="${i}" ${puedeDesc ? '' : 'disabled'}>${l.descuento ? 'Cambiar descuento' : 'Descuento'}</button>` : ''}
          <button type="button" class="enlace peligro" data-quitar="${i}">Quitar</button></div>
      </div>`).join('') : '<p class="vacio">Toca un producto para agregarlo.</p>'}</div>
    <div class="carro-pie">
      <label class="campo"><span>Cliente (opcional)</span><input id="c-cliente" maxlength="60" value="${esc(S.cliente)}" autocomplete="off" list="c-clientes" placeholder="Nombre o elige un cliente registrado">
        <small id="c-cliente-info"></small></label>
      <datalist id="c-clientes">${(S.clientes || []).map((x) => `<option value="${esc(x.nombre)}">${x.rut ? esc(x.rut) : ''}</option>`).join('')}</datalist>
      <label class="campo"><span>Nota del pedido (opcional)</span><input id="c-nota" maxlength="300" value="${esc(S.nota)}" placeholder="Ej: para llevar, sin azúcar…" autocomplete="off"></label>
      ${S.carro.length && (calc.bruto !== calc.total || puedeDesc) ? `<div class="desc-resumen">
        ${calc.bruto !== calc.subtotal ? `<div><span>Descuentos por producto</span><span>−${pesos(calc.bruto - calc.subtotal)}</span></div>` : ''}
        ${S.descuentoTotal ? `<div><span>Descuento al total (${esc(textoDescuento(S.descuentoTotal))})</span><span>−${pesos(calc.descTotal)}</span></div>` : ''}
        ${puedeDesc ? `<button type="button" class="enlace" id="b-desc-total">${S.descuentoTotal ? 'Cambiar descuento al total' : 'Descuento al total'}</button>` : ''}</div>` : ''}
      <div class="total-grande"><span>Total</span><span>${pesos(calc.total)}</span></div>
      <button type="button" class="btn primario grande" id="b-cobrar" ${S.carro.length && !cajaCerrada && puede('ventas.agregar') ? '' : 'disabled'}>Cobrar ${S.carro.length ? pesos(totalCarro()) : ''}</button>
    </div>`;
  const barra = $('#b-ver-carro');
  if (barra) barra.innerHTML = `<span>Ver pedido (${unidades})</span><span>${pesos(totalCarro())}</span>`;

  $$('[data-mas]', c).forEach((b) => b.onclick = () => { const l = S.carro[b.dataset.mas]; l.cantidad = Math.min(999, l.cantidad + 1); cambioCarro(); });
  $$('[data-menos]', c).forEach((b) => b.onclick = () => {
    const i = Number(b.dataset.menos);
    S.carro[i].cantidad -= 1;
    if (S.carro[i].cantidad <= 0) S.carro.splice(i, 1);
    cambioCarro();
  });
  $$('[data-quitar]', c).forEach((b) => b.onclick = () => { S.carro.splice(Number(b.dataset.quitar), 1); cambioCarro(); });
  $$('[data-nota]', c).forEach((b) => b.onclick = () => notaLinea(Number(b.dataset.nota)));
  $$('[data-descuento]', c).forEach((b) => b.onclick = () => {
    const i = Number(b.dataset.descuento), l = S.carro[i];
    modalDescuento(`Descuento · ${l.nombre}`, l.precio * l.cantidad, l.descuento, (d) => { l.descuento = d; cambioCarro(); });
  });
  if ($('#b-desc-total', c)) $('#b-desc-total', c).onclick = () => modalDescuento('Descuento al total', calc.subtotal, S.descuentoTotal,
    (d) => { S.descuentoTotal = d; cambioCarro(); });
  $('#c-cliente', c).oninput = (e) => { S.cliente = e.target.value; elegirCliente(); guardarBorrador(); };
  elegirCliente();
  $('#c-nota', c).oninput = (e) => { S.nota = e.target.value; guardarBorrador(); };
  const vaciar = $('#b-vaciar', c);
  if (vaciar) vaciar.onclick = () => { if (confirm('¿Vaciar el pedido?')) limpiarCarro(); };
  $('#b-cerrar-carro', c).onclick = () => { S.carroAbierto = false; pintarCarro(); };
  $('#b-cobrar', c).onclick = () => {
    if (esAdmin() && !S.tiendaPedido) { aviso('Elige la tienda del pedido.', true); return; }
    abrirCobro(totalCarro(), confirmarPedido, 'Cobrar', null, S.tiendaPedido || (S.yo && S.yo.tienda_id) || null, null,
      { clienteId: S.clienteId, cliente: S.cliente, propina: true });
  };
}

function cambioCarro() { guardarBorrador(); pintarCarro(); pintarProductos(); }

/* Cliente de la venta: si el nombre es el de un cliente registrado, la venta queda a su nombre (y se puede dejar a cuenta). */
function elegirCliente() {
  const nombre = (S.cliente || '').trim().toLowerCase();
  const cli = nombre ? (S.clientes || []).find((x) => x.nombre.toLowerCase() === nombre) : null;
  S.clienteId = cli ? cli.id : null;
  const info = $('#c-cliente-info');
  if (!info) return;
  if (cli) {
    info.innerHTML = `✓ Cliente registrado${cli.deuda ? ` · debe ${pesos(cli.deuda)}` : ''}. Puede pagar después.`;
  } else if (nombre && puede('clientes.agregar') && OFF.online) {
    info.innerHTML = 'No está registrado. <button type="button" class="enlace" id="c-registrar">Registrarlo</button> para poder dejarle la venta a cuenta.';
    $('#c-registrar').onclick = () => formCliente({ nombre: S.cliente.trim() }, (nuevo) => {
      S.clientes = [...(S.clientes || []), nuevo].sort((a, b) => a.nombre.localeCompare(b.nombre));
      S.cliente = nuevo.nombre;
      guardarBorrador();
      pintarCarro();
    });
  } else {
    info.textContent = '';
  }
}

function limpiarCarro() {
  Object.assign(S, { carro: [], cliente: '', clienteId: null, nota: '', descuentoTotal: null, carroAbierto: false });
  guardarBorrador();
  pintarCarro();
  pintarProductos();
}

function notaLinea(i) {
  const l = S.carro[i];
  const f = modal('Nota para ' + l.nombre, `<form>
    <label class="campo"><span>Nota</span><input name="nota" maxlength="120" value="${esc(l.nota)}" placeholder="Ej: sin crema, con velita…"></label>
    ${pieForm()}</form>`);
  formulario(f, async (d) => { l.nota = d.nota.trim(); cambioCarro(); });
}

/* ------------------------------------------------------------ cobro (pago mixto con vuelto) */
function billetesSugeridos(monto) {
  const opciones = new Set();
  [1000, 2000, 5000, 10000, 20000].forEach((b) => {
    const v = Math.ceil(monto / b) * b;
    if (v > monto) opciones.add(v);
  });
  return [...opciones].sort((a, b) => a - b).slice(0, 3);
}

/* ------------------------------------------------------------ máquina Mercado Pago
   Cobros enviados a la máquina que todavía no quedaron en una venta (por ejemplo, se cerró la ventana de cobro
   mientras el cliente pagaba). Se guardan en el equipo y se recuperan al volver a cobrar, para no cobrar dos veces. */
const MP_FINAL = { RECHAZADO: 'Pago rechazado', CANCELADO: 'Cobro cancelado', VENCIDO: 'Se acabó el tiempo para pagar', ERROR: 'No se pudo enviar a la máquina', DEVUELTO: 'Pago devuelto' };
const mpSueltos = () => leerLocal('pos_mp_sueltos', []);
function mpGuardarSuelto(c) { mpGuardarSueltos([...mpSueltos().filter((x) => x.id !== c.id), c]); }
function mpQuitarSuelto(id) { mpGuardarSueltos(mpSueltos().filter((x) => x.id !== id)); }
function mpGuardarSueltos(l) { guardarLocal('pos_mp_sueltos', l); }

/* Muestra el cobro en curso dentro de la ventana de cobro y espera el resultado de la máquina.
   Devuelve el cobro aprobado; si no se aprueba, lanza un error con el motivo. */
function esperarMaquina(f, c, nombre) {
  const panel = $('#cb-maquina', f);
  return new Promise((ok, mal) => {
    let fin = false, timer = null, fallos = 0;
    const terminar = (error) => {
      if (fin) return;
      fin = true;
      clearTimeout(timer);
      panel.hidden = true;
      panel.innerHTML = '';
      if (error) mal(new Error(error)); else ok(c);
    };
    const pintar = (extra = '') => {
      panel.hidden = false;
      const revisar = c.estado === 'REVISAR';
      panel.innerHTML = `<div class="maquina">
        <div class="maquina-monto">${pesos(c.monto)}</div>
        <p><b>${revisar ? 'Revisa la máquina' : c.estado === 'EN_MAQUINA' ? 'El cliente está pagando en la máquina…' : 'Enviando el monto a la máquina…'}</b></p>
        <p class="nota">${esc(nombre)}${c.detalle ? ' · ' + esc(c.detalle) : ''}${extra ? '<br>' + esc(extra) : ''}</p>
        ${revisar ? `<p class="nota">La máquina pide confirmar el resultado. Mira la pantalla de la máquina:</p>
          <div class="acciones" style="justify-content:center"><button type="button" class="btn primario" data-mpsi>Sí, se aprobó</button><button type="button" class="btn peligro" data-mpno>No se aprobó</button></div>`
          : `<div class="espera"></div><button type="button" class="btn" data-mpcancelar>Cancelar el cobro en la máquina</button>`}</div>`;
      const conf = async (aprobado) => {
        try { c = await api(`mp/cobros/${c.id}/confirmar`, { body: { aprobado } }); mpGuardarSuelto(c); revisarEstado(); } catch (e) { pintar(e.message); }
      };
      if (revisar) { $('[data-mpsi]', panel).onclick = () => conf(true); $('[data-mpno]', panel).onclick = () => conf(false); return; }
      $('[data-mpcancelar]', panel).onclick = async (e) => {
        e.target.disabled = true;
        try { c = await api(`mp/cobros/${c.id}/cancelar`, { body: {} }); mpGuardarSuelto(c); revisarEstado(); } catch (ex) { pintar(ex.message); }
      };
    };
    const revisarEstado = () => {
      if (c.estado === 'APROBADO') return terminar();
      if (MP_FINAL[c.estado]) { mpQuitarSuelto(c.id); return terminar(`${MP_FINAL[c.estado]}${c.detalle ? ': ' + c.detalle : ''}. Puedes intentarlo otra vez o cambiar el medio de pago.`); }
      pintar();
      if (c.estado !== 'REVISAR') { clearTimeout(timer); timer = setTimeout(consultar, 2500); }
    };
    const consultar = async () => {
      if (fin) return;
      if (!f.isConnected) { fin = true; return mal(new Error('Se cerró la ventana de cobro.')); } // queda guardado para retomarlo
      try {
        c = await api('mp/cobros/' + c.id);
        fallos = 0;
        mpGuardarSuelto(c);
        revisarEstado();
      } catch (e) {
        fallos += 1;
        pintar(fallos > 2 ? e.message + ' Reintentando…' : '');
        timer = setTimeout(consultar, 4000);
      }
    };
    revisarEstado();
  });
}

/* Abre la ventana de cobro. alConfirmar(pagos) debe devolver una promesa.
   previos = pagos de una venta ya registrada (corregir pago); tiendaId = tienda de la máquina Mercado Pago. */
/* opts.clienteId: cliente registrado de la venta (permite "Cuenta cliente"); opts.sinCuenta: al cobrar una cuenta no se
   puede volver a dejar a cuenta. */
function abrirCobro(total, alConfirmar, titulo = 'Cobrar', previos = null, tiendaId = null, ventaRef = null, opts = {}) {
  const venta = previos === null;
  // Identificador de esta venta: liga los cobros de la máquina a la venta (un reintento no cobra dos veces)
  const ventaId = ventaRef || nuevoUuid();
  const lineas = (previos || []).map((p) => ({ medio_id: p.medio_id, monto: p.monto, recibido: p.efectivo ? p.recibido : '',
    cobro: p.mp_cobro_id ? { id: p.mp_cobro_id, estado: 'APROBADO', monto: p.monto, ligado: true } : null }));
  const medio = (id) => S.medios.find((m) => m.id === id) || { nombre: '?', efectivo: 0 };
  // Solo los medios habilitados en la tienda de la venta (sin tiendas asignadas = todas)
  const disponibles = S.medios.filter((m) => (!tiendaId || !(m.tiendas || []).length || m.tiendas.includes(Number(tiendaId)))
    && !(opts.sinCuenta && m.cuenta_cliente));
  const suma = () => lineas.reduce((s, l) => s + (Number(l.monto) || 0), 0);
  const aprobado = (l) => l.cobro && l.cobro.estado === 'APROBADO';
  const sueltosTienda = () => (venta ? mpSueltos().filter((c) => String(c.tienda_id) === String(tiendaId)) : []);
  // Pagos ya aprobados en la máquina que no alcanzaron a quedar en una venta: se usan en esta
  sueltosTienda().filter((c) => c.estado === 'APROBADO').forEach((c) => lineas.push({ medio_id: c.medio_id, monto: c.monto, recibido: '', cobro: c }));
  // Propina (solo al vender): se suma a lo que se cobra, en porcentaje del total o en pesos
  const ajustesProp = S.propinaAjustes || { activa: false, sugeridas: [] };
  const conPropina = !!opts.propina && ajustesProp.activa;
  let propina = null; // {modo, valor}
  const montoPropina = () => (!propina ? 0 : propina.modo === 'PORCENTAJE' ? Math.floor((total * propina.valor + 50) / 100) : propina.valor);
  const aCobrar = () => total + montoPropina();

  const f = modal(titulo, `<div class="cobro">
      <div class="cobro-total"><span>Total a cobrar</span><strong id="cb-total">${pesos(total)}</strong></div>
      ${conPropina ? `<div class="propina-caja"><div class="propina-cab"><b>Propina</b><span id="cb-prop-txt" class="tenue">Sin propina</span></div>
        <div class="chips" id="cb-prop-chips"><button type="button" class="chip activo" data-prop="">Sin propina</button>
          ${ajustesProp.sugeridas.map((p) => `<button type="button" class="chip" data-prop="${p}">${p}%</button>`).join('')}
          <button type="button" class="chip" data-prop="otra">Otra</button></div>
        <div class="pago-campos" id="cb-prop-otra" hidden>
          <label class="campo"><span>En</span><select id="cb-prop-modo"><option value="PORCENTAJE">Porcentaje (%)</option><option value="MONTO">Pesos ($)</option></select></label>
          <label class="campo"><span>Valor</span><input id="cb-prop-valor" inputmode="numeric" pattern="[0-9]*" placeholder="Ej: 10"></label></div></div>` : ''}
      <p class="nota">Toca un medio de pago. Para pagar con varios medios, cambia el monto y agrega otro.</p>
      <div class="medios" id="cb-medios">${disponibles.map((m) => `<button type="button" data-medio="${m.id}" ${m.mp_point ? 'data-mp' : ''} ${m.cuenta_cliente ? 'data-cuenta' : ''}>${esc(m.nombre)}${m.mp_point ? '<small class="mp-off"> (sin conexión: no disponible)</small>' : ''}${m.cuenta_cliente ? '<small class="cuenta-off"> (elige un cliente registrado)</small>' : ''}</button>`).join('')}</div>
      ${disponibles.some((m) => m.mp_point) && !OFF.online ? '<p class="nota">Sin conexión no se puede enviar el cobro a la máquina Mercado Pago. Cobra en la máquina aparte y regístralo con otro medio, o espera a que vuelva internet.</p>' : ''}
      <div id="cb-lineas"></div>
      <div class="cobro-estado" id="cb-estado"></div>
      <div id="cb-maquina" hidden></div>
      <div class="error" hidden></div>
      <div class="modal-pie"><button type="button" class="btn" data-cerrar>Volver</button>
        <button type="button" class="btn primario grande-pie" id="cb-ok" disabled>Confirmar cobro</button></div>
    </div>`);

  const pintarLineas = () => {
    // la máquina Mercado Pago necesita internet: sin conexión ese medio no se puede elegir
    $$('#cb-medios button', f).forEach((x) => {
      const sinCliente = x.hasAttribute('data-cuenta') && !opts.clienteId;
      x.disabled = ((x.hasAttribute('data-mp') || x.hasAttribute('data-cuenta')) && !OFF.online) || sinCliente;
      const aviso_ = $('.mp-off', x);
      if (aviso_) aviso_.hidden = OFF.online;
      const avisoCuenta = $('.cuenta-off', x);
      if (avisoCuenta) avisoCuenta.hidden = !sinCliente;
    });
    $('#cb-lineas', f).innerHTML = lineas.map((l, i) => {
      const m = medio(l.medio_id);
      if (aprobado(l)) {
        return `<div class="pago-linea mp-ok">
          <div class="pago-cab"><b>${esc(m.nombre)} · ${pesos(l.monto)}</b>${l.cobro.ligado ? '<span class="tenue">Pagado con la máquina</span>'
            : `<button type="button" class="enlace peligro" data-devolver="${i}">Devolver a la tarjeta</button>`}</div>
          <div class="pos">✓ Aprobado en la máquina Mercado Pago</div></div>`;
      }
      return `<div class="pago-linea">
        <div class="pago-cab"><b>${esc(m.nombre)}</b><button type="button" class="enlace peligro" data-quitar="${i}">Quitar</button></div>
        ${m.mp_point ? '<p class="nota">Al confirmar, este monto aparece en la máquina Mercado Pago.</p>' : ''}
        ${m.cuenta_cliente ? `<p class="nota">Queda como deuda de <b>${esc(opts.cliente || 'el cliente')}</b>. Se cobra después en <b>Clientes</b> (por ejemplo, todo el mes junto).</p>` : ''}
        <div class="pago-campos">
          <label class="campo"><span>Monto</span><input inputmode="numeric" pattern="[0-9]*" enterkeyhint="done" data-monto="${i}" value="${l.monto}"></label>
          ${m.efectivo ? `<label class="campo"><span>Recibido</span><input inputmode="numeric" pattern="[0-9]*" enterkeyhint="done" data-recibido="${i}" value="${l.recibido}" placeholder="Exacto"></label>` : ''}
        </div>
        ${m.efectivo ? `<div class="billetes">${billetesSugeridos(Number(l.monto) || 0).map((b) => `<button type="button" class="btn" data-billete="${i}" data-valor="${b}">${pesos(b)}</button>`).join('')}</div>
          <div class="vuelto" data-vuelto="${i}"></div>` : ''}
      </div>`;
    }).join('');
    $$('[data-quitar]', f).forEach((b) => b.onclick = () => { lineas.splice(Number(b.dataset.quitar), 1); pintarLineas(); });
    $$('[data-devolver]', f).forEach((b) => b.onclick = async () => {
      const l = lineas[Number(b.dataset.devolver)];
      if (!confirm(`¿Devolver ${pesos(l.monto)} a la tarjeta del cliente?`)) return;
      b.disabled = true;
      try {
        await api(`mp/cobros/${l.cobro.id}/devolver`, { body: {} });
        mpQuitarSuelto(l.cobro.id);
        lineas.splice(lineas.indexOf(l), 1);
        aviso('Pago devuelto a la tarjeta.');
        pintarLineas();
      } catch (e) { aviso(e.message, true); b.disabled = false; }
    });
    $$('[data-monto]', f).forEach((inp) => inp.oninput = () => { lineas[inp.dataset.monto].monto = entero(inp.value); actualizar(); });
    $$('[data-recibido]', f).forEach((inp) => inp.oninput = () => { lineas[inp.dataset.recibido].recibido = inp.value === '' ? '' : entero(inp.value); actualizar(); });
    $$('[data-billete]', f).forEach((b) => b.onclick = () => {
      lineas[b.dataset.billete].recibido = Number(b.dataset.valor);
      $(`[data-recibido="${b.dataset.billete}"]`, f).value = b.dataset.valor;
      actualizar();
    });
    actualizar();
  };

  const actualizar = () => {
    const falta = aCobrar() - suma();
    let ok = lineas.length > 0 || aCobrar() === 0;
    lineas.forEach((l, i) => {
      const m = medio(l.medio_id);
      if (!(Number(l.monto) > 0)) ok = false;
      if (m.efectivo) {
        const caja = $(`[data-vuelto="${i}"]`, f);
        if (l.recibido === '' || l.recibido === undefined) { if (caja) caja.textContent = 'Paga exacto'; return; }
        const vuelto = l.recibido - l.monto;
        if (vuelto < 0) ok = false;
        if (caja) caja.innerHTML = vuelto < 0 ? '<span class="neg">Recibido menor que el monto</span>' : `Vuelto: <strong>${pesos(vuelto)}</strong>`;
      }
    });
    if (falta !== 0) ok = false;
    $('#cb-estado', f).innerHTML = falta > 0 ? `Falta por cobrar: <strong>${pesos(falta)}</strong>`
      : falta < 0 ? `<span class="neg">Los montos superan el total en ${pesos(-falta)}</span>` : '<span class="pos">Pago completo ✓</span>';
    $('#cb-ok', f).disabled = !ok;
  };

  if (conPropina) {
    const ponerPropina = (p) => {
      propina = p && p.valor > 0 ? p : null;
      const m = montoPropina();
      $('#cb-prop-txt', f).textContent = propina ? `${propina.modo === 'PORCENTAJE' ? propina.valor + '% · ' : ''}${pesos(m)}` : 'Sin propina';
      $('#cb-total', f).innerHTML = m ? `${pesos(aCobrar())} <small class="tenue">(${pesos(total)} + propina ${pesos(m)})</small>` : pesos(total);
      // si hay un solo pago por completar, se ajusta solo a lo nuevo que hay que cobrar
      const abiertas = lineas.filter((l) => !aprobado(l));
      if (abiertas.length === 1) {
        abiertas[0].monto = Math.max(aCobrar() - lineas.filter((l) => l !== abiertas[0]).reduce((s, l) => s + (Number(l.monto) || 0), 0), 0);
        pintarLineas();
      } else actualizar();
    };
    $$('[data-prop]', f).forEach((b) => b.onclick = () => {
      if (lineas.some(aprobado)) { aviso('Ya hay un pago aprobado en la máquina: la propina no se puede cambiar.', true); return; }
      $$('[data-prop]', f).forEach((x) => x.classList.toggle('activo', x === b));
      $('#cb-prop-otra', f).hidden = b.dataset.prop !== 'otra';
      if (b.dataset.prop === 'otra') { $('#cb-prop-valor', f).focus(); ponerPropina({ modo: $('#cb-prop-modo', f).value, valor: entero($('#cb-prop-valor', f).value) }); }
      else ponerPropina(b.dataset.prop ? { modo: 'PORCENTAJE', valor: Number(b.dataset.prop) } : null);
    });
    const otra = () => {
      const modo = $('#cb-prop-modo', f).value;
      let valor = entero($('#cb-prop-valor', f).value);
      if (modo === 'PORCENTAJE' && valor > 100) { valor = 100; $('#cb-prop-valor', f).value = '100'; }
      ponerPropina({ modo, valor });
    };
    $('#cb-prop-modo', f).onchange = otra;
    $('#cb-prop-valor', f).oninput = otra;
  }

  $$('[data-medio]', f).forEach((b) => b.onclick = () => {
    const falta = aCobrar() - suma();
    if (falta <= 0 && lineas.length) { aviso('El total ya está cubierto. Baja un monto para agregar otro medio.'); return; }
    lineas.push({ medio_id: Number(b.dataset.medio), monto: Math.max(falta, 0), recibido: '' });
    pintarLineas();
    const ultimo = $$('[data-recibido], [data-monto]', f).pop();
    if (ultimo && window.matchMedia('(pointer: fine)').matches) ultimo.focus();
  });
  $('#cb-ok', f).onclick = async () => {
    const boton = $('#cb-ok', f);
    const err = $('.error', f);
    boton.disabled = true;
    err.hidden = true;
    try {
      // Primero los pagos con la máquina Mercado Pago, uno por uno; la venta se registra solo si todos se aprueban
      for (const l of lineas) {
        if (!medio(l.medio_id).mp_point || aprobado(l)) continue;
        if (!OFF.online) throw new Error('Sin conexión no se puede cobrar con la máquina Mercado Pago. Usa otro medio de pago o espera a que vuelva internet.');
        $$('#cb-lineas input, #cb-lineas button, #cb-medios button, [data-prop], #cb-prop-otra input, #cb-prop-otra select', f).forEach((x) => { x.disabled = true; });
        let c = await api('mp/cobros', { body: { tienda_id: tiendaId || null, medio_id: l.medio_id, monto: Number(l.monto), venta_uuid: ventaId } });
        if (venta) mpGuardarSuelto(c);
        c = await esperarMaquina(f, c, medio(l.medio_id).nombre);
        l.cobro = c;
        pintarLineas();
      }
      await alConfirmar(lineas.map((l) => ({ medio_id: l.medio_id, monto: Number(l.monto), recibido: l.recibido === '' ? null : Number(l.recibido),
        mp_cobro_id: l.cobro ? l.cobro.id : null })), ventaId, propina ? { ...propina, monto: montoPropina() } : null);
      lineas.forEach((l) => { if (l.cobro) mpQuitarSuelto(l.cobro.id); });
    } catch (e) {
      if (!f.isConnected) return;
      pintarLineas();
      $$('[data-prop], #cb-prop-otra input, #cb-prop-otra select', f).forEach((x) => { x.disabled = lineas.some(aprobado); });
      err.textContent = e.message;
      err.hidden = false;
      boton.disabled = false;
    }
  };
  pintarLineas();
  // Un cobro que quedó en curso en la máquina (se cerró la ventana): se retoma
  const enCurso = sueltosTienda().find((c) => c.estado !== 'APROBADO');
  if (enCurso) {
    $('#cb-ok', f).disabled = true;
    esperarMaquina(f, enCurso, medio(enCurso.medio_id).nombre).then((c) => {
      lineas.push({ medio_id: c.medio_id, monto: c.monto, recibido: '', cobro: c });
      pintarLineas();
    }).catch((e) => {
      if (!f.isConnected) return;
      const err = $('.error', f);
      err.textContent = e.message;
      err.hidden = false;
      pintarLineas();
    });
  }
}

async function confirmarPedido(pagos, ventaId, propina = null) {
  // Cada venta lleva un identificador propio: si se corta la conexión a medio camino, se reintenta sin duplicarla.
  const calc = calculoCarro();
  const venta = {
    uuid: ventaId || nuevoUuid(), tienda_id: S.tiendaPedido || null, cliente: S.cliente, cliente_id: S.clienteId || null, nota: S.nota, pagos,
    items: S.carro.map((l, i) => ({ producto_id: l.producto_id, cantidad: l.cantidad, nota: l.nota, nombre: l.nombre, precio: l.precio,
      opciones: l.opciones || [], opciones_detalle: l.opciones_detalle || '',
      descuento: descuentoParaEnviar(l.descuento, calc.lineas[i].bruto),
      // para mostrar la venta guardada sin conexión (el servidor recalcula)
      descuento_monto: calc.lineas[i].desc, descuento_detalle: l.descuento ? textoDescuento(l.descuento) : '' })),
    descuento: descuentoParaEnviar(S.descuentoTotal, calc.subtotal),
    descuento_monto: calc.descTotal, descuento_detalle: S.descuentoTotal ? textoDescuento(S.descuentoTotal) : '', total_local: calc.total,
    propina: propina ? { modo: propina.modo, valor: propina.valor } : null, propina_monto: propina ? propina.monto : 0,
    propina_detalle: propina ? (propina.modo === 'PORCENTAJE' ? propina.valor + '%' : pesos(propina.valor)) : '',
  };
  let p;
  if (OFF.online) {
    try {
      p = await api('pedidos', { body: venta });
    } catch (e) {
      if (!e.sinConexion) throw e;
    }
  }
  if (!p) return ventaSinConexion(venta);
  limpiarCarro();
  mostrarVenta(p);
}

/* Sin internet: la venta se guarda en el equipo con un número provisorio y se envía sola después. */
async function ventaSinConexion(venta) {
  if (!S.caja) throw new Error('Sin conexión y sin una caja abierta guardada en este equipo: no se puede vender. Abre la caja cuando vuelva internet.');
  const tienda = S.tiendas.find((t) => String(t.id) === String(S.tiendaPedido || S.yo.tienda_id));
  const v = {
    ...venta, usuario_id: S.yo.id, vendedor: S.yo.nombre, tienda: tienda ? tienda.nombre : '', tienda_id: venta.tienda_id || S.yo.tienda_id,
    caja_id: S.caja.id, creado: ahoraLocal(), numero_provisorio: siguienteProvisorio(), estado: 'PENDIENTE', error: '',
    total: venta.total_local,
  };
  try {
    await ventaGuardar(v);
  } catch (e) {
    throw new Error('No se pudo guardar la venta en este equipo (¿navegador en modo privado?). No se registró.');
  }
  limpiarCarro();
  await contarLocales();
  mostrarVenta(pedidoDesdeLocal(v));
}

/* Pago con la máquina: "Mercado Pago · Crédito debvisa · 3 cuotas · Aut. 123456" (lo que informe Mercado Pago) */
const ESTADOS_COBRO_MP = { APROBADO: 'Aprobado', DEVUELTO: 'Devuelto', RECHAZADO: 'Rechazado', CANCELADO: 'Cancelado',
  VENCIDO: 'Vencido', REVISAR: 'Por revisar', ERROR: 'Error', ENVIADO: 'Enviado a la máquina', EN_MAQUINA: 'En la máquina' };
function datosTarjeta(x) {
  return ['Mercado Pago', [x.mp_tipo_tarjeta, x.mp_tarjeta].filter(Boolean).join(' '),
    x.mp_cuotas > 1 ? `${x.mp_cuotas} cuotas` : '', x.mp_autorizacion ? `Aut. ${x.mp_autorizacion}` : '',
    x.mp_estado ? (ESTADOS_COBRO_MP[x.mp_estado] || x.mp_estado) : ''].filter(Boolean).join(' · ');
}

function mostrarVenta(p) {
  const vuelto = p.pagos.reduce((s, x) => s + x.vuelto, 0);
  const f = modal(p.provisorio ? 'Venta guardada sin conexión' : 'Venta registrada', `<div class="exito">
    <p class="tenue">${esc(p.tienda)} · ${hora(p.creado)}</p>
    <div class="num">N° ${esc(p.numero)}</div>
    ${p.provisorio ? '<p class="aviso-caja">Número provisorio. Se envía solo cuando vuelva internet. La cocina no la ve en su monitor: <b>imprime o entrega la comanda</b>.</p>' : ''}
    ${p.cliente ? `<p><b>${esc(p.cliente)}</b></p>` : ''}
    <p>Total ${pesos(p.total)}${p.propina ? ` + propina ${pesos(p.propina)} = <b>${pesos(p.total + p.propina)}</b>` : ''} · ${p.pagos.map((x) => esc(x.nombre)).join(' + ')}</p>
    ${(p.items || []).some((i) => i.descuento) || p.descuento ? `<p class="tenue">Descuentos: −${pesos((p.items || []).reduce((s, i) => s + (i.descuento || 0), 0) + (p.descuento || 0))}</p>` : ''}
    ${p.pagos.filter((x) => x.mp_cobro_id).map((x) => `<p class="tenue">${esc(x.nombre)} ${pesos(x.monto)}: ${esc(datosTarjeta(x))}</p>`).join('')}
    ${vuelto ? `<p class="vuelto-grande">Vuelto ${pesos(vuelto)}</p>` : ''}</div>
    <div class="modal-pie" style="justify-content:center">
      <button type="button" class="btn" id="m-comanda">Imprimir comanda</button>
      <button type="button" class="btn" id="m-ticket">Imprimir ticket</button>
      <button type="button" class="btn primario" data-cerrar>Nueva venta</button></div>`);
  $('#m-comanda', f).onclick = () => imprimir(p, 'comanda');
  $('#m-ticket', f).onclick = () => imprimir(p, 'ticket');
}

/* ------------------------------------------------------------ impresión */
/* Ticket y comanda: papel térmico de 80 mm (Xprinter XP-80). Se mide el alto del ticket y la página se ajusta a él
   (sin esto Chrome usa una hoja de 297 mm y la impresora bota papel en blanco). Los documentos en hoja (doc-hoja) van en A4. */
const PX_POR_MM = 96 / 25.4;
const TICKET_LARGO_MIN = 90; // mm; siempre más largo que ancho (vertical)
function paginaImpresion(el) {
  let estilo = document.getElementById('pagina-imprimir');
  if (!estilo) { estilo = document.createElement('style'); estilo.id = 'pagina-imprimir'; document.head.appendChild(estilo); }
  if (el.classList.contains('doc-hoja')) { estilo.textContent = ''; return; }
  // Android (servicio de impresión como ESCPrint): el largo del papel lo fija el servicio; si se pide otro tamaño, Chrome
  // centra el ticket en la página y queda espacio en blanco arriba. Sin tamaño, el ticket empieza arriba.
  if (/Android/i.test(navigator.userAgent)) { estilo.textContent = '@media print { @page { margin: 0; } }'; return; }
  el.classList.add('midiendo');
  const alto = el.getBoundingClientRect().height / PX_POR_MM;
  el.classList.remove('midiendo');
  // + 6 mm al final para que el corte no toque el texto. Mínimo 90 mm de largo: si la página queda más ancha (80 mm) que
  // larga, Chrome la toma como horizontal y la impresora la imprime girada 90°.
  estilo.textContent = `@media print { @page { size: 80mm ${Math.max(TICKET_LARGO_MIN, Math.ceil(alto + 6))}mm; margin: 0; } }`;
}
// después de imprimir se quita el tamaño del ticket (no afecta otras impresiones)
window.addEventListener('afterprint', () => { const e = document.getElementById('pagina-imprimir'); if (e) e.textContent = ''; });
function imprimirHTML(html) {
  const el = $('#imprimir');
  el.innerHTML = html;
  // Android: Chrome no respeta el largo de la página (usa el papel del servicio de impresión: queda espacio en blanco y no
  // corta). Los tickets y comandas van directo a la app RawBT como texto ESC/POS, con corte al final.
  if (imprimirConRawbt() && !el.classList.contains('doc-hoja')) {
    try { enviarRawbt(escposDesdeHTML(el)); return; } catch (e) { console.error(e); }
  }
  paginaImpresion(el);
  setTimeout(() => window.print(), 50);
}

/* ---- impresión directa en Android con RawBT (ESC/POS: 48 columnas en papel de 80 mm, Font A) */
const ESC_COLS = 48;
function imprimirConRawbt() {
  let pref = null;
  try { pref = localStorage.getItem('pos-impresion-android'); } catch (e) { /* sin almacenamiento */ }
  return /Android/i.test(navigator.userAgent) && pref !== 'ventana';
}
function enviarRawbt(bytes) {
  let bin = '';
  bytes.forEach((b) => { bin += String.fromCharCode(b); });
  const b64 = btoa(bin);
  // si RawBT no está instalado, Android abre su página en Google Play
  location.href = `intent:base64,${b64}#Intent;scheme=rawbt;package=ru.a402d.rawbtprinter;end;`;
}
// texto → bytes de la página de códigos WPC1252 (tildes, ñ, °, ¡, ¿); lo que no existe ahí se reemplaza
const ESC_REEMPLAZOS = { '−': '-', '–': '-', '—': '-', '›': '>', '‹': '<', '…': '...', '“': '"', '”': '"', '‘': "'", '’': "'", '•': '*', '✓': 'OK', '€': 'EUR' };
function escTexto(s) {
  const out = [];
  for (const ch of s) {
    const r = ESC_REEMPLAZOS[ch];
    if (r) { for (const c of r) out.push(c.charCodeAt(0)); continue; }
    const c = ch.codePointAt(0);
    out.push(c < 0x80 || (c >= 0xA0 && c <= 0xFF) ? c : 0x3F);
  }
  return out;
}
// líneas de texto de un elemento: <br> corta línea, &nbsp; se conserva (sangría), el resto de espacios se junta
function escLineas(el) {
  let txt = '';
  const recorrer = (n) => {
    if (n.nodeType === 3) txt += n.nodeValue.replace(/[ \t\r\n]+/g, ' ');
    else if (n.nodeName === 'BR') txt += '\n';
    else n.childNodes.forEach(recorrer);
  };
  recorrer(el);
  return txt.split('\n').map((l) => l.replace(/^ +| +$/g, '').replace(/ /g, ' ').replace(/ +$/, '')).filter((l, i, a) => l || (i > 0 && i < a.length - 1));
}
function escCortar(linea, ancho, sangria = '') {
  const res = [];
  let resto = linea;
  while (resto.length > ancho) {
    let k = resto.lastIndexOf(' ', ancho);
    if (k <= ancho / 3) k = ancho;
    res.push(resto.slice(0, k).replace(/ +$/, ''));
    resto = sangria + resto.slice(k).replace(/^ +/, '');
  }
  res.push(resto);
  return res;
}
function escposDesdeHTML(raiz) {
  // letra base: negrita y doble alto (más grande y legible en papel térmico), con las mismas 48 columnas de ancho
  const BASE = 0x01; // GS ! : doble alto
  const B = [0x1B, 0x40, 0x1B, 0x74, 16, 0x1B, 0x45, 1, 0x1D, 0x21, BASE]; // inicializar; página de códigos 16 = WPC1252
  const txt = (s) => B.push(...escTexto(s), 0x0A);
  const negrita = () => {}; // todo va en negrita
  const alinear = (n) => B.push(0x1B, 0x61, n); // 0 izq., 1 centro
  const tamano = (doble) => B.push(0x1D, 0x21, doble ? 0x11 : BASE);
  const centrar = (s) => { const pad = Math.max(0, Math.floor((ESC_COLS - s.length) / 2)); return ' '.repeat(pad) + s; };
  const dosColumnas = (izq, der) => {
    if (!der) { escCortar(izq, ESC_COLS, '  ').forEach(txt); return; }
    const lineas = escCortar(izq, Math.max(10, ESC_COLS - der.length - 1), '  ');
    const ultima = lineas.pop();
    lineas.forEach(txt);
    txt(ultima.length + der.length + 1 <= ESC_COLS ? ultima + ' '.repeat(ESC_COLS - ultima.length - der.length) + der : ultima + '\n' + ' '.repeat(ESC_COLS - der.length) + der);
  };
  let enLinea = []; // texto suelto (ej. "<b>Nota:</b> sin azúcar") hasta el próximo bloque
  const soltar = () => {
    const s = enLinea.join('').replace(/\s+/g, ' ').trim();
    enLinea = [];
    if (s) escCortar(s, ESC_COLS).forEach(txt);
  };
  const bloque = (n) => {
    if (n.nodeType === 3) { enLinea.push(n.nodeValue); return; }
    if (n.nodeType !== 1) return;
    const tag = n.nodeName;
    if (tag === 'B' || tag === 'SMALL' || tag === 'SPAN' || tag === 'I') { enLinea.push(escLineas(n).join(' ')); return; }
    if (tag === 'BR') { soltar(); return; }
    soltar();
    if (tag === 'H1' || (tag === 'P' && n.classList.contains('grande'))) {
      alinear(1); negrita(true); tamano(true);
      escLineas(n).forEach((l) => escCortar(l, ESC_COLS / 2).forEach(txt));
      tamano(false); negrita(false); alinear(0);
    } else if (tag === 'P') {
      const c = n.classList.contains('c');
      escLineas(n).forEach((l) => escCortar(l, ESC_COLS).forEach((x) => txt(c ? centrar(x) : x)));
    } else if (tag === 'HR') {
      txt((n.classList.contains('punteada') ? '- ' : '-').repeat(n.classList.contains('punteada') ? ESC_COLS / 2 : ESC_COLS));
    } else if (tag === 'TABLE') {
      n.querySelectorAll('tr').forEach((tr) => {
        const tds = [...tr.children];
        if (!tds.length) return;
        const total = tr.classList.contains('total');
        if (total) negrita(true);
        const ultima = tds[tds.length - 1];
        const derecha = tds.length > 1 && /right/.test(ultima.getAttribute('style') || '');
        const der = derecha ? escLineas(ultima).join(' ') : '';
        const izqTds = derecha ? tds.slice(0, -1) : tds;
        // cantidad + nombre en la misma línea; las líneas siguientes del nombre (opciones, notas) van con sangría
        const partes = izqTds.map(escLineas);
        const primera = partes.map((p) => p[0] || '').filter(Boolean).join(' ');
        const resto = partes.flatMap((p) => p.slice(1));
        if (der || primera) dosColumnas(primera, der);
        resto.forEach((l) => escCortar('   ' + l.trim(), ESC_COLS, '   ').forEach(txt));
        if (total) negrita(false);
      });
    } else {
      n.childNodes.forEach(bloque);
    }
  };
  raiz.childNodes.forEach(bloque);
  soltar();
  B.push(0x1D, 0x21, 0x00, 0x1B, 0x45, 0); // vuelve a la letra normal
  B.push(0x1B, 0x64, 4);        // avanza 4 líneas para que el corte no toque el texto
  B.push(0x1D, 0x56, 0x42, 0);  // corte parcial
  return B;
}

function imprimir(p, tipo) {
  const lineas = p.items.map((i) => tipo === 'comanda'
    ? `<tr><td class="cant">${i.cantidad}x</td><td>${esc(i.nombre)}${i.opciones_detalle ? `<br>&nbsp;&nbsp;<b>${esc(sinPrecioOpciones(i.opciones_detalle))}</b>` : ''}${i.nota ? `<br>&nbsp;&nbsp;* ${esc(i.nota)}` : ''}</td></tr>`
    : `<tr><td class="cant">${i.cantidad}</td><td>${esc(i.nombre)}${i.opciones_detalle ? `<br><small>${esc(opcionesTicket(i.opciones_detalle))}</small>` : ''}${i.nota ? `<br><small>* ${esc(i.nota)}</small>` : ''}</td><td style="text-align:right">${pesos(i.precio * i.cantidad)}</td></tr>
       ${i.descuento ? `<tr><td></td><td><small>Desc. ${esc(i.descuento_detalle)}</small></td><td style="text-align:right">−${pesos(i.descuento)}</td></tr>` : ''}`).join('');
  const descTotal = p.descuento ? `<tr><td>Descuento ${esc(p.descuento_detalle)}</td><td style="text-align:right">−${pesos(p.descuento)}</td></tr>` : '';
  const anulado = p.estado === 'ANULADO' ? '<p class="grande">*** ANULADO ***</p>' : '';
  const pagos = p.pagos.map((x) => `<tr><td>${esc(x.nombre)}</td><td style="text-align:right">${pesos(x.monto)}</td></tr>
    ${x.efectivo && x.vuelto ? `<tr><td>&nbsp;Recibido</td><td style="text-align:right">${pesos(x.recibido)}</td></tr><tr><td>&nbsp;Vuelto</td><td style="text-align:right">${pesos(x.vuelto)}</td></tr>` : ''}
    ${x.mp_cobro_id ? `<tr><td colspan="2">&nbsp;${esc(datosTarjeta(x))}</td></tr>` : ''}`).join('');
  $('#imprimir').classList.remove('doc-hoja');
  imprimirHTML(tipo === 'comanda'
    ? `<h1>COMANDA</h1><p class="c">${esc(p.tienda)}</p><p class="grande">N° ${esc(p.numero)}</p>${p.provisorio ? '<p class="c">(sin conexión)</p>' : ''}${anulado}
       <p class="c">${fechaCorta(p.fecha)} ${hora(p.creado)}${p.cliente ? '<br><b>' + esc(p.cliente) + '</b>' : ''}</p>
       <hr><table class="comanda">${lineas}</table>${p.nota ? `<hr><b>Nota:</b> ${esc(p.nota)}` : ''}<hr>
       <p class="c">Atendió: ${esc(p.vendedor)}</p>`
    : `<h1>Nata &amp; Schlott</h1><p class="c">${esc(p.tienda)}</p><hr>
       <p>Pedido N° <b>${esc(p.numero)}</b>${p.provisorio ? ' (provisorio)' : ''}<br>${fechaCorta(p.fecha)} ${hora(p.creado)}${p.cliente ? '<br>Cliente: ' + esc(p.cliente) : ''}</p>${anulado}
       <hr><table>${lineas}</table><hr>
       <table>${descTotal}<tr class="total"><td>TOTAL</td><td style="text-align:right">${pesos(p.total)}</td></tr>
         ${p.propina ? `<tr><td>Propina${p.propina_detalle && p.propina_detalle.endsWith('%') ? ' ' + esc(p.propina_detalle) : ''}</td><td style="text-align:right">${pesos(p.propina)}</td></tr>
           <tr class="total"><td>TOTAL A PAGAR</td><td style="text-align:right">${pesos(p.total + p.propina)}</td></tr>` : ''}${pagos}</table>
       <hr><p class="c">Atendió: ${esc(p.vendedor)}<br>Comprobante interno<br>No válido como boleta<br>¡Gracias por su visita!</p>`);
}

/* ------------------------------------------------------------ pedidos del día */
async function vistaPedidos(v) {
  if (!S.filtro.fecha) S.filtro.fecha = S.hoy;
  v.innerHTML = `<div class="cabecera"><div><h1>Pedidos</h1><p id="p-fecha-larga"></p></div></div>
    <div class="filtros">
      <label>Fecha<input type="date" id="f-fecha" value="${esc(S.filtro.fecha)}" max="${esc(S.hoy)}"></label>
      ${esAdmin() ? `<label>Tienda<select id="f-tienda"><option value="">Todas las tiendas</option>
        ${S.tiendas.map((t) => `<option value="${t.id}" ${String(t.id) === S.filtro.tienda_id ? 'selected' : ''}>${esc(t.nombre)}</option>`).join('')}</select></label>` : ''}
      <button type="button" class="btn" id="f-hoy">Hoy</button>
      <button type="button" class="btn" id="f-actualizar">Actualizar</button>
    </div>
    <div class="kpis" id="p-kpis"></div>
    <div class="chips" id="p-estados" style="margin-bottom:12px"></div>
    <div class="lista-pedidos" id="p-lista"></div>`;
  $('#f-fecha').onchange = (e) => { S.filtro.fecha = e.target.value || S.hoy; cargarPedidos(); };
  if (esAdmin()) $('#f-tienda').onchange = (e) => { S.filtro.tienda_id = e.target.value; cargarPedidos(); };
  $('#f-hoy').onclick = () => { S.filtro.fecha = S.hoy; $('#f-fecha').value = S.hoy; cargarPedidos(); };
  $('#f-actualizar').onclick = () => cargarPedidos();
  await cargarPedidos();
  if (!v.isConnected) return;
  // Se actualiza solo cada 15 segundos (si no hay una ventana abierta)
  S.timer = setInterval(() => { if (!$('.modal-fondo') && !document.hidden) cargarPedidos(true); }, 15000);
}

async function cargarPedidos(silencioso = false) {
  const qs = new URLSearchParams({ fecha: S.filtro.fecha });
  if (S.filtro.tienda_id) qs.set('tienda_id', S.filtro.tienda_id);
  let r;
  try {
    r = await api('pedidos?' + qs);
  } catch (e) {
    if (!silencioso) aviso(e.message, true);
    return;
  }
  if (!$('#p-lista')) return;
  S.hoy = r.hoy;
  $('#f-fecha').max = r.hoy;
  $('#p-fecha-larga').textContent = (r.fecha === r.hoy ? 'Hoy, ' : '') + fechaLarga(r.fecha);
  const res = r.resumen;
  $('#p-kpis').innerHTML = `<div class="kpi"><span>Pedidos válidos</span><strong>${res.pedidos}</strong></div>
    ${res.total === null ? '' : `<div class="kpi"><span>Total vendido</span><strong>${pesos(res.total)}</strong></div>`}
    ${res.propinas ? `<div class="kpi"><span>Propinas</span><strong>${pesos(res.propinas)}</strong></div>` : ''}
    ${Object.entries(res.por_medio).map(([n, t]) => `<div class="kpi"><span>${esc(n)}</span><strong>${pesos(t)}</strong></div>`).join('')}`;
  const est = S.filtro.estado;
  $('#p-estados').innerHTML = [['', 'Todos', r.pedidos.length], ...Object.keys(ESTADOS).map((e) => [e, ESTADOS[e], res.por_estado[e]])]
    .map(([k, n, c]) => `<button type="button" class="chip ${est === k ? 'activo' : ''}" data-estado="${k}">${n}<span class="cuenta-chip">${c}</span></button>`).join('');
  $$('[data-estado]').forEach((b) => b.onclick = () => { S.filtro.estado = b.dataset.estado; cargarPedidos(); });
  const lista = est ? r.pedidos.filter((p) => p.estado === est) : r.pedidos;
  S.pedidos = new Map(r.pedidos.map((p) => [p.id, p]));
  $('#p-lista').innerHTML = lista.length ? lista.map(tarjetaPedido).join('') : '<div class="tarjeta vacio" style="grid-column:1/-1">No hay pedidos para mostrar.</div>';
  $$('#p-lista [data-accion]').forEach((b) => b.onclick = () => accionPedido(Number(b.dataset.id), b.dataset.accion));
}

function etiquetaStock(s) {
  if (!s || !puede('configuracion.ver')) return '';
  const clase = { ENVIADO: 'ENTREGADO', ERROR: 'ANULADO', PENDIENTE: 'PENDIENTE', DESCARTADO: '' }[s.estado];
  const texto = s.tipo === 'ANULACION' ? (s.estado === 'ENVIADO' ? 'Stock devuelto' : 'Devolución de stock: ' + SYNC[s.estado].toLowerCase())
    : 'Stock: ' + SYNC[s.estado].toLowerCase();
  return `<span class="etq ${clase}" title="${esc(s.error)}">${texto}</span>`;
}

function tarjetaPedido(p) {
  const multi = esAdmin() && !S.filtro.tienda_id;
  const botones = [];
  if (p.estado === 'PENDIENTE') botones.push(['EN_PREPARACION', 'En preparación', 'primario'], ['ENTREGADO', 'Entregado', '']);
  if (p.estado === 'EN_PREPARACION') botones.push(['LISTO', 'Listo', 'primario'], ['ENTREGADO', 'Entregado', ''], ['PENDIENTE', 'Volver a pendiente', '']);
  if (p.estado === 'LISTO') botones.push(['ENTREGADO', 'Entregado', 'primario'], ['EN_PREPARACION', 'Volver a preparación', '']);
  if (p.estado === 'ENTREGADO') botones.push(['LISTO', 'Deshacer entrega', '']);
  const cajaAbierta = p.caja_estado === 'ABIERTA';
  const otroDia = p.fecha !== S.hoy && !puede('especial.dias_anteriores');
  const puedeAnular = p.estado !== 'ANULADO' && cajaAbierta && !otroDia && puede('pedidos.eliminar')
    && (p.estado === 'PENDIENTE' || puede('especial.anular_todo'));
  if (!puede('pedidos.modificar') || otroDia) botones.length = 0;
  return `<article class="pedido ${p.estado}">
    <div class="pedido-cab"><div><div class="num">N° ${p.numero}</div>
      <div class="tenue">${hora(p.creado)}${multi ? ' · ' + esc(p.tienda) : ''}${p.cliente ? ' · <b style="color:var(--tinta)">' + esc(p.cliente) + '</b>' : ''}</div></div>
      <div style="text-align:right"><span class="etq ${p.estado}">${ESTADOS[p.estado]}</span><br>${etiquetaStock(p.stock)}</div></div>
    <ul>${p.items.map((i) => `<li><span><b>${i.cantidad}×</b> ${esc(i.nombre)}${i.opciones_detalle ? `<small class="opciones-linea">${esc(i.opciones_detalle)}</small>` : ''}${i.nota ? `<small>${esc(i.nota)}</small>` : ''}${i.descuento ? `<small class="desc-linea">Desc. ${esc(i.descuento_detalle)}: −${pesos(i.descuento)}</small>` : ''}</span><span class="tenue">${pesos(i.precio * i.cantidad - (i.descuento || 0))}</span></li>`).join('')}</ul>
    ${p.descuento ? `<div class="nota desc-linea">Descuento al total ${esc(p.descuento_detalle)}: −${pesos(p.descuento)}</div>` : ''}
    ${p.propina ? `<div class="nota">Propina${(p.propina_detalle || '').endsWith('%') ? ' ' + esc(p.propina_detalle) : ''}: ${pesos(p.propina)} (cobrado ${pesos(p.total + p.propina)})</div>` : ''}
    ${p.nota ? `<div class="nota" style="color:var(--alerta)">Nota: ${esc(p.nota)}</div>` : ''}
    ${p.estado === 'ANULADO' ? `<div class="nota">Motivo: ${esc(p.motivo_anulacion)}</div>` : ''}
    ${p.numero_provisorio ? `<div class="nota">Hecho sin conexión (provisorio ${esc(p.numero_provisorio)})</div>` : ''}
    ${p.revisar ? `<div class="aviso-caja"><b>Revisar:</b> ${esc(p.revisar)}</div>` : ''}
    <div class="pie"><span class="pagos-resumen">${p.pagos.map((x) => `${esc(x.nombre)} ${pesos(x.monto)}`).join(' + ') || 'Sin pago'}
      ${p.estado !== 'ANULADO' && cajaAbierta && puede('cobro.modificar') ? ` <button type="button" class="enlace" data-id="${p.id}" data-accion="pago">corregir</button>` : ''}</span><b>${pesos(p.total)}</b></div>
    ${p.pagos.filter((x) => x.mp_cobro_id).map((x) => `<div class="nota tarjeta-mp ${x.mp_estado === 'APROBADO' ? '' : 'alerta'}">${esc(x.nombre)} ${pesos(x.monto)}: ${esc(datosTarjeta(x))}</div>`).join('')}
    ${p.pagos.filter((x) => x.cuenta_cliente).map((x) => `<div class="nota tarjeta-mp ${x.liquidacion_id ? '' : 'alerta'}">A cuenta de ${esc(p.cliente || '?')} ${pesos(x.monto)}: ${x.liquidacion_id ? `pagada (pago de cuenta N° ${String(x.liquidacion_folio).padStart(6, '0')})` : 'por cobrar'}</div>`).join('')}
    <div class="acciones">${botones.map(([e, n, c]) => `<button type="button" class="btn ${c}" data-id="${p.id}" data-accion="${e}">${n}</button>`).join('')}</div>
    <div class="acciones">
      <button type="button" class="btn" data-id="${p.id}" data-accion="comanda">Comanda</button>
      <button type="button" class="btn" data-id="${p.id}" data-accion="ticket">Ticket</button>
      <button type="button" class="btn" data-id="${p.id}" data-accion="detalle">Historial</button>
      ${p.estado !== 'ANULADO' && cajaAbierta && puede('pedidos.agregar') && p.items.some((i) => i.permite_cambio)
        && !p.pagos.some((x) => x.liquidacion_id) ? `<button type="button" class="btn" data-id="${p.id}" data-accion="cambio">Cambiar producto</button>` : ''}
      ${puedeAnular ? `<button type="button" class="btn peligro" data-id="${p.id}" data-accion="ANULADO">Anular</button>` : ''}
    </div></article>`;
}

/* Cambio de un producto ya pagado (el cliente pide otro). Solo productos marcados "Se puede cambiar" y con la caja abierta.
   Más caro: se cobra la diferencia. Igual: se cambia. Más barato: se cambia sin devolver dinero. */
async function cambiarProducto(p) {
  let cat;
  try {
    [cat, S.medios] = await Promise.all([api('catalogo?tienda_id=' + p.tienda_id), api('medios_pago')]);
  } catch (e) { aviso(e.message, true); return; }
  const prods = new Map(cat.categorias.flatMap((c) => c.productos.map((x) => [x.id, { ...x, cat: c.padre ? `${c.padre} › ${c.nombre}` : c.nombre }])));
  const lineas = p.items.filter((i) => i.permite_cambio);
  const f = modal(`Cambiar producto · N° ${p.numero}`, `<form>
      <label class="campo grupo-select"><span>Producto a cambiar</span><select id="cp-linea">${lineas.map((i) => `<option value="${i.id}">${i.cantidad}× ${esc(i.nombre)}${i.opciones_detalle ? ' · ' + esc(sinPrecioOpciones(i.opciones_detalle)) : ''} (${pesos(i.precio)} c/u)</option>`).join('')}</select></label>
      <label class="campo grupo-select" id="cp-cant-caja"><span>Cantidad a cambiar</span><select id="cp-cant"></select></label>
      <label class="campo grupo-select"><span>Cambiar por</span><select id="cp-nuevo"><option value="" selected disabled>Elige el producto…</option>
        ${cat.categorias.filter((c) => c.productos.length).map((c) => `<optgroup label="${esc(c.padre ? c.padre + ' › ' + c.nombre : c.nombre)}">${c.productos.map((x) => `<option value="${x.id}">${esc(x.nombre)} (${(x.grupos || []).length ? 'desde ' : ''}${pesos(precioTarjeta(x))})</option>`).join('')}</optgroup>`).join('')}</select></label>
      <div id="cp-opciones"></div>
      <div class="cambio-resumen" id="cp-resumen"></div>
      <p class="error" hidden></p>
      <div class="modal-pie"><button type="button" class="btn" data-cerrar>Cancelar</button><button type="submit" class="btn primario" id="cp-ok">Cambiar</button></div></form>`);
  const linea = () => lineas.find((i) => i.id === Number($('#cp-linea', f).value));
  const nuevo = () => prods.get(Number($('#cp-nuevo', f).value));
  const ids = () => $$('#cp-opciones select', f).map((x) => Number(x.value)).filter(Boolean);
  const pintarCantidad = () => {
    const l = linea();
    $('#cp-cant', f).innerHTML = Array.from({ length: l.cantidad }, (_, k) => k + 1).reverse().map((n) => `<option value="${n}">${n}</option>`).join('');
    $('#cp-cant-caja', f).hidden = l.cantidad < 2;
  };
  const pintarOpciones = () => {
    const n = nuevo();
    $('#cp-opciones', f).innerHTML = n ? (n.grupos || []).map((g) => {
      const conDefecto = g.opciones.some((o) => o.por_defecto);
      const vacia = conDefecto ? '' : g.obligatorio ? '<option value="" selected disabled>Elige una…</option>' : `<option value="" selected>Sin ${esc(g.nombre.toLowerCase())}</option>`;
      return `<label class="campo grupo-select"><span>${esc(g.nombre)}${g.dosis && g.dosis !== 1 ? ` <small class="tenue">(${String(g.dosis).replace('.', ',')} dosis)</small>` : ''}</span><select data-grupo="${g.id}">${vacia}${g.opciones.map((o) => `<option value="${o.id}" ${o.por_defecto ? 'selected' : ''}>${esc(o.nombre)}${o.extra ? ` (+${pesos(o.extra)})` : ''}</option>`).join('')}</select></label>`;
    }).join('') : '';
  };
  // cuánto vale el producto nuevo y qué pasa con la diferencia (igual que el servidor, que es el que decide)
  const calculo = () => {
    const l = linea(), n = nuevo(), cant = Number($('#cp-cant', f).value) || 1;
    if (!n) return null;
    const unit = n.precio + opcionesElegidas(n, ids()).extra;
    return { l, n, cant, unit, dif: Math.max(0, unit - l.precio) * cant };
  };
  const resumen = () => {
    const c = calculo();
    $('.error', f).hidden = true;
    if (!c) { $('#cp-resumen', f).innerHTML = ''; return; }
    $('#cp-resumen', f).innerHTML = `<div><span>Pagado por ${c.cant} × ${esc(c.l.nombre)}</span><b>${pesos(c.l.precio * c.cant)}</b></div>
      <div><span>${c.cant} × ${esc(c.n.nombre)}</span><b>${pesos(c.unit * c.cant)}</b></div>
      <div class="cambio-total ${c.dif ? 'cobrar' : ''}"><span>${c.dif ? 'Diferencia a pagar' : c.unit < c.l.precio ? 'Más barato: no se devuelve dinero' : 'Mismo precio: se cambia sin cobro'}</span><b>${pesos(c.dif)}</b></div>`;
    $('#cp-ok', f).textContent = c.dif ? `Cobrar ${pesos(c.dif)} y cambiar` : 'Cambiar';
  };
  $('#cp-linea', f).onchange = () => { pintarCantidad(); resumen(); };
  $('#cp-cant', f).onchange = resumen;
  $('#cp-nuevo', f).onchange = () => { pintarOpciones(); resumen(); };
  $('#cp-opciones', f).onchange = resumen;
  pintarCantidad();
  const enviar = async (c, opciones, pagos) => {
    const r = await api(`pedidos/${p.id}/cambio`, { body: { item_id: c.l.id, cantidad: c.cant, producto_id: c.n.id, opciones, pagos } });
    cerrarModal();
    const stockTxt = ((r.cambio && r.cambio.detalle) || '').split('; ').find((x) => x.startsWith('stock')) || '';
    aviso((r.cambio && r.cambio.diferencia ? `Cambio hecho: se cobró la diferencia de ${pesos(r.cambio.diferencia)}.` : 'Cambio hecho.')
      + (stockTxt ? ` ${stockTxt.charAt(0).toUpperCase()}${stockTxt.slice(1)}.` : ''));
    cargarPedidos();
  };
  $('form', f).onsubmit = async (e) => {
    e.preventDefault();
    const err = $('.error', f), c = calculo();
    const falta = c && (c.n.grupos || []).find((g) => g.obligatorio && !g.opciones.some((o) => ids().includes(o.id)));
    if (!c || falta) { err.textContent = !c ? 'Elige el producto nuevo.' : `Elige ${falta.nombre.toLowerCase()}.`; err.hidden = false; return; }
    const opciones = ids();
    if (c.dif) {  // se cobra la diferencia con la ventana de cobro de siempre (efectivo, tarjeta, máquina…)
      abrirCobro(c.dif, (pagos) => enviar(c, opciones, pagos), `Diferencia del cambio · N° ${p.numero}`, [], p.tienda_id, `PED-${p.id}`,
        { clienteId: p.cliente_id, cliente: p.cliente });
      return;
    }
    $('#cp-ok', f).disabled = true;
    try { await enviar(c, opciones, []); } catch (ex) { err.textContent = ex.message; err.hidden = false; $('#cp-ok', f).disabled = false; }
  };
}

async function accionPedido(id, accion) {
  const p = S.pedidos.get(id);
  if (!p) return;
  if (accion === 'comanda' || accion === 'ticket') return imprimir(p, accion);
  if (accion === 'detalle') return historialPedido(id);
  if (accion === 'cambio') return cambiarProducto(p);
  if (accion === 'pago') {
    S.medios = await api('medios_pago');
    abrirCobro(p.total + (p.propina || 0), async (pagos) => {
      await api(`pedidos/${p.id}/pagos`, { body: { pagos } });
      cerrarModal();
      aviso('Pago corregido.');
      cargarPedidos();
    }, `Corregir pago · N° ${p.numero}`, p.pagos.filter((x) => x.mp_cobro_id || S.medios.some((m) => m.id === x.medio_id)), p.tienda_id, `PED-${p.id}`,
    { clienteId: p.cliente_id, cliente: p.cliente });
    return;
  }
  if (accion === 'ANULADO') {
    const f = modal(`Anular pedido N° ${p.numero}`, `<form>
      <p class="nota">Devuelve al cliente ${pesos(p.total)} (${p.pagos.map((x) => esc(x.nombre)).join(' + ')}). El pedido deja de sumar en la caja y se devuelve el stock de sus recetas.</p>
      <label class="campo"><span>Motivo de la anulación</span><input name="motivo" maxlength="200" required placeholder="Ej: cliente se arrepintió, error al digitar…"></label>
      ${p.pagos.some((x) => x.mp_cobro_id) ? `<label class="campo check"><input type="checkbox" name="devolver_mp" checked>
        <span>Devolver a la tarjeta lo pagado con la máquina Mercado Pago (${pesos(p.pagos.filter((x) => x.mp_cobro_id).reduce((s, x) => s + x.monto, 0))})</span></label>` : ''}
      ${pieForm('Anular pedido', 'peligro')}</form>`);
    formulario(f, async (d) => {
      const r = await api(`pedidos/${id}/estado`, { body: { estado: 'ANULADO', motivo: d.motivo, devolver_mp: !!d.devolver_mp } });
      (r.devoluciones || []).forEach((t) => aviso(t, !t.startsWith('Se devolvieron')));
      aviso(`Pedido N° ${p.numero} anulado.`);
      setTimeout(cargarPedidos, 0);
    });
    return;
  }
  try {
    await api(`pedidos/${id}/estado`, { body: { estado: accion } });
    aviso(`Pedido N° ${p.numero}: ${ESTADOS[accion].toLowerCase()}.`);
  } catch (e) {
    aviso(e.message, true);
  }
  cargarPedidos();
}

async function historialPedido(id) {
  try {
    const p = await api('pedidos/' + id);
    modal(`Historial · N° ${p.numero}`, `<p class="tenue">${esc(p.tienda)} · ${fechaCorta(p.fecha)} · tomado por ${esc(p.vendedor)}</p>
      <div class="tabla-marco"><table><thead><tr><th>Hora</th><th>Estado</th><th>Usuario</th><th>Detalle</th></tr></thead><tbody>
      ${p.historial.map((h) => `<tr><td>${hora(h.fecha)}</td><td><span class="etq ${h.estado}">${ESTADOS[h.estado]}</span></td><td>${esc(h.usuario || '')}</td><td>${esc(h.detalle)}</td></tr>`).join('')}
      </tbody></table></div>
      <h3 style="margin:14px 0 6px;font-size:15px">Pagos</h3>
      <table><tbody>${p.pagos.map((x) => `<tr><td>${esc(x.nombre)}</td><td class="n">${pesos(x.monto)}</td><td class="tenue">${x.efectivo && x.vuelto ? `recibió ${pesos(x.recibido)}, vuelto ${pesos(x.vuelto)}` : ''}${x.mp_cobro_id ? esc(datosTarjeta(x)) + (x.mp_pago ? ` · Pago ${esc(x.mp_pago)}` : '') : ''}</td></tr>`).join('')}</tbody></table>
      ${p.stock && puede('configuracion.ver') ? `<p class="nota" style="margin-top:10px">${etiquetaStock(p.stock)} ${esc(p.stock.error)}</p>` : ''}
      <div class="modal-pie"><button type="button" class="btn primario" data-cerrar>Cerrar</button></div>`);
  } catch (e) { aviso(e.message, true); }
}

/* ------------------------------------------------------------ clientes con cuenta
   Venta "a cuenta" (medio Cuenta cliente) y cobro después: se eligen las ventas pendientes (por defecto, las del mes)
   y se cobran juntas en un solo pago (por ejemplo, una sola pasada por la máquina Mercado Pago). */
const nombreMes = (m) => { const [a, n] = m.split('-').map(Number); return new Date(a, n - 1, 1).toLocaleDateString('es-CL', { month: 'long', year: 'numeric' }); };
const folio6 = (n) => 'N° ' + String(n).padStart(6, '0');

async function vistaClientes(v) {
  if (!S.filtroCli) S.filtroCli = { buscar: '', con_deuda: false, desde: '', hasta: '' };
  const f = S.filtroCli;
  v.innerHTML = `<div class="cabecera"><div><h1>Clientes</h1><p>Ventas a cuenta y cobro de lo que deben (por ejemplo, todo el mes en un solo pago).</p></div>
      <div class="acciones">${puede('clientes.agregar') ? '<button class="btn primario" id="cl-nuevo">Nuevo cliente</button>' : ''}</div></div>
    <div class="filtros">
      <label>Buscar<input type="search" id="cl-buscar" value="${esc(f.buscar)}" placeholder="Nombre, RUT o teléfono"></label>
      <label>Ventas desde<input type="date" id="cl-desde" value="${esc(f.desde)}" max="${esc(S.hoy)}"></label>
      <label>Hasta<input type="date" id="cl-hasta" value="${esc(f.hasta)}" max="${esc(S.hoy)}"></label>
      <button type="button" class="btn" id="cl-mes">Este mes</button>
      <button type="button" class="btn" id="cl-todo">Todas las fechas</button>
      <label class="check-claro"><span>Solo con deuda</span><input type="checkbox" id="cl-deuda" ${f.con_deuda ? 'checked' : ''}></label>
    </div>
    <div class="kpis" id="cl-kpis"></div>
    <div id="cl-lista"></div>`;
  const cargar = async () => {
    const conRango = !!(f.desde || f.hasta);
    const q = new URLSearchParams({ todos: '1', ...(f.buscar ? { buscar: f.buscar } : {}), ...(f.con_deuda ? { con_deuda: '1' } : {}),
      ...(f.desde ? { desde: f.desde } : {}), ...(f.hasta ? { hasta: f.hasta } : {}) });
    const lista = await api('clientes?' + q);
    if (!v.isConnected) return;
    const deudaDe = (c) => (conRango ? c.deuda_periodo : c.deuda);
    const conDeuda = lista.filter((c) => deudaDe(c) > 0);
    const periodo = conRango ? ` (${f.desde ? fechaCorta(f.desde) : 'inicio'} al ${f.hasta ? fechaCorta(f.hasta) : 'hoy'})` : '';
    $('#cl-kpis').innerHTML = `<div class="kpi"><span>Clientes con deuda${esc(periodo)}</span><strong>${conDeuda.length}</strong></div>
      <div class="kpi"><span>Por cobrar${esc(periodo)}</span><strong>${pesos(conDeuda.reduce((s, c) => s + deudaDe(c), 0))}</strong></div>
      ${conRango ? `<div class="kpi"><span>Deuda total (todas las fechas)</span><strong>${pesos(lista.reduce((s, c) => s + c.deuda, 0))}</strong></div>` : ''}`;
    $('#cl-lista').innerHTML = lista.length ? `<section class="tarjeta"><div class="tabla-marco"><table><thead><tr>
        <th>Cliente</th><th>RUT</th><th>Teléfono</th>${conRango ? '<th class="n">Debe en el período</th>' : ''}<th class="n">Debe en total</th><th></th></tr></thead><tbody>
      ${lista.map((c) => `<tr class="${c.activo ? '' : 'inactivo'}"><td><b>${esc(c.nombre)}</b>${c.activo ? '' : ' <span class="etq ANULADO">Desactivado</span>'}${c.nota ? `<br><small class="tenue">${esc(c.nota)}</small>` : ''}</td>
        <td>${esc(c.rut || '—')}</td><td>${esc(c.telefono || '—')}</td>
        ${conRango ? `<td class="n">${c.deuda_periodo ? `<b>${pesos(c.deuda_periodo)}</b>` : '<span class="tenue">$0</span>'}</td>` : ''}
        <td class="n">${c.deuda ? `<b>${pesos(c.deuda)}</b>` : '<span class="tenue">$0</span>'}</td>
        <td class="n"><div class="acciones" style="justify-content:flex-end">
          <button class="btn ${c.deuda ? 'primario' : ''}" data-cuenta="${c.id}">${c.deuda ? 'Cobrar / ver cuenta' : 'Ver cuenta'}</button>
          ${puede('clientes.modificar') ? `<button class="btn" data-editar="${c.id}">Editar</button>` : ''}
          ${puede('clientes.eliminar') ? `<button class="btn peligro" data-borrar="${c.id}">Eliminar</button>` : ''}</div></td></tr>`).join('')}
      </tbody></table></div></section>` : `<div class="tarjeta vacio">${f.buscar || f.con_deuda ? 'No hay clientes con estos filtros.' : 'Aún no hay clientes. Créalos aquí o al vender, en el campo "Cliente".'}</div>`;
    const de = (id) => lista.find((c) => c.id === Number(id));
    $$('[data-cuenta]', v).forEach((b) => b.onclick = () => cuentaCliente(de(b.dataset.cuenta), cargar, conRango ? { desde: f.desde, hasta: f.hasta } : null));
    $$('[data-editar]', v).forEach((b) => b.onclick = () => formCliente(de(b.dataset.editar), cargar));
    $$('[data-borrar]', v).forEach((b) => b.onclick = () => borrar('clientes/' + b.dataset.borrar, 'el cliente ' + de(b.dataset.borrar).nombre, cargar));
  };
  let espera;
  $('#cl-buscar').oninput = (e) => { clearTimeout(espera); espera = setTimeout(() => { f.buscar = e.target.value.trim(); cargar(); }, 300); };
  $('#cl-deuda').onchange = (e) => { f.con_deuda = e.target.checked; cargar(); };
  const ponerRango = (d, h) => { f.desde = d; f.hasta = h; $('#cl-desde').value = d; $('#cl-hasta').value = h; cargar(); };
  $('#cl-desde').onchange = (e) => ponerRango(e.target.value, f.hasta);
  $('#cl-hasta').onchange = (e) => ponerRango(f.desde, e.target.value);
  $('#cl-mes').onclick = () => ponerRango(S.hoy.slice(0, 8) + '01', S.hoy);
  $('#cl-todo').onclick = () => ponerRango('', '');
  if ($('#cl-nuevo')) $('#cl-nuevo').onclick = () => formCliente(null, cargar);
  await cargar();
}

function formCliente(c, luego) {
  const nuevo = !c || !c.id;
  const f = modal(nuevo ? 'Nuevo cliente' : 'Editar cliente', `<form><div class="campos">
      <label class="campo todo"><span>Nombre</span><input name="nombre" maxlength="80" required value="${esc((c && c.nombre) || '')}" placeholder="Ej: Clínica Las Condes, Juan Pérez"></label>
      <label class="campo"><span>RUT (opcional)</span><input name="rut" maxlength="12" value="${esc((c && c.rut) || '')}" placeholder="12.345.678-5"></label>
      <label class="campo"><span>Teléfono (opcional)</span><input name="telefono" maxlength="30" inputmode="tel" value="${esc((c && c.telefono) || '')}"></label>
      <label class="campo todo"><span>Correo (opcional)</span><input name="email" type="email" maxlength="100" value="${esc((c && c.email) || '')}"></label>
      <label class="campo todo"><span>Nota (opcional)</span><input name="nota" maxlength="200" value="${esc((c && c.nota) || '')}" placeholder="Ej: paga a fin de mes"></label>
      ${nuevo ? '' : `<label class="campo check"><input type="checkbox" name="activo" ${c.activo ? 'checked' : ''}><span>Activo (aparece al vender)</span></label>`}
    </div>${pieForm()}</form>`);
  formulario(f, async (d) => {
    const r = await api(nuevo ? 'clientes' : 'clientes/' + c.id, { method: nuevo ? 'POST' : 'PUT', body: d });
    aviso('Cliente guardado.');
    if (luego) setTimeout(() => luego(r), 0);
  });
}

const finDeMes = (m) => { const [a, n] = m.split('-').map(Number); return `${m}-${String(new Date(a, n, 0).getDate()).padStart(2, '0')}`; };

async function cuentaCliente(c, luego, rango = null) {
  // Rango de fechas de las ventas a cobrar: el que venía filtrado en la lista o, si no, este mes
  const r0 = rango || { desde: S.hoy.slice(0, 8) + '01', hasta: finDeMes(S.hoy.slice(0, 7)) };
  let desde = r0.desde || '', hasta = r0.hasta || '';
  const f = modal(`Cuenta de ${c.nombre}`, '<div id="cc-cuerpo"><p class="nota">Cargando…</p></div>', null, true);
  const pintar = async () => {
    let r;
    const q = new URLSearchParams({ ...(desde ? { desde } : {}), ...(hasta ? { hasta } : {}) });
    try { r = await api(`clientes/${c.id}/cuenta?${q}`); } catch (e) { $('#cc-cuerpo', f).innerHTML = `<div class="error">${esc(e.message)}</div>`; return; }
    if (!f.isConnected) return;
    const textoRango = !desde && !hasta ? 'todo lo pendiente' : `del ${desde ? fechaCorta(desde) : 'inicio'} al ${hasta ? fechaCorta(hasta) : 'hoy'}`;
    const tiendaSel = esAdmin() ? `<label class="campo"><span>Se cobra en la tienda</span><select id="cc-tienda">${S.tiendas.filter((t) => t.activa).map((t) => `<option value="${t.id}" ${String(t.id) === String(S.tiendaPedido) ? 'selected' : ''}>${esc(t.nombre)}</option>`).join('')}</select></label>` : '';
    $('#cc-cuerpo', f).innerHTML = `
      <div class="kpis"><div class="kpi"><span>Debe en total</span><strong>${pesos(r.deuda)}</strong></div>
        ${r.meses.map((x) => `<div class="kpi"><span>${esc(nombreMes(x.mes))}</span><strong>${pesos(x.total)}</strong></div>`).join('')}</div>
      <div class="filtros cc-filtros" style="margin:0 0 8px">
        <label>Ventas desde<input type="date" id="cc-desde" value="${esc(desde)}" max="${esc(S.hoy)}"></label>
        <label>Hasta<input type="date" id="cc-hasta" value="${esc(hasta)}"></label></div>
      <div class="chips" style="margin-bottom:10px">
        ${r.meses.map((x) => `<button type="button" class="chip ${desde === x.mes + '-01' && hasta === finDeMes(x.mes) ? 'activo' : ''}" data-mes="${x.mes}">${esc(nombreMes(x.mes))}</button>`).join('')}
        <button type="button" class="chip ${!desde && !hasta ? 'activo' : ''}" data-mes="">Todo lo pendiente</button></div>
      <p class="tenue" style="margin:0 0 6px">Ventas por cobrar ${esc(textoRango)}</p>
      ${r.pendientes.length ? `<div class="tabla-marco"><table class="resp"><thead><tr><th><input type="checkbox" id="cc-todas" checked aria-label="Todas"></th>
          <th>Fecha</th><th>Venta</th><th>Tienda</th><th>Detalle</th><th class="n">Monto</th></tr></thead><tbody>
        ${r.pendientes.map((x) => `<tr><td data-label="Pagar"><input type="checkbox" data-pago="${x.pago_id}" data-monto="${x.monto}" checked></td>
          <td data-label="Fecha">${fechaCorta(x.fecha)} ${hora(x.creado)}</td><td data-label="Venta">N° ${x.numero}</td><td data-label="Tienda">${esc(x.tienda)}</td>
          <td data-label="Detalle"><small>${esc(x.detalle || '')}</small></td><td data-label="Monto" class="n">${pesos(x.monto)}</td></tr>`).join('')}
        </tbody></table></div>
        <div class="cobro-total" style="margin-top:12px"><span>Total a cobrar</span><strong id="cc-total"></strong></div>
        ${puede('ventas.agregar') ? `<div class="campos" style="margin-top:8px">${tiendaSel}</div>
          <p class="nota">Se cobra todo junto en un solo pago: si eliges la máquina Mercado Pago, el total aparece una sola vez en la máquina.</p>
          <div class="modal-pie"><button type="button" class="btn" data-cerrar>Cerrar</button><button type="button" class="btn primario" id="cc-cobrar">Cobrar</button></div>` : ''}`
        : `<div class="tarjeta vacio">${desde || hasta ? `No hay ventas por cobrar ${esc(textoRango)}.` : 'No debe nada.'}</div>`}
      ${r.pagos.length ? `<h3 style="margin:16px 0 6px;font-size:15px">Pagos anteriores</h3><div class="tabla-marco"><table class="resp"><thead><tr><th>Comprobante</th><th>Fecha</th><th>Ventas</th><th>Tienda</th><th class="n">Total</th><th></th></tr></thead><tbody>
        ${r.pagos.map((x) => `<tr><td data-label="Comprobante">${folio6(x.folio)}</td><td data-label="Fecha">${fechaCorta(x.creado)} ${hora(x.creado)}</td><td data-label="Ventas">${x.ventas}</td><td data-label="Tienda">${esc(x.tienda)}</td>
          <td data-label="Total" class="n">${pesos(x.total)}</td><td class="n"><button class="btn" data-verpago="${x.id}">Ver</button></td></tr>`).join('')}</tbody></table></div>` : ''}`;
    const elegidas = () => $$('[data-pago]:checked', f);
    const sumar = () => {
      const t = elegidas().reduce((s, x) => s + Number(x.dataset.monto), 0);
      if ($('#cc-total', f)) $('#cc-total', f).textContent = pesos(t);
      const b = $('#cc-cobrar', f);
      if (b) { b.textContent = `Cobrar ${pesos(t)}`; b.disabled = !t; }
      return t;
    };
    $('#cc-desde', f).onchange = (e) => { desde = e.target.value; pintar(); };
    $('#cc-hasta', f).onchange = (e) => { hasta = e.target.value; pintar(); };
    $$('[data-mes]', f).forEach((b) => b.onclick = () => {
      const m = b.dataset.mes;
      desde = m ? m + '-01' : '';
      hasta = m ? finDeMes(m) : '';
      pintar();
    });
    const todas = $('#cc-todas', f);
    if (todas) todas.onchange = () => { $$('[data-pago]', f).forEach((x) => { x.checked = todas.checked; }); sumar(); };
    $$('[data-pago]', f).forEach((x) => x.onchange = sumar);
    $$('[data-verpago]', f).forEach((b) => b.onclick = async () => { try { mostrarPagoCuenta(await api('pagos_cuenta/' + b.dataset.verpago)); } catch (e) { aviso(e.message, true); } });
    sumar();
    const cobrar = $('#cc-cobrar', f);
    if (cobrar) cobrar.onclick = async () => {
      const ids = elegidas().map((x) => Number(x.dataset.pago));
      const total = sumar();
      const tienda = $('#cc-tienda', f) ? $('#cc-tienda', f).value : (S.tiendaPedido || (S.yo && S.yo.tienda_id));
      if (!tienda) { aviso('Elige la tienda donde se cobra.', true); return; }
      S.medios = await api('medios_pago');
      const uuid = 'LIQ-' + nuevoUuid().replace(/-/g, '').slice(0, 30);
      abrirCobro(total, async (pagos) => {
        const doc = await api(`clientes/${c.id}/pagar`, { body: { uuid, tienda_id: Number(tienda), pago_ids: ids, pagos } });
        cerrarModal();
        aviso(`Pago de cuenta ${folio6(doc.folio)} registrado.`);
        mostrarPagoCuenta(doc);
        if (luego) luego();
      }, `Cobrar cuenta · ${c.nombre}`, [], tienda, uuid, { sinCuenta: true });
    };
  };
  await pintar();
}

function mostrarPagoCuenta(doc) {
  modal(doc.titulo, `<p class="tenue">${esc(doc.tienda)} · ${fechaCorta(doc.creado)} ${hora(doc.creado)} · cobrado por ${esc(doc.usuario)}</p>
    <p><b>${esc(doc.cliente)}</b>${doc.rut ? ' · RUT ' + esc(doc.rut) : ''}</p>
    <div class="ventas-cuenta">${doc.ventas_detalle.map((x) => `<div class="venta-cuenta">${detalleVentaCuenta(x)}</div>`).join('')}</div>
    <div class="cobro-total" style="margin-top:10px"><span>Total pagado (${doc.ventas} venta${doc.ventas === 1 ? '' : 's'})</span><strong>${pesos(doc.total)}</strong></div>
    ${doc.pagos.map((x) => `<p class="tenue">${esc(x.nombre)} ${pesos(x.monto)}${x.mp_cobro_id ? ': ' + esc(datosTarjeta(x)) : ''}${x.efectivo && x.vuelto ? ` · recibió ${pesos(x.recibido)}, vuelto ${pesos(x.vuelto)}` : ''}</p>`).join('')}
    <div class="modal-pie"><button type="button" class="btn" data-cerrar>Cerrar</button><button type="button" class="btn primario" id="pc-imprimir">Imprimir comprobante</button></div>`, (f) => {
    $('#pc-imprimir', f).onclick = () => imprimirPagoCuenta(doc);
  }, true);
}

/* Detalle de una venta dentro del comprobante: productos, descuentos, propina y lo que quedó a cuenta */
function detalleVentaCuenta(x) {
  const cobradoVenta = (x.total || 0) + (x.propina || 0);
  return `<table class="detalle-venta">
    <tr><td colspan="2"><b>${fechaCorta(x.fecha)} ${hora(x.creado)} · Venta N° ${x.numero}</b><br><small>${esc(x.tienda)} · ${esc(x.vendedor || '')}</small></td></tr>
    ${(x.items || []).map((i) => `<tr><td>${i.cantidad} × ${esc(i.nombre)}${i.opciones_detalle ? `<br><small>&nbsp;&nbsp;${esc(opcionesTicket(i.opciones_detalle))}</small>` : ''}${i.cantidad > 1 ? `<br><small>&nbsp;&nbsp;${pesos(i.precio)} c/u</small>` : ''}${i.nota ? `<br><small>&nbsp;&nbsp;* ${esc(i.nota)}</small>` : ''}</td><td style="text-align:right">${pesos(i.precio * i.cantidad)}</td></tr>
      ${i.descuento ? `<tr><td><small>&nbsp;&nbsp;Desc. ${esc(i.descuento_detalle)}</small></td><td style="text-align:right">−${pesos(i.descuento)}</td></tr>` : ''}`).join('')}
    ${x.descuento ? `<tr><td><small>Desc. al total ${esc(x.descuento_detalle)}</small></td><td style="text-align:right">−${pesos(x.descuento)}</td></tr>` : ''}
    ${x.propina ? `<tr><td><small>Propina</small></td><td style="text-align:right">${pesos(x.propina)}</td></tr>` : ''}
    <tr><td><b>Total venta</b></td><td style="text-align:right"><b>${pesos(cobradoVenta)}</b></td></tr>
    ${x.monto !== cobradoVenta ? `<tr><td>A cuenta (resto pagado al vender)</td><td style="text-align:right"><b>${pesos(x.monto)}</b></td></tr>` : ''}
  </table>`;
}

function imprimirPagoCuenta(doc) {
  $('#imprimir').classList.remove('doc-hoja');
  imprimirHTML(`<h1>PAGO DE CUENTA</h1><p class="c">${esc(doc.tienda)}</p><p class="grande">${folio6(doc.folio)}</p>
    <p class="c">${fechaCorta(doc.creado)} ${hora(doc.creado)}<br><b>${esc(doc.cliente)}</b>${doc.rut ? '<br>RUT ' + esc(doc.rut) : ''}</p><hr>
    ${doc.ventas_detalle.map(detalleVentaCuenta).join('<hr class="punteada">')}<hr>
    <table><tr class="total"><td>TOTAL</td><td style="text-align:right">${pesos(doc.total)}</td></tr>
    ${doc.pagos.map((x) => `<tr><td>${esc(x.nombre)}</td><td style="text-align:right">${pesos(x.monto)}</td></tr>${x.mp_cobro_id ? `<tr><td colspan="2">&nbsp;${esc(datosTarjeta(x))}</td></tr>` : ''}`).join('')}</table>
    <hr><p class="c">Comprobante interno del POS. La boleta la emite el medio de pago o el sistema de boletas.</p>`);
}

/* ------------------------------------------------------------ informe de cobros Mercado Pago
   Como el listado de la app de Mercado Pago: un día (o un rango), con filtros por tienda, forma de pago, marca,
   estado, origen y búsqueda por ID. Los totales cuentan solo los cobros aprobados. */
const MARCA_CLASE = { Visa: 'visa', Mastercard: 'master', 'American Express': 'amex', Redcompra: 'redcompra' };
async function vistaCobrosMp(v) {
  if (!S.filtroMp) S.filtroMp = { desde: S.hoy, hasta: S.hoy, tienda_id: '', tipo: '', marca: '', estado: '', origen: '', buscar: '' };
  const f = S.filtroMp;
  v.innerHTML = `<div class="cabecera"><div><h1>Cobros Mercado Pago</h1><p id="mp-inf-periodo"></p></div>
      <div class="acciones"><button class="btn" id="mp-inf-csv">Descargar (CSV)</button></div></div>
    <div class="filtros">
      <label>Desde<input type="date" id="mi-desde" value="${esc(f.desde)}" max="${esc(S.hoy)}"></label>
      <label>Hasta<input type="date" id="mi-hasta" value="${esc(f.hasta)}" max="${esc(S.hoy)}"></label>
      ${esAdmin() ? `<label>Tienda<select id="mi-tienda"><option value="">Todas las tiendas</option>
        ${S.tiendas.map((t) => `<option value="${t.id}" ${String(t.id) === f.tienda_id ? 'selected' : ''}>${esc(t.nombre)}</option>`).join('')}</select></label>` : ''}
      <label>Forma de pago<select id="mi-tipo"></select></label>
      <label>Tarjeta<select id="mi-marca"></select></label>
      <label>Estado<select id="mi-estado"></select></label>
      <label>Origen<select id="mi-origen"></select></label>
      <label>Buscar ID<input type="search" id="mi-buscar" value="${esc(f.buscar)}" placeholder="ID, N° venta, autorización"></label>
      <button type="button" class="btn" id="mi-hoy">Hoy</button>
    </div>
    <div class="kpis" id="mi-kpis"></div>
    <div id="mi-tabla"></div>`;
  const cargar = async () => {
    const q = new URLSearchParams(Object.entries(f).filter(([, x]) => x));
    let r;
    try { r = await api('mp/informe?' + q); } catch (e) { $('#mi-tabla').innerHTML = `<div class="tarjeta error">${esc(e.message)}</div>`; return; }
    if (!v.isConnected) return;
    S.informeMp = r;
    $('#mp-inf-periodo').textContent = r.desde === r.hasta ? (r.desde === S.hoy ? 'Hoy, ' : '') + fechaLarga(r.desde)
      : `Del ${fechaCorta(r.desde)} al ${fechaCorta(r.hasta)}`;
    // opciones de cada filtro según lo que hubo en el período (se conserva la elegida aunque no aparezca)
    [['mi-tipo', 'tipo', 'Todas'], ['mi-marca', 'marca', 'Todas'], ['mi-estado', 'estado_nombre', 'Todos'], ['mi-origen', 'origen', 'Todos']].forEach(([id, k, todos]) => {
      const clave = k === 'estado_nombre' ? 'estado' : k;
      const ops = [...new Set([...(r.opciones[k] || []), ...(f[clave] ? [f[clave]] : [])])];
      $('#' + id).innerHTML = `<option value="">${todos}</option>` + ops.map((o) => `<option ${o === f[clave] ? 'selected' : ''}>${esc(o)}</option>`).join('');
    });
    const res = r.resumen;
    $('#mi-kpis').innerHTML = `<div class="kpi"><span>Cobros aprobados</span><strong>${res.aprobados}</strong></div>
      <div class="kpi"><span>Total aprobado</span><strong>${pesos(res.total_aprobado)}</strong></div>
      ${Object.entries(res.por_tipo).map(([n, g]) => `<div class="kpi"><span>${esc(n)} (${g.cantidad})</span><strong>${pesos(g.total)}</strong></div>`).join('')}
      ${res.devuelto ? `<div class="kpi"><span>Devuelto</span><strong>${pesos(res.devuelto)}</strong></div>` : ''}`;
    $('#mi-tabla').innerHTML = r.cobros.length ? `<section class="tarjeta"><div class="tabla-marco"><table class="informe-mp"><thead><tr>
        <th>Fecha</th><th>ID</th><th>ID de venta</th><th>Forma de pago</th><th>Origen</th><th>Estado</th><th class="n">Total</th></tr></thead><tbody>
      ${r.cobros.map((c) => `<tr>
        <td>${r.desde === r.hasta ? '' : fechaCorta(c.fecha) + ' '}${hora(c.fecha)} h</td>
        <td><b>${esc(c.pago_mp_id || c.orden_id || '—')}</b>${c.autorizacion ? `<br><small class="tenue">Aut. ${esc(c.autorizacion)}</small>` : ''}</td>
        <td>${c.venta_numero ? `<b>N° ${c.venta_numero}</b>${c.venta_anulada ? ' <span class="etq ANULADO">Anulada</span>' : ''}` : '<span class="tenue">—</span>'}</td>
        <td>${c.marca ? `<span class="marca-tj ${MARCA_CLASE[c.marca] || ''}">${esc(c.marca)}</span> ` : ''}${esc(c.tipo || c.medio)}${c.cuotas > 1 ? ` · ${c.cuotas} cuotas` : ''}</td>
        <td>${esc(c.tienda)}<br><small class="tenue">${esc(c.origen)}${c.pago_cuenta ? ` ${esc(c.pago_cuenta)} · ${esc(c.cliente)}` : ''}${c.usuario ? ' · ' + esc(c.usuario) : ''}</small></td>
        <td><span class="etq cobro-${c.estado}" title="${esc(c.detalle || '')}">${esc(c.estado_nombre)}</span></td>
        <td class="n"><b>${pesos(c.monto)}</b></td></tr>`).join('')}
      </tbody></table></div></section>` : '<div class="tarjeta vacio">No hay cobros con la máquina Mercado Pago con estos filtros.</div>';
  };
  const poner = (k, x) => { f[k] = x; cargar(); };
  $('#mi-desde').onchange = (e) => poner('desde', e.target.value || S.hoy);
  $('#mi-hasta').onchange = (e) => poner('hasta', e.target.value || S.hoy);
  if (esAdmin()) $('#mi-tienda').onchange = (e) => poner('tienda_id', e.target.value);
  $('#mi-tipo').onchange = (e) => poner('tipo', e.target.value);
  $('#mi-marca').onchange = (e) => poner('marca', e.target.value);
  $('#mi-estado').onchange = (e) => poner('estado', e.target.value);
  $('#mi-origen').onchange = (e) => poner('origen', e.target.value);
  let espera;
  $('#mi-buscar').oninput = (e) => { clearTimeout(espera); espera = setTimeout(() => poner('buscar', e.target.value.trim()), 350); };
  $('#mi-hoy').onclick = () => { f.desde = f.hasta = S.hoy; $('#mi-desde').value = $('#mi-hasta').value = S.hoy; cargar(); };
  $('#mp-inf-csv').onclick = () => {
    const r = S.informeMp;
    if (!r || !r.cobros.length) { aviso('No hay cobros para descargar.', true); return; }
    const cols = [['Fecha', (c) => c.fecha], ['ID pago', (c) => c.pago_mp_id], ['ID orden', (c) => c.orden_id], ['N° venta', (c) => c.venta_numero || ''],
      ['Tarjeta', (c) => c.marca], ['Forma de pago', (c) => c.tipo], ['Cuotas', (c) => c.cuotas || ''], ['Autorización', (c) => c.autorizacion],
      ['Medio', (c) => c.medio], ['Tienda', (c) => c.tienda], ['Origen', (c) => c.origen], ['Usuario', (c) => c.usuario || ''],
      ['Estado', (c) => c.estado_nombre], ['Total', (c) => c.monto]];
    const celda = (x) => { const s = String(x ?? ''); return /[";\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const texto = [cols.map((c) => c[0]).join(';'), ...r.cobros.map((c) => cols.map(([, fn]) => celda(fn(c))).join(';'))].join('\r\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['﻿' + texto], { type: 'text/csv;charset=utf-8' }));
    a.download = `cobros-mercado-pago-${r.desde}${r.hasta !== r.desde ? '_' + r.hasta : ''}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  await cargar();
}

/* ------------------------------------------------------------ informes de gestión */
// Gráficos simples en HTML (una sola serie, un color); al pasar el mouse muestran el detalle.
const pct = (n) => `${Number(n || 0).toLocaleString('es-CL', { maximumFractionDigits: 1 })}%`;
const num = (n) => Number(n || 0).toLocaleString('es-CL');

function barrasH(filas, fmt = pesos) {
  if (!filas.length) return '<p class="tenue">Sin datos en el período.</p>';
  const max = Math.max(...filas.map((f) => f.valor), 1);
  return `<div class="gr-barras">${filas.map((f) => `<div class="gr-fila" data-tip="${esc(f.tip || `${f.etiqueta}: ${fmt(f.valor)}`)}">
      <span class="gr-etq" title="${esc(f.etiqueta)}">${esc(f.etiqueta)}</span>
      <span class="gr-pista"><span class="gr-barra" style="width:${Math.max(f.valor / max * 100, f.valor > 0 ? 1 : 0)}%"></span></span>
      <span class="gr-valor">${f.texto ?? fmt(f.valor)}</span></div>`).join('')}</div>`;
}

function columnas(filas, fmt = pesos) {
  if (!filas.some((f) => f.valor)) return '<p class="tenue">Sin ventas en el período.</p>';
  const max = Math.max(...filas.map((f) => f.valor), 1);
  const pico = filas.findIndex((f) => f.valor === max);
  const cada = Math.ceil(filas.length / 12); // no más de ~12 etiquetas en el eje
  return `<div class="gr-columnas" style="--n:${filas.length}">
    <div class="gr-area">${filas.map((f, k) => `<div class="gr-col" data-tip="${esc(f.tip || `${f.etiqueta}: ${fmt(f.valor)}`)}">
      ${k === pico ? `<span class="gr-pico">${fmt(f.valor)}</span>` : ''}
      <span class="gr-barra" style="height:${f.valor / max * 100}%"></span></div>`).join('')}</div>
    <div class="gr-eje">${filas.map((f, k) => `<span>${k % cada === 0 ? esc(f.corta ?? f.etiqueta) : ''}</span>`).join('')}</div></div>`;
}

// Tabla y CSV salen de la misma definición: {titulo, cols: [[nombre, fn, numérica?, csvFn?]], filas, pie?}
function tablaInforme(t0) {
  const t = { ...t0, cols: t0.cols.filter((c) => c[4] !== 'csv') }; // las columnas marcadas 'csv' solo van en la descarga
  if (!t.filas.length) return `<section class="tarjeta"><h2>${esc(t.titulo)}</h2>${t.extra || ''}<p class="tenue">Sin datos en el período.</p></section>`;
  return `<section class="tarjeta"><h2>${esc(t.titulo)}</h2>${t.extra || ''}<div class="tabla-marco"><table class="tabla-informe"><thead><tr>
    ${t.cols.map(([n, , numerica]) => `<th${numerica ? ' class="n"' : ''}>${esc(n)}</th>`).join('')}</tr></thead><tbody>
    ${t.filas.map((f) => `<tr${t.clase && t.clase(f) ? ` class="${t.clase(f)}"` : ''}>${t.cols.map(([, fn, numerica]) => `<td${numerica ? ' class="n"' : ''}>${fn(f)}</td>`).join('')}</tr>`).join('')}
    </tbody>${t.pie ? `<tfoot><tr>${t.pie.map((x, k) => `<td${t.cols[k] && t.cols[k][2] ? ' class="n"' : ''}><b>${x}</b></td>`).join('')}</tr></tfoot>` : ''}</table></div></section>`;
}

function csvInforme(tablas, nombre) {
  const celda = (x) => { const s = String(x ?? ''); return /[";\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const sinHtml = (x) => String(x ?? '').replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
  const partes = tablas.filter((t) => t.filas.length).map((t) => [celda(t.titulo), t.cols.map((c) => celda(c[0])).join(';'),
    ...t.filas.map((f) => t.cols.map(([, fn, , csv]) => celda(csv ? csv(f) : sinHtml(fn(f)))).join(';'))].join('\r\n'));
  if (!partes.length) { aviso('No hay datos para descargar.', true); return; }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['﻿' + partes.join('\r\n\r\n')], { type: 'text/csv;charset=utf-8' }));
  a.download = nombre;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// Colores de las series (orden fijo; validados para daltonismo). El color sigue al producto, no a su puesto.
const SERIES_COLORES = ['#2a78d6', '#eb6834', '#1baf7a', '#eda100', '#e87ba4', '#008300', '#6250d6', '#e34948'];
const COLOR_OTROS = '#b9b8b1';

// Escala "redonda" para el eje vertical: devuelve [tope, paso]
function escalaEje(max) {
  if (max <= 0) return [1, 1];
  const bruto = max / 4, pot = 10 ** Math.floor(Math.log10(bruto));
  const paso = [1, 2, 2.5, 5, 10].map((m) => m * pot).find((p) => p >= bruto);
  return [Math.ceil(max / paso) * paso, paso];
}

// Columnas apiladas: una columna por hora/día/mes y un segmento por producto. etqs: [{etiqueta, corta}], series: [{nombre, color, valores}]
function columnasApiladas(etqs, series, fmt = num) {
  const totales = etqs.map((_, k) => series.reduce((a, s) => a + (s.valores[k] || 0), 0));
  if (!totales.some((x) => x)) return '<p class="tenue">Sin ventas en el período.</p>';
  const [tope, paso] = escalaEje(Math.max(...totales));
  const marcas = []; for (let y = 0; y <= tope + 1e-9; y += paso) marcas.push(y);
  const cada = Math.ceil(etqs.length / 12);
  return `<div class="gr-apiladas" style="--n:${etqs.length}">
    <div class="gr-ap-plano"><div class="gr-ap-y">${marcas.map((y) => `<span style="bottom:${y / tope * 100}%">${fmt(y)}</span>`).join('')}</div>
    <div class="gr-ap-area">${marcas.map((y) => `<i class="gr-ap-guia" style="bottom:${y / tope * 100}%"></i>`).join('')}
      ${etqs.map((e, k) => `<div class="gr-ap-col" data-tip="${esc(`${e.etiqueta}: ${fmt(totales[k])} en total`)}">
        <div class="gr-ap-pila" style="height:${totales[k] / tope * 100}%">${series.map((s) => s.valores[k] ? `<span class="gr-ap-seg" style="flex:${s.valores[k]};background:${s.color}"
          data-tip="${esc(`${s.nombre} · ${e.etiqueta}: ${fmt(s.valores[k])}`)}"></span>` : '').join('')}</div></div>`).join('')}</div></div>
    <div class="gr-ap-x">${etqs.map((e, k) => `<span>${k % cada === 0 ? esc(e.corta ?? e.etiqueta) : ''}</span>`).join('')}</div></div>`;
}

const PESTANAS_INF = [['mix', 'Mix de productos'], ['productos', 'Productos y rentabilidad'], ['tiempo', 'Ventas por día y hora'],
  ['pagos', 'Medios, descuentos y propinas'], ['equipo', 'Tiendas y cajeros']];

async function vistaInformes(v) {
  const mesDe = (f) => f.slice(0, 8) + '01';
  if (!S.filtroInf) S.filtroInf = { desde: mesDe(S.hoy), hasta: S.hoy, tienda_id: '', categoria_id: '', pestana: 'mix', orden: 'venta' };
  const f = S.filtroInf;
  for (const [k, x] of Object.entries({ prodModo: 'productos', prodCaja: '', prodTop: '10', prodBuscar: '', prodVista: 'grafico', prodOrden: 'unidades', rentOrden: 'unidades' })) {
    if (f[k] === undefined) f[k] = x;
  }
  const sumar =(d, n) => { const x = new Date(d + 'T12:00:00'); x.setDate(x.getDate() + n); return x.toISOString().slice(0, 10); };
  const rangos = {
    hoy: () => [S.hoy, S.hoy], ayer: () => [sumar(S.hoy, -1), sumar(S.hoy, -1)], d7: () => [sumar(S.hoy, -6), S.hoy],
    mes: () => [mesDe(S.hoy), S.hoy], mesant: () => { const fin = sumar(mesDe(S.hoy), -1); return [mesDe(fin), fin]; },
  };
  v.innerHTML = `<div class="cabecera"><div><h1>Informes de gestión</h1><p id="inf-periodo"></p></div>
      <div class="acciones"><button class="btn" id="inf-csv">Descargar (Excel)</button><button class="btn" id="inf-imprimir">Imprimir</button></div></div>
    <div class="filtros">
      <label>Desde<input type="date" id="inf-desde" value="${esc(f.desde)}" max="${esc(S.hoy)}"></label>
      <label>Hasta<input type="date" id="inf-hasta" value="${esc(f.hasta)}" max="${esc(S.hoy)}"></label>
      ${esAdmin() ? `<label>Tienda<select id="inf-tienda"><option value="">Todas las tiendas</option>
        ${S.tiendas.map((t) => `<option value="${t.id}" ${String(t.id) === f.tienda_id ? 'selected' : ''}>${esc(t.nombre)}</option>`).join('')}</select></label>` : ''}
      <label>Categoría<select id="inf-categoria"><option value="">Todas las categorías</option></select></label>
      <div class="chips" id="inf-rangos">${[['hoy', 'Hoy'], ['ayer', 'Ayer'], ['d7', 'Últimos 7 días'], ['mes', 'Este mes'], ['mesant', 'Mes anterior']]
        .map(([k, n]) => `<button type="button" class="chip" data-rango="${k}">${n}</button>`).join('')}</div>
    </div>
    <div class="kpis" id="inf-kpis"></div>
    <div class="chips inf-pestanas" id="inf-pestanas">${PESTANAS_INF.map(([k, n]) => `<button type="button" class="chip${k === f.pestana ? ' activo' : ''}" data-pestana="${k}">${n}</button>`).join('')}</div>
    <p class="tenue chico">Venta bruta = lo cobrado por los productos, con IVA y ya con descuentos (sin propinas). Venta neta = venta bruta sin IVA.
      Los gráficos de venta muestran la venta bruta.</p>
    <div id="inf-cuerpo"><div class="tarjeta vacio">Cargando…</div></div>
    <div class="gr-tip" id="inf-tip" hidden></div>`;
  let r = null;
  let tablas = [];
  const neta = (x) => Math.round(x * 100 / (100 + ((r && r.iva_pct) || 19))); // venta sin IVA
  const marcarRango = () => $$('#inf-rangos [data-rango]', v).forEach((b) => {
    const [a, z] = rangos[b.dataset.rango](); b.classList.toggle('activo', a === f.desde && z === f.hasta);
  });

  const pintar = () => {
    if (!r) return;
    const s = r.resumen;
    $('#inf-periodo').textContent = `${r.desde === r.hasta ? fechaLarga(r.desde) : `Del ${fechaCorta(r.desde)} al ${fechaCorta(r.hasta)} (${r.dias} días)`} · ${r.tienda}${r.categoria ? ' · ' + r.categoria : ''}`;
    // categorías principales y, debajo, sus subcategorías (elegir una principal incluye sus subcategorías)
    const principales = r.categorias_filtro.filter((c) => !c.padre_id);
    $('#inf-categoria').innerHTML = '<option value="">Todas las categorías</option>' + principales.map((c) => {
      const subs = r.categorias_filtro.filter((x) => x.padre_id === c.id);
      const op = (x, txt) => `<option value="${x.id}" ${String(x.id) === f.categoria_id ? 'selected' : ''}>${txt}</option>`;
      return op(c, esc(c.nombre) + (subs.length ? ' (todas)' : '')) + subs.map((x) => op(x, `${esc(c.nombre)} › ${esc(x.nombre)}`)).join('');
    }).join('');
    const conCat = !!r.categoria;
    if (f.pestana === 'productos') { cargarProductos(); return; }
    $('#inf-kpis').innerHTML = `<div class="kpi"><span>Venta bruta (con IVA)</span><strong>${pesos(s.venta)}</strong></div>
      <div class="kpi"><span>Venta neta (sin IVA)</span><strong>${pesos(s.neta)}</strong><small class="tenue">IVA ${num(r.iva_pct)}%: ${pesos(s.iva)}</small></div>
      <div class="kpi"><span>Tickets</span><strong>${num(s.tickets)}</strong></div>
      <div class="kpi"><span>Ticket promedio</span><strong>${pesos(s.promedio)}</strong></div>
      <div class="kpi"><span>Unidades vendidas</span><strong>${num(s.unidades)}</strong></div>
      ${r.dias > 1 ? `<div class="kpi"><span>Venta promedio por día</span><strong>${pesos(s.venta_por_dia)}</strong></div>` : ''}
      <div class="kpi"><span>Descuentos</span><strong>${pesos(s.descuentos)}</strong></div>
      ${conCat ? '' : `<div class="kpi"><span>Propinas (${num(s.con_propina)})</span><strong>${pesos(s.propinas)}</strong></div>
      <div class="kpi"><span>Anuladas (${num(s.anulados)})</span><strong>${pesos(s.total_anulado)}</strong></div>`}`;
    const cuerpo = $('#inf-cuerpo');
    const graf = (titulo, html, nota = '') => `<section class="tarjeta"><h2>${esc(titulo)}</h2>${nota ? `<p class="tenue chico">${nota}</p>` : ''}${html}</section>`;
    // venta bruta = lo cobrado (con IVA, ya con descuentos); venta neta = sin IVA
    const colsVenta = (fn) => [['Venta bruta', (x) => pesos(fn(x)), true, fn], ['Venta neta', (x) => pesos(neta(fn(x))), true, (x) => neta(fn(x))]];

    if (f.pestana === 'mix') {
      const clave = f.orden === 'unidades' ? 'unidades' : 'venta';
      const fmt = clave === 'venta' ? pesos : num;
      const top = [...r.mix].sort((a, b) => b[clave] - a[clave]).slice(0, 15);
      let acum = 0;
      const abc = r.mix.map((g) => { acum += g.participacion; return { ...g, acumulado: acum, clase: acum - g.participacion < 80 ? 'A' : acum - g.participacion < 95 ? 'B' : 'C' }; });
      const cats = r.categorias.filter((c) => !c.subcategoria);
      // cada producto y, debajo (más a la derecha), una línea por cada opción elegida al vender (ej. Leche vegetal)
      const filasMix = abc.flatMap((g) => [g, ...(g.opciones || []).flatMap((gr) => gr.opciones.map((o) => ({ ...o, opcionDe: g.producto, grupo: gr.grupo })))]);
      const esOp = (x) => !!x.opcionDe;
      // cada grupo de opciones (Leche, Syrup…) tiene su color; el mismo grupo, el mismo color en todo el informe
      const gruposOp = [...new Set(filasMix.filter(esOp).map((x) => x.grupo))].sort((a, b) => a.localeCompare(b, 'es'));
      const colorGrupo = (g) => `grupo-op-${gruposOp.indexOf(g) % 8}`;
      const p100 = (n) => String(n).replace('.', ',');
      tablas = [
        { titulo: 'Mix de productos', filas: filasMix, clase: (x) => (esOp(x) ? `fila-opcion ${colorGrupo(x.grupo)}` : 'fila-producto'), cols: [
          ['N°', (x) => (esOp(x) ? '' : x.ranking), true, (x) => (esOp(x) ? '' : x.ranking)],
          ['Producto', (x) => (esOp(x) ? `<span class="mix-op">↳ ${esc(x.nombre)} <small class="mix-grupo">${esc(x.grupo)}</small></span>` : `<b>${esc(x.producto)}</b>`),
            false, (x) => (esOp(x) ? `    ${x.nombre} (${x.grupo})` : x.producto)],
          ['Unidades', (x) => num(x.unidades), true, (x) => x.unidades],
          ['Tickets', (x) => num(x.tickets), true, (x) => x.tickets], ['Sin descuentos', (x) => pesos(x.bruto), true, (x) => x.bruto],
          ['Descuentos', (x) => pesos(x.descuento), true, (x) => x.descuento],
          ['Venta bruta', (x) => pesos(x.venta), true, (x) => x.venta],
          ['Venta neta', (x) => (esOp(x) ? pesos(neta(x.venta)) : `<b>${pesos(neta(x.venta))}</b>`), true, (x) => neta(x.venta)],
          ['% de la venta', (x) => pct(x.participacion), true, (x) => p100(x.participacion)],
          ['% acumulado', (x) => (esOp(x) ? '' : pct(x.acumulado)), true, (x) => (esOp(x) ? '' : p100(Math.round(x.acumulado * 100) / 100))],
          ['Clase ABC', (x) => (esOp(x) ? '' : `<span class="etq abc-${x.clase}">${x.clase}</span>`), false, (x) => (esOp(x) ? '' : x.clase)]],
          pie: ['', 'Total', num(r.resumen.unidades), '', pesos(r.resumen.bruto), pesos(r.resumen.descuentos), pesos(r.resumen.venta), pesos(r.resumen.neta), '100%', '', ''] },
        { titulo: 'Ventas por categoría y subcategoría', filas: r.categorias, cols: [
          ['Categoría', (c) => c.subcategoria ? '' : `<b>${esc(c.categoria)}</b>`, false, (c) => c.categoria],
          ['Subcategoría', (c) => esc(c.subcategoria)], ['Productos', (c) => num(c.productos), true, (c) => c.productos],
          ['Unidades', (c) => num(c.unidades), true, (c) => c.unidades], ...colsVenta((c) => c.venta),
          ['% de la venta', (c) => pct(c.participacion), true, (c) => String(c.participacion).replace('.', ',')]] },
      ];
      cuerpo.innerHTML = `<div class="inf-grilla">
        ${graf(`Los ${top.length} productos con más ${clave === 'venta' ? 'venta' : 'unidades'}`,
          `<div class="chips chico" style="margin-bottom:8px"><button type="button" class="chip${clave === 'venta' ? ' activo' : ''}" data-orden="venta">Por venta</button>
           <button type="button" class="chip${clave === 'unidades' ? ' activo' : ''}" data-orden="unidades">Por unidades</button></div>` +
          barrasH(top.map((g) => ({ etiqueta: g.producto, valor: g[clave], tip: `${g.producto}: ${num(g.unidades)} u · ${pesos(g.venta)} · ${pct(g.participacion)} de la venta` })), fmt))}
        ${graf('Venta por categoría', barrasH(cats.map((c) => ({ etiqueta: c.categoria, valor: c.venta, tip: `${c.categoria}: ${pesos(c.venta)} · ${num(c.unidades)} u · ${pct(c.participacion)}` }))))}
        </div>
        <p class="tenue chico">Clase ABC: <b>A</b> son los productos que juntos hacen el primer 80% de la venta, <b>B</b> el siguiente 15% y <b>C</b> el 5% final.
        El descuento al total de una venta se reparte entre sus productos según su valor.</p>
        ${tablas.map(tablaInforme).join('')}`;
    } else if (f.pestana === 'tiempo') {
      const conVenta = r.horas.filter((h) => h.tickets);
      const h0 = conVenta.length ? Math.min(...conVenta.map((h) => h.hora)) : 8;
      const h1 = conVenta.length ? Math.max(...conVenta.map((h) => h.hora)) : 20;
      const horas = r.horas.filter((h) => h.hora >= h0 && h.hora <= h1);
      const hh = (h) => `${String(h).padStart(2, '0')}:00`;
      tablas = [
        { titulo: 'Ventas por día', filas: r.por_dia, cols: [['Fecha', (d) => fechaCorta(d.fecha), false, (d) => d.fecha], ['Día', (d) => d.dia],
          ['Tickets', (d) => num(d.tickets), true, (d) => d.tickets], ...colsVenta((d) => d.venta),
          ['Ticket promedio', (d) => pesos(d.promedio), true, (d) => d.promedio]],
          pie: ['Total', '', num(r.resumen.tickets), pesos(r.resumen.venta), pesos(r.resumen.neta), pesos(r.resumen.promedio)] },
        { titulo: 'Ventas por día de la semana', filas: r.semana, cols: [['Día', (d) => d.dia], ['Días en el período', (d) => d.dias, true],
          ['Tickets', (d) => num(d.tickets), true, (d) => d.tickets], ...colsVenta((d) => d.venta),
          ['Venta promedio por día', (d) => pesos(d.venta_por_dia), true, (d) => d.venta_por_dia], ['Ticket promedio', (d) => pesos(d.promedio), true, (d) => d.promedio]] },
        { titulo: 'Ventas por hora', filas: horas, cols: [['Hora', (h) => `${hh(h.hora)} a ${hh(h.hora + 1).replace('24:00', '00:00')}`],
          ['Tickets', (h) => num(h.tickets), true, (h) => h.tickets], ...colsVenta((h) => h.venta),
          ['Ticket promedio', (h) => pesos(h.promedio), true, (h) => h.promedio],
          ['% de la venta', (h) => pct(r.resumen.venta ? h.venta * 100 / r.resumen.venta : 0), true, (h) => String(r.resumen.venta ? Math.round(h.venta * 10000 / r.resumen.venta) / 100 : 0).replace('.', ',')]] },
      ];
      cuerpo.innerHTML = `${r.dias > 1 ? graf('Venta por día', columnas(r.por_dia.map((d) => ({ etiqueta: `${d.dia} ${fechaCorta(d.fecha)}`, corta: d.fecha.slice(8, 10),
          valor: d.venta, tip: `${d.dia} ${fechaCorta(d.fecha)}: ${pesos(d.venta)} · ${num(d.tickets)} tickets` })))) : ''}
        <div class="inf-grilla">
        ${graf('Venta por hora (horas peak)', columnas(horas.map((h) => ({ etiqueta: hh(h.hora), corta: String(h.hora), valor: h.venta,
          tip: `${hh(h.hora)}: ${pesos(h.venta)} · ${num(h.tickets)} tickets · promedio ${pesos(h.promedio)}` }))), 'Según la hora en que se cobró cada venta.')}
        ${graf('Venta promedio por día de la semana', barrasH(r.semana.map((d) => ({ etiqueta: d.dia, valor: d.venta_por_dia,
          tip: `${d.dia}: ${pesos(d.venta_por_dia)} por día (${d.dias} ${d.dias === 1 ? 'día' : 'días'} en el período) · ${num(d.tickets)} tickets` }))),
          'Total vendido ese día de la semana dividido por cuántas veces aparece en el período.')}
        </div>${tablas.map(tablaInforme).join('')}`;
    } else if (f.pestana === 'pagos') {
      tablas = [
        ...(conCat ? [] : [{ titulo: 'Cobrado por medio de pago', filas: r.medios, cols: [['Medio de pago', (m) => esc(m.nombre)], ['Ventas', (m) => num(m.ventas), true, (m) => m.ventas],
          ['Monto cobrado', (m) => pesos(m.monto), true, (m) => m.monto], ['% del cobrado', (m) => pct(m.participacion), true, (m) => String(m.participacion).replace('.', ',')]],
          pie: ['Total', '', pesos(r.resumen.cobrado), '100%'] }]),
        { titulo: 'Descuentos por motivo', filas: r.descuentos_motivo, cols: [['Motivo', (d) => esc(d.nombre)], ['Veces', (d) => num(d.veces), true, (d) => d.veces],
          ['Monto', (d) => pesos(d.monto), true, (d) => d.monto]], pie: ['Total', '', pesos(r.resumen.descuentos)] },
        { titulo: 'Descuentos por usuario', filas: r.descuentos_usuario, cols: [['Usuario', (d) => esc(d.nombre)], ['Veces', (d) => num(d.veces), true, (d) => d.veces],
          ['Monto', (d) => pesos(d.monto), true, (d) => d.monto]] },
        ...(conCat ? [] : [{ titulo: 'Propinas por cajero', filas: r.cajeros.filter((c) => c.propina), cols: [['Cajero', (c) => esc(c.nombre)],
          ['Propinas', (c) => pesos(c.propina), true, (c) => c.propina]], pie: ['Total', pesos(r.resumen.propinas)] }]),
      ];
      cuerpo.innerHTML = `<div class="inf-grilla">
        ${conCat ? graf('Medios de pago y propinas', '<p class="tenue">Se pagan por la venta completa, así que no se pueden separar por categoría. Elige <b>Todas las categorías</b> para verlos.</p>')
          : graf('Cobrado por medio de pago', barrasH(r.medios.map((m) => ({ etiqueta: m.nombre, valor: m.monto, tip: `${m.nombre}: ${pesos(m.monto)} · ${num(m.ventas)} ventas · ${pct(m.participacion)}` }))),
          'Incluye las propinas. Lo vendido a cuenta de clientes aparece en su propio medio.')}
        ${graf('Descuentos por motivo', barrasH(r.descuentos_motivo.map((d) => ({ etiqueta: d.nombre, valor: d.monto, tip: `${d.nombre}: ${pesos(d.monto)} en ${num(d.veces)} ${d.veces === 1 ? 'vez' : 'veces'}` }))),
          r.resumen.bruto ? `Equivalen al ${pct(r.resumen.descuentos * 100 / r.resumen.bruto)} del valor sin descuentos.` : '')}
        </div>${tablas.map(tablaInforme).join('')}`;
    } else {
      const cols = (quien) => [[quien, (g) => esc(g.nombre)], ['Tickets', (g) => num(g.tickets), true, (g) => g.tickets],
        ['Unidades', (g) => num(g.unidades), true, (g) => g.unidades], ['Venta bruta', (g) => pesos(g.venta), true, (g) => g.venta],
        ['Venta neta', (g) => `<b>${pesos(neta(g.venta))}</b>`, true, (g) => neta(g.venta)],
        ['Ticket promedio', (g) => pesos(g.promedio), true, (g) => g.promedio], ['Descuentos', (g) => pesos(g.descuento), true, (g) => g.descuento],
        ...(conCat ? [] : [['Propinas', (g) => pesos(g.propina), true, (g) => g.propina]]),
        ['% de la venta', (g) => pct(g.participacion), true, (g) => String(g.participacion).replace('.', ',')]];
      tablas = [{ titulo: 'Ventas por tienda', filas: r.tiendas, cols: cols('Tienda') }, { titulo: 'Ventas por cajero', filas: r.cajeros, cols: cols('Cajero') }];
      const tipEq = (g) => `${g.nombre}: ${pesos(g.venta)} · ${num(g.tickets)} tickets · promedio ${pesos(g.promedio)}`;
      cuerpo.innerHTML = `<div class="inf-grilla">
        ${graf('Venta por tienda', barrasH(r.tiendas.map((g) => ({ etiqueta: g.nombre, valor: g.venta, tip: tipEq(g) }))))}
        ${graf('Venta por cajero', barrasH(r.cajeros.map((g) => ({ etiqueta: g.nombre, valor: g.venta, tip: tipEq(g) }))))}
        ${graf('Ticket promedio por cajero', barrasH(r.cajeros.map((g) => ({ etiqueta: g.nombre, valor: g.promedio, tip: tipEq(g) }))))}
        </div>${tablas.map(tablaInforme).join('')}`;
    }
  };

  // --- pestaña Productos y rentabilidad: tiene su propio informe (con turnos, modificadores y costos)
  let rp = null, rpClave = '', tBuscar = 0;
  const clavePr = () => JSON.stringify([f.desde, f.hasta, f.tienda_id, f.categoria_id, f.prodModo, f.prodCaja]);
  const cargarProductos = async () => {
    if (rp && rpClave === clavePr()) { pintarProductos(); return; }
    const clave = clavePr();
    $('#inf-kpis').innerHTML = '';
    $('#inf-cuerpo').innerHTML = '<div class="tarjeta vacio">Cargando…</div>';
    try {
      const q = { desde: f.desde, hasta: f.hasta, tienda_id: f.tienda_id, categoria_id: f.categoria_id, modo: f.prodModo, caja_id: f.prodCaja };
      const x = await api('informes/productos?' + new URLSearchParams(Object.entries(q).filter(([, y]) => y)));
      if (clave !== clavePr()) return; // cambió un filtro mientras cargaba: manda la carga más nueva
      rp = x; rpClave = clave;
    } catch (e) {
      if (f.prodCaja) { f.prodCaja = ''; aviso(e.message, true); return cargarProductos(); } // ej. el turno no es del período
      rp = null; $('#inf-cuerpo').innerHTML = `<div class="tarjeta error">${esc(e.message)}</div>`; return;
    }
    if (v.isConnected && f.pestana === 'productos') pintarProductos();
  };

  const pintarProductos = () => {
    const p = rp, s = p.resumen, ev = p.evolucion;
    const soloMod = p.modo === 'modificadores';
    const quees = soloMod ? 'modificadores' : 'productos';
    const nombreDe = (x) => (x.tipo === 'modificador' ? `${x.nombre} (${x.grupo})` : x.nombre);
    const p100 = (n) => (n === null || n === undefined ? '' : String(n).replace('.', ','));
    const graf = (titulo, html, extra = '') => `<section class="tarjeta"><h2>${esc(titulo)}</h2>${extra}${html}</section>`;
    const chipsDe = (attr, actual, ops) => `<div class="chips chico inf-orden">${ops.map(([k, n]) => `<button type="button" class="chip${k === actual ? ' activo' : ''}" data-${attr}="${k}">${n}</button>`).join('')}</div>`;

    // indicadores
    const variacion = s.variacion === null || s.variacion === undefined
      ? `<small class="tenue">${p.caja_id ? 'Sin comparación al elegir un turno' : 'Sin ventas en el período anterior'}</small>`
      : `<small class="${s.variacion < 0 ? 'baja' : 'sube'}">${s.variacion < 0 ? '↓' : '↑'} ${pct(Math.abs(s.variacion))} <span class="tenue">vs. período anterior (${num(s.unidades_anterior)})</span></small>`;
    $('#inf-kpis').innerHTML = `<div class="kpi"><span>Total de ${quees} vendidos</span><strong>${num(s.unidades)}</strong>${variacion}</div>
      <div class="kpi"><span>Venta bruta (con IVA)</span><strong>${pesos(s.venta)}</strong></div>
      <div class="kpi"><span>Venta neta (sin IVA)</span><strong>${pesos(s.neta)}</strong><small class="tenue">IVA ${num(p.iva_pct)}%: ${pesos(s.iva)}</small></div>
      <div class="kpi"><span>Costo de mercadería vendida (CMV)</span><strong>${s.con_costos ? pesos(s.cmv) : '—'}</strong>
        <small class="tenue">${s.con_costos ? (s.cmv_pct !== null ? `${pct(s.cmv_pct)} de la venta neta` : '') : 'Sin costos del sistema de producción'}</small></div>
      ${s.con_costos ? `<div class="kpi"><span>Margen bruto</span><strong>${pesos(s.margen)}</strong><small class="tenue">Venta neta − CMV</small></div>` : ''}
      <div class="kpi"><span>Top 3 ${quees} por venta</span><strong>${s.top3_pct !== null ? pct(s.top3_pct) : '—'}</strong><small class="tenue">De la venta total</small></div>`;

    // filtros propios de la pestaña
    const fh = (t) => `${fechaCorta(t.slice(0, 10))} ${t.slice(11, 16)}`;
    const turnoTxt = (t) => `${t.tienda} · ${fh(t.apertura)}${t.cierre ? ' a ' + (t.cierre.slice(0, 10) === t.apertura.slice(0, 10) ? t.cierre.slice(11, 16) : fh(t.cierre)) : ' (abierto)'} · ${t.usuario}`;
    const opcion = (k, n, actual) => `<option value="${esc(k)}" ${String(k) === String(actual ?? '') ? 'selected' : ''}>${esc(n)}</option>`;
    const controles = `<div class="filtros inf-prod-filtros">
      <label>Productos y modificadores<select id="ip-modo">${[['productos', 'Solo productos'], ['todos', 'Productos y modificadores'], ['modificadores', 'Solo modificadores']].map(([k, n]) => opcion(k, n, p.modo)).join('')}</select></label>
      <label>Turno<select id="ip-turno">${opcion('', 'Todos', p.caja_id)}${p.turnos.map((t) => opcion(t.id, turnoTxt(t), p.caja_id)).join('')}</select></label>
      <label>Cantidad<select id="ip-top">${[['5', 'Top 5'], ['10', 'Top 10'], ['20', 'Top 20'], ['todos', 'Todos']].map(([k, n]) => opcion(k, n, f.prodTop)).join('')}</select></label>
      <label>Buscar ${soloMod ? 'modificador' : 'producto'}<input type="search" id="ip-buscar" value="${esc(f.prodBuscar)}" placeholder="Nombre…" autocomplete="off"></label></div>`;

    // listas: búsqueda, orden y cantidad (Top N)
    const txt = f.prodBuscar.trim().toLowerCase();
    const idx = new Map(p.productos.map((x, k) => [x.clave, k])); // puesto en el período (fija el color)
    const filtrados = txt ? p.productos.filter((x) => nombreDe(x).toLowerCase().includes(txt)) : p.productos;
    const ordenar = (lista, k) => [...lista].sort((a, b) => ((b[k] ?? -Infinity) - (a[k] ?? -Infinity)) || (b.unidades - a.unidades));
    const cortar = (lista) => (f.prodTop === 'todos' ? lista : lista.slice(0, Number(f.prodTop)));
    const prodCol = [soloMod ? 'Modificador' : 'Producto', (x) => (x.tipo === 'modificador' ? `${esc(x.nombre)} <small class="tenue">${esc(x.grupo)}</small>` : esc(x.nombre)), false, nombreDe];
    const cantCol = ['Cantidad vendida', (x) => num(x.unidades), true, (x) => x.unidades];
    const ventaCol = ['Venta bruta', (x) => pesos(x.venta), true, (x) => x.venta];
    const netaCol = ['Venta neta', (x) => pesos(x.neta), true, (x) => x.neta];

    // evolución: hasta 8 series con color propio; el resto se junta en «Otros»
    const base = cortar(filtrados);
    const princ = base.slice(0, 8), resto = base.slice(8);
    const usados = new Set(princ.map((x) => idx.get(x.clave)).filter((k) => k < 8));
    const libres = [0, 1, 2, 3, 4, 5, 6, 7].filter((k) => !usados.has(k));
    const series = princ.map((x) => { const k = idx.get(x.clave); return { nombre: nombreDe(x), x, color: SERIES_COLORES[k < 8 ? k : libres.shift()], valores: ev.series[x.clave] || [] }; });
    if (resto.length) {
      series.push({ nombre: `Otros (${resto.length})`, color: COLOR_OTROS, x: { venta: resto.reduce((a, x) => a + x.venta, 0), unidades: resto.reduce((a, x) => a + x.unidades, 0) },
        valores: ev.etiquetas.map((_, k) => resto.reduce((a, x) => a + ((ev.series[x.clave] || [])[k] || 0), 0)) });
    }
    let rango = ev.etiquetas.map((_, k) => k);
    if (ev.escala === 'hora') { // solo las horas con ventas (de la primera a la última)
      const con = rango.filter((k) => series.some((x) => x.valores[k]));
      const h0 = con.length ? Math.min(...con) : 8, h1 = con.length ? Math.max(...con) : 20;
      rango = rango.filter((k) => k >= h0 && k <= h1);
    }
    const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
    const etq = (e) => (ev.escala === 'hora' ? { etiqueta: `${e}:00`, corta: `${e}h` }
      : ev.escala === 'dia' ? { etiqueta: fechaCorta(e), corta: e.slice(8, 10) }
        : { etiqueta: `${MESES[Number(e.slice(5, 7)) - 1]} ${e.slice(0, 4)}`, corta: MESES[Number(e.slice(5, 7)) - 1] });
    const porQue = ev.escala === 'hora' ? 'hora' : ev.escala === 'dia' ? 'día' : 'mes';
    const leyenda = `<div class="gr-leyenda">${series.map((x) => `<div class="gr-ley-fila"><i style="background:${x.color}"></i>
      <span class="gr-ley-nombre">${esc(x.nombre)}</span><span class="n">${pesos(x.x.venta)}</span><span class="n">${num(x.x.unidades)} u</span></div>`).join('')}</div>`;
    const colsUsadas = rango.filter((k) => base.some((x) => (ev.series[x.clave] || [])[k]));
    const tablaEvol = { titulo: `Evolución de ventas por ${porQue} (unidades)`, filas: base, cols: [prodCol,
      ...colsUsadas.map((k) => [etq(ev.etiquetas[k]).etiqueta, (x) => num((ev.series[x.clave] || [])[k] || 0), true, (x) => (ev.series[x.clave] || [])[k] || 0]),
      ['Total', (x) => `<b>${num(x.unidades)}</b>`, true, (x) => x.unidades]] };

    const tablaTop = { titulo: `${soloMod ? 'Modificadores' : 'Productos'} por cantidad de ventas`, filas: cortar(ordenar(filtrados, f.prodOrden)),
      cols: [prodCol, cantCol, ventaCol, netaCol, ['Venta (%)', (x) => pct(x.participacion), true, (x) => p100(x.participacion)]],
      extra: chipsDe('pord', f.prodOrden, [['unidades', 'Por cantidad'], ['venta', 'Por venta']]) };
    const sinCosto = (x) => (x.costo === null ? '<span class="tenue">Sin receta</span>' : '—');
    const tablaRent = { titulo: `Rentabilidad de ${quees}`, filas: cortar(ordenar(filtrados, f.rentOrden)), cols: [prodCol, cantCol, netaCol,
      ['Costo unitario', (x) => (x.costo_unitario === null ? sinCosto(x) : pesos(x.costo_unitario)), true, (x) => x.costo_unitario ?? ''],
      ['CMV (%)',(x) => (x.cmv_pct === null ? sinCosto(x) : pct(x.cmv_pct) + (x.incompleto ? ' <span class="tenue" title="Falta el costo de algún ingrediente">*</span>' : '')),
        true, (x) => (x.costo === null ? 'Sin receta' : p100(x.cmv_pct))],
      ['Costo total', (x) => (x.costo === null ? sinCosto(x) : pesos(x.costo)), true, (x) => x.costo ?? ''],
      ['Margen ($)', (x) => (x.margen === null ? '—' : pesos(x.margen)), true, (x) => x.margen ?? ''],
      ['Markup (%)', (x) => (x.markup === null ? '—' : pct(x.markup)), true, (x) => p100(x.markup)]] };
    const notaCostos = !s.con_costos
      ? 'Todavía no hay costos: conecta el sistema de producción (Configuración → Conexión) para calcular el CMV.'
      : `Costo según las recetas de venta y los costos del sistema de producción${s.costos_al ? ` (al ${fechaCorta(s.costos_al.slice(0, 10))} ${s.costos_al.slice(11, 16)})` : ''}.
         Los costos van sin IVA, así que se comparan con la venta neta (sin IVA ${num(p.iva_pct)}%): CMV % = costo ÷ venta neta; margen = venta neta − costo; markup = margen ÷ costo.
         El costo unitario es el costo de la receta de cada producto (más lo que consume la opción elegida).${s.sin_receta ? ` ${s.sin_receta === 1 ? 'Uno no tiene receta' : `${num(s.sin_receta)} no tienen receta`}: no muestra${s.sin_receta === 1 ? '' : 'n'} costo ni margen.` : ''}${s.costo_incompleto ? ' * Falta el costo de algún ingrediente.' : ''}`;
    tablaRent.extra = `<p class="tenue chico">${notaCostos}${s.costos_aviso ? ` <b>${esc(s.costos_aviso)}</b>` : ''}</p>` +
      chipsDe('rord', f.rentOrden, [['unidades', 'Por cantidad'], ['venta', 'Por venta'], ['margen', 'Por margen'], ['cmv_pct', 'Mayor CMV %'], ['markup', 'Mayor markup']]);

    const catCols = (nombre, fn, csv) => [[nombre, fn, false, csv], ['Unidades', (c) => num(c.unidades), true, (c) => c.unidades],
      ['Venta bruta', (c) => pesos(c.venta), true, (c) => c.venta], ['Venta neta', (c) => pesos(c.neta), true, (c) => c.neta],
      ['Venta (%)', (c) => pct(c.participacion), true, (c) => p100(c.participacion)]];
    const tablaCat = { titulo: 'Ventas por categoría', filas: p.categorias, cols: catCols('Categoría', (c) => esc(c.nombre), (c) => c.nombre) };
    const tablaSub = { titulo: 'Ventas por subcategoría', filas: p.subcategorias,
      cols: catCols('Subcategoría', (c) => `${esc(c.nombre)} <small class="tenue">${esc(c.categoria)}</small>`, (c) => `${c.categoria} › ${c.nombre}`) };
    const barrasCat = (lista, nombre) => (lista.length ? barrasH(cortar(lista).map((c) => ({ etiqueta: nombre(c), valor: c.venta,
      texto: `${pesos(c.venta)} <b>${pct(c.participacion)}</b>`, tip: `${nombre(c)}: ${pesos(c.venta)} · ${pct(c.participacion)} de la venta · ${num(c.unidades)} u` })))
      : '<p class="tenue">No hay ventas de productos en subcategorías.</p>');

    tablas = [tablaTop, tablaEvol, tablaCat, tablaSub, tablaRent];
    const vistaEvol = chipsDe('pvista', f.prodVista, [['grafico', 'Gráfico'], ['tabla', 'Tabla']]);
    $('#inf-cuerpo').innerHTML = `${controles}
      ${p.modo === 'todos' ? '<p class="tenue chico">El precio extra de cada opción (ej. leche vegetal) y lo que consume pasan a su propia línea, como modificador.</p>' : ''}
      ${tablaInforme(tablaTop)}
      ${f.prodVista === 'tabla' ? tablaInforme({ ...tablaEvol, extra: vistaEvol })
        : graf(`Evolución de ventas por ${porQue}`, `${columnasApiladas(rango.map((k) => etq(ev.etiquetas[k])), series.map((x) => ({ ...x, valores: rango.map((k) => x.valores[k] || 0) })))}${leyenda}`,
          `${vistaEvol}<p class="tenue chico">Unidades vendidas por ${porQue}${resto.length ? '; los 8 primeros con su color y el resto junto en «Otros»' : ''}.</p>`)}
      <div class="inf-grilla">${graf('Ventas por categoría', barrasCat(p.categorias, (c) => c.nombre))}
        ${graf('Ventas por subcategoría', barrasCat(p.subcategorias, (c) => c.nombre))}</div>
      ${tablaInforme(tablaRent)}
      ${tablaInforme(tablaCat)}${p.subcategorias.length ? tablaInforme(tablaSub) : ''}`;

    $('#ip-modo').onchange = (e) => { f.prodModo = e.target.value; cargarProductos(); };
    $('#ip-turno').onchange = (e) => { f.prodCaja = e.target.value; cargarProductos(); };
    $('#ip-top').onchange = (e) => { f.prodTop = e.target.value; pintarProductos(); };
    const buscar = $('#ip-buscar');
    buscar.oninput = () => {
      clearTimeout(tBuscar);
      tBuscar = setTimeout(() => {
        f.prodBuscar = buscar.value; pintarProductos();
        const b = $('#ip-buscar'); if (b) { b.focus(); b.setSelectionRange(b.value.length, b.value.length); }
      }, 250);
    };
  };

  let periodoAnt = '';
  const cargar = async () => {
    marcarRango();
    const periodo = JSON.stringify([f.desde, f.hasta, f.tienda_id]);
    if (periodoAnt && periodo !== periodoAnt) f.prodCaja = ''; // el turno elegido es de otro período o tienda
    periodoAnt = periodo;
    $('#inf-cuerpo').innerHTML = '<div class="tarjeta vacio">Cargando…</div>';
    try {
      r = await api('informes/gestion?' + new URLSearchParams(Object.entries({ desde: f.desde, hasta: f.hasta, tienda_id: f.tienda_id, categoria_id: f.categoria_id }).filter(([, x]) => x)));
    } catch (e) {
      if (f.categoria_id) { f.categoria_id = ''; aviso(e.message, true); return cargar(); } // ej. la categoría ya no existe
      r = null; $('#inf-cuerpo').innerHTML = `<div class="tarjeta error">${esc(e.message)}</div>`; return;
    }
    if (v.isConnected) pintar();
  };
  const fecha = (k, x) => { f[k] = x || S.hoy; if (f.hasta < f.desde) [f.desde, f.hasta] = [f.hasta, f.desde]; $('#inf-desde').value = f.desde; $('#inf-hasta').value = f.hasta; cargar(); };
  $('#inf-desde').onchange = (e) => fecha('desde', e.target.value);
  $('#inf-hasta').onchange = (e) => fecha('hasta', e.target.value);
  if (esAdmin()) $('#inf-tienda').onchange = (e) => { f.tienda_id = e.target.value; cargar(); };
  $('#inf-categoria').onchange = (e) => { f.categoria_id = e.target.value; cargar(); };
  $('#inf-rangos').onclick = (e) => {
    const b = e.target.closest('[data-rango]'); if (!b) return;
    [f.desde, f.hasta] = rangos[b.dataset.rango](); $('#inf-desde').value = f.desde; $('#inf-hasta').value = f.hasta; cargar();
  };
  $('#inf-pestanas').onclick = (e) => {
    const b = e.target.closest('[data-pestana]'); if (!b) return;
    f.pestana = b.dataset.pestana; $$('#inf-pestanas .chip', v).forEach((x) => x.classList.toggle('activo', x === b)); pintar();
  };
  $('#inf-cuerpo').onclick = (e) => {
    const b = e.target.closest('[data-orden],[data-pord],[data-rord],[data-pvista]'); if (!b) return;
    if (b.dataset.orden) { f.orden = b.dataset.orden; pintar(); return; }
    if (b.dataset.pord) f.prodOrden = b.dataset.pord;
    if (b.dataset.rord) f.rentOrden = b.dataset.rord;
    if (b.dataset.pvista) f.prodVista = b.dataset.pvista;
    if (rp) pintarProductos();
  };
  // detalle al pasar el mouse (o tocar) una barra
  const tip = $('#inf-tip');
  v.addEventListener('pointermove', (e) => {
    const el = e.target.closest('[data-tip]');
    if (!el) { tip.hidden = true; return; }
    tip.textContent = el.dataset.tip; tip.hidden = false;
    const x = Math.min(e.clientX + 14, window.innerWidth - tip.offsetWidth - 8);
    tip.style.left = Math.max(8, x) + 'px'; tip.style.top = (e.clientY + 16) + 'px';
  });
  v.addEventListener('pointerleave', () => { tip.hidden = true; });
  $('#inf-csv').onclick = () => {
    if (!r) return;
    const nombre = PESTANAS_INF.find(([k]) => k === f.pestana)[1].toLowerCase().replace(/[^a-z0-9ñáéíóú]+/g, '-');
    csvInforme(tablas, `informe-${nombre}-${r.desde}${r.hasta !== r.desde ? '_' + r.hasta : ''}.csv`);
  };
  $('#inf-imprimir').onclick = () => window.print();
  await cargar();
}

/* ------------------------------------------------------------ caja */
async function vistaCaja(v) {
  if (!S.fechaCajas) S.fechaCajas = S.hoy;
  // Abrir y cerrar caja necesita conexión: aquí no se usa la copia guardada en el equipo
  if (S.tiendaPedido) S.caja = (await api('caja?tienda_id=' + S.tiendaPedido)).caja;
  cacheGuardar('caja_' + S.tiendaPedido, { caja: S.caja });
  if (!v.isConnected) return;
  const c = S.caja;
  v.innerHTML = `<div class="cabecera"><div><h1>Caja</h1><p>${c ? `Abierta por ${esc(c.abierta_por_nombre)} a las ${hora(c.apertura)}` : 'Abre la caja al comenzar el turno y ciérrala al terminar.'}</p></div>
      ${selectorTienda('cj-tienda')}</div>
    <div id="cj-actual"></div>
    <div class="cabecera" style="margin-top:20px"><h1 style="font-size:18px">Turnos del día</h1>
      <div class="filtros" style="margin:0"><label>Fecha<input type="date" id="cj-fecha" value="${esc(S.fechaCajas)}" max="${esc(S.hoy)}"></label></div></div>
    <div id="cj-historial"></div>`;
  alCambiarTienda($('#cj-tienda', v), () => vistaCaja(v));
  $('#cj-fecha', v).onchange = (e) => { S.fechaCajas = e.target.value || S.hoy; cargarHistorialCajas(); };
  const actual = $('#cj-actual', v);
  if (!S.tiendaPedido) {
    actual.innerHTML = '<div class="tarjeta vacio">Primero crea una tienda.</div>';
  } else if (!c && !puede('caja.agregar')) {
    actual.innerHTML = '<div class="tarjeta vacio">La caja está cerrada. Tu perfil no permite abrirla.</div>';
  } else if (!c) {
    actual.innerHTML = `<div class="tarjeta" style="max-width:460px"><h2>La caja está cerrada</h2>
      <form id="f-abrir" class="campos">
        <label class="campo todo"><span>Fondo inicial en efectivo ($)</span><input name="fondo" inputmode="numeric" placeholder="0" autocomplete="off"><small>El sencillo con que parte la caja.</small></label>
        <button class="btn primario grande campo todo" type="submit">Abrir caja</button>
        <div class="error campo todo" hidden></div></form></div>`;
    $('#f-abrir').onsubmit = async (e) => {
      e.preventDefault();
      try {
        await api('caja/abrir', { body: { tienda_id: S.tiendaPedido, fondo_inicial: entero(e.target.fondo.value) } });
        aviso('Caja abierta.');
        vistaCaja(v);
      } catch (ex) { $('#f-abrir .error').textContent = ex.message; $('#f-abrir .error').hidden = false; }
    };
  } else {
    const r = c.resumen;
    actual.innerHTML = `<div class="kpis">
        <div class="kpi"><span>Ventas del turno</span><strong>${r.pedidos}</strong></div>
        <div class="kpi"><span>Total cobrado</span><strong>${pesos(r.total)}</strong></div>
        <div class="kpi"><span>Fondo inicial</span><strong>${pesos(c.fondo_inicial)}</strong></div>
        <div class="kpi"><span>Anulados</span><strong>${r.anulados}</strong><small class="tenue">${pesos(r.total_anulado)}</small></div>
        ${r.propinas ? `<div class="kpi"><span>Propinas (incluidas en los medios)</span><strong>${pesos(r.propinas)}</strong></div>` : ''}
        ${r.a_cuenta ? `<div class="kpi"><span>Vendido a cuenta (por cobrar)</span><strong>${pesos(r.a_cuenta)}</strong></div>` : ''}
        ${r.pagos_cuenta ? `<div class="kpi"><span>Cobrado de cuentas de clientes</span><strong>${pesos(r.pagos_cuenta)}</strong></div>` : ''}</div>
      <div class="tarjeta"><h2>Lo que debería haber por medio de pago</h2>
        ${tablaMedios(r.medios, null)}
        ${puede('caja.modificar') ? '<div class="modal-pie"><button class="btn primario grande" style="width:auto" id="b-cerrar-caja">Cerrar caja</button></div>' : ''}</div>`;
    if ($('#b-cerrar-caja')) $('#b-cerrar-caja').onclick = () => cerrarCaja(c, v);
  }
  cargarHistorialCajas();
}

function tablaMedios(medios, cierre) {
  const filasH = (cierre || medios).map((m) => {
    const dif = cierre ? m.contado - m.esperado : null;
    return `<tr><td>${esc(m.nombre)}</td><td class="n">${pesos(m.ventas)}</td><td class="n"><b>${pesos(m.esperado)}</b></td>
      ${cierre ? `<td class="n">${pesos(m.contado)}</td><td class="n ${dif < 0 ? 'neg' : dif > 0 ? 'pos' : ''}">${dif === 0 ? 'Cuadra' : pesos(dif)}</td>` : ''}</tr>`;
  }).join('');
  return `<div class="tabla-marco"><table><thead><tr><th>Medio</th><th class="n">Ventas</th><th class="n">Esperado</th>
    ${cierre ? '<th class="n">Contado</th><th class="n">Diferencia</th>' : ''}</tr></thead><tbody>${filasH}</tbody></table></div>
    <p class="nota" style="margin-top:6px">En efectivo, lo esperado incluye el fondo inicial. Los pedidos anulados no suman.
      Las ventas a cuenta no son dinero en caja; lo cobrado de cuentas de clientes sí suma en su medio de pago.</p>`;
}

function cerrarCaja(c, v) {
  const medios = c.resumen.medios;
  const f = modal('Cerrar caja', `<form>
    <p class="nota">Cuenta el efectivo de la caja y anota el total de cada medio (por ejemplo, el cierre del terminal de tarjetas).</p>
    <div class="tabla-marco"><table><thead><tr><th>Medio</th><th class="n">Esperado</th><th>Contado</th><th class="n">Diferencia</th></tr></thead><tbody>
    ${medios.map((m) => `<tr><td>${esc(m.nombre)}</td><td class="n">${pesos(m.esperado)}</td>
      <td><input inputmode="numeric" data-contado="${m.medio_id}" data-esperado="${m.esperado}" value="${m.efectivo ? '' : m.esperado}" placeholder="$" style="min-width:110px" required></td>
      <td class="n" data-dif="${m.medio_id}"></td></tr>`).join('')}
    </tbody></table></div>
    <label class="campo" style="margin-top:12px"><span>Observación (opcional)</span><input name="observacion" maxlength="300"></label>
    ${pieForm('Cerrar caja')}</form>`, null, true);
  const recalcular = () => $$('[data-contado]', f).forEach((inp) => {
    const celda = $(`[data-dif="${inp.dataset.contado}"]`, f);
    if (inp.value === '') { celda.textContent = ''; return; }
    const dif = entero(inp.value) - Number(inp.dataset.esperado);
    celda.className = 'n ' + (dif < 0 ? 'neg' : dif > 0 ? 'pos' : '');
    celda.textContent = dif === 0 ? 'Cuadra' : pesos(dif);
  });
  $$('[data-contado]', f).forEach((inp) => inp.oninput = recalcular);
  recalcular();
  formulario(f, async (d) => {
    const contado = {};
    $$('[data-contado]', f).forEach((inp) => { contado[inp.dataset.contado] = inp.value === '' ? '' : entero(inp.value); });
    const cerrada = await api(`caja/${c.id}/cerrar`, { body: { contado, observacion: d.observacion } });
    setTimeout(() => { verCierre(cerrada); vistaCaja(v); }, 0);
  });
}

function verCierre(c) {
  const f = modal(`Cierre de caja · ${c.tienda}`, `<p class="tenue">Abrió ${esc(c.abierta_por_nombre)} ${fechaCorta(c.apertura)} ${hora(c.apertura)} · Cerró ${esc(c.cerrada_por_nombre || '')} ${hora(c.cierre)}</p>
    <p>Ventas: <b>${c.resumen.pedidos}</b> por <b>${pesos(c.resumen.total)}</b> · Anulados: ${c.resumen.anulados} · Fondo inicial: ${pesos(c.fondo_inicial)}</p>
    ${tablaMedios(c.resumen.medios, c.cierre_detalle)}
    ${c.observacion ? `<p class="nota">Observación: ${esc(c.observacion)}</p>` : ''}
    <div class="modal-pie"><button type="button" class="btn" id="b-imp-cierre">Imprimir cierre</button><button type="button" class="btn primario" data-cerrar>Listo</button></div>`, null, true);
  $('#b-imp-cierre', f).onclick = () => imprimirCierre(c);
}

function imprimirCierre(c) {
  const totalDif = c.cierre_detalle.reduce((s, m) => s + m.contado - m.esperado, 0);
  imprimirHTML(`<h1>CIERRE DE CAJA</h1><p class="c">${esc(c.tienda)}</p><hr>
    <p>Apertura: ${fechaCorta(c.apertura)} ${hora(c.apertura)} (${esc(c.abierta_por_nombre)})<br>
    Cierre: ${fechaCorta(c.cierre)} ${hora(c.cierre)} (${esc(c.cerrada_por_nombre || '')})<br>
    Fondo inicial: ${pesos(c.fondo_inicial)}<br>Ventas: ${c.resumen.pedidos} · ${pesos(c.resumen.total)}<br>Anulados: ${c.resumen.anulados} · ${pesos(c.resumen.total_anulado)}</p><hr>
    <table>${c.cierre_detalle.map((m) => `<tr><td colspan="2"><b>${esc(m.nombre)}</b></td></tr>
      <tr><td>&nbsp;Esperado</td><td style="text-align:right">${pesos(m.esperado)}</td></tr>
      <tr><td>&nbsp;Contado</td><td style="text-align:right">${pesos(m.contado)}</td></tr>
      <tr><td>&nbsp;Diferencia</td><td style="text-align:right">${pesos(m.contado - m.esperado)}</td></tr>`).join('')}</table><hr>
    <table><tr class="total"><td>DIFERENCIA TOTAL</td><td style="text-align:right">${pesos(totalDif)}</td></tr></table>
    ${c.observacion ? `<hr>Obs: ${esc(c.observacion)}` : ''}<hr><p class="c"><br><br>____________________<br>Firma</p>`);
}

async function cargarHistorialCajas() {
  const cont = $('#cj-historial');
  if (!cont) return;
  const qs = new URLSearchParams({ fecha: S.fechaCajas });
  if (esAdmin() && S.tiendaPedido) qs.set('tienda_id', S.tiendaPedido);
  let cajas;
  try { cajas = await api('cajas?' + qs); } catch (e) { aviso(e.message, true); return; }
  if (!$('#cj-historial')) return;
  cont.innerHTML = `<div class="tarjeta"><div class="tabla-marco"><table><thead><tr><th>Apertura</th><th>Cierre</th><th>Abrió / cerró</th>
    <th class="n">Ventas</th><th class="n">Total</th><th class="n">Diferencia</th><th></th></tr></thead><tbody>
    ${cajas.length ? cajas.map((c) => {
      const dif = c.cierre_detalle.reduce((s, m) => s + m.contado - m.esperado, 0);
      return `<tr><td>${fechaCorta(c.apertura)} ${hora(c.apertura)}</td><td>${c.estado === 'ABIERTA' ? '<span class="etq PENDIENTE">Abierta</span>' : hora(c.cierre)}</td>
        <td>${esc(c.abierta_por_nombre)}${c.cerrada_por_nombre ? ' / ' + esc(c.cerrada_por_nombre) : ''}</td>
        <td class="n">${c.resumen.pedidos}</td><td class="n">${pesos(c.resumen.total)}</td>
        <td class="n ${dif < 0 ? 'neg' : dif > 0 ? 'pos' : ''}">${c.estado === 'CERRADA' ? (dif === 0 ? 'Cuadra' : pesos(dif)) : ''}</td>
        <td class="n">${c.estado === 'CERRADA' ? `<button class="btn" data-cierre="${c.id}">Ver</button>` : ''}</td></tr>`;
    }).join('') : '<tr><td colspan="7" class="vacio">No hay turnos en esta fecha.</td></tr>'}
    </tbody></table></div></div>`;
  $$('[data-cierre]', cont).forEach((b) => b.onclick = () => verCierre(cajas.find((c) => c.id === Number(b.dataset.cierre))));
}

/* ------------------------------------------------------------ monitor de cocina */
const leerTs = (ts) => { const [f, h] = ts.split(' '); const [a, m, d] = f.split('-').map(Number); const [hh, mm, ss] = h.split(':').map(Number); return new Date(a, m - 1, d, hh, mm, ss).getTime(); };

function pitido() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    [0, 0.25].forEach((t) => {
      const o = ctx.createOscillator(); const g = ctx.createGain();
      o.frequency.value = 880; g.gain.value = 0.15;
      o.connect(g); g.connect(ctx.destination);
      o.start(ctx.currentTime + t); o.stop(ctx.currentTime + t + 0.15);
    });
  } catch (e) { /* sin sonido */ }
}

async function vistaCocina(v) {
  S.cocinaVistos = null;
  S.sonido = leerLocal('pos_sonido', true);
  v.innerHTML = `<div class="cabecera"><div><h1>Monitor de cocina</h1><p id="ck-info">Cargando…</p></div>
      <div class="acciones">${selectorTienda('ck-tienda')}
        <button class="btn" id="ck-sonido"></button><button class="btn" id="ck-pantalla">Pantalla completa</button></div></div>
    <div class="cocina" id="ck-columnas"></div>`;
  alCambiarTienda($('#ck-tienda', v), () => { S.cocinaVistos = null; cargarCocina(); });
  const pintarSonido = () => { $('#ck-sonido').textContent = S.sonido ? '🔔 Sonido activado' : '🔕 Sin sonido'; };
  $('#ck-sonido').onclick = () => { S.sonido = !S.sonido; guardarLocal('pos_sonido', S.sonido); pintarSonido(); if (S.sonido) pitido(); };
  pintarSonido();
  $('#ck-pantalla').onclick = () => { try { document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen(); } catch (e) { /* no soportado */ } };
  $('#ck-columnas').onclick = async (e) => {
    const bi = e.target.closest('[data-cki]');  // un solo producto del pedido
    const b = bi || e.target.closest('[data-ck]');
    if (!b) return;
    b.disabled = true;
    try {
      if (bi) await api(`pedidos/${bi.dataset.id}/item-estado`, { body: { item_id: Number(bi.dataset.cki), estado: bi.dataset.ckest } });
      else await api(`pedidos/${b.dataset.id}/estado`, { body: { estado: b.dataset.ck } });
    } catch (ex) { aviso(ex.message, true); }
    cargarCocina();
  };
  await cargarCocina();
  if (!v.isConnected) return;
  S.timer = setInterval(() => { if (!document.hidden) cargarCocina(); }, 5000);
}

async function cargarCocina() {
  if (!$('#ck-columnas')) return;
  if (esAdmin() && !S.tiendaPedido) { $('#ck-columnas').innerHTML = '<div class="tarjeta vacio">Primero crea una tienda.</div>'; return; }
  let r;
  try { r = await api('cocina' + (esAdmin() ? '?tienda_id=' + S.tiendaPedido : '')); } catch (e) {
    if ($('#ck-info')) $('#ck-info').textContent = 'Sin conexión: ' + e.message;
    return;
  }
  const cont = $('#ck-columnas');
  if (!cont) return;
  const ahora = leerTs(r.ahora);
  const ids = new Set(r.pedidos.map((p) => p.id));
  if (S.cocinaVistos && S.sonido && r.pedidos.some((p) => p.estado === 'PENDIENTE' && !S.cocinaVistos.has(p.id))) pitido();
  S.cocinaVistos = ids;
  $('#ck-info').textContent = `${r.tienda} · actualizado ${hora(r.ahora)} · se actualiza solo`;
  const columnas = [['PENDIENTE', 'Nuevos'], ['EN_PREPARACION', 'En preparación'], ['LISTO', 'Listos para entregar']];
  cont.innerHTML = columnas.map(([estado, titulo]) => {
    const lista = r.pedidos.filter((p) => p.estado === estado);
    return `<section class="ck-col"><h2>${titulo} <span class="cuenta-chip">${lista.length}</span></h2>
      ${lista.length ? lista.map((p) => tarjetaCocina(p, ahora)).join('') : '<p class="ck-vacio">—</p>'}</section>`;
  }).join('');
}

/* Botones por producto (solo si el pedido tiene más de uno): marcar listo o entregar ese producto sin esperar al resto */
function botonesItemCocina(p, i) {
  if (p.items.length < 2) return '';
  if (i.estado === 'ENTREGADO') return '<span class="ck-item-est">✓ Entregado</span>';
  const b = [];
  if (i.estado === 'LISTO') b.push('<span class="ck-item-est listo">Listo</span>');
  else if (puede('cocina.modificar', 'pedidos.modificar')) b.push(`<button type="button" class="btn mini" data-cki="${i.id}" data-ckest="LISTO" data-id="${p.id}">Listo</button>`);
  if (puede('pedidos.modificar')) b.push(`<button type="button" class="btn mini primario" data-cki="${i.id}" data-ckest="ENTREGADO" data-id="${p.id}">Entregar</button>`);
  return `<div class="ck-item-acc">${b.join('')}</div>`;
}

function tarjetaCocina(p, ahora) {
  const min = Math.max(0, Math.floor((ahora - leerTs(p.creado)) / 60000));
  const nivel = p.estado === 'LISTO' ? '' : min >= 15 ? 'tarde' : min >= 8 ? 'atento' : '';
  const botones = [];
  if (puede('cocina.modificar', 'pedidos.modificar')) {
    if (p.estado === 'PENDIENTE') botones.push(['EN_PREPARACION', 'Empezar', ''], ['LISTO', 'Listo', 'primario']);
    if (p.estado === 'EN_PREPARACION') botones.push(['LISTO', 'Listo', 'primario']);
    if (p.estado === 'LISTO') botones.push(['EN_PREPARACION', 'Volver', '']);
  }
  if (p.estado === 'LISTO' && puede('pedidos.modificar')) botones.push(['ENTREGADO', 'Entregado', 'primario']);
  return `<article class="ck-pedido ${p.estado} ${nivel}">
    <div class="ck-cab"><span class="ck-num">N° ${p.numero}</span><span class="ck-tiempo">${min} min</span></div>
    ${p.cliente ? `<div class="ck-cliente">${esc(p.cliente)}</div>` : ''}
    <ul>${p.items.map((i) => `<li class="ck-item ${p.items.length > 1 ? 'est-' + i.estado : ''}"><div class="ck-item-txt"><b>${i.cantidad}</b> ${esc(i.nombre)}${i.opciones_detalle ? `<strong class="opciones-cocina">${esc(sinPrecioOpciones(i.opciones_detalle))}</strong>` : ''}${i.nota ? `<em>${esc(i.nota)}</em>` : ''}</div>${botonesItemCocina(p, i)}</li>`).join('')}</ul>
    ${p.nota ? `<div class="ck-nota">${esc(p.nota)}</div>` : ''}
    <div class="ck-botones">${botones.map(([e, n, c]) => `<button type="button" class="btn ${c}" data-ck="${e}" data-id="${p.id}">${n}</button>`).join('')}</div>
  </article>`;
}

/* ------------------------------------------------------------ stock de la tienda */
/* Pestañas de Stock: stock actual, movimientos, inventario y transferencias (según los permisos del perfil) */
function subnavStock(actual) {
  const ops = [['stock', 'Stock actual', 'stock.ver'], ['mov', 'Movimientos', 'stock.ver'], ['inventario', 'Inventario', 'inventario.ver'],
    ['recepciones', 'Recepciones', 'transferencias.ver'], ['transferencias', 'Transferencias', 'transferencias.ver'], ['mermas', 'Mermas', 'mermas.ver']].filter(([, , p]) => puede(p));
  if (ops.length < 2) return '';
  return `<div class="chips subnav-stock">${ops.map(([k, n]) => `<button type="button" class="chip ${k === actual ? 'activo' : ''}" data-substock="${k}">${n}</button>`).join('')}</div>`;
}

function activarSubnavStock(v) {
  $$('[data-substock]', v).forEach((b) => b.onclick = () => {
    const k = b.dataset.substock;
    if (k === 'stock' || k === 'mov') {
      S.stockVista = k;
      if (location.hash === '#/stock') enrutar(); else location.hash = '#/stock';
    } else location.hash = '#/' + k;
  });
}

// Entrada "Stock" del menú: abre la primera pestaña que el perfil puede ver
function vistaGrupoStock(v) {
  if (puede('stock.ver')) return vistaStock(v);
  if (puede('inventario.ver')) return vistaInventario(v);
  return puede('transferencias.ver') ? vistaTransferencias(v) : vistaMermas(v);
}

async function vistaStock(v) {
  S.stockFiltro = S.stockFiltro || { q: '', bajo: false };
  S.stockVista = S.stockVista || 'stock';
  const enMov = S.stockVista === 'mov';
  v.innerHTML = `<div class="cabecera"><div><h1>Stock de la tienda</h1><p id="st-info">Consultando el sistema de producción…</p></div>
      <div class="acciones">${selectorTienda('st-tienda')}<button class="btn" id="st-act">Actualizar</button></div></div>
    ${subnavStock(enMov ? 'mov' : 'stock')}
    <div id="st-panel"></div>`;
  alCambiarTienda($('#st-tienda', v), () => vistaStock(v));
  activarSubnavStock(v);
  if (enMov) {
    $('#st-act', v).onclick = () => cargarMovimientos();
    return vistaMovimientos();
  }
  $('#st-panel', v).innerHTML = `<div class="filtros"><label>Categoría<select id="st-cat"><option value="">Todas las categorías</option></select></label>
      <label>Buscar<input id="st-q" type="search" value="${esc(S.stockFiltro.q)}" placeholder="Nombre o código"></label>
      <button type="button" class="chip ${S.stockFiltro.bajo ? 'activo' : ''}" id="st-bajo">Solo bajo mínimo</button></div>
    <div id="st-tabla"></div>`;
  $('#st-act', v).onclick = () => cargarStock();
  $('#st-q', v).oninput = (e) => { S.stockFiltro.q = e.target.value; pintarStock(); };
  $('#st-cat', v).onchange = (e) => { S.stockFiltro.cat = e.target.value; pintarStock(); };
  $('#st-bajo', v).onclick = (e) => { S.stockFiltro.bajo = !S.stockFiltro.bajo; e.target.classList.toggle('activo', S.stockFiltro.bajo); pintarStock(); };
  await cargarStock();
  // en línea con el sistema de producción: se vuelve a consultar cada 15 segundos mientras la pantalla está abierta
  pararTimer();
  S.timer = setInterval(() => { if (!document.hidden && !$('.modal-fondo') && $('#st-tabla')) cargarStock(true); }, 15000);
}

/* ------------------------------------------------------------ historial de movimientos de la tienda */
const TIPOS_MOV = {
  VENTA: ['Venta', ''], RECEPCION_TIENDA: ['Recibido de la central', 'ENTREGADO'], DEVOLUCION_TIENDA: ['Devuelto a la central', 'PENDIENTE'],
  MERMA: ['Merma', 'ANULADO'], INVENTARIO: ['Toma de inventario', 'LISTO'], ANULACION: ['Anulación', 'PENDIENTE'],
  AJUSTE_ADMIN: ['Actualización de stock', 'LISTO'], CONSUMO_INTERNO: ['Consumo interno', ''],
  TRANSFERENCIA_SALIDA: ['Transferencia enviada', ''], TRANSFERENCIA_ENTRADA: ['Transferencia recibida', 'ENTREGADO'],
  ENTRADA_CAMBIO: ['Entrada por cambio de producto', 'ENTREGADO'], SALIDA_CAMBIO: ['Salida por cambio de producto', ''],
  AJUSTE_RECEPCION: ['Corrección de recepción', 'PENDIENTE'],
};
const nombreMov = (t) => (TIPOS_MOV[t] ? TIPOS_MOV[t][0] : String(t || '').replace(/_/g, ' ').toLowerCase().replace(/^./, (c) => c.toUpperCase()));
const fechaISO = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

function vistaMovimientos() {
  const hoyD = new Date(), hace = new Date(Date.now() - 6 * 864e5);
  S.movFiltro = S.movFiltro || { desde: fechaISO(hace), hasta: fechaISO(hoyD), articulo_id: '', tipo: '', sentido: '', q: '' };
  const f = S.movFiltro;
  $('#st-panel').innerHTML = `<form class="filtros" id="mv-f">
      <label>Desde<input type="date" name="desde" value="${f.desde}" required></label>
      <label>Hasta<input type="date" name="hasta" value="${f.hasta}" required></label>
      <label>Artículo<select name="articulo_id"><option value="">Todos</option></select></label>
      <button class="btn primario" type="submit">Ver</button></form>
    <div class="filtros"><label>Categoría<select id="mv-cat"><option value="">Todas las categorías</option></select></label>
      <label>Movimiento<select id="mv-tipo"><option value="">Todos</option></select></label>
      <label>Sentido<select id="mv-sentido"><option value="">Entradas y salidas</option><option value="e" ${f.sentido === 'e' ? 'selected' : ''}>Solo entradas</option><option value="s" ${f.sentido === 's' ? 'selected' : ''}>Solo salidas</option></select></label>
      <label>Buscar<input id="mv-q" type="search" value="${esc(f.q)}" placeholder="Artículo, detalle…"></label></div>
    <div id="mv-tabla"></div>`;
  const form = $('#mv-f');
  form.onsubmit = (e) => {
    e.preventDefault();
    Object.assign(f, { desde: form.desde.value, hasta: form.hasta.value, articulo_id: form.articulo_id.value });
    cargarMovimientos();
  };
  $('#mv-tipo').onchange = (e) => { f.tipo = e.target.value; pintarMovimientos(); };
  $('#mv-sentido').onchange = (e) => { f.sentido = e.target.value; pintarMovimientos(); };
  $('#mv-q').oninput = (e) => { f.q = e.target.value; pintarMovimientos(); };
  // Lista de artículos y sus categorías para los filtros (del stock de la tienda)
  let artsStock = [];
  const llenarArticulos = () => {
    const sel = form.articulo_id;
    if (!sel) return;
    const lista = artsStock.filter((i) => !f.cat || catStock(i) === f.cat);
    sel.innerHTML = '<option value="">Todos</option>' + lista.map((i) => `<option value="${i.articulo_id}" ${String(i.articulo_id) === String(f.articulo_id) ? 'selected' : ''}>${esc(i.nombre)}</option>`).join('');
  };
  $('#mv-cat').onchange = (e) => { f.cat = e.target.value; llenarArticulos(); pintarMovimientos(); };
  api('stock?tienda_id=' + S.tiendaPedido).then((st) => {
    artsStock = st.items;
    S.movCats = new Map(st.items.map((i) => [i.articulo_id, catStock(i)]));
    const cats = [...new Set(st.items.map(catStock))].sort((a, b) => a.localeCompare(b, 'es'));
    if (f.cat && !cats.includes(f.cat)) f.cat = '';
    if ($('#mv-cat')) $('#mv-cat').innerHTML = '<option value="">Todas las categorías</option>' + cats.map((c) => `<option value="${esc(c)}" ${c === f.cat ? 'selected' : ''}>${esc(c)}</option>`).join('');
    llenarArticulos();
    pintarMovimientos();
  }).catch(() => { /* el error se ve al cargar los movimientos */ });
  return cargarMovimientos();
}

async function cargarMovimientos() {
  if (!$('#mv-tabla')) return;
  if (!S.tiendaPedido) { $('#mv-tabla').innerHTML = '<div class="tarjeta vacio">Primero crea una tienda.</div>'; return; }
  const f = S.movFiltro;
  $('#mv-tabla').innerHTML = '<div class="tarjeta vacio">Consultando el sistema de producción…</div>';
  const qs = new URLSearchParams({ tienda_id: S.tiendaPedido, desde: f.desde, hasta: f.hasta });
  if (f.articulo_id) qs.set('articulo_id', f.articulo_id);
  try {
    S.movs = await api('stock/movimientos?' + qs);
  } catch (e) {
    S.movs = null;
    if ($('#st-info')) $('#st-info').textContent = '';
    if ($('#mv-tabla')) $('#mv-tabla').innerHTML = `<div class="tarjeta vacio">${esc(e.message)}</div>`;
    return;
  }
  if (!$('#mv-tabla')) return;
  $('#st-info').textContent = `${S.movs.tienda} · del ${fechaCorta(S.movs.desde)} al ${fechaCorta(S.movs.hasta)} · consultado a las ${hora(S.movs.consultado)}`;
  const tipos = [...new Set(S.movs.movimientos.map((m) => m.tipo))].sort((a, b) => nombreMov(a).localeCompare(nombreMov(b)));
  if (f.tipo && !tipos.includes(f.tipo)) f.tipo = '';
  $('#mv-tipo').innerHTML = '<option value="">Todos</option>' + tipos.map((t) => `<option value="${esc(t)}" ${t === f.tipo ? 'selected' : ''}>${esc(nombreMov(t))}</option>`).join('');
  pintarMovimientos();
}

function pintarMovimientos() {
  const cont = $('#mv-tabla');
  if (!cont || !S.movs) return;
  const f = S.movFiltro, q = sinTildes(f.q.trim());
  const catDe = (m) => (S.movCats && S.movCats.get(m.articulo_id)) || 'Sin categoría';
  const lista = S.movs.movimientos.filter((m) => (!f.cat || !S.movCats || catDe(m) === f.cat) && (!f.tipo || m.tipo === f.tipo)
    && (!f.sentido || (f.sentido === 'e' ? m.cantidad > 0 : m.cantidad < 0))
    && (!q || sinTildes([m.nombre, m.codigo, m.obs, m.referencia, m.otra_tienda, m.usuario, nombreMov(m.tipo)].join(' ')).includes(q)));
  const unArticulo = f.articulo_id && lista.length;
  const entradas = lista.reduce((s, m) => s + (m.cantidad > 0 ? m.cantidad : 0), 0);
  const salidas = lista.reduce((s, m) => s + (m.cantidad < 0 ? -m.cantidad : 0), 0);
  const detalle = (m) => [m.otra_tienda ? (m.cantidad < 0 ? 'hacia ' : 'desde ') + m.otra_tienda : '', m.obs, m.usuario ? 'por ' + m.usuario : '']
    .filter(Boolean).map(esc).join(' · ');
  const conDoc = puede('documentos_stock.ver');
  if (S.movSel && !lista.some((m) => m.id === S.movSel.id)) S.movSel = null;
  cont.innerHTML = `<div class="mv-layout ${S.movSel ? 'con-doc' : ''}"><div class="tarjeta">
    ${unArticulo ? `<div class="acciones" style="margin-bottom:10px"><span class="etq ENTREGADO">Entradas: ${cantidad(entradas)} ${esc(lista[0].unidad)}</span>
      <span class="etq ANULADO">Salidas: ${cantidad(salidas)} ${esc(lista[0].unidad)}</span><span class="etq">Stock actual al ${fechaCorta(S.movs.movimientos[0].fecha)} ${hora(S.movs.movimientos[0].fecha)}: ${cantidad(S.movs.movimientos[0].saldo)} ${esc(lista[0].unidad)}</span></div>` : ''}
    <div class="tabla-marco"><table><thead><tr><th>Fecha</th><th>Artículo</th><th>Movimiento</th><th class="n">Saldo anterior</th><th class="n">Entrada</th><th class="n">Salida</th><th class="n">Stock actual</th><th>Detalle</th></tr></thead><tbody>
    ${lista.length ? lista.map((m, i) => `<tr ${conDoc ? `class="mv-click ${S.movSel && S.movSel.id === m.id ? 'activa' : ''}" data-mi="${i}" tabindex="0" title="Ver el documento"` : ''}><td>${fechaCorta(m.fecha)} ${hora(m.fecha)}</td><td>${esc(m.nombre)}</td>
      <td><span class="etq ${TIPOS_MOV[m.tipo] ? TIPOS_MOV[m.tipo][1] : ''}">${esc(nombreMov(m.tipo))}</span></td>
      <td class="n tenue">${cantidad(m.saldo - m.cantidad)}</td><td class="n pos">${m.cantidad > 0 ? cantidad(m.cantidad) : ''}</td><td class="n neg">${m.cantidad < 0 ? cantidad(-m.cantidad) : ''}</td>
      <td class="n">${cantidad(m.saldo)} <span class="tenue">${esc(m.unidad)}</span></td><td class="tenue">${detalle(m)}</td></tr>`).join('')
      : '<tr><td colspan="8" class="vacio">No hay movimientos con estos filtros.</td></tr>'}
    </tbody></table></div>
    <p class="nota" style="margin-top:8px">${lista.length} de ${S.movs.movimientos.length} movimientos${S.movs.limite ? ' · se muestran los 1000 más recientes: acorta el rango de fechas para ver todo' : ''}.
      Las ventas aparecen cuando se descuentan en el sistema de producción.${conDoc ? ' Toca un movimiento para ver su documento.' : ''}</p></div>
    <aside class="mv-doc" id="mv-doc" ${S.movSel ? '' : 'hidden'} aria-label="Documento del movimiento"></aside></div>`;
  $$('[data-mi]', cont).forEach((tr) => {
    const abrir = () => abrirDocumento(lista[Number(tr.dataset.mi)]);
    tr.onclick = abrir;
    tr.onkeydown = (e) => { if (e.key === 'Enter') abrir(); };
  });
  if (S.movSel) pintarDocumento();
}

/* Panel derecho: documento que originó el movimiento (permiso "Documentos de los movimientos") */
async function abrirDocumento(m) {
  S.movSel = { id: m.id, mov: m, doc: null, error: '' };
  pintarMovimientos(); // marca la fila elegida y abre el panel
  const qs = new URLSearchParams({ tienda_id: S.tiendaPedido, referencia: m.referencia || '' });
  if (m.doc_tipo) qs.set('doc_tipo', m.doc_tipo);
  if (m.doc_id !== null && m.doc_id !== undefined) qs.set('doc_id', m.doc_id);
  const sel = S.movSel;
  try {
    sel.doc = await api('stock/documento?' + qs);
  } catch (e) {
    sel.error = e.message;
  }
  if (S.movSel === sel) pintarDocumento();
}

function pintarDocumento() {
  const panel = $('#mv-doc');
  const sel = S.movSel;
  if (!panel || !sel) return;
  panel.hidden = false;
  const m = sel.mov, d = sel.doc;
  const cab = (titulo) => `<div class="mv-doc-cab"><div><small class="tenue">Documento del movimiento</small><h2>${esc(titulo)}</h2></div>
    <button type="button" class="cerrar-x" data-cerrardoc aria-label="Cerrar documento">×</button></div>
    <p class="nota">${esc(nombreMov(m.tipo))} · ${esc(m.nombre)} · <b class="${m.cantidad < 0 ? 'neg' : 'pos'}">${m.cantidad > 0 ? '+' : ''}${cantidad(m.cantidad)} ${esc(m.unidad)}</b> · ${fechaCorta(m.fecha)} ${hora(m.fecha)}</p>`;
  if (!d) {
    panel.innerHTML = cab(sel.error ? 'Sin documento' : 'Cargando…') + (sel.error ? `<div class="tarjeta vacio">${esc(sel.error)}</div>` : '<div class="espera-doc">Consultando…</div>');
  } else {
    const conRecibido = d.lineas.some((l) => l.recibido !== undefined && l.recibido !== null);
    const conMonto = d.lineas.some((l) => l.monto !== undefined && l.monto !== null);
    const conDif = d.lineas.some((l) => l.diferencia !== undefined && l.diferencia !== null);
    const esEste = (l) => (m.codigo && l.codigo && l.codigo === m.codigo) || sinTildes(l.nombre) === sinTildes(m.nombre);
    const estadoEtq = { ANULADO: 'ANULADO', VIGENTE: 'ENTREGADO', RECIBIDA: 'ENTREGADO', 'EN CAMINO': 'PENDIENTE' }[d.estado] || '';
    panel.innerHTML = cab(d.titulo) + `
      <p>${d.estado ? `<span class="etq ${estadoEtq}">${esc(d.estado.charAt(0) + d.estado.slice(1).toLowerCase())}</span> ` : ''}
        <span class="tenue">${fechaCorta(d.fecha)} ${hora(d.fecha)}${d.origen === 'POS' ? ' · registrado en el POS' : ''}</span></p>
      ${d.campos && d.campos.length ? `<dl class="mv-campos">${d.campos.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>` : ''}
      ${d.obs ? `<p class="nota">${esc(d.obs)}</p>` : ''}
      <div class="tabla-marco"><table class="mv-doc-lineas"><thead><tr><th>Artículo</th><th class="n">Cantidad</th>${conRecibido ? '<th class="n">Recibido</th>' : ''}${conDif ? '<th class="n">Diferencia</th>' : ''}${conMonto ? '<th class="n">Monto</th>' : ''}</tr></thead><tbody>
      ${d.lineas.length ? d.lineas.map((l) => `<tr class="${esEste(l) ? 'resaltada' : ''}"><td>${esc(l.nombre)}${l.codigo ? ` <small class="tenue">${esc(l.codigo)}</small>` : ''}</td>
        <td class="n">${cantidad(l.cantidad)} <span class="tenue">${esc(l.unidad || '')}</span></td>
        ${conRecibido ? `<td class="n">${l.recibido === null || l.recibido === undefined ? '—' : cantidad(l.recibido)}</td>` : ''}
        ${conDif ? `<td class="n ${l.diferencia < 0 ? 'neg' : l.diferencia > 0 ? 'pos' : ''}">${l.diferencia === null || l.diferencia === undefined ? '—' : (l.diferencia > 0 ? '+' : '') + cantidad(l.diferencia)}</td>` : ''}
        ${conMonto ? `<td class="n">${pesos(l.monto || 0)}</td>` : ''}</tr>`).join('') : `<tr><td colspan="5" class="vacio">Sin líneas.</td></tr>`}
      </tbody></table></div>
      <div class="acciones" style="margin-top:10px"><button type="button" class="btn" data-imprimirdoc>Imprimir documento</button></div>
      ${d.nota_lineas ? `<p class="nota" style="margin-top:6px">${esc(d.nota_lineas)}</p>` : ''}
      ${d.lineas_otras_bodegas ? '<p class="nota" style="margin-top:6px">El documento incluye además líneas de otras bodegas, que no se muestran aquí.</p>' : ''}`;
  }
  $('[data-cerrardoc]', panel).onclick = () => { S.movSel = null; pintarMovimientos(); };
  if ($('[data-imprimirdoc]', panel)) $('[data-imprimirdoc]', panel).onclick = () => imprimirDocumento(d);
}

/* Desde la tabla de stock: ver los movimientos de un artículo */
function verMovimientosDe(articuloId) {
  S.movFiltro = Object.assign(S.movFiltro || {}, { articulo_id: String(articuloId), tipo: '', sentido: '', q: '' });
  if (!S.movFiltro.desde) {
    S.movFiltro.desde = fechaISO(new Date(Date.now() - 29 * 864e5));
    S.movFiltro.hasta = fechaISO(new Date());
  }
  S.stockVista = 'mov';
  vistaStock($('#vista'));
}

async function cargarStock(silencioso = false) {
  if (!$('#st-tabla')) return;
  if (!S.tiendaPedido) { $('#st-tabla').innerHTML = '<div class="tarjeta vacio">Primero crea una tienda.</div>'; return; }
  try {
    S.stock = await api('stock?tienda_id=' + S.tiendaPedido);
  } catch (e) {
    if (silencioso && S.stock) { // la actualización automática falló: se deja lo último que se vio
      if ($('#st-info')) $('#st-info').innerHTML = `${esc(S.stock.tienda)} · consultado a las ${hora(S.stock.consultado)} · <b class="neg">sin respuesta del sistema, se reintenta en 15 s</b>`;
      return;
    }
    S.stock = null;
    if ($('#st-info')) $('#st-info').textContent = '';
    if ($('#st-tabla')) $('#st-tabla').innerHTML = `<div class="tarjeta vacio">${esc(e.message)}</div>`;
    return;
  }
  if (!$('#st-tabla')) return;
  $('#st-info').innerHTML = `${esc(S.stock.tienda)} · consultado a las ${hora(S.stock.consultado)} (se actualiza cada 15 s)` +
    (S.stock.envios_pendientes ? ` · <b class="neg">${S.stock.envios_pendientes} venta(s) aún sin descontar en el sistema</b>` : '');
  pintarStock();
}

const bajoMinimo = (i) => i.cantidad <= 0 || (i.stock_minimo > 0 && i.cantidad <= i.stock_minimo);
// insumo de punto de venta con unidad de receta distinta (ej. café: stock en kg, se ve en g como en las recetas y el inventario)
const conReceta = (i) => i.factor_receta && i.factor_receta !== 1 && i.cantidad_receta !== undefined;
const catStock = (i) => i.categoria || 'Sin categoría';
// <option> de las categorías de una lista de artículos (las del sistema de producción, incluidas las de los productos P)
function opcionesCategoria(items, actual) {
  const cats = [...new Set(items.map(catStock))].sort((a, b) => a.localeCompare(b, 'es'));
  return '<option value="">Todas las categorías</option>' + cats.map((c) => `<option value="${esc(c)}" ${c === actual ? 'selected' : ''}>${esc(c)} (${items.filter((i) => catStock(i) === c).length})</option>`).join('');
}

function pintarStock() {
  const cont = $('#st-tabla');
  if (!cont || !S.stock) return;
  // Stock actual muestra los insumos de la tienda: los productos (P) del sistema de producción, los insumos de punto de venta
  // (IPV) y los desechables (IDA). Los productos del POS (lista de precios) no tienen stock propio: descuentan estos insumos.
  const ingredientes = S.stock.items;
  const cats = [...new Set(ingredientes.map(catStock))].sort((a, b) => a.localeCompare(b, 'es'));
  if (S.stockFiltro.cat && !cats.includes(S.stockFiltro.cat)) S.stockFiltro.cat = '';
  const sel = $('#st-cat');
  if (sel) {
    sel.innerHTML = '<option value="">Todas las categorías</option>' + cats.map((c) => `<option value="${esc(c)}" ${c === S.stockFiltro.cat ? 'selected' : ''}>${esc(c)} (${ingredientes.filter((i) => catStock(i) === c).length})</option>`).join('');
  }
  const q = sinTildes(S.stockFiltro.q.trim());
  const lista = ingredientes.filter((i) => (!S.stockFiltro.cat || catStock(i) === S.stockFiltro.cat)
    && (!q || sinTildes(i.nombre).includes(q) || sinTildes(i.codigo || '').includes(q)) && (!S.stockFiltro.bajo || bajoMinimo(i)));
  cont.innerHTML = `<div class="tarjeta"><div class="tabla-marco"><table><thead><tr><th>Código</th><th>Artículo</th><th>Categoría</th><th class="n">Stock</th><th>Unidad</th><th class="n">Mínimo</th><th>Estado</th><th></th></tr></thead><tbody>
    ${lista.length ? lista.map((i) => `<tr><td class="tenue">${esc(i.codigo)}</td><td>${esc(i.nombre)}</td><td>${esc(catStock(i))}</td>
      ${conReceta(i) ? `<td class="n"><b class="${i.cantidad < 0 ? 'neg' : ''}">${cantidad(i.cantidad_receta)}</b><br><small class="tenue">${cantidad(i.cantidad)} ${esc(i.unidad)}</small></td><td>${esc(i.unidad_receta)}</td>
      <td class="n tenue">${i.stock_minimo ? `${cantidad(i.stock_minimo * i.factor_receta)} ${esc(i.unidad_receta)}` : ''}</td>`
      : `<td class="n"><b class="${i.cantidad < 0 ? 'neg' : ''}">${cantidad(i.cantidad)}</b></td><td>${esc(i.unidad)}</td>
      <td class="n tenue">${i.stock_minimo ? cantidad(i.stock_minimo) : ''}</td>`}
      <td>${bajoMinimo(i) ? `<span class="etq ${i.cantidad <= 0 ? 'ANULADO' : 'PENDIENTE'}">${i.cantidad <= 0 ? 'Sin stock' : 'Bajo mínimo'}</span>` : ''}</td>
      <td class="n"><button type="button" class="btn" data-movart="${i.articulo_id}">Movimientos</button></td></tr>`).join('')
      : '<tr><td colspan="8" class="vacio">No hay insumos para mostrar.</td></tr>'}
    </tbody></table></div>${ingredientes.length && ingredientes.every((i) => i.categoria === undefined)
      ? '<p class="error" style="margin-top:8px">El sistema de producción todavía no envía las categorías: hay que publicar su versión nueva (GitHub → Render). Mientras tanto, todo aparece como «Sin categoría».</p>' : ''}
    <p class="nota" style="margin-top:8px">${lista.length} de ${ingredientes.length} insumos de la tienda: productos de producción (P), insumos de punto de venta (IPV) y desechables (IDA).</p></div>`;
  $$('[data-movart]', cont).forEach((b) => b.onclick = () => verMovimientosDe(b.dataset.movart));
}

/* ------------------------------------------------------------ toma de inventario */
const puedeConfirmarInv = () => puede('especial.confirmar_inventario');

// Los mismos motivos sugeridos que la toma de inventario del sistema de producción (se puede escribir otro)
const MOTIVOS_TOMA = ['Inventario mensual', 'Inventario semanal', 'Cierre de mes', 'Control aleatorio', 'Recuento por diferencia'];

async function vistaInventario(v) {
  if (!S.tiendaPedido) { v.innerHTML = '<div class="tarjeta vacio">Primero crea una tienda.</div>'; return; }
  const lista = await api('inventarios?tienda_id=' + S.tiendaPedido);
  if (!v.isConnected) return;
  const borrador = lista.find((i) => i.estado === 'BORRADOR');
  if (borrador) return vistaConteo(v, await api('inventarios/' + borrador.id));
  v.innerHTML = `<div class="cabecera"><div><h1>Toma de inventario</h1><p>Cuenta los ingredientes de la tienda; al confirmar, el stock del sistema de producción queda igual a lo contado.</p></div>
      ${selectorTienda('iv-tienda')}</div>
    ${subnavStock('inventario')}
    <div class="tarjeta" style="max-width:520px" ${puede('inventario.agregar') ? '' : 'hidden'}><h2>Nueva toma</h2>
      <form id="f-inv" class="campos">
        <label class="campo todo"><span>Motivo</span><input name="obs" maxlength="300" list="iv-motivos" required autocomplete="off" placeholder="Ej.: Inventario mensual"></label>
        <datalist id="iv-motivos">${MOTIVOS_TOMA.map((m) => `<option value="${esc(m)}">`).join('')}</datalist>
        <label class="campo todo"><span>Comentario (opcional)</span><textarea name="comentario" maxlength="300" rows="2" placeholder="Ej.: se contó con la tienda cerrada; faltó revisar la bodega chica"></textarea></label>
        <button class="btn primario grande campo todo" type="submit">Comenzar a contar</button>
        <div class="error campo todo" hidden></div></form>
      <p class="nota" style="margin-top:8px">Conviene contar con la tienda cerrada o sin ventas, para que el conteo coincida con lo que hay.</p></div>
    <div class="tarjeta"><h2>Tomas anteriores</h2><div class="tabla-marco"><table><thead><tr><th>N°</th><th>Fecha</th><th>Motivo</th><th>Hecha por</th><th>Confirmó</th><th class="n">Contados</th><th class="n">Con diferencia</th><th></th></tr></thead><tbody>
      ${lista.length ? lista.map((i) => `<tr><td><b>${i.folio ? folioTxt(i.folio) : ''}</b></td><td>${fechaCorta(i.enviado || i.creado)} ${hora(i.enviado || i.creado)}</td><td>${esc(i.obs || '')}${i.comentario ? `<br><small class="tenue">${esc(i.comentario)}</small>` : ''}</td><td>${esc(i.creado_por)}</td><td>${esc(i.enviado_por_nombre || '')}</td>
        <td class="n">${i.contados}</td><td class="n">${i.con_diferencia}</td><td class="n"><button class="btn" data-ver="${i.id}">Ver</button></td></tr>`).join('')
        : '<tr><td colspan="8" class="vacio">Aún no hay tomas de inventario.</td></tr>'}
    </tbody></table></div></div>`;
  alCambiarTienda($('#iv-tienda', v), () => vistaInventario(v));
  activarSubnavStock(v);
  $('#f-inv', v).onsubmit = async (e) => {
    e.preventDefault();
    const err = $('#f-inv .error');
    if (!e.target.obs.value.trim()) { err.textContent = 'Indica el motivo de la toma.'; err.hidden = false; return; }
    try {
      vistaConteo(v, await api('inventarios', { body: { tienda_id: S.tiendaPedido, obs: e.target.obs.value.trim(), comentario: e.target.comentario.value.trim() } }));
    } catch (ex) { err.textContent = ex.message; err.hidden = false; }
  };
  $$('[data-ver]', v).forEach((b) => b.onclick = async () => {
    try { verInventario(await api('inventarios/' + b.dataset.ver)); } catch (ex) { aviso(ex.message, true); }
  });
}

function vistaConteo(v, inv) {
  const items = inv.items;
  let mostrarSistema = false, filtro = '', categoria = '', pendientes = new Map(), timer = null;
  const puedeContar = puede('inventario.modificar');
  const puedeDescartar = puede('inventario.eliminar') || (inv.usuario_id === S.yo.id && puedeContar);
  v.innerHTML = `<div class="cabecera"><div><h1>Contando inventario · ${esc(inv.tienda)}</h1>
      <p>Iniciada por ${esc(inv.creado_por)} ${fechaCorta(inv.creado)} ${hora(inv.creado)}${inv.obs ? ' · Motivo: ' + esc(inv.obs) : ''}</p></div>
      <div class="acciones"><button class="btn peligro" id="cn-descartar" ${puedeDescartar ? '' : 'hidden'}>Descartar toma</button></div></div>
    ${subnavStock('inventario')}
    <div class="filtros"><label>Categoría<select id="cn-cat">${opcionesCategoria(items, '')}</select></label>
      <label>Buscar<input id="cn-q" type="search" placeholder="Nombre o código"></label>
      <label class="check-claro"><input type="checkbox" id="cn-sis"> Mostrar stock del sistema</label>
      <span class="etq" id="cn-progreso"></span><span class="tenue-claro" id="cn-guardado"></span></div>
    <div class="tarjeta"><div id="cn-lista"></div></div>
    <div class="tarjeta"><label class="campo cn-comentario"><span>Comentario (opcional)</span><textarea id="cn-com" maxlength="300" rows="2" ${puedeContar ? '' : 'readonly'}
        placeholder="Algo que quieras dejar anotado sobre esta toma">${esc(inv.comentario || '')}</textarea></label></div>
    <div class="tarjeta cn-pie">
      ${puedeConfirmarInv() ? '<button class="btn primario grande" id="cn-confirmar">Revisar y confirmar</button>'
        : '<p class="nota">Lo que cuentas se guarda solo. El encargado confirma la toma para ajustar el stock.</p>'}</div>`;
  activarSubnavStock(v);

  const progreso = () => {
    const n = items.filter((i) => i.conteo !== null && i.conteo !== '').length;
    $('#cn-progreso').textContent = `Contados ${n} de ${items.length}`;
  };
  const guardar = async () => {
    if (!pendientes.size) return;
    const lote = [...pendientes.entries()].map(([articulo_id, conteo]) => ({ articulo_id, conteo }));
    pendientes = new Map();
    try {
      await api('inventarios/' + inv.id, { method: 'PUT', body: { items: lote } });
      if ($('#cn-guardado')) $('#cn-guardado').textContent = 'Guardado ' + new Date().toLocaleTimeString('es-CL', { hour: '2-digit', minute: '2-digit' });
    } catch (e) {
      lote.forEach((x) => { if (!pendientes.has(x.articulo_id)) pendientes.set(x.articulo_id, x.conteo); });
      aviso(e.message, true);
    }
  };
  const pintar = () => {
    const q = sinTildes(filtro.trim());
    const lista = items.filter((i) => (!categoria || catStock(i) === categoria) && (!q || sinTildes(i.nombre).includes(q) || sinTildes(i.codigo).includes(q)));
    $('#cn-lista').innerHTML = lista.length ? lista.map((i) => `<div class="cn-fila ${i.conteo !== null && i.conteo !== '' ? 'hecho' : ''}">
        <div><b>${esc(i.nombre)}</b><small class="tenue">${esc(i.codigo)} · ${esc(catStock(i))}${mostrarSistema ? ` · sistema: ${cantidad(i.stock_sistema)} ${esc(i.unidad)}` : ''}${i.factor_receta && i.factor_receta !== 1 ? ` · cuenta en ${esc(i.unidad)} (1 ${esc(i.unidad_articulo)} = ${cantidad(i.factor_receta)} ${esc(i.unidad)})` : ''}</small></div>
        <label class="cn-input"><input inputmode="decimal" ${puedeContar ? '' : 'readonly'} data-art="${i.articulo_id}" value="${i.conteo === null ? '' : String(i.conteo).replace('.', ',')}" placeholder="—" aria-label="Conteo de ${esc(i.nombre)}"><span>${esc(i.unidad)}</span></label>
      </div>`).join('') : '<p class="vacio">Sin coincidencias.</p>';
    $$('[data-art]', v).forEach((inp) => inp.oninput = () => {
      const it = items.find((x) => x.articulo_id === Number(inp.dataset.art));
      const val = inp.value.trim();
      if (val !== '' && !/^\d+([.,]\d+)?$/.test(val)) { inp.classList.add('invalido'); return; }
      inp.classList.remove('invalido');
      it.conteo = val === '' ? null : Number(val.replace(',', '.'));
      inp.closest('.cn-fila').classList.toggle('hecho', it.conteo !== null);
      pendientes.set(it.articulo_id, it.conteo);
      progreso();
      clearTimeout(timer);
      timer = setTimeout(guardar, 700);
    });
    progreso();
  };
  $('#cn-q', v).oninput = (e) => { filtro = e.target.value; pintar(); };
  $('#cn-cat', v).onchange = (e) => { categoria = e.target.value; pintar(); };
  // el comentario se guarda solo, igual que los conteos
  let timerCom = null;
  const guardarComentario = async () => {
    clearTimeout(timerCom);
    const val = $('#cn-com', v).value.trim();
    if (val === (inv.comentario || '')) return;
    try {
      await api('inventarios/' + inv.id, { method: 'PUT', body: { comentario: val } });
      inv.comentario = val;
      if ($('#cn-guardado')) $('#cn-guardado').textContent = 'Guardado ' + new Date().toLocaleTimeString('es-CL', { hour: '2-digit', minute: '2-digit' });
    } catch (e) { aviso(e.message, true); }
  };
  $('#cn-com', v).oninput = () => { clearTimeout(timerCom); timerCom = setTimeout(guardarComentario, 800); };
  $('#cn-sis', v).onchange = (e) => { mostrarSistema = e.target.checked; pintar(); };
  $('#cn-descartar', v).onclick = async () => {
    if (!confirm('¿Descartar esta toma de inventario? Se pierde lo contado y no se ajusta nada.')) return;
    try { await api(`inventarios/${inv.id}/descartar`, { body: {} }); aviso('Toma descartada.'); vistaInventario(v); } catch (e) { aviso(e.message, true); }
  };
  const conf = $('#cn-confirmar', v);
  if (conf) conf.onclick = async () => {
    clearTimeout(timer);
    await guardar();
    await guardarComentario();
    const contados = items.filter((i) => i.conteo !== null);
    if (!contados.length) { aviso('Ingresa al menos un conteo.', true); return; }
    const difs = contados.filter((i) => Math.abs(i.conteo - i.stock_sistema) > 1e-9);
    const f = modal('Confirmar toma de inventario', `<p>Se ajustarán <b>${contados.length}</b> artículo(s) al conteo. Los no contados no se tocan.</p>
      ${difs.length ? `<p class="nota">Diferencias estimadas (contra el stock al comenzar; el sistema recalcula al confirmar):</p>
        <div class="tabla-marco"><table><thead><tr><th>Artículo</th><th class="n">Sistema</th><th class="n">Contado</th><th class="n">Diferencia</th></tr></thead><tbody>
        ${difs.map((i) => { const d = i.conteo - i.stock_sistema; return `<tr><td>${esc(i.nombre)}</td><td class="n">${cantidad(i.stock_sistema)}</td><td class="n">${cantidad(i.conteo)}</td><td class="n ${d < 0 ? 'neg' : 'pos'}">${d > 0 ? '+' : ''}${cantidad(d)} ${esc(i.unidad)}</td></tr>`; }).join('')}
        </tbody></table></div>` : '<p class="pos">Todo lo contado coincide con el sistema.</p>'}
      <div class="error" hidden></div>
      <div class="modal-pie"><button type="button" class="btn" data-cerrar>Seguir contando</button><button type="button" class="btn primario" id="cn-enviar">Confirmar y ajustar stock</button></div>`, null, true);
    $('#cn-enviar', f).onclick = async (e) => {
      e.target.disabled = true;
      try {
        const r = await api(`inventarios/${inv.id}/enviar`, { body: {} });
        cerrarModal();
        aviso(`Toma de inventario ${folioTxt(r.folio)} confirmada: el stock quedó ajustado.`);
        verInventario(r);
        vistaInventario(v);
      } catch (ex) { $('.error', f).textContent = ex.message; $('.error', f).hidden = false; e.target.disabled = false; }
    };
  };
  pintar();
}

function verInventario(inv) {
  const contados = inv.items.filter((i) => i.conteo !== null);
  const f = modal(`Toma de inventario ${inv.folio ? folioTxt(inv.folio) + ' · ' : ''}${inv.tienda}`, `<p class="tenue">Iniciada por ${esc(inv.creado_por)} ${fechaCorta(inv.creado)} ${hora(inv.creado)}
      ${inv.enviado ? ` · confirmada por ${esc(inv.enviado_por_nombre || '')} ${fechaCorta(inv.enviado)} ${hora(inv.enviado)}` : ''}</p>
    ${inv.obs ? `<p class="nota"><b>Motivo:</b> ${esc(inv.obs)}</p>` : ''}
    ${inv.comentario ? `<p class="nota"><b>Comentario:</b> ${esc(inv.comentario)}</p>` : ''}
    <div class="tabla-marco"><table><thead><tr><th>Artículo</th><th class="n">Sistema</th><th class="n">Contado</th><th class="n">Diferencia</th></tr></thead><tbody>
    ${contados.map((i) => `<tr><td>${esc(i.nombre)} <span class="tenue">${esc(i.unidad)}</span></td><td class="n">${cantidad(i.stock_sistema)}</td><td class="n">${cantidad(i.conteo)}</td>
      <td class="n ${i.diferencia < 0 ? 'neg' : i.diferencia > 0 ? 'pos' : ''}">${i.diferencia === null ? '' : Math.abs(i.diferencia) < 1e-9 ? 'Cuadra' : (i.diferencia > 0 ? '+' : '') + cantidad(i.diferencia)}</td></tr>`).join('')}
    </tbody></table></div>
    <p class="nota" style="margin-top:6px">${contados.length} de ${inv.items.length} artículos contados.</p>
    <div class="modal-pie">${inv.folio ? '<button type="button" class="btn" id="iv-imprimir">Imprimir documento</button>' : ''}<button type="button" class="btn primario" data-cerrar>Cerrar</button></div>`, null, true);
  if ($('#iv-imprimir', f)) $('#iv-imprimir', f).onclick = () => imprimirDesde(`inventarios/${inv.id}/documento`);
}

/* ------------------------------------------------------------ transferencias de insumos entre tiendas
   Origen arma y envía (se descuenta de su stock) → destino recibe lo que llegó (se suma a su stock).
   Mientras no se recibe, el origen puede anularla (el stock vuelve al origen). */
/* Folio correlativo de un documento (traspaso o toma de inventario) */
const folioTxt = (n) => (n ? 'N° ' + String(n).padStart(6, '0') : '(borrador)');

/* Documento con cabecera y detalle, en hoja carta/A4. doc = {titulo, fecha, estado, campos, obs, lineas, nota_lineas} */
function imprimirDocumento(doc) {
  const cols = [['cantidad', 'Cantidad']];
  if (doc.lineas.some((l) => l.sistema !== undefined && l.sistema !== null)) cols.unshift(['sistema', 'Stock sistema']);
  if (doc.lineas.some((l) => l.recibido !== undefined && l.recibido !== null)) cols.push(['recibido', 'Recibido']);
  if (doc.lineas.some((l) => l.diferencia !== undefined && l.diferencia !== null)) cols.push(['diferencia', 'Diferencia']);
  const val = (l, k) => (l[k] === null || l[k] === undefined ? '—' : (k === 'diferencia' && l[k] > 0 ? '+' : '') + cantidad(l[k]));
  $('#imprimir').classList.add('doc-hoja');
  imprimirHTML(`<div class="doc-cab"><div><b>Nata &amp; Schlott</b><br><small>Documento emitido por el POS</small></div>
      <div class="doc-folio"><b>${esc(doc.titulo)}</b><br>${fechaCorta(doc.fecha)} ${hora(doc.fecha)}${doc.estado ? `<br>${esc(doc.estado)}` : ''}</div></div>
    <table class="doc-datos">${(doc.campos || []).map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`).join('')}</table>
    ${doc.obs ? `<p><b>Observación:</b> ${esc(doc.obs)}</p>` : ''}
    <table class="doc-detalle"><thead><tr><th>#</th><th>Código</th><th>Artículo</th><th>Unidad</th>${cols.map(([, t]) => `<th class="n">${t}</th>`).join('')}</tr></thead>
      <tbody>${doc.lineas.map((l, i) => `<tr><td>${i + 1}</td><td>${esc(l.codigo || '')}</td><td>${esc(l.nombre)}</td><td>${esc(l.unidad || '')}</td>
        ${cols.map(([k]) => `<td class="n">${val(l, k)}</td>`).join('')}</tr>`).join('')}</tbody></table>
    <p><small>${doc.lineas.length} línea(s).${doc.nota_lineas ? ' ' + esc(doc.nota_lineas) : ''}</small></p>
    <div class="doc-firmas"><div>Entrega / Responsable</div><div>Recibe / Revisa</div></div>`);
  setTimeout(() => $('#imprimir').classList.remove('doc-hoja'), 2000);
}
async function imprimirDesde(ruta) {
  try { imprimirDocumento(await api(ruta)); } catch (e) { aviso(e.message, true); }
}

const TRF = { BORRADOR: ['Borrador', ''], ENVIADA: ['En camino', 'PENDIENTE'], RECIBIDA: ['Recibida', 'ENTREGADO'], ANULADA: ['Anulada', 'ANULADO'] };
const miTiendaTrf = () => Number(S.tiendaPedido) || null;
const etqTrf = (e) => `<span class="etq ${TRF[e][1]}">${TRF[e][0]}</span>`;

async function vistaTransferencias(v) {
  if (!S.tiendaPedido) { v.innerHTML = '<div class="tarjeta vacio">Primero crea una tienda.</div>'; return; }
  const lista = await api('transferencias?tienda_id=' + S.tiendaPedido);
  if (!v.isConnected) return;
  const yo = miTiendaTrf();
  const porRecibir = lista.filter((t) => t.estado === 'ENVIADA' && t.destino_id === yo);
  v.innerHTML = `<div class="cabecera"><div><h1>Transferencias entre tiendas</h1>
      <p>Envía insumos a otra tienda. Al enviar se descuentan del stock de esta tienda; cuando la otra tienda los recibe, se suman a la suya.</p></div>
      <div class="acciones">${selectorTienda('tr-tienda')}${puede('transferencias.agregar') ? '<button class="btn primario" id="tr-nueva">Nuevo traspaso</button>' : ''}</div></div>
    ${subnavStock('transferencias')}
    ${porRecibir.length ? `<div class="tarjeta aviso-caja"><b>${porRecibir.length} transferencia(s) en camino a esta tienda.</b> Cuando llegue la mercadería, ábrela y presiona <b>Recibir</b>.</div>` : ''}
    <div class="tarjeta"><div class="tabla-marco"><table><thead><tr><th>N°</th><th>Fecha</th><th>Desde</th><th>Hacia</th><th class="n">Artículos</th><th>Estado</th><th></th></tr></thead><tbody>
    ${lista.length ? lista.map((t) => `<tr><td>${t.folio ? '<b>' + folioTxt(t.folio) + '</b>' : '<span class="tenue">Borrador</span>'}</td><td>${fechaCorta(t.enviado || t.creado)} ${hora(t.enviado || t.creado)}</td>
      <td>${t.origen_id === yo ? '<b>Esta tienda</b>' : esc(t.origen)}</td><td>${t.destino_id === yo ? '<b>Esta tienda</b>' : esc(t.destino)}</td>
      <td class="n">${t.lineas}</td><td>${etqTrf(t.estado)}${t.faltantes ? ' <span class="neg">con faltantes</span>' : ''}</td>
      <td class="n"><div class="acciones" style="justify-content:flex-end">
        ${t.estado === 'ENVIADA' && t.destino_id === yo && puede('transferencias.modificar') ? `<button class="btn primario" data-recibir="${t.id}">Recibir</button>` : ''}
        <button class="btn" data-ver="${t.id}">Ver</button></div></td></tr>`).join('')
      : '<tr><td colspan="7" class="vacio">Aún no hay transferencias de esta tienda.</td></tr>'}
    </tbody></table></div></div>`;
  alCambiarTienda($('#tr-tienda', v), () => vistaTransferencias(v));
  activarSubnavStock(v);
  const recargar = () => vistaTransferencias(v);
  if ($('#tr-nueva', v)) $('#tr-nueva', v).onclick = () => formTransferencia(null, recargar);
  $$('[data-ver]', v).forEach((b) => b.onclick = async () => {
    try { verTransferencia(await api('transferencias/' + b.dataset.ver), recargar); } catch (e) { aviso(e.message, true); }
  });
  $$('[data-recibir]', v).forEach((b) => b.onclick = async () => {
    try { recibirTransferencia(await api('transferencias/' + b.dataset.recibir), recargar); } catch (e) { aviso(e.message, true); }
  });
}

/* Armar o editar un borrador: destino, artículos con su stock en el origen y cantidades */
async function formTransferencia(t, luego) {
  const origen = t ? t.origen_id : miTiendaTrf();
  let stock, tiendas;
  try {
    [stock, tiendas] = await Promise.all([api('transferencias/articulos?tienda_id=' + origen), api('transferencias/tiendas')]);
  } catch (e) { aviso(e.message, true); return; }
  const destinos = tiendas.filter((x) => x.id !== origen);
  if (!destinos.length) { aviso('No hay otra tienda vinculada al sistema de producción para enviarle.', true); return; }
  const cant = new Map((t ? t.items : []).map((i) => [i.articulo_id, i.cantidad]));
  let id = t ? t.id : null; // si un envío falla, lo armado queda como borrador y se sigue editando ese
  let filtro = '', soloElegidos = false, categoria = '';
  const f = modal(t ? `Editar traspaso ${folioTxt(t.folio)}` : 'Nuevo traspaso', `<div class="campos">
      <label class="campo"><span>Desde</span><input value="${esc(stock.tienda)}" disabled></label>
      <label class="campo"><span>Hacia</span><select id="tf-destino">${destinos.map((x) => `<option value="${x.id}" ${t && t.destino_id === x.id ? 'selected' : ''}>${esc(x.nombre)}</option>`).join('')}</select></label>
      <label class="campo todo"><span>Observación (opcional)</span><input id="tf-obs" maxlength="300" value="${esc(t ? t.obs : '')}" placeholder="Ej: préstamo por quiebre de stock"></label></div>
    <div class="filtros" style="margin:10px 0"><label>Categoría<select id="tf-cat">${opcionesCategoria(stock.items, '')}</select></label>
      <label>Buscar<input id="tf-q" type="search" placeholder="Nombre o código"></label>
      <button type="button" class="chip" id="tf-elegidos">Solo elegidos</button><span class="etq" id="tf-cuenta"></span></div>
    <div id="tf-lista" class="tf-lista"></div>
    <div class="error" hidden></div>
    <div class="modal-pie"><button type="button" class="btn" data-cerrar>Cancelar</button>
      <button type="button" class="btn" id="tf-guardar">Guardar borrador</button>
      <button type="button" class="btn primario" id="tf-enviar">Enviar ahora</button></div>`, null, true);

  const pintar = () => {
    const q = sinTildes(filtro.trim());
    const lista = stock.items.filter((i) => (!categoria || catStock(i) === categoria)
      && (!q || sinTildes(i.nombre).includes(q) || sinTildes(i.codigo || '').includes(q)) && (!soloElegidos || cant.has(i.articulo_id)));
    $('#tf-lista', f).innerHTML = lista.length ? lista.slice(0, 150).map((i) => {
      const c = cant.get(i.articulo_id);
      return `<div class="cn-fila ${c ? 'hecho' : ''}"><div><b>${esc(i.nombre)}</b>
          <small class="tenue">${esc(i.codigo || '')} · ${esc(catStock(i))} · hay ${cantidad(i.cantidad)} ${esc(i.unidad)}<span class="neg" data-noalc ${c && c > i.cantidad + 1e-9 ? '' : 'hidden'}> · no alcanza</span></small></div>
        <label class="cn-input"><input inputmode="decimal" data-art="${i.articulo_id}" value="${c ? String(c).replace('.', ',') : ''}" placeholder="0" aria-label="Cantidad de ${esc(i.nombre)}"><span>${esc(i.unidad)}</span></label></div>`;
    }).join('') + (lista.length > 150 ? '<p class="nota">Hay más artículos: usa el buscador.</p>' : '') : '<p class="vacio">Sin coincidencias.</p>';
    $$('[data-art]', f).forEach((inp) => inp.oninput = () => {
      const val = inp.value.trim();
      if (val !== '' && !/^\d+([.,]\d+)?$/.test(val)) { inp.classList.add('invalido'); return; }
      inp.classList.remove('invalido');
      const n = val === '' ? 0 : Number(val.replace(',', '.'));
      if (n > 0) cant.set(Number(inp.dataset.art), n); else cant.delete(Number(inp.dataset.art));
      inp.closest('.cn-fila').classList.toggle('hecho', n > 0);
      const hay = (stock.items.find((x) => x.articulo_id === Number(inp.dataset.art)) || {}).cantidad || 0;
      $('[data-noalc]', inp.closest('.cn-fila')).hidden = !(n > hay + 1e-9);
      cuenta();
    });
    cuenta();
  };
  const cuenta = () => { $('#tf-cuenta', f).textContent = `${cant.size} artículo(s) elegido(s)`; };
  $('#tf-q', f).oninput = (e) => { filtro = e.target.value; pintar(); };
  $('#tf-cat', f).onchange = (e) => { categoria = e.target.value; pintar(); };
  $('#tf-elegidos', f).onclick = (e) => { soloElegidos = !soloElegidos; e.target.classList.toggle('activo', soloElegidos); pintar(); };
  const guardar = async (enviar, boton) => {
    const err = $('.error', f);
    err.hidden = true;
    if (!cant.size) { err.textContent = 'Escribe la cantidad de al menos un artículo.'; err.hidden = false; return; }
    const destino = $('#tf-destino', f);
    if (enviar && !confirm(`¿Enviar ${cant.size} artículo(s) a ${destino.options[destino.selectedIndex].text}? Se descuentan ahora del stock de ${stock.tienda}.`)) return;
    const body = { origen_id: origen, destino_id: Number(destino.value), obs: $('#tf-obs', f).value, enviar,
      items: [...cant.entries()].map(([articulo_id, cantidad]) => ({ articulo_id, cantidad })) };
    boton.disabled = true;
    try {
      const r = await api(id ? 'transferencias/' + id : 'transferencias', { method: id ? 'PUT' : 'POST', body });
      cerrarModal();
      aviso(enviar ? `Traspaso ${folioTxt(r.folio)} enviado: el stock ya se descontó.` : 'Borrador guardado.');
      luego();
    } catch (e) {
      const nuevo = e.datos && e.datos.borrador_id;
      if (nuevo) id = nuevo;
      err.textContent = e.message + (enviar && id ? ' Lo armado quedó guardado como borrador: corrige y vuelve a enviar.' : '');
      err.hidden = false;
      boton.disabled = false;
      if (nuevo) luego(); // el borrador aparece en la lista de atrás
    }
  };
  $('#tf-guardar', f).onclick = (e) => guardar(false, e.target);
  $('#tf-enviar', f).onclick = (e) => guardar(true, e.target);
  pintar();
}

function verTransferencia(t, luego) {
  const yo = miTiendaTrf(), admin = esAdmin();
  const esOrigen = admin || t.origen_id === yo, esDestino = admin || t.destino_id === yo;
  const recibida = t.estado === 'RECIBIDA';
  const b = [];
  if (t.estado === 'BORRADOR' && esOrigen && puede('transferencias.agregar')) b.push('<button class="btn peligro" id="vt-descartar">Descartar</button>', '<button class="btn" id="vt-editar">Editar</button>', '<button class="btn primario" id="vt-enviar">Enviar</button>');
  if (t.estado === 'ENVIADA' && esOrigen && puede('transferencias.eliminar')) b.push('<button class="btn peligro" id="vt-anular">Anular</button>');
  if (t.estado === 'ENVIADA' && esDestino && puede('transferencias.modificar')) b.push('<button class="btn primario" id="vt-recibir">Recibir</button>');
  if (t.folio) b.unshift('<button class="btn" id="vt-imprimir">Imprimir documento</button>');
  const f = modal(`Traspaso ${folioTxt(t.folio)}`, `${t.folio ? '' : '<p class="nota">Borrador: recibe su número correlativo al enviarlo.</p>'}<p><b>${esc(t.origen)}</b> → <b>${esc(t.destino)}</b> · ${etqTrf(t.estado)}</p>
    <p class="tenue">Armada por ${esc(t.creado_por)} ${fechaCorta(t.creado)} ${hora(t.creado)}
      ${t.enviado ? ` · enviada por ${esc(t.enviado_por_nombre || '')} ${fechaCorta(t.enviado)} ${hora(t.enviado)}` : ''}
      ${t.recibido ? ` · recibida por ${esc(t.recibido_por_nombre || '')} ${fechaCorta(t.recibido)} ${hora(t.recibido)}` : ''}
      ${t.anulado ? ` · anulada por ${esc(t.anulado_por_nombre || '')} ${fechaCorta(t.anulado)} ${hora(t.anulado)}: ${esc(t.motivo_anulacion)}` : ''}</p>
    ${t.obs ? `<p class="nota">${esc(t.obs)}</p>` : ''}${t.obs_recepcion ? `<p class="nota">Recepción: ${esc(t.obs_recepcion)}</p>` : ''}
    <div class="tabla-marco"><table><thead><tr><th>Artículo</th><th class="n">Enviado</th>${recibida ? '<th class="n">Recibido</th><th class="n">Faltante</th>' : ''}</tr></thead><tbody>
    ${t.items.map((i) => { const falta = recibida ? i.cantidad - (i.recibido || 0) : 0; return `<tr><td>${esc(i.nombre)} <span class="tenue">${esc(i.unidad)}</span></td>
      <td class="n">${cantidad(i.cantidad)}</td>${recibida ? `<td class="n">${cantidad(i.recibido || 0)}</td><td class="n ${falta > 1e-9 ? 'neg' : ''}">${falta > 1e-9 ? cantidad(falta) : '—'}</td>` : ''}</tr>`; }).join('')}
    </tbody></table></div>
    ${t.estado === 'ENVIADA' ? '<p class="nota" style="margin-top:8px">En camino: ya se descontó del origen y se sumará al destino cuando lo reciban.</p>' : ''}
    <div class="error" hidden></div>
    <div class="modal-pie"><button type="button" class="btn" data-cerrar>Cerrar</button>${b.join('')}</div>`, null, true);
  const fallo = (e) => { $('.error', f).textContent = e.message; $('.error', f).hidden = false; };
  const enviar = $('#vt-enviar', f);
  if (enviar) enviar.onclick = async () => {
    if (!confirm(`¿Enviar a ${t.destino}? Se descuenta ahora del stock de ${t.origen}.`)) return;
    enviar.disabled = true;
    try { await api(`transferencias/${t.id}/enviar`, { body: {} }); cerrarModal(); aviso('Transferencia enviada.'); luego(); } catch (e) { fallo(e); enviar.disabled = false; }
  };
  if ($('#vt-editar', f)) $('#vt-editar', f).onclick = () => formTransferencia(t, luego);
  if ($('#vt-imprimir', f)) $('#vt-imprimir', f).onclick = () => imprimirDesde(`transferencias/${t.id}/documento`);
  if ($('#vt-descartar', f)) $('#vt-descartar', f).onclick = async () => {
    if (!confirm(t.folio ? `Este borrador ya tiene el folio ${folioTxt(t.folio)}: no se borra, queda anulado para no saltar números. ¿Continuar?` : '¿Descartar este borrador?')) return;
    try { await api(`transferencias/${t.id}/anular`, { body: {} }); cerrarModal(); aviso(t.folio ? 'Borrador anulado (su folio queda registrado).' : 'Borrador descartado.'); luego(); } catch (e) { fallo(e); }
  };
  if ($('#vt-recibir', f)) $('#vt-recibir', f).onclick = () => recibirTransferencia(t, luego);
  if ($('#vt-anular', f)) $('#vt-anular', f).onclick = () => {
    const g = modal(`Anular traspaso ${folioTxt(t.folio)}`, `<form><p class="nota">El stock vuelve a ${esc(t.origen)}. ${esc(t.destino)} ya no podrá recibirla.</p>
      <label class="campo"><span>Motivo</span><input name="motivo" maxlength="200" required placeholder="Ej: se envió por error"></label>
      ${pieForm('Anular transferencia', 'peligro')}</form>`);
    formulario(g, async (d) => { await api(`transferencias/${t.id}/anular`, { body: d }); aviso('Transferencia anulada: el stock volvió al origen.'); luego(); });
  };
}

function recibirTransferencia(t, luego) {
  const f = modal(`Recibir traspaso ${folioTxt(t.folio)}`, `<p>Desde <b>${esc(t.origen)}</b>. Revisa lo que llegó: si algo llegó en menor cantidad, corrígelo.</p>
    <div class="tf-lista">${t.items.map((i) => `<div class="cn-fila hecho"><div><b>${esc(i.nombre)}</b><small class="tenue">Enviado: ${cantidad(i.cantidad)} ${esc(i.unidad)}</small></div>
      <label class="cn-input"><input inputmode="decimal" data-art="${i.articulo_id}" data-max="${i.cantidad}" value="${String(i.cantidad).replace('.', ',')}" aria-label="Recibido de ${esc(i.nombre)}"><span>${esc(i.unidad)}</span></label></div>`).join('')}</div>
    <label class="campo" style="margin-top:10px"><span>Observación (opcional)</span><input id="rc-obs" maxlength="300" placeholder="Ej: llegó una caja dañada"></label>
    <p class="nota" id="rc-falta"></p>
    <div class="error" hidden></div>
    <div class="modal-pie"><button type="button" class="btn" data-cerrar>Volver</button><button type="button" class="btn primario" id="rc-ok">Confirmar recepción</button></div>`, null, true);
  const leer = () => $$('[data-art]', f).map((inp) => ({ articulo_id: Number(inp.dataset.art), max: Number(inp.dataset.max), txt: inp.value.trim(), inp }));
  const revisar = () => {
    let ok = true, faltan = 0;
    leer().forEach((x) => {
      const n = Number(x.txt.replace(',', '.'));
      const bien = /^\d+([.,]\d+)?$/.test(x.txt) && n <= x.max + 1e-9;
      x.inp.classList.toggle('invalido', !bien);
      if (!bien) ok = false; else if (n < x.max - 1e-9) faltan += 1;
    });
    $('#rc-falta', f).innerHTML = faltan ? `<span class="neg">${faltan} artículo(s) llegaron incompletos: la diferencia queda registrada como faltante.</span>` : '';
    $('#rc-ok', f).disabled = !ok;
  };
  $$('[data-art]', f).forEach((inp) => { inp.oninput = revisar; });
  $('#rc-ok', f).onclick = async (e) => {
    e.target.disabled = true;
    try {
      await api(`transferencias/${t.id}/recibir`, { body: { obs: $('#rc-obs', f).value,
        items: leer().map((x) => ({ articulo_id: x.articulo_id, recibido: Number(x.txt.replace(',', '.')) })) } });
      cerrarModal();
      aviso('Transferencia recibida: el stock de esta tienda ya se actualizó.');
      luego();
    } catch (ex) { $('.error', f).textContent = ex.message; $('.error', f).hidden = false; e.target.disabled = false; }
  };
  revisar();
}

/* ------------------------------------------------------------ recepciones
   Lo que llega a la tienda: guías de despacho de la central (producción) y transferencias de otras tiendas.
   Al recibir, entra al stock lo que llegó; lo que falta vuelve al origen y queda como faltante. */
const nGuia = (id) => 'Guía N° ' + String(id).padStart(6, '0');

async function vistaRecepciones(v) {
  if (!S.tiendaPedido) { v.innerHTML = '<div class="tarjeta vacio">Primero crea una tienda.</div>'; return; }
  const puedeRecibir = puede('transferencias.modificar');
  v.innerHTML = `<div class="cabecera"><div><h1>Recepciones</h1><p id="rp-info">Lo que llega a esta tienda desde la central y desde otras tiendas.</p></div>
      <div class="acciones">${selectorTienda('rp-tienda')}<button class="btn" id="rp-act">Actualizar</button></div></div>
    ${subnavStock('recepciones')}
    <section class="tarjeta"><h2>Despachos de la central</h2><div id="rp-guias"><p class="vacio">Consultando el sistema de producción…</p></div></section>
    <section class="tarjeta"><h2>Transferencias de otras tiendas</h2><div id="rp-trf"><p class="vacio">Cargando…</p></div></section>`;
  alCambiarTienda($('#rp-tienda', v), () => vistaRecepciones(v));
  activarSubnavStock(v);
  const recargar = () => cargar(true);
  const fh = (t) => (t ? `${fechaCorta(t.slice(0, 10))}${t.length > 10 ? ' ' + hora(t) : ''}` : '');

  const pintarGuias = (r) => {
    const cont = $('#rp-guias', v);
    if (!cont) return;
    if (!r.disponible) {
      cont.innerHTML = '<p class="nota">El sistema de producción todavía no tiene la recepción de despachos: hay que publicar su versión nueva (GitHub → Render).</p>';
      return;
    }
    const enCamino = r.guias.filter((g) => g.recepcion === 'EN_CAMINO');
    const recibidas = r.guias.filter((g) => g.recepcion === 'RECIBIDA');
    const faltan = (g) => g.items.filter((i) => i.recibido !== null && i.recibido < i.cantidad - 1e-9).length;
    cont.innerHTML = `${r.recibe_pos ? '' : `<p class="nota">En producción, esta tienda todavía recibe los despachos al momento de despacharlos (entran solos al stock).
        Para recibirlos aquí, actívalo en el sistema de producción: <b>Tiendas → Editar → "Recibe los despachos en el POS"</b>.</p>`}
      ${enCamino.length ? `<div class="aviso-caja" style="margin-bottom:10px"><b>${enCamino.length} guía(s) en camino a esta tienda.</b> Cuando llegue la mercadería, revisa y presiona <b>Recibir</b>.</div>` : ''}
      <div class="tabla-marco"><table><thead><tr><th>Guía</th><th>Fecha</th><th class="n">Artículos</th><th>Estado</th><th>Recibida</th><th></th></tr></thead><tbody>
      ${r.guias.length ? [...enCamino, ...recibidas].map((g) => `<tr><td><b>${nGuia(g.id)}</b>${g.transportista ? `<br><small class="tenue">${esc(g.transportista)}${g.patente ? ' · ' + esc(g.patente) : ''}</small>` : ''}</td>
        <td>${fechaCorta(g.fecha)}</td><td class="n">${g.items.length}</td>
        <td>${g.recepcion === 'EN_CAMINO' ? '<span class="etq PENDIENTE">En camino</span>' : `<span class="etq ENTREGADO">Recibida</span>${faltan(g) ? ' <span class="neg">con faltantes</span>' : ''}`}</td>
        <td>${g.recibido ? `${fh(g.recibido)}${g.recibido_por ? `<br><small class="tenue">${esc(g.recibido_por)}</small>` : ''}` : ''}</td>
        <td class="n"><div class="acciones" style="justify-content:flex-end">
          ${g.recepcion === 'EN_CAMINO' && puedeRecibir ? `<button class="btn primario" data-rguia="${g.id}">Recibir</button>` : ''}
          ${g.recepcion === 'RECIBIDA' && puede('especial.editar_recepciones') ? `<button class="btn" data-eguia="${g.id}">Editar</button>` : ''}
          <button class="btn" data-vguia="${g.id}">Ver</button></div></td></tr>`).join('')
        : '<tr><td colspan="6" class="vacio">No hay guías en camino ni recibidas en los últimos 60 días.</td></tr>'}
      </tbody></table></div>`;
    $$('[data-rguia]', cont).forEach((b) => b.onclick = () => recibirDespacho(r.guias.find((g) => g.id === Number(b.dataset.rguia)), recargar));
    $$('[data-eguia]', cont).forEach((b) => b.onclick = () => editarRecepcion(r.guias.find((g) => g.id === Number(b.dataset.eguia)), recargar));
    $$('[data-vguia]', cont).forEach((b) => b.onclick = () => verDespacho(r.guias.find((g) => g.id === Number(b.dataset.vguia))));
  };

  const pintarTrf = (lista) => {
    const cont = $('#rp-trf', v);
    if (!cont) return;
    const yo = miTiendaTrf();
    const llegan = lista.filter((t) => t.destino_id === yo && ['ENVIADA', 'RECIBIDA'].includes(t.estado));
    const enCamino = llegan.filter((t) => t.estado === 'ENVIADA'), recibidas = llegan.filter((t) => t.estado === 'RECIBIDA').slice(0, 15);
    cont.innerHTML = `${enCamino.length ? `<div class="aviso-caja" style="margin-bottom:10px"><b>${enCamino.length} transferencia(s) en camino a esta tienda.</b></div>` : ''}
      <div class="tabla-marco"><table><thead><tr><th>N°</th><th>Enviada</th><th>Desde</th><th class="n">Artículos</th><th>Estado</th><th></th></tr></thead><tbody>
      ${enCamino.length + recibidas.length ? [...enCamino, ...recibidas].map((t) => `<tr><td><b>${folioTxt(t.folio)}</b></td><td>${fh(t.enviado || t.creado)}</td>
        <td>${esc(t.origen)}</td><td class="n">${t.lineas}</td><td>${etqTrf(t.estado)}${t.faltantes ? ' <span class="neg">con faltantes</span>' : ''}</td>
        <td class="n"><div class="acciones" style="justify-content:flex-end">
          ${t.estado === 'ENVIADA' && puedeRecibir ? `<button class="btn primario" data-rtrf="${t.id}">Recibir</button>` : ''}
          <button class="btn" data-vtrf="${t.id}">Ver</button></div></td></tr>`).join('')
        : '<tr><td colspan="6" class="vacio">No hay transferencias de otras tiendas en camino.</td></tr>'}
      </tbody></table></div>`;
    $$('[data-rtrf]', cont).forEach((b) => b.onclick = async () => {
      try { recibirTransferencia(await api('transferencias/' + b.dataset.rtrf), recargar); } catch (e) { aviso(e.message, true); }
    });
    $$('[data-vtrf]', cont).forEach((b) => b.onclick = async () => {
      try { verTransferencia(await api('transferencias/' + b.dataset.vtrf), recargar); } catch (e) { aviso(e.message, true); }
    });
  };

  // cada sección se carga por separado: si la central no responde, igual se ven las transferencias
  const cargar = async (silencioso = false) => {
    const t = S.tiendaPedido;
    await Promise.all([
      api('despachos?tienda_id=' + t).then(pintarGuias).catch((e) => {
        if (!silencioso || !$('#rp-guias table', v)) { if ($('#rp-guias', v)) $('#rp-guias', v).innerHTML = `<p class="vacio">${esc(e.message)}</p>`; }
      }),
      api('transferencias?tienda_id=' + t).then(pintarTrf).catch((e) => { if ($('#rp-trf', v)) $('#rp-trf', v).innerHTML = `<p class="vacio">${esc(e.message)}</p>`; }),
    ]);
    if ($('#rp-info', v)) $('#rp-info', v).textContent = `Lo que llega a esta tienda desde la central y desde otras tiendas · consultado a las ${new Date().toLocaleTimeString('es-CL', { hour: '2-digit', minute: '2-digit' })} (se actualiza cada 15 s)`;
  };
  $('#rp-act', v).onclick = () => cargar();
  await cargar();
  pararTimer();
  S.timer = setInterval(() => { if (!document.hidden && !$('.modal-fondo') && $('#rp-guias')) cargar(true); }, 15000);
}

/* ------------------------------------------------------------ mermas de la tienda (viven en el sistema de producción) */
async function vistaMermas(v) {
  if (!S.tiendaPedido) { v.innerHTML = '<div class="tarjeta vacio">Primero crea una tienda.</div>'; return; }
  S.mermaRango = S.mermaRango || { desde: fechaISO(new Date(Date.now() - 29 * 864e5)), hasta: fechaISO(new Date()) };
  v.innerHTML = `<div class="cabecera"><div><h1>Mermas</h1><p>Productos, insumos y desechables que se pierden en la tienda (vencidos, rotos, caídos…). Bajan el stock de la tienda en el sistema de producción.</p></div>
      <div class="acciones">${selectorTienda('mm-tienda')}${puede('mermas.agregar') ? '<button class="btn primario" id="mm-nueva">Registrar merma</button>' : ''}</div></div>
    ${subnavStock('mermas')}
    <div class="filtros"><label>Desde<input type="date" id="mm-desde" value="${S.mermaRango.desde}"></label><label>Hasta<input type="date" id="mm-hasta" value="${S.mermaRango.hasta}"></label>
      <button class="btn" id="mm-ver">Ver</button></div>
    <section class="tarjeta" id="mm-lista"><p class="vacio">Consultando el sistema de producción…</p></section>`;
  alCambiarTienda($('#mm-tienda', v), () => vistaMermas(v));
  activarSubnavStock(v);
  let datos = null;
  const cargar = async () => {
    S.mermaRango = { desde: $('#mm-desde', v).value, hasta: $('#mm-hasta', v).value };
    try { datos = await api(`mermas?tienda_id=${S.tiendaPedido}&desde=${S.mermaRango.desde}&hasta=${S.mermaRango.hasta}`); }
    catch (e) { $('#mm-lista', v).innerHTML = `<p class="vacio">${esc(e.message)}</p>`; return; }
    const vig = datos.mermas.filter((x) => x.estado !== 'ANULADO');
    const total = vig.reduce((s, x) => s + (x.valor || 0), 0);
    $('#mm-lista', v).innerHTML = `<div class="tabla-marco"><table><thead><tr><th>Fecha</th><th>Artículo</th><th class="n">Cantidad</th><th>Motivo</th><th>Observación</th><th class="n">Valor a costo</th><th>Estado</th><th></th></tr></thead><tbody>
      ${datos.mermas.length ? datos.mermas.map((x) => `<tr class="${x.estado === 'ANULADO' ? 'tenue' : ''}"><td>${fechaCorta(x.fecha)}</td><td>${esc(x.nombre)} <span class="tenue">${esc(x.codigo)}</span></td>
        <td class="n">${cantidad(x.cantidad)} ${esc(x.unidad)}</td><td>${esc(x.motivo)}</td><td class="tenue">${esc(x.obs || '')}</td><td class="n">${pesos(Math.round(x.valor || 0))}</td>
        <td>${x.estado === 'ANULADO' ? '<span class="etq ANULADO">Anulada</span>' : '<span class="etq ENTREGADO">Vigente</span>'}</td>
        <td class="n">${x.estado !== 'ANULADO' && puede('mermas.eliminar') ? `<button class="btn mini peligro" data-anular="${x.id}">Anular</button>` : ''}</td></tr>`).join('')
        : '<tr><td colspan="8" class="vacio">No hay mermas en estas fechas.</td></tr>'}</tbody></table></div>
      <p class="nota" style="margin-top:8px">${vig.length} merma(s) vigente(s) · valor a costo ${pesos(Math.round(total))}.</p>`;
    $$('[data-anular]', v).forEach((b) => b.onclick = () => {
      const x = datos.mermas.find((m) => m.id === Number(b.dataset.anular));
      const f = modal('Anular merma', `<p>Se anulará la merma de <b>${cantidad(x.cantidad)} ${esc(x.unidad)} de ${esc(x.nombre)}</b> (${esc(x.motivo)}) y el stock vuelve a la tienda.</p>
        <label class="campo"><span>Motivo de la anulación</span><input id="mm-mot" maxlength="200" placeholder="Ej: se registró por error"></label><div class="error" hidden></div>
        <div class="modal-pie"><button type="button" class="btn" data-cerrar>Volver</button><button type="button" class="btn peligro" id="mm-anu">Anular merma</button></div>`);
      $('#mm-anu', f).onclick = async (e) => {
        e.target.disabled = true;
        try { await api(`mermas/${x.id}/anular`, { body: { tienda_id: S.tiendaPedido, motivo: $('#mm-mot', f).value } }); cerrarModal(); aviso('Merma anulada: el stock volvió a la tienda.'); cargar(); }
        catch (ex) { $('.error', f).textContent = ex.message; $('.error', f).hidden = false; e.target.disabled = false; }
      };
    });
  };
  $('#mm-ver', v).onclick = cargar;
  if ($('#mm-nueva', v)) $('#mm-nueva', v).onclick = async () => {
    try {
      const [st, dm] = [await api('mermas/articulos?tienda_id=' + S.tiendaPedido), datos || await api('mermas?tienda_id=' + S.tiendaPedido)];
      nuevaMerma(st.items || [], dm.motivos || [], cargar);
    } catch (e) { aviso(e.message, true); }
  };
  await cargar();
}

/* Formulario de merma: se eligen uno o varios artículos de la tienda, con cantidad, motivo y observación */
function nuevaMerma(articulos, motivos, luego) {
  const clave = Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => b.toString(16).padStart(2, '0')).join('');
  const lineas = [];
  const opMotivo = (sel) => motivos.map((m) => `<option value="${m.id}" ${String(m.id) === String(sel) ? 'selected' : ''}>${esc(m.nombre)}</option>`).join('');
  const f = modal('Registrar merma', `<p class="nota">Elige lo que se perdió en la tienda. Baja de inmediato el stock de la tienda en el sistema de producción (aunque quede negativo).</p>
    <div class="filtros" style="margin:6px 0"><label>Categoría<select id="nm-cat">${opcionesCategoria(articulos, '')}</select></label>
      <label style="flex:1">Buscar<input id="nm-busca" type="search" placeholder="Nombre o código…" autocomplete="off"></label></div>
    <div id="nm-res" class="resultados"></div>
    <div id="nm-lineas" style="margin-top:10px"></div>
    <div class="error" hidden></div>
    <div class="modal-pie"><button type="button" class="btn" data-cerrar>Cancelar</button><button type="button" class="btn primario" id="nm-ok" disabled>Registrar merma</button></div>`, null, true);
  const buscar = () => {
    const q = sinTildes($('#nm-busca', f).value.trim()), cat = $('#nm-cat', f).value;
    const lista = articulos.filter((a) => !lineas.some((l) => l.articulo_id === a.articulo_id) && (!cat || catStock(a) === cat)
      && (!q || sinTildes(`${a.nombre} ${a.codigo || ''}`).includes(q))).slice(0, 40);
    $('#nm-res', f).innerHTML = lista.length ? lista.map((a) => `<button type="button" class="resultado" data-a="${a.articulo_id}"><b>${esc(a.nombre)}</b> <span class="tenue">${esc(a.codigo || '')} · stock ${cantidad(a.cantidad)} ${esc(a.unidad)}</span></button>`).join('')
      : '<p class="tenue">Sin coincidencias.</p>';
    $$('[data-a]', $('#nm-res', f)).forEach((b) => b.onclick = () => {
      const a = articulos.find((x) => x.articulo_id === Number(b.dataset.a));
      lineas.push({ articulo_id: a.articulo_id, nombre: a.nombre, unidad: a.unidad, stock: a.cantidad, cantidad: '', motivo_id: motivos[0]?.id || '', obs: '' });
      $('#nm-busca', f).value = ''; $('#nm-res', f).innerHTML = ''; pintar();
      const ult = $$('[data-q]', f).pop(); if (ult) ult.focus();
    });
  };
  const pintar = () => {
    $('#nm-lineas', f).innerHTML = lineas.length ? `<div class="tabla-marco"><table><thead><tr><th>Artículo</th><th>Cantidad</th><th>Motivo</th><th>Observación</th><th></th></tr></thead><tbody>
      ${lineas.map((l, k) => `<tr><td>${esc(l.nombre)}<br><small class="tenue">stock: ${cantidad(l.stock)} ${esc(l.unidad)}</small></td>
        <td><input data-q="${k}" inputmode="decimal" value="${esc(String(l.cantidad).replace('.', ','))}" style="max-width:110px" aria-label="Cantidad de ${esc(l.nombre)}"> <small class="tenue">${esc(l.unidad)}</small></td>
        <td><select data-m="${k}" aria-label="Motivo">${opMotivo(l.motivo_id)}</select></td>
        <td><input data-o="${k}" maxlength="200" value="${esc(l.obs)}" placeholder="Opcional" aria-label="Observación"></td>
        <td><button type="button" class="enlace peligro" data-x="${k}">Quitar</button></td></tr>`).join('')}</tbody></table></div>`
      : '<p class="vacio">Busca y toca los artículos que se perdieron.</p>';
    $$('[data-q]', f).forEach((i) => i.oninput = () => { lineas[i.dataset.q].cantidad = i.value; revisar(); });
    $$('[data-m]', f).forEach((i) => i.onchange = () => { lineas[i.dataset.m].motivo_id = i.value; });
    $$('[data-o]', f).forEach((i) => i.oninput = () => { lineas[i.dataset.o].obs = i.value; });
    $$('[data-x]', f).forEach((b) => b.onclick = () => { lineas.splice(Number(b.dataset.x), 1); pintar(); });
    revisar();
  };
  const cant = (l) => Number(String(l.cantidad).replace(',', '.'));
  const revisar = () => {
    let ok = lineas.length > 0;
    $$('[data-q]', f).forEach((i) => { const bien = cant(lineas[i.dataset.q]) > 0; i.classList.toggle('invalido', !bien && i.value !== ''); if (!bien) ok = false; });
    $('#nm-ok', f).disabled = !ok || !motivos.length;
  };
  $('#nm-busca', f).oninput = buscar; $('#nm-busca', f).onfocus = buscar; $('#nm-cat', f).onchange = buscar;
  $('#nm-ok', f).onclick = async (e) => {
    e.target.disabled = true;
    try {
      const r = await api('mermas', { body: { tienda_id: S.tiendaPedido, clave, items: lineas.map((l) => ({ articulo_id: l.articulo_id, cantidad: cant(l), motivo_id: Number(l.motivo_id), obs: l.obs })) } });
      cerrarModal(); aviso(`Merma registrada (${r.mermas.length} artículo(s)): el stock de la tienda ya bajó.`); luego();
    } catch (ex) { $('.error', f).textContent = ex.message; $('.error', f).hidden = false; e.target.disabled = false; }
  };
  pintar();
}

function verDespacho(g) {
  const recibida = g.recepcion === 'RECIBIDA';
  modal(nGuia(g.id), `<p class="tenue">Despachada el ${fechaCorta(g.fecha)} desde la bodega central${g.usuario ? ' por ' + esc(g.usuario) : ''}${g.transportista ? ` · transportista ${esc(g.transportista)}${g.patente ? ' (' + esc(g.patente) + ')' : ''}` : ''}.</p>
    ${g.obs ? `<p class="nota"><b>Observación de la central:</b> ${esc(g.obs)}</p>` : ''}
    ${recibida ? `<p class="nota">Recibida el ${fechaCorta(g.recibido.slice(0, 10))} ${hora(g.recibido)}${g.recibido_por ? ' por ' + esc(g.recibido_por) : ''}.${g.obs_recepcion ? ` <b>Observación:</b> ${esc(g.obs_recepcion)}` : ''}</p>` : '<p><span class="etq PENDIENTE">En camino</span></p>'}
    <div class="tabla-marco"><table><thead><tr><th>Artículo</th><th>Categoría</th><th class="n">Despachado</th>${recibida ? '<th class="n">Recibido</th>' : ''}</tr></thead><tbody>
    ${g.items.map((i) => `<tr><td>${esc(i.nombre)} <span class="tenue">${esc(i.codigo)}</span></td><td>${esc(catStock(i))}</td><td class="n">${cantidad(i.cantidad)} ${esc(i.unidad)}</td>
      ${recibida ? `<td class="n ${i.recibido < i.cantidad - 1e-9 ? 'neg' : ''}">${cantidad(i.recibido ?? i.cantidad)} ${esc(i.unidad)}</td>` : ''}</tr>`).join('')}
    </tbody></table></div>
    ${(g.correcciones || []).length ? `<h3 style="font-size:15px;margin:14px 0 6px">Correcciones de lo recibido</h3><ul class="lista-simple">${g.correcciones.map((c) =>
      `<li><b>${fechaCorta(c.fecha.slice(0, 10))} ${hora(c.fecha)}</b>${c.responsable ? ' · ' + esc(c.responsable) : ''} · <i>${esc(c.motivo)}</i><br><small>${esc(c.detalle).replace(/; /g, '<br>')}</small></li>`).join('')}</ul>` : ''}
    <div class="modal-pie"><button type="button" class="btn primario" data-cerrar>Cerrar</button></div>`, null, true);
}

/* Corrige lo recibido de una guía ya recibida: la diferencia se ajusta entre esta tienda y la bodega central */
function editarRecepcion(g, luego) {
  const clave = Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => b.toString(16).padStart(2, '0')).join('');
  const f = modal(`Corregir recepción · ${nGuia(g.id)}`, `<p>Cambia lo que <b>realmente llegó</b> de cada artículo. Si llegó más de lo anotado, la diferencia pasa de la bodega central a esta tienda; si llegó menos, sale de esta tienda y vuelve a la central. No se puede anotar más de lo despachado.</p>
    <div class="filtros" style="margin:6px 0"><label>Categoría<select id="er-cat">${opcionesCategoria(g.items, '')}</select></label></div>
    <div class="tf-lista" id="er-lista">${g.items.map((i) => { const rec = i.recibido ?? i.cantidad; return `<div class="cn-fila hecho" data-cat="${esc(catStock(i))}"><div><b>${esc(i.nombre)}</b>
        <small class="tenue">${esc(i.codigo)} · despachado: ${cantidad(i.cantidad)} · recibido: ${cantidad(rec)} ${esc(i.unidad)}</small></div>
      <label class="cn-input"><input inputmode="decimal" data-art="${i.articulo_id}" data-max="${i.cantidad}" data-antes="${rec}" value="${String(rec).replace('.', ',')}" aria-label="Recibido de ${esc(i.nombre)}"><span>${esc(i.unidad)}</span></label></div>`; }).join('')}</div>
    <label class="campo" style="margin-top:10px"><span>Motivo de la corrección</span><input id="er-motivo" maxlength="200" placeholder="Ej: se contó mal al recibir"></label>
    <p class="nota" id="er-res"></p>
    <div class="error" hidden></div>
    <div class="modal-pie"><button type="button" class="btn" data-cerrar>Volver</button><button type="button" class="btn primario" id="er-ok">Guardar corrección</button></div>`, null, true);
  $('#er-cat', f).onchange = (e) => { $$('#er-lista .cn-fila', f).forEach((x) => { x.hidden = !!e.target.value && x.dataset.cat !== e.target.value; }); };
  const leer = () => $$('[data-art]', f).map((inp) => ({ articulo_id: Number(inp.dataset.art), max: Number(inp.dataset.max), antes: Number(inp.dataset.antes), txt: inp.value.trim(), inp }));
  const revisar = () => {
    let ok = true, cambios = 0;
    leer().forEach((x) => {
      const n = Number(x.txt.replace(',', '.'));
      const bien = /^\d+([.,]\d+)?$/.test(x.txt) && n <= x.max + 1e-9;
      x.inp.classList.toggle('invalido', !bien);
      if (!bien) ok = false; else if (Math.abs(n - x.antes) > 1e-9) cambios += 1;
    });
    $('#er-res', f).innerHTML = cambios ? `${cambios} artículo(s) con cambios.` : 'Sin cambios todavía.';
    $('#er-ok', f).disabled = !ok || !cambios || !$('#er-motivo', f).value.trim();
  };
  $$('[data-art]', f).forEach((inp) => { inp.oninput = revisar; });
  $('#er-motivo', f).oninput = revisar;
  $('#er-ok', f).onclick = async (e) => {
    e.target.disabled = true;
    try {
      const items = leer().filter((x) => Math.abs(Number(x.txt.replace(',', '.')) - x.antes) > 1e-9)
        .map((x) => ({ articulo_id: x.articulo_id, recibido: Number(x.txt.replace(',', '.')) }));
      const r = await api(`despachos/${g.id}/editar-recepcion`, { body: { tienda_id: S.tiendaPedido, clave, motivo: $('#er-motivo', f).value, items } });
      cerrarModal();
      aviso(`${nGuia(g.id)}: recepción corregida (${r.cambios.length} cambio(s)). El stock ya se ajustó.`);
      luego();
    } catch (ex) { $('.error', f).textContent = ex.message; $('.error', f).hidden = false; e.target.disabled = false; }
  };
  revisar();
}

function recibirDespacho(g, luego) {
  let categoria = '';
  const f = modal(`Recibir ${nGuia(g.id)}`, `<p>Desde la <b>bodega central</b>, despachada el ${fechaCorta(g.fecha)}. Revisa lo que llegó: si algo llegó en menor cantidad (o no llegó), corrígelo.</p>
    ${g.obs ? `<p class="nota"><b>Observación de la central:</b> ${esc(g.obs)}</p>` : ''}
    <div class="filtros" style="margin:6px 0"><label>Categoría<select id="rd-cat">${opcionesCategoria(g.items, '')}</select></label></div>
    <div class="tf-lista" id="rd-lista">${g.items.map((i) => `<div class="cn-fila hecho" data-cat="${esc(catStock(i))}"><div><b>${esc(i.nombre)}</b>
        <small class="tenue">${esc(i.codigo)} · ${esc(catStock(i))} · despachado: ${cantidad(i.cantidad)} ${esc(i.unidad)}</small></div>
      <label class="cn-input"><input inputmode="decimal" data-art="${i.articulo_id}" data-max="${i.cantidad}" value="${String(i.cantidad).replace('.', ',')}" aria-label="Recibido de ${esc(i.nombre)}"><span>${esc(i.unidad)}</span></label></div>`).join('')}</div>
    <label class="campo" style="margin-top:10px"><span>Observación (opcional)</span><input id="rd-obs" maxlength="300" placeholder="Ej: llegó una caja dañada"></label>
    <p class="nota" id="rd-falta"></p>
    <div class="error" hidden></div>
    <div class="modal-pie"><button type="button" class="btn" data-cerrar>Volver</button><button type="button" class="btn primario" id="rd-ok">Confirmar recepción</button></div>`, null, true);
  $('#rd-cat', f).onchange = (e) => {
    categoria = e.target.value;
    $$('#rd-lista .cn-fila', f).forEach((x) => { x.hidden = !!categoria && x.dataset.cat !== categoria; });
  };
  const leer = () => $$('[data-art]', f).map((inp) => ({ articulo_id: Number(inp.dataset.art), max: Number(inp.dataset.max), txt: inp.value.trim(), inp }));
  const revisar = () => {
    let ok = true, faltan = 0;
    leer().forEach((x) => {
      const n = Number(x.txt.replace(',', '.'));
      const bien = /^\d+([.,]\d+)?$/.test(x.txt) && n <= x.max + 1e-9;
      x.inp.classList.toggle('invalido', !bien);
      if (!bien) ok = false; else if (n < x.max - 1e-9) faltan += 1;
    });
    $('#rd-falta', f).innerHTML = faltan ? `<span class="neg">${faltan} artículo(s) llegaron incompletos: la diferencia vuelve a la bodega central y queda registrada como faltante.</span>` : '';
    $('#rd-ok', f).disabled = !ok;
  };
  $$('[data-art]', f).forEach((inp) => { inp.oninput = revisar; });
  $('#rd-ok', f).onclick = async (e) => {
    e.target.disabled = true;
    try {
      await api(`despachos/${g.id}/recibir`, { body: { tienda_id: S.tiendaPedido, obs: $('#rd-obs', f).value,
        items: leer().map((x) => ({ articulo_id: x.articulo_id, recibido: Number(x.txt.replace(',', '.')) })) } });
      cerrarModal();
      aviso(`${nGuia(g.id)} recibida: el stock de esta tienda ya se actualizó.`);
      luego();
    } catch (ex) { $('.error', f).textContent = ex.message; $('.error', f).hidden = false; e.target.disabled = false; }
  };
  revisar();
}

/* ------------------------------------------------------------ administración: productos y recetas */
async function vistaProductos(v) {
  const [r, grupos, rc] = await Promise.all([api('catalogo?todos=1'), api('opciones?todos=1'),
    puede('recetas.ver') ? api('recetas/costos').catch(() => null) : null]);
  if (!v.isConnected) return;
  // costo de la receta (sin IVA) y su % sobre el precio sin IVA
  const costoReceta = (p) => {
    const c = rc && rc.con_costos && rc.productos[String(p.id)];
    if (!c) return '';
    const neto = Math.round(p.precio * 100 / (100 + rc.iva_pct));
    return `<br><small class="tenue">Costo ${pesos(c.costo)}${c.completo ? '' : '*'}${neto ? ` · CMV ${pct(c.costo * 100 / neto)}` : ''}${c.opciones ? ` <span title="Promedio de los insumos de sus grupos de opciones, por sus dosis">(incl. opciones ${pesos(c.opciones)})</span>` : ''}</small>`;
  };
  const cats = r.categorias;
  S.gruposOpciones = grupos;
  const [ag, md, el] = ['agregar', 'modificar', 'eliminar'].map((a) => puede('productos.' + a));
  v.innerHTML = `<div class="cabecera"><div><h1>Productos y recetas</h1><p>Precios en pesos. La receta indica qué ingredientes descuenta cada venta del stock de la tienda.</p></div>
      <div class="acciones" ${ag ? '' : 'hidden'}><button class="btn" id="b-cat">Nueva categoría</button><button class="btn primario" id="b-prod" ${cats.length ? '' : 'disabled'}>Nuevo producto</button></div></div>
    ${rc && rc.con_costos ? `<p class="nota">Costo = receta valorizada con los costos sin IVA del sistema de producción. CMV = costo ÷ precio sin IVA (${num(rc.iva_pct)}%).${rc.costos_aviso ? ` <b>${esc(rc.costos_aviso)}</b>` : ''}</p>` : ''}
    <section class="tarjeta"><div class="carro-cab"><h2>Opciones de productos</h2>
        ${md ? '<div class="acciones"><button class="btn" id="b-grupo">Nuevo grupo de opciones</button></div>' : ''}</div>
      <p class="nota">Lo que se pregunta al vender, por ejemplo "Tipo de leche" (Sin lactosa, Vegetal +$800) o "Sabor syrup" (Vainilla, Caramelo…). Se asignan a cada producto en <b>Editar</b>.</p>
      ${grupos.length ? `<div class="tabla-marco"><table><thead><tr><th>Grupo</th><th>Opciones</th><th>Productos</th><th>Estado</th><th></th></tr></thead><tbody>
        ${grupos.map((g) => `<tr class="${g.activo ? '' : 'inactivo'}"><td><b>${esc(g.nombre)}</b><br><small class="tenue">${g.obligatorio ? 'Obligatorio' : 'Opcional'}</small></td>
          <td>${g.opciones.map((o) => `${esc(o.nombre)}${o.articulo_id ? ` <small class="tenue">(${esc(medidaOpcion(o).trim())} de ${esc(o.articulo_nombre)})</small>` : ''}${o.extra ? ` <b>+${pesos(o.extra)}</b>` : ''}${o.por_defecto ? ' <span class="etq LISTO">por defecto</span>' : ''}${o.activo ? '' : ' <span class="tenue">(desactivada)</span>'}`).join('<br>')}</td>
          <td class="n">${g.productos}</td><td>${g.activo ? 'Activo' : 'Desactivado'}</td>
          <td class="n"><div class="acciones" style="justify-content:flex-end">${md ? `<button class="btn" data-editgrupo="${g.id}">Editar</button><button class="btn peligro" data-borrargrupo="${g.id}">Eliminar</button>` : ''}</div></td></tr>`).join('')}
      </tbody></table></div>` : '<p class="tenue">Aún no hay grupos de opciones.</p>'}</section>
    ${cats.length ? '' : '<div class="tarjeta vacio">Primero crea una categoría (por ejemplo: Tortas, Café, Sándwiches).</div>'}
    ${cats.map((c) => `<section class="tarjeta ${c.padre_id ? 'subcategoria' : ''}">
      <div class="carro-cab"><h2>${c.padre_id ? `<span class="tenue">${esc(c.padre)} ›</span> ` : ''}${esc(c.nombre)} ${c.activa ? '' : '<span class="etq ANULADO">Desactivada</span>'}</h2>
        <div class="acciones">${md ? `<button class="btn" data-editcat="${c.id}">Editar ${c.padre_id ? 'subcategoría' : 'categoría'}</button>` : ''}
          ${el ? `<button class="btn peligro" data-borrarcat="${c.id}">Eliminar</button>` : ''}
          ${ag && !c.padre_id ? `<button class="btn" data-nuevasub="${c.id}">Agregar subcategoría</button>` : ''}
          ${ag ? `<button class="btn" data-nuevoen="${c.id}">Agregar producto</button>` : ''}</div></div>
      <div class="tabla-marco"><table><thead><tr><th>Producto</th><th class="n">Precio</th><th>Receta</th><th>Estado</th><th></th></tr></thead><tbody>
      ${c.productos.length ? c.productos.map((p) => `<tr class="${p.activo ? '' : 'inactivo'}"><td>${esc(p.nombre)}${p.permite_cambio ? ' <span class="etq LISTO" title="Se puede cambiar después de pagado">Cambiable</span>' : ''}${(p.grupos || []).length ? `<br><small class="tenue">Pregunta: ${esc(p.grupos.map((g) => g.nombre).join(', '))}</small>` : ''}</td><td class="n">${pesos(p.precio)}</td>
        <td>${p.receta ? `${p.receta} ingrediente${p.receta > 1 ? 's' : ''}` : '<span class="tenue">Sin receta</span>'}${costoReceta(p)}</td>
        <td>${p.activo ? 'Activo' : 'Desactivado'}</td>
        <td class="n"><div class="acciones" style="justify-content:flex-end">${puede('recetas.ver') ? `<button class="btn" data-receta="${p.id}">Receta</button>` : ''}
          ${md ? `<button class="btn" data-editprod="${p.id}">Editar</button>` : ''}${el ? `<button class="btn peligro" data-borrarprod="${p.id}">Eliminar</button>` : ''}</div></td></tr>`).join('')
        : '<tr><td colspan="5" class="vacio">Sin productos.</td></tr>'}
      </tbody></table></div></section>`).join('')}`;
  const prods = new Map();
  cats.forEach((c) => c.productos.forEach((p) => prods.set(p.id, p)));
  const recargar = () => vistaProductos($('#vista'));
  $$('[data-borrarcat]').forEach((b) => b.onclick = () => borrar('categorias/' + b.dataset.borrarcat, 'la categoría', recargar));
  $$('[data-borrarprod]').forEach((b) => b.onclick = () => borrar('productos/' + b.dataset.borrarprod, 'el producto ' + prods.get(Number(b.dataset.borrarprod)).nombre, recargar));
  $('#b-cat').onclick = () => formCategoria(null, cats);
  $('#b-prod').onclick = () => formProducto(null, cats, cats[0] && cats[0].id);
  $$('[data-editcat]').forEach((b) => b.onclick = () => formCategoria(cats.find((c) => c.id === Number(b.dataset.editcat)), cats));
  $$('[data-nuevasub]').forEach((b) => b.onclick = () => formCategoria(null, cats, Number(b.dataset.nuevasub)));
  if ($('#b-grupo')) $('#b-grupo').onclick = () => formGrupoOpciones(null);
  $$('[data-editgrupo]').forEach((b) => b.onclick = () => formGrupoOpciones(grupos.find((g) => g.id === Number(b.dataset.editgrupo))));
  $$('[data-borrargrupo]').forEach((b) => b.onclick = () => borrar('opciones/' + b.dataset.borrargrupo,
    'el grupo de opciones ' + grupos.find((g) => g.id === Number(b.dataset.borrargrupo)).nombre + ' (las ventas hechas conservan lo elegido)', recargar));
  $$('[data-nuevoen]').forEach((b) => b.onclick = () => formProducto(null, cats, Number(b.dataset.nuevoen)));
  $$('[data-editprod]').forEach((b) => b.onclick = () => formProducto(prods.get(Number(b.dataset.editprod)), cats));
  $$('[data-receta]').forEach((b) => b.onclick = () => formReceta(prods.get(Number(b.dataset.receta))));
}

/* Qué artículos del sistema de producción se pueden usar en recetas y opciones (los que tienen stock en las tiendas) */
const AYUDA_ARTICULOS = 'Aparecen solo los artículos que tienen stock en las tiendas: <b>productos (P)</b>, <b>insumos de punto de venta (IPV)</b> y <b>desechables (IDA)</b>. '
  + 'Los insumos de cocina (IN), como "LECHE NORMAL", no aparecen porque no llegan a las tiendas. Si falta uno (ej. Leche sin lactosa o Leche vegetal), '
  + 'créalo en el sistema de producción en <b>Artículos → Insumos puntos de venta</b> y despáchalo a la tienda; luego vuelve a abrir esta ventana.';
const LITROS = ['lt', 'l', 'lts', 'litro', 'litros', 'ml', 'cc', 'mililitro', 'mililitros'];
const unidadMedida = (unidad) => (LITROS.includes(String(unidad || '').toLowerCase().replace('.', '')) ? 'ml' : (unidad || ''));
const textoArticulo = (a) => `${a.codigo} · ${a.nombre} (${a.unidad})`;

async function formGrupoOpciones(g) {
  // artículos del sistema de producción: cada opción puede descontar uno (ej. la leche elegida, en ml)
  let articulos = [], errorArt = '';
  try { articulos = await api('sistema/articulos'); } catch (e) { errorArt = e.message; }
  let filasOp = g ? g.opciones.map((o) => ({ ...o, articulo_texto: o.articulo_id ? textoArticulo({ codigo: o.articulo_codigo, nombre: o.articulo_nombre, unidad: o.articulo_unidad }) : '' }))
    : [{ nombre: '', extra: 0, por_defecto: false, activo: true }];
  const f = modal(g ? 'Editar grupo de opciones' : 'Nuevo grupo de opciones', `<form class="grupo-editor"><div class="campos">
      <label class="campo todo"><span>Nombre del grupo (lo que se pregunta)</span><input name="nombre" maxlength="40" required value="${esc(g ? g.nombre : '')}" placeholder="Ej: Tipo de leche, Sabor syrup"></label>
      <label class="campo check"><input type="checkbox" name="obligatorio" ${!g || g.obligatorio ? 'checked' : ''}><span>Obligatorio (hay que elegir una)</span></label>
      <label class="campo check"><input type="checkbox" name="activo" ${!g || g.activo ? 'checked' : ''}><span>Activo</span></label>
      <label class="campo"><span>Orden</span><input name="orden" type="number" inputmode="numeric" value="${g ? g.orden : 0}"></label>
    </div>
    <h3 style="margin:14px 0 4px;font-size:15px">Opciones</h3>
    <p class="nota">El <b>precio</b> de cada opción se suma al precio base del producto (0 = sin costo). La opción "por defecto" queda marcada al vender.
      Si la opción usa un artículo (ej. la leche), elígelo y escribe la <b>medida</b> (en ml si se mide en litros): al vender se descuenta del stock de la tienda.</p>
    ${errorArt ? `<p class="error">No se pudieron cargar los artículos del sistema de producción: ${esc(errorArt)}</p>` : `<p class="nota">${AYUDA_ARTICULOS}</p>`}
    <datalist id="go-articulos">${articulos.map((a) => `<option value="${esc(textoArticulo(a))}">`).join('')}</datalist>
    <div id="go-filas"></div>
    <button type="button" class="btn" id="go-mas">+ Agregar opción</button>
    <p class="error" hidden></p>${pieForm()}</form>`, null, true);
  const pintar = () => {
    $('#go-filas', f).innerHTML = filasOp.map((o, i) => `<div class="opcion-editor">
      <div class="opcion-fila">
        <label class="campo"><span>Opción</span><input data-on="${i}" maxlength="40" placeholder="Ej: Leche sin lactosa" value="${esc(o.nombre)}"></label>
        <label class="campo"><span>Precio $</span><input data-oe="${i}" inputmode="numeric" pattern="[0-9]*" placeholder="0" value="${o.extra || ''}"></label>
        <label class="check"><input type="radio" name="go-def" data-od="${i}" ${o.por_defecto ? 'checked' : ''}> Por defecto</label>
        <label class="check"><input type="checkbox" data-oa="${i}" ${o.activo ? 'checked' : ''}> Activa</label>
        <button type="button" class="enlace peligro" data-oq="${i}">Quitar</button></div>
      <div class="opcion-fila2">
        <label class="campo"><span>Artículo que descuenta (opcional)</span><input data-oart="${i}" list="go-articulos" autocomplete="off" placeholder="Busca la leche o el syrup…" value="${esc(o.articulo_texto || '')}"></label>
        <label class="campo"><span>Medida${o.articulo_id ? ` (${esc(unidadMedida(o.articulo_unidad))})` : ''}</span><input data-om="${i}" inputmode="decimal" placeholder="${o.articulo_id ? 'Ej: 250' : '—'}" value="${o.medida || ''}" ${o.articulo_id ? '' : 'disabled'}></label>
      </div></div>`).join('');
    $$('[data-oart]', f).forEach((x) => x.onchange = () => {
      const o = filasOp[x.dataset.oart];
      const a = articulos.find((y) => textoArticulo(y) === x.value);
      o.articulo_texto = x.value;
      o.articulo_id = a ? a.id : null;
      o.articulo_unidad = a ? a.unidad : '';
      if (!a) { o.medida = null; if (x.value) aviso('Elige el artículo de la lista.', true); }
      pintar();
    });
    $$('[data-om]', f).forEach((x) => x.oninput = () => { filasOp[x.dataset.om].medida = x.value; });
    $$('[data-on]', f).forEach((x) => x.oninput = () => { filasOp[x.dataset.on].nombre = x.value; });
    $$('[data-oe]', f).forEach((x) => x.oninput = () => { filasOp[x.dataset.oe].extra = entero(x.value); });
    $$('[data-od]', f).forEach((x) => x.onchange = () => { filasOp.forEach((o, i) => { o.por_defecto = i === Number(x.dataset.od); }); });
    $$('[data-oa]', f).forEach((x) => x.onchange = () => { filasOp[x.dataset.oa].activo = x.checked; });
    $$('[data-oq]', f).forEach((x) => x.onclick = () => { filasOp.splice(Number(x.dataset.oq), 1); pintar(); });
  };
  pintar();
  $('#go-mas', f).onclick = () => { filasOp.push({ nombre: '', extra: 0, por_defecto: false, activo: true }); pintar(); };
  // "Sin opción por defecto": doble clic en la marcada la desmarca
  f.addEventListener('dblclick', (e) => { if (e.target.dataset && e.target.dataset.od !== undefined) { e.target.checked = false; filasOp.forEach((o) => { o.por_defecto = false; }); } });
  const form = $('form', f);
  form.onsubmit = async (e) => {
    e.preventDefault();
    const err = $('.error', f);
    err.hidden = true;
    const body = { nombre: form.nombre.value, obligatorio: form.obligatorio.checked, activo: form.activo.checked, orden: form.orden.value,
      opciones: filasOp.filter((o) => o.nombre.trim()).map((o) => ({ id: o.id || null, nombre: o.nombre.trim(), extra: o.extra || 0, por_defecto: !!o.por_defecto, activo: !!o.activo,
        articulo_id: o.articulo_id || null, medida: o.articulo_id ? o.medida : null })) };
    try {
      await api(g ? 'opciones/' + g.id : 'opciones', { method: g ? 'PUT' : 'POST', body });
      cerrarModal();
      aviso('Grupo de opciones guardado.');
      vistaProductos($('#vista'));
    } catch (ex) { err.textContent = ex.message; err.hidden = false; }
  };
}

function formCategoria(c, cats = [], padreId = null) {
  const padre = c ? c.padre_id : padreId;
  const tieneSubs = c && cats.some((x) => x.padre_id === c.id);
  const principales = cats.filter((x) => !x.padre_id && (!c || x.id !== c.id));
  const esSub = !!padre;
  const f = modal(c ? `Editar ${esSub ? 'subcategoría' : 'categoría'}` : (esSub ? 'Nueva subcategoría' : 'Nueva categoría'), `<form><div class="campos">
      <label class="campo todo"><span>Nombre</span><input name="nombre" maxlength="60" required value="${esc(c ? c.nombre : '')}" placeholder="${esSub ? 'Ej: Chocolate, Frutales' : 'Ej: Tortas, Café'}"></label>
      <label class="campo todo"><span>Es subcategoría de</span><select name="padre_id" ${tieneSubs ? 'disabled' : ''}>
        <option value="">Ninguna (categoría principal)</option>
        ${principales.map((x) => `<option value="${x.id}" ${x.id === padre ? 'selected' : ''}>${esc(x.nombre)}</option>`).join('')}</select>
        ${tieneSubs ? '<small>Tiene subcategorías, así que debe seguir siendo una categoría principal.</small>' : '<small>Las subcategorías aparecen dentro de su categoría al vender.</small>'}</label>
      <label class="campo"><span>Orden</span><input name="orden" type="number" inputmode="numeric" value="${c ? c.orden : 0}"><small>Las de número menor aparecen primero.</small></label>
      <label class="campo check"><input type="checkbox" name="activa" ${!c || c.activa ? 'checked' : ''}><span>Activa</span></label>
    </div>${pieForm()}</form>`);
  formulario(f, async (d) => {
    if (tieneSubs) delete d.padre_id;
    await api(c ? 'categorias/' + c.id : 'categorias', { method: c ? 'PUT' : 'POST', body: d });
    aviso(d.padre_id ? 'Subcategoría guardada.' : 'Categoría guardada.');
    setTimeout(() => vistaProductos($('#vista')), 0);
  });
}

function formProducto(p, cats, catId) {
  const sel = p ? p.categoria_id : catId;
  const f = modal(p ? 'Editar producto' : 'Nuevo producto', `<form><div class="campos">
      <label class="campo todo"><span>Nombre</span><input name="nombre" maxlength="80" required value="${esc(p ? p.nombre : '')}"></label>
      <label class="campo"><span>Precio ($)</span><input name="precio" type="number" inputmode="numeric" min="0" step="1" required value="${p ? p.precio : ''}"></label>
      <label class="campo"><span>Categoría</span><select name="categoria_id">${cats.map((c) => `<option value="${c.id}" ${c.id === sel ? 'selected' : ''}>${c.padre_id ? esc(c.padre) + ' › ' : ''}${esc(c.nombre)}</option>`).join('')}</select></label>
      <label class="campo"><span>Orden</span><input name="orden" type="number" inputmode="numeric" value="${p ? p.orden : 0}"></label>
      <label class="campo todo"><span>Composición <small class="tenue">(opcional; al vender se ve con el botón ⓘ del producto)</small></span>
        <textarea name="descripcion" rows="3" maxlength="300" placeholder="Ej: Espresso doble, leche entera vaporizada y espuma.">${esc(p ? p.descripcion || '' : '')}</textarea></label>
      <label class="campo check"><input type="checkbox" name="activo" ${!p || p.activo ? 'checked' : ''}><span>Activo (se puede vender)</span></label>
      <label class="campo check todo"><input type="checkbox" name="permite_cambio" ${p && p.permite_cambio ? 'checked' : ''}><span>Se puede cambiar después de pagado
        <small class="tenue">(si el cliente pide otro producto: más caro, paga la diferencia; igual o más barato, se cambia sin devolver dinero)</small></span></label>
      ${(S.gruposOpciones || []).length ? `<fieldset class="campo todo tiendas-medio"><span>Al vender, preguntar</span>
        <div class="grupos-dosis">${S.gruposOpciones.map((g) => {
          const asignado = p && (p.grupos || []).find((x) => x.id === g.id);
          return `<div class="grupo-dosis"><label class="check"><input type="checkbox" data-grupo="${g.id}" ${asignado ? 'checked' : ''}><span>${esc(g.nombre)}${g.activo ? '' : ' (desactivado)'}</span></label>
            <label class="dosis-campo"><span>Dosis</span><input type="number" data-dosis="${g.id}" min="0.5" max="50" step="0.5" inputmode="decimal" value="${asignado ? asignado.dosis || 1 : 1}" ${asignado ? '' : 'disabled'} aria-label="Dosis de ${esc(g.nombre)}"></label></div>`;
        }).join('')}</div>
        <small>Ej: un café latte pregunta "Tipo de leche"; un latte con sabor, también "Sabor syrup". El precio de arriba es el precio base.
          <b>Dosis</b>: cuántas veces se usa la medida de la opción en este producto (ej. latte grande: 2 dosis de syrup descuenta el doble del stock).</small></fieldset>` : ''}
      ${puede('productos.modificar') ? `<div class="campo todo"><span>Foto (se ve al vender)</span>
        <div class="foto-editor"><span class="producto-foto" id="pf-vista"></span>
          <div><div class="acciones"><button type="button" class="btn" id="pf-subir"></button>
            <button type="button" class="btn peligro" id="pf-quitar">Quitar foto</button></div>
            <small class="tenue">JPG, PNG o WebP. Se achica sola antes de subirla.</small></div></div>
        <input type="file" id="pf-archivo" accept="image/jpeg,image/png,image/webp" hidden></div>` : ''}
    </div>${pieForm()}</form>`);
  // Foto: se prepara aquí y se sube al guardar el producto
  const foto = { actual: p ? p.foto : null, nueva: null, quitar: false };
  const pintarFoto = () => {
    const vista = $('#pf-vista', f);
    if (!vista) return;
    const src = foto.nueva || (foto.actual && !foto.quitar ? urlFoto({ id: p.id, foto: foto.actual }) : null);
    const nombre = $('[name=nombre]', f).value;
    vista.classList.toggle('sin', !src);
    vista.innerHTML = src ? `<img src="${esc(src)}" alt="${esc(nombre || 'Foto del producto')}">` : esc(inicialesProducto(nombre));
    $('#pf-subir', f).textContent = src ? 'Cambiar foto' : 'Subir foto';
    $('#pf-quitar', f).hidden = !src;
  };
  if ($('#pf-vista', f)) {
    pintarFoto();
    $('[name=nombre]', f).addEventListener('input', () => { if (!$('#pf-vista img', f)) pintarFoto(); });
    $('#pf-subir', f).onclick = () => $('#pf-archivo', f).click();
    $('#pf-quitar', f).onclick = () => { foto.nueva = null; foto.quitar = true; pintarFoto(); };
    $('#pf-archivo', f).onchange = async (e) => {
      const archivo = e.target.files[0];
      e.target.value = '';
      if (!archivo) return;
      const boton = $('#pf-subir', f);
      boton.disabled = true;
      boton.textContent = 'Preparando…';
      try {
        foto.nueva = await achicarFoto(archivo);
        foto.quitar = false;
      } catch (ex) { aviso(ex.message, true); }
      boton.disabled = false;
      pintarFoto();
    };
  }
  // la dosis solo se edita si el grupo está marcado
  $$('[data-grupo]', f).forEach((c) => c.addEventListener('change', () => { const n = $(`[data-dosis="${c.dataset.grupo}"]`, f); if (n) n.disabled = !c.checked; }));
  formulario(f, async (d) => {
    if ((S.gruposOpciones || []).length) {
      d.grupos = $$('[data-grupo]:checked', f).map((x) => Number(x.dataset.grupo));
      d.dosis = {};
      for (const g of d.grupos) {
        const n = Number(String($(`[data-dosis="${g}"]`, f).value).replace(',', '.'));
        if (!(n > 0 && n <= 50)) throw new Error('Las dosis deben ser mayores que 0 y como máximo 50.');
        d.dosis[g] = n;
      }
    }
    const guardado = await api(p ? 'productos/' + p.id : 'productos', { method: p ? 'PUT' : 'POST', body: d });
    try {
      if (foto.nueva) await api(`productos/${guardado.id}/foto`, { method: 'PUT', body: { imagen: foto.nueva }, espera: 60000 });
      else if (foto.quitar && foto.actual) await api(`productos/${guardado.id}/foto`, { method: 'DELETE' });
    } catch (ex) {
      setTimeout(() => vistaProductos($('#vista')), 0);
      throw new Error('El producto se guardó, pero la foto no: ' + ex.message);
    }
    aviso('Producto guardado.');
    setTimeout(() => vistaProductos($('#vista')), 0);
  });
}

/* Achica la foto en el equipo (lado mayor 600 px) y la comprime (WebP o JPEG, idealmente < 150 KB).
   Así una foto de 5 MB de la cámara del celular sube en segundos. Devuelve un data URL. */
async function achicarFoto(archivo) {
  if (!/^image\/(jpeg|png|webp)$/.test(archivo.type)) throw new Error('Solo se aceptan fotos JPG, PNG o WebP.');
  if (archivo.size > 30 * 1024 * 1024) throw new Error('La foto es demasiado grande (más de 30 MB).');
  const url = URL.createObjectURL(archivo);
  try {
    const img = await new Promise((ok, mal) => {
      const i = new Image();
      i.onload = () => ok(i);
      i.onerror = () => mal(new Error('No se pudo leer la foto. Prueba con otra.'));
      i.src = url;
    });
    const MAX = 600;
    const escala = Math.min(1, MAX / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(img.naturalWidth * escala));
    c.height = Math.max(1, Math.round(img.naturalHeight * escala));
    const g = c.getContext('2d');
    g.fillStyle = '#fff'; // las PNG con fondo transparente quedan con fondo blanco
    g.fillRect(0, 0, c.width, c.height);
    g.drawImage(img, 0, 0, c.width, c.height);
    const webp = c.toDataURL('image/webp', 0.8).startsWith('data:image/webp');
    const tipo = webp ? 'image/webp' : 'image/jpeg';
    let datos = '';
    for (const calidad of [0.8, 0.7, 0.6, 0.5, 0.4]) {
      datos = c.toDataURL(tipo, calidad);
      if (datos.length * 0.75 < 150 * 1024) break;
    }
    return datos;
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function formReceta(p) {
  let receta, articulos = null, errorArt = '';
  try {
    [receta, articulos] = await Promise.all([api(`productos/${p.id}/receta`), api('sistema/articulos').catch((e) => { errorArt = e.message; return null; })]);
  } catch (e) { aviso(e.message, true); return; }
  // unidad de receta (insumos de punto de venta, ej. café en g aunque el stock va en kg): la del sistema recién consultado o
  // la guardada. "cr" es la cantidad en esa unidad; el stock se descuenta en la unidad del artículo (cr ÷ factor).
  const uniReceta = (a, i) => (a ? { unidad_receta: a.unidad_receta || a.unidad || '', factor_receta: Number(a.factor_receta) > 0 ? Number(a.factor_receta) : 1 }
    : { unidad_receta: i.unidad_receta || i.unidad || '', factor_receta: i.factor_receta > 0 ? i.factor_receta : 1 });
  const items = receta.items.map((i) => {
    const u = uniReceta((articulos || []).find((a) => a.id === i.articulo_id), i);
    return { ...i, ...u, cr: Number((i.cantidad * u.factor_receta).toFixed(6)) };
  });
  const f = modal(`Receta de venta · ${p.nombre}`, `<p class="nota">Lo que se descuenta del stock de la tienda por <b>cada unidad vendida</b>. Las cantidades van en la <b>unidad de receta</b> del sistema de producción (ej. 18 g de café aunque el stock se lleve en kg); el stock se descuenta convertido a la unidad del artículo.
    Marca como <b>Clave</b> los insumos sin los que no se puede vender (ej. la galleta en el galletón, no la bolsa ni la servilleta): si a la tienda le falta alguno según el stock del sistema, el producto se ve marcado al vender.</p>
    ${errorArt ? `<div class="error">${esc(errorArt)}</div>` : ''}
    <div id="rc-items"></div>
    ${articulos ? `<label class="campo" style="margin-top:12px"><span>Agregar ingrediente (${articulos.length} disponibles)</span><input id="rc-busca" type="search" placeholder="Toca para ver la lista o busca por nombre o código…" autocomplete="off"></label>
      <div id="rc-resultados" class="resultados"></div>
      <p class="nota">${AYUDA_ARTICULOS}</p>` : ''}
    <div class="error" id="rc-error" hidden></div>
    <div class="modal-pie"><button type="button" class="btn" data-cerrar>Cancelar</button><button type="button" class="btn primario" id="rc-guardar" ${articulos || !items.length ? '' : 'disabled'} ${puede('recetas.modificar') ? '' : 'hidden'}>Guardar receta</button></div>`, null, true);

  // costo unitario de cada artículo (sin IVA): el del sistema de producción recién consultado o el último guardado
  const costoArt = new Map(receta.items.filter((i) => i.costo_unit !== null && i.costo_unit !== undefined).map((i) => [i.articulo_id, i.costo_unit]));
  (articulos || []).forEach((a) => { if (typeof a.costo === 'number') costoArt.set(a.id, a.costo); });
  const cantNum = (x) => { const n = Number(String(x).replace(',', '.')); return Number.isFinite(n) && n > 0 ? n : 0; };
  const pesos2 = (n) => (Math.abs(n) < 100 && n % 1 ? '$' + n.toLocaleString('es-CL', { maximumFractionDigits: 2 }) : pesos(Math.round(n)));
  // grupos de opciones del producto (ej. Tipo de leche): su costo es el promedio de los insumos de sus opciones × dosis
  const opcionesCosto = receta.opciones || [];
  const costoOpciones = opcionesCosto.reduce((a, g) => a + (g.costo || 0), 0);
  const tablaOpciones = opcionesCosto.length ? `<h3 style="margin:14px 0 6px;font-size:15px">Opciones al vender <small class="tenue">(costo promedio del grupo)</small></h3>
    <div class="tabla-marco"><table><thead><tr><th>Grupo</th><th class="n">Opciones con insumo</th><th class="n">Dosis</th><th class="n">Costo promedio</th></tr></thead><tbody>
    ${opcionesCosto.map((g) => `<tr><td>${esc(g.grupo)}</td><td class="n">${g.opciones}</td><td class="n">${String(g.dosis).replace('.', ',')}</td>
      <td class="n">${g.costo === null ? '<span class="tenue">Sin costo</span>' : pesos2(g.costo)}${g.costo !== null && !g.completo ? '*' : ''}</td></tr>`).join('')}</tbody></table></div>` : '';
  const resumenCosto = () => {
    const sinCosto = items.filter((i) => !costoArt.has(i.articulo_id));
    const enArticulo = (i) => cantNum(i.cr) / i.factor_receta; // cantidad en la unidad del artículo (la del costo)
    const costo = items.reduce((a, i) => a + enArticulo(i) * (costoArt.get(i.articulo_id) || 0), 0) + costoOpciones;
    const neto = Math.round(receta.precio * 100 / (100 + receta.iva_pct));
    $$('[data-costo]', f).forEach((td) => { const i = items[td.dataset.costo]; td.innerHTML = costoArt.has(i.articulo_id) ? pesos2(enArticulo(i) * costoArt.get(i.articulo_id)) : '<span class="tenue">Sin costo</span>'; });
    $('#rc-costo', f).innerHTML = !items.length && !opcionesCosto.length ? '' : `${tablaOpciones}<div class="rc-resumen">
      <div><span>Costo del producto</span><b>${pesos(Math.round(costo))}</b></div>
      <div><span>Precio de venta (con IVA)</span><b>${pesos(receta.precio)}</b></div>
      <div><span>Precio neto (sin IVA ${num(receta.iva_pct)}%)</span><b>${pesos(neto)}</b></div>
      <div><span>Margen</span><b>${pesos(neto - Math.round(costo))}</b></div>
      <div><span>CMV %</span><b>${neto ? pct(costo * 100 / neto) : '—'}</b></div></div>
      <p class="nota">Costos sin IVA del sistema de producción${receta.costos_al ? ` (al ${fechaCorta(receta.costos_al.slice(0, 10))} ${receta.costos_al.slice(11, 16)})` : ''}. Precio de la lista general.
        ${opcionesCosto.length ? `El costo incluye ${pesos2(costoOpciones)} de las opciones: el promedio de los insumos de cada grupo por sus dosis (al vender se descuenta la opción elegida).`
          : 'Lo que consume la opción elegida al vender (ej. la leche) se suma aparte.'}${opcionesCosto.some((g) => !g.completo) ? ' <b>* Alguna opción no tiene costo en el sistema de producción.</b>' : ''}${sinCosto.length ? ` <b>${sinCosto.length === 1 ? 'Un ingrediente no tiene' : `${sinCosto.length} ingredientes no tienen`} costo en el sistema de producción.</b>` : ''}</p>`;
  };
  const pintar = () => {
    $('#rc-items', f).innerHTML = items.length ? `<div class="tabla-marco"><table><thead><tr><th>Ingrediente</th><th title="Sin stock de este insumo no se puede vender el producto: se marca al vender">Clave</th><th>Cantidad</th><th>Unidad</th><th class="n">Costo unitario</th><th class="n">Costo</th><th></th></tr></thead><tbody>
      ${items.map((i, k) => `<tr><td>${esc(i.nombre)} <span class="tenue">${esc(i.codigo)}</span></td>
        <td><label class="rc-clave"><input type="checkbox" data-clave="${k}" ${i.clave ? 'checked' : ''} aria-label="${esc(i.nombre)} es insumo clave"></label></td>
        <td><input data-cant="${k}" inputmode="decimal" value="${String(i.cr).replace('.', ',')}" style="max-width:110px"></td>
        <td>${esc(i.unidad_receta)}${i.factor_receta !== 1 ? `<br><small class="tenue">1 ${esc(i.unidad)} = ${String(i.factor_receta).replace('.', ',')} ${esc(i.unidad_receta)}</small>` : ''}</td>
        <td class="n">${costoArt.has(i.articulo_id) ? `${pesos2(costoArt.get(i.articulo_id) / i.factor_receta)} <small class="tenue">/ ${esc(i.unidad_receta)}</small>` : '<span class="tenue">—</span>'}</td>
        <td class="n" data-costo="${k}"></td>
        <td class="n"><button type="button" class="enlace peligro" data-sacar="${k}">Quitar</button></td></tr>`).join('')}</tbody></table></div><div id="rc-costo"></div>`
      : '<p class="vacio">Sin ingredientes: vender este producto no descuenta stock.</p><div id="rc-costo"></div>';
    $$('[data-cant]', f).forEach((inp) => inp.oninput = () => { items[inp.dataset.cant].cr = inp.value; resumenCosto(); });
    $$('[data-clave]', f).forEach((inp) => inp.onchange = () => { items[inp.dataset.clave].clave = inp.checked ? 1 : 0; });
    $$('[data-sacar]', f).forEach((b) => b.onclick = () => { items.splice(Number(b.dataset.sacar), 1); pintar(); });
    resumenCosto();
  };
  const buscar = () => {
    const q = sinTildes($('#rc-busca', f).value.trim());
    const res = $('#rc-resultados', f);
    // sin texto se ve toda la lista: así se sabe qué artículos hay disponibles
    const lista = articulos.filter((a) => !items.some((i) => i.articulo_id === a.id) && (!q || sinTildes(a.nombre).includes(q) || sinTildes(a.codigo || '').includes(q))).slice(0, q ? 12 : 60);
    res.innerHTML = lista.length ? lista.map((a) => `<button type="button" class="resultado" data-art="${a.id}"><b>${esc(a.nombre)}</b> <span class="tenue">${esc(a.codigo || '')} · ${esc(a.unidad_receta || a.unidad || '')}</span></button>`).join('')
      : `<p class="tenue">${q ? 'Sin coincidencias.' : 'No quedan más artículos disponibles.'}</p>`;
    $$('[data-art]', res).forEach((b) => b.onclick = () => {
      const a = articulos.find((x) => x.id === Number(b.dataset.art));
      items.push({ articulo_id: a.id, codigo: a.codigo || '', nombre: a.nombre, unidad: a.unidad || '', ...uniReceta(a), cr: 1 });
      $('#rc-busca', f).value = '';
      res.innerHTML = '';
      pintar();
    });
  };
  if (articulos) { $('#rc-busca', f).oninput = buscar; $('#rc-busca', f).onfocus = buscar; }
  $('#rc-guardar', f).onclick = async () => {
    try {
      await api(`productos/${p.id}/receta`, { method: 'PUT', body: { items: items.map((i) => ({ articulo_id: i.articulo_id, cantidad_receta: String(i.cr), clave: !!i.clave })) } });
      cerrarModal();
      aviso('Receta guardada.');
      vistaProductos($('#vista'));
    } catch (e) { $('#rc-error', f).textContent = e.message; $('#rc-error', f).hidden = false; }
  };
  pintar();
}

/* ------------------------------------------------------------ listas de precios */
async function vistaListas(v) {
  const listas = await api('listas');
  if (!v.isConnected) return;
  S.listas = listas;
  const [ag, md, el] = ['agregar', 'modificar', 'eliminar'].map((a) => puede('listas_precios.' + a));
  v.innerHTML = `<div class="cabecera"><div><h1>Listas de precios</h1>
      <p>Cada tienda vende con la lista que tenga asignada (en <a href="#/tiendas" style="color:inherit">Tiendas</a>). Si un producto no tiene precio en esa lista, se usa el de la <b>Lista general</b>.</p></div>
      <button class="btn primario" id="b-lista" ${ag ? '' : 'hidden'}>Nueva lista</button></div>
    <div class="tarjeta"><div class="tabla-marco"><table><thead><tr><th>Lista</th><th>Tiendas que la usan</th><th class="n">Precios propios</th><th>Estado</th><th></th></tr></thead><tbody>
    ${listas.map((l) => `<tr class="${l.activa ? '' : 'inactivo'}"><td><b>${esc(l.nombre)}</b>${l.general ? ' <span class="etq LISTO">Precio base</span>' : ''}</td>
      <td>${l.tiendas.length ? esc(l.tiendas.join(', ')) : '<span class="tenue">Ninguna</span>'}</td>
      <td class="n">${l.general ? 'Todos' : l.precios}</td><td>${l.activa ? 'Activa' : 'Desactivada'}</td>
      <td class="n"><div class="acciones" style="justify-content:flex-end">
        <button class="btn primario" data-precios="${l.id}">${md ? 'Editar precios' : 'Ver precios'}</button>
        ${md ? `<button class="btn" data-editar="${l.id}">Nombre / estado</button>` : ''}
        ${ag ? `<button class="btn" data-duplicar="${l.id}">Duplicar</button>` : ''}
        ${el && !l.general ? `<button class="btn peligro" data-borrar="${l.id}">Eliminar</button>` : ''}</div></td></tr>`).join('')}
    </tbody></table></div>
    <p class="nota" style="margin-top:8px">Una lista asignada a una tienda no se puede desactivar ni eliminar. Una lista con ventas se desactiva en vez de eliminarse.
      Cambiar un precio no modifica las ventas ya hechas.</p></div>`;
  const buscar = (id) => listas.find((l) => l.id === Number(id));
  if ($('#b-lista', v)) $('#b-lista', v).onclick = () => formLista(null);
  $$('[data-precios]', v).forEach((b) => b.onclick = () => editorPrecios(v, Number(b.dataset.precios)));
  $$('[data-editar]', v).forEach((b) => b.onclick = () => formLista(buscar(b.dataset.editar)));
  $$('[data-duplicar]', v).forEach((b) => b.onclick = () => formLista(null, buscar(b.dataset.duplicar)));
  $$('[data-borrar]', v).forEach((b) => b.onclick = () => borrar('listas/' + b.dataset.borrar, 'la lista ' + buscar(b.dataset.borrar).nombre, () => vistaListas(v)));
}

/* Nueva lista (vacía o copiando otra), duplicar o cambiar nombre/estado */
function formLista(l, origen = null) {
  const titulo = l ? 'Lista de precios' : origen ? `Duplicar "${origen.nombre}"` : 'Nueva lista de precios';
  const f = modal(titulo, `<form><div class="campos">
      <label class="campo todo"><span>Nombre</span><input name="nombre" maxlength="60" required value="${esc(l ? l.nombre : origen ? origen.nombre + ' (copia)' : '')}" placeholder="Ej: Mall, Delivery, Aeropuerto"></label>
      ${!l && !origen ? `<label class="campo todo"><span>Partir con los precios de</span><select name="copiar_de"><option value="">Ninguna (todo al precio de la Lista general)</option>
        ${S.listas.map((x) => `<option value="${x.id}">${esc(x.nombre)}</option>`).join('')}</select></label>` : ''}
      ${l && !l.general ? `<label class="campo check"><input type="checkbox" name="activa" ${l.activa ? 'checked' : ''}><span>Activa</span></label>` : ''}
    </div>${pieForm()}</form>`);
  formulario(f, async (d) => {
    if (l) await api('listas/' + l.id, { method: 'PUT', body: { nombre: d.nombre, activa: l.general ? true : d.activa } });
    else if (origen) await api(`listas/${origen.id}/duplicar`, { body: { nombre: d.nombre } });
    else await api('listas', { body: { nombre: d.nombre, copiar_de: d.copiar_de } });
    aviso('Lista guardada.');
    setTimeout(() => vistaListas($('#vista')), 0);
  });
}

/* Editor de precios: buscar, filtrar por categoría, ajuste masivo en % y copiar de otra lista */
async function editorPrecios(v, lid) {
  const l = await api(`listas/${lid}/precios`);
  if (!v.isConnected) return;
  const editable = puede('listas_precios.modificar');
  const prods = l.productos.map((p) => ({ ...p, nuevo: p.precio })); // nuevo: valor en edición (null = usa la general)
  const cats = [...new Map(prods.map((p) => [p.categoria_id, p.categoria])).entries()];
  let q = '', cat = '';
  const cambiados = () => prods.filter((p) => p.nuevo !== p.precio);
  const visibles = () => prods.filter((p) => (!cat || String(p.categoria_id) === cat) && (!q || sinTildes(p.nombre).includes(q)));
  const efectivo = (p) => (p.nuevo === null ? p.precio_base : p.nuevo);
  v.innerHTML = `<div class="cabecera"><div><h1>Precios · ${esc(l.nombre)}</h1>
      <p>${l.general ? 'Lista general: es el precio base de cada producto. Lo usan las tiendas sin lista propia y los productos sin precio en otras listas.'
        : 'Deja un precio en blanco para que ese producto use el de la Lista general.'}</p></div>
      <div class="acciones"><button class="btn" id="ep-volver">Volver a las listas</button></div></div>
    <div class="filtros">
      <label>Buscar<input id="ep-q" type="search" placeholder="Producto"></label>
      <label>Categoría<select id="ep-cat"><option value="">Todas</option>${cats.map(([id, n]) => `<option value="${id}">${esc(n)}</option>`).join('')}</select></label>
    </div>
    ${editable ? `<div class="tarjeta ep-herramientas">
      <div class="ep-grupo"><b>Ajuste masivo</b> <span class="tenue">(a los productos que se ven en la lista de abajo)</span>
        <div class="ep-fila"><label class="campo"><span>% de cambio</span><input id="ep-pct" inputmode="decimal" placeholder="Ej: 5 o -10"></label>
          <label class="campo"><span>Redondear a</span><select id="ep-red"><option value="1">$1</option><option value="10" selected>$10</option><option value="50">$50</option><option value="100">$100</option></select></label>
          <button class="btn" id="ep-aplicar">Aplicar</button>
          ${l.general ? '' : '<button class="btn" id="ep-limpiar">Usar precio general</button>'}</div></div>
      ${l.general ? '' : `<div class="ep-grupo"><b>Copiar precios de otra lista</b> <span class="tenue">(reemplaza todos los precios de esta lista)</span>
        <div class="ep-fila"><select id="ep-origen">${(S.listas || []).filter((x) => x.id !== l.id).map((x) => `<option value="${x.id}">${esc(x.nombre)}</option>`).join('')}</select>
          <button class="btn" id="ep-copiar">Copiar</button></div></div>`}
    </div>` : ''}
    <div class="tarjeta"><div class="tabla-marco"><table class="ep-tabla"><thead><tr><th>Producto</th><th>Categoría</th>
      ${l.general ? '' : '<th class="n">Precio general</th>'}<th class="n">Precio en esta lista</th><th class="n">Diferencia</th></tr></thead><tbody id="ep-filas"></tbody></table></div></div>
    <div class="tarjeta cn-pie ep-pie" ${editable ? '' : 'hidden'}><span id="ep-estado" class="tenue"></span>
      <button class="btn" id="ep-descartar">Descartar cambios</button><button class="btn primario" id="ep-guardar">Guardar cambios</button></div>`;

  const pintar = () => {
    const filas = visibles();
    $('#ep-filas', v).innerHTML = filas.length ? filas.map((p) => {
      const dif = p.nuevo === null || l.general ? null : p.nuevo - p.precio_base;
      return `<tr class="${p.activo ? '' : 'inactivo'} ${p.nuevo !== p.precio ? 'ep-cambiado' : ''}"><td>${esc(p.nombre)}</td><td>${esc(p.categoria)}</td>
        ${l.general ? '' : `<td class="n">${pesos(p.precio_base)}</td>`}
        <td class="n"><input class="ep-precio" inputmode="numeric" pattern="[0-9]*" data-id="${p.id}" value="${p.nuevo === null ? '' : p.nuevo}"
          placeholder="${l.general ? '' : pesos(p.precio_base)}" ${editable ? '' : 'readonly'} aria-label="Precio de ${esc(p.nombre)}"></td>
        <td class="n ${dif > 0 ? 'pos' : dif < 0 ? 'neg' : ''}">${dif === null ? (p.nuevo === null ? '<span class="tenue">usa general</span>' : '') : (dif === 0 ? 'Igual' : (dif > 0 ? '+' : '') + pesos(dif) + ` (${dif > 0 ? '+' : ''}${Math.round(dif / Math.max(p.precio_base, 1) * 1000) / 10}%)`)}</td></tr>`;
    }).join('') : '<tr><td colspan="5" class="vacio">No hay productos que coincidan.</td></tr>';
    $$('.ep-precio', v).forEach((inp) => inp.onchange = () => {
      const p = prods.find((x) => x.id === Number(inp.dataset.id));
      const val = inp.value.replace(/\D/g, '');
      p.nuevo = val === '' ? (l.general ? p.precio : null) : Number(val);
      pintar();
    });
    const n = cambiados().length;
    if ($('#ep-estado', v)) $('#ep-estado', v).textContent = n ? `${n} precio(s) sin guardar` : 'Sin cambios pendientes';
  };
  $('#ep-q', v).oninput = (e) => { q = sinTildes(e.target.value.trim()); pintar(); };
  $('#ep-cat', v).onchange = (e) => { cat = e.target.value; pintar(); };
  $('#ep-volver', v).onclick = () => { if (!cambiados().length || confirm('Hay cambios sin guardar. ¿Salir igual?')) vistaListas(v); };
  if (editable) {
    $('#ep-aplicar', v).onclick = () => {
      const pct = Number(String($('#ep-pct', v).value).replace(',', '.'));
      if (!pct || !Number.isFinite(pct)) { aviso('Escribe un porcentaje, por ejemplo 5 o -10.', true); return; }
      const red = Number($('#ep-red', v).value);
      const sel = visibles();
      sel.forEach((p) => { p.nuevo = Math.max(0, Math.round(efectivo(p) * (1 + pct / 100) / red) * red); });
      aviso(`Se ajustaron ${sel.length} precio(s) en ${pct > 0 ? '+' : ''}${pct}%. Revisa y toca "Guardar cambios".`);
      pintar();
    };
    if ($('#ep-limpiar', v)) $('#ep-limpiar', v).onclick = () => { visibles().forEach((p) => { p.nuevo = null; }); pintar(); };
    if ($('#ep-copiar', v)) $('#ep-copiar', v).onclick = async () => {
      const origen = S.listas.find((x) => x.id === Number($('#ep-origen', v).value));
      if (!confirm(`¿Reemplazar todos los precios de "${l.nombre}" por los de "${origen.nombre}"?`)) return;
      try { await api(`listas/${l.id}/copiar`, { body: { desde_id: origen.id } }); aviso('Precios copiados.'); editorPrecios(v, l.id); } catch (e) { aviso(e.message, true); }
    };
    $('#ep-descartar', v).onclick = () => { prods.forEach((p) => { p.nuevo = p.precio; }); pintar(); };
    $('#ep-guardar', v).onclick = async () => {
      const lista = cambiados();
      if (!lista.length) { aviso('No hay cambios.'); return; }
      try {
        await api(`listas/${l.id}/precios`, { method: 'PUT', body: { precios: lista.map((p) => ({ producto_id: p.id, precio: p.nuevo })) } });
        aviso(`${lista.length} precio(s) guardado(s).`);
        editorPrecios(v, l.id);
      } catch (e) { aviso(e.message, true); }
    };
  }
  pintar();
}

/* ------------------------------------------------------------ administración: tiendas */
async function vistaTiendas(v) {
  [S.tiendas, S.listas] = await Promise.all([api('tiendas'), api('listas')]);
  if (!v.isConnected) return;
  const general = S.listas.find((l) => l.general);
  const nombreLista = (t) => (S.listas.find((l) => l.id === t.lista_id) || general || { nombre: '' }).nombre;
  v.innerHTML = `<div class="cabecera"><div><h1>Tiendas</h1><p>Puntos de venta donde se toman pedidos. Cada tienda vende con su lista de precios.</p></div>
    <button class="btn primario" id="b-tienda" ${puede('tiendas.agregar') ? '' : 'hidden'}>Nueva tienda</button></div>
    <div class="tarjeta"><div class="tabla-marco"><table><thead><tr><th>Nombre</th><th>Dirección</th><th>Lista de precios</th><th>Vinculada al sistema</th><th>Estado</th><th></th></tr></thead><tbody>
    ${S.tiendas.length ? S.tiendas.map((t) => `<tr class="${t.activa ? '' : 'inactivo'}"><td>${esc(t.nombre)}</td><td>${esc(t.direccion)}</td>
      <td>${esc(nombreLista(t))}${t.mp_terminal ? '<br><small class="tenue">Con máquina Mercado Pago</small>' : ''}</td>
      <td>${t.sistema_tienda_id ? 'Sí' : '<span class="tenue">No (ver Configuración)</span>'}</td><td>${t.activa ? 'Activa' : 'Desactivada'}</td>
      <td class="n"><div class="acciones" style="justify-content:flex-end">${puede('tiendas.modificar') ? `<button class="btn" data-edit="${t.id}">Editar</button>` : ''}
        ${puede('tiendas.eliminar') ? `<button class="btn peligro" data-borrar="${t.id}">Eliminar</button>` : ''}</div></td></tr>`).join('') : '<tr><td colspan="6" class="vacio">Aún no hay tiendas.</td></tr>'}
    </tbody></table></div></div>`;
  $$('[data-borrar]', v).forEach((b) => b.onclick = () => borrar('tiendas/' + b.dataset.borrar, 'la tienda', () => vistaTiendas(v)));
  $('#b-tienda').onclick = () => formTienda(null);
  $$('[data-edit]').forEach((b) => b.onclick = () => formTienda(S.tiendas.find((t) => t.id === Number(b.dataset.edit))));
}

function formTienda(t) {
  const f = modal(t ? 'Editar tienda' : 'Nueva tienda', `<form><div class="campos">
      <label class="campo todo"><span>Nombre</span><input name="nombre" maxlength="60" required value="${esc(t ? t.nombre : '')}"></label>
      <label class="campo todo"><span>Dirección</span><input name="direccion" maxlength="160" value="${esc(t ? t.direccion : '')}"></label>
      <label class="campo todo"><span>Lista de precios</span><select name="lista_id">
        ${(S.listas || []).filter((l) => l.activa || (t && t.lista_id === l.id)).map((l) => `<option value="${l.general ? '' : l.id}"
          ${(t && t.lista_id === l.id) || (l.general && !(t && t.lista_id)) ? 'selected' : ''}>${esc(l.nombre)}</option>`).join('')}</select>
        <small>Los productos que no tengan precio en la lista se venden al precio de la Lista general.</small></label>
      <label class="campo todo"><span>Máquina Mercado Pago</span><input name="mp_terminal" maxlength="80" list="mp-terminales" value="${esc(t ? t.mp_terminal || '' : '')}" placeholder="Sin máquina">
        <datalist id="mp-terminales"></datalist>
        <small>Código de la máquina (ej. NEWLAND_N950__N950NCB801293324). Sus últimos caracteres son el número de serie de la etiqueta trasera.</small></label>
      <label class="campo check"><input type="checkbox" name="activa" ${!t || t.activa ? 'checked' : ''}><span>Activa</span></label>
    </div>${pieForm()}</form>`);
  // Sugerencias: las máquinas de la cuenta de Mercado Pago (si está configurada)
  api('mp/terminales').then((lista) => {
    const dl = $('#mp-terminales', f);
    if (dl) dl.innerHTML = lista.map((x) => `<option value="${esc(x.id)}">${esc(x.operating_mode === 'PDV' ? 'Modo PDV' : 'Falta pasar a modo PDV')}</option>`).join('');
  }).catch(() => { /* Mercado Pago sin configurar */ });
  formulario(f, async (d) => {
    await api(t ? 'tiendas/' + t.id : 'tiendas', { method: t ? 'PUT' : 'POST', body: { ...d, sistema_tienda_id: t ? t.sistema_tienda_id : null } });
    aviso('Tienda guardada.');
    setTimeout(() => vistaTiendas($('#vista')), 0);
  });
}

/* ------------------------------------------------------------ administración: usuarios */
async function vistaUsuarios(v) {
  const [usuarios, tiendas, perfiles] = await Promise.all([api('usuarios'), api('tiendas'), api('perfiles')]);
  S.tiendas = tiendas;
  S.perfiles = perfiles.perfiles;
  if (!v.isConnected) return;
  v.innerHTML = `<div class="cabecera"><div><h1>Usuarios</h1><p>Cada usuario tiene un perfil (qué puede hacer) y una tienda. Sin el permiso de "todas las tiendas", solo ve su tienda.</p></div>
    <button class="btn primario" id="b-usuario" ${puede('usuarios.agregar') ? '' : 'hidden'}>Nuevo usuario</button></div>
    <div class="tarjeta"><div class="tabla-marco"><table><thead><tr><th>Nombre</th><th>Usuario</th><th>Perfil</th><th>Tienda</th><th>Estado</th><th></th></tr></thead><tbody>
    ${usuarios.map((u) => `<tr class="${u.activo ? '' : 'inactivo'}"><td>${esc(u.nombre)}</td><td>${esc(u.username)}</td><td>${esc(u.perfil || 'Sin perfil')}</td>
      <td>${u.todas_tiendas ? 'Todas' : esc(u.tienda || '')}</td><td>${u.activo ? 'Activo' : 'Desactivado'}</td>
      <td class="n"><div class="acciones" style="justify-content:flex-end">${puede('usuarios.modificar') ? `<button class="btn" data-edit="${u.id}">Editar</button>` : ''}
        ${puede('usuarios.eliminar') && u.id !== S.yo.id ? `<button class="btn peligro" data-borrar="${u.id}">Eliminar</button>` : ''}</div></td></tr>`).join('')}
    </tbody></table></div>
    <p class="nota" style="margin-top:10px">Los perfiles se definen en la pestaña ${puede('perfiles.ver') ? '<a href="#/perfiles">Perfiles</a>' : 'Perfiles'}.
    Un usuario que ya tiene ventas o cajas no se elimina: se desactiva.</p></div>`;
  $('#b-usuario').onclick = () => formUsuario(null);
  $$('[data-edit]').forEach((b) => b.onclick = () => formUsuario(usuarios.find((u) => u.id === Number(b.dataset.edit))));
  $$('[data-borrar]', v).forEach((b) => b.onclick = () => borrar('usuarios/' + b.dataset.borrar,
    'al usuario ' + usuarios.find((u) => u.id === Number(b.dataset.borrar)).nombre, () => vistaUsuarios(v)));
}

function formUsuario(u) {
  const perfilTodas = (id) => { const p = S.perfiles.find((x) => x.id === Number(id)); return !!p && p.permisos.includes('especial.todas_tiendas'); };
  const f = modal(u ? 'Editar usuario' : 'Nuevo usuario', `<form><div class="campos">
      <label class="campo todo"><span>Nombre</span><input name="nombre" maxlength="80" required value="${esc(u ? u.nombre : '')}"></label>
      <label class="campo"><span>Usuario (para ingresar)</span><input name="username" maxlength="40" autocapitalize="none" autocomplete="off" required value="${esc(u ? u.username : '')}"></label>
      <label class="campo"><span>${u ? 'Nueva clave (dejar vacío para no cambiar)' : 'Clave (mínimo 6)'}</span><input name="clave" type="password" autocomplete="new-password" ${u ? '' : 'required'} minlength="6"></label>
      <label class="campo"><span>Perfil</span><select name="perfil_id" required><option value="">— Elegir —</option>${S.perfiles.map((p) => `<option value="${p.id}" ${u && u.perfil_id === p.id ? 'selected' : ''}>${esc(p.nombre)}</option>`).join('')}</select></label>
      <label class="campo"><span>Tienda</span><select name="tienda_id"><option value="">—</option>${S.tiendas.map((t) => `<option value="${t.id}" ${u && u.tienda_id === t.id ? 'selected' : ''}>${esc(t.nombre)}</option>`).join('')}</select>
        <small id="fu-ayuda"></small></label>
      <label class="campo check"><input type="checkbox" name="activo" ${!u || u.activo ? 'checked' : ''}><span>Activo</span></label>
    </div>${pieForm()}</form>`);
  const perfil = $('[name=perfil_id]', f);
  const ayuda = () => { $('#fu-ayuda', f).textContent = perfilTodas(perfil.value) ? 'Este perfil trabaja con todas las tiendas (la tienda es opcional).' : 'Obligatoria: solo verá esta tienda.'; };
  perfil.onchange = ayuda;
  ayuda();
  formulario(f, async (d) => {
    await api(u ? 'usuarios/' + u.id : 'usuarios', { method: u ? 'PUT' : 'POST', body: d });
    aviso('Usuario guardado.');
    setTimeout(() => vistaUsuarios($('#vista')), 0);
  });
}

/* ------------------------------------------------------------ administración: perfiles de usuario */
const NOMBRE_ACCION = { ver: 'Ver', agregar: 'Agregar', modificar: 'Modificar', eliminar: 'Eliminar' };

async function vistaPerfiles(v) {
  const r = await api('perfiles');
  if (!v.isConnected) return;
  S.catalogoPermisos = r;
  const total = r.modulos.reduce((s, m) => s + Object.keys(m.acciones).length, 0) + r.especiales.length;
  v.innerHTML = `<div class="cabecera"><div><h1>Perfiles de usuario</h1><p>Un perfil define qué puede ver y hacer cada usuario. Los cambios rigen de inmediato.</p></div>
    <button class="btn primario" id="b-perfil" ${puede('perfiles.agregar') ? '' : 'hidden'}>Nuevo perfil</button></div>
    <div class="tarjeta"><div class="tabla-marco"><table><thead><tr><th>Perfil</th><th class="n">Permisos</th><th class="n">Usuarios</th><th></th></tr></thead><tbody>
    ${r.perfiles.map((p) => `<tr><td><b>${esc(p.nombre)}</b>${p.permisos.includes('perfiles.modificar') ? ' <span class="etq LISTO">Administra perfiles</span>' : ''}
      ${p.permisos.includes('especial.todas_tiendas') ? ' <span class="etq">Todas las tiendas</span>' : ''}</td>
      <td class="n">${p.permisos.length} de ${total}</td><td class="n">${p.usuarios}</td>
      <td class="n"><div class="acciones" style="justify-content:flex-end">
        <button class="btn" data-ver="${p.id}">${puede('perfiles.modificar') ? 'Editar' : 'Ver'}</button>
        ${puede('perfiles.agregar') ? `<button class="btn" data-copiar="${p.id}">Copiar</button>` : ''}
        ${puede('perfiles.eliminar') ? `<button class="btn peligro" data-borrar="${p.id}">Eliminar</button>` : ''}</div></td></tr>`).join('')}
    </tbody></table></div>
    <p class="nota" style="margin-top:10px">Siempre debe quedar al menos un usuario activo con un perfil que pueda <b>modificar perfiles</b>, y nadie puede quitarse ese acceso a sí mismo.
    Un perfil con usuarios asignados no se puede eliminar.</p></div>`;
  const buscar = (id) => r.perfiles.find((p) => p.id === Number(id));
  $('#b-perfil', v).onclick = () => formPerfil(null, []);
  $$('[data-ver]', v).forEach((b) => b.onclick = () => formPerfil(buscar(b.dataset.ver)));
  $$('[data-copiar]', v).forEach((b) => b.onclick = () => { const p = buscar(b.dataset.copiar); formPerfil(null, p.permisos, p.nombre + ' (copia)'); });
  $$('[data-borrar]', v).forEach((b) => b.onclick = () => borrar('perfiles/' + b.dataset.borrar, 'el perfil ' + buscar(b.dataset.borrar).nombre, () => vistaPerfiles(v)));
}

function formPerfil(p, permisosBase, nombreBase = '') {
  const cat = S.catalogoPermisos;
  const editable = p ? puede('perfiles.modificar') : puede('perfiles.agregar');
  const marcados = new Set(p ? p.permisos : permisosBase);
  const casilla = (permiso, titulo) => `<input type="checkbox" data-permiso="${permiso}" ${marcados.has(permiso) ? 'checked' : ''} ${editable ? '' : 'disabled'} title="${esc(titulo)}" aria-label="${esc(titulo)}">`;
  const f = modal(p ? `Perfil · ${p.nombre}` : 'Nuevo perfil', `<form>
    <label class="campo" style="max-width:360px"><span>Nombre del perfil</span><input name="nombre" maxlength="60" required value="${esc(p ? p.nombre : nombreBase)}" ${editable ? '' : 'readonly'}></label>
    <div class="tabla-marco" style="margin-top:12px"><table class="matriz"><thead><tr><th>Módulo</th>
      ${cat.acciones.map((a) => `<th class="c">${NOMBRE_ACCION[a]}${editable ? `<br><button type="button" class="enlace" data-columna="${a}">todos</button>` : ''}</th>`).join('')}</tr></thead><tbody>
      ${cat.modulos.map((m) => `<tr><td><b>${esc(m.nombre)}</b>${editable ? ` <button type="button" class="enlace" data-fila="${m.clave}">todo</button>` : ''}</td>
        ${cat.acciones.map((a) => (m.acciones[a]
          ? `<td class="c"><label class="celda">${casilla(m.clave + '.' + a, m.nombre + ': ' + m.acciones[a])}<span class="celda-txt"><b class="m-accion">${NOMBRE_ACCION[a]}</b><small>${esc(m.acciones[a])}</small></span></label></td>`
          : '<td class="c na"><span class="tenue">—</span></td>')).join('')}</tr>`).join('')}
    </tbody></table></div>
    <h3 style="margin:14px 0 6px;font-size:15px">Permisos especiales</h3>
    <div class="especiales">${cat.especiales.map((e) => `<label class="campo check">${casilla('especial.' + e.clave, e.nombre)}<span>${esc(e.nombre)}</span></label>`).join('')}</div>
    <div class="error" hidden></div>
    <div class="modal-pie"><button type="button" class="btn" data-cerrar>${editable ? 'Cancelar' : 'Cerrar'}</button>
      ${editable ? '<button type="submit" class="btn primario">Guardar perfil</button>' : ''}</div></form>`, null, true);
  // Marcar "agregar/modificar/eliminar" marca también "ver"; desmarcar "ver" desmarca el resto del módulo.
  const cajas = () => $$('[data-permiso]', f);
  f.addEventListener('change', (e) => {
    const c = e.target.closest('[data-permiso]');
    if (!c) return;
    const [mod, acc] = c.dataset.permiso.split('.');
    if (mod === 'especial') return;
    const ver = $(`[data-permiso="${mod}.ver"]`, f);
    if (acc !== 'ver' && c.checked && ver) ver.checked = true;
    if (acc === 'ver' && !c.checked) cajas().filter((x) => x.dataset.permiso.startsWith(mod + '.')).forEach((x) => { x.checked = false; });
  });
  $$('[data-columna]', f).forEach((b) => b.onclick = () => {
    const sel = cajas().filter((x) => x.dataset.permiso.endsWith('.' + b.dataset.columna) && !x.dataset.permiso.startsWith('especial.'));
    const todos = sel.every((x) => x.checked);
    sel.forEach((x) => { x.checked = !todos; x.dispatchEvent(new Event('change', { bubbles: true })); });
  });
  $$('[data-fila]', f).forEach((b) => b.onclick = () => {
    const sel = cajas().filter((x) => x.dataset.permiso.startsWith(b.dataset.fila + '.'));
    const todos = sel.every((x) => x.checked);
    sel.forEach((x) => { x.checked = !todos; });
  });
  if (!editable) return;
  formulario(f, async (d) => {
    const permisos = cajas().filter((x) => x.checked).map((x) => x.dataset.permiso);
    await api(p ? 'perfiles/' + p.id : 'perfiles', { method: p ? 'PUT' : 'POST', body: { nombre: d.nombre, permisos } });
    aviso('Perfil guardado.');
    // Si cambió el perfil propio, se recargan los permisos de esta sesión
    if (p && p.id === S.yo.perfil_id) S.yo = (await api('yo')).usuario;
    setTimeout(() => (p && p.id === S.yo.perfil_id ? enrutar() : vistaPerfiles($('#vista'))), 0);
  });
}

/* ------------------------------------------------------------ asistente Mercado Pago (Configuración)
   Paso 1 (aplicación + token) lo hace la usuaria en Mercado Pago; el resto, por tienda: 2 sucursal y caja (automático),
   3 asociar la máquina con la app de Mercado Pago (manual, en la máquina), 4 buscarla, pasarla a PDV y asignarla
   (automático) y 5 cobro de prueba. */
const mpMarca = (hecho, txt) => `<span class="mp-estado ${hecho ? 'hecho' : 'pendiente'}">${hecho ? '✓ ' : ''}${txt || (hecho ? 'Hecho' : 'Pendiente')}</span>`;

async function asistenteMp(modConf) {
  const caja = $('#mp-tiendas');
  if (!caja) return;
  let a;
  try { a = await api('mp/asistente'); } catch (ex) { caja.innerHTML = `<p class="error">${esc(ex.message)}</p>`; return; }
  if (!caja.isConnected) return;
  const ok1 = !!a.cuenta;
  const est1 = $('#mp-estado1');
  est1.className = 'mp-estado ' + (ok1 ? 'hecho' : 'pendiente');
  est1.textContent = ok1 ? (a.cuenta.prueba ? '✓ Hecho · cuenta de prueba' : '✓ Hecho') : 'Pendiente';
  $('#mp-cuenta').innerHTML = ok1 ? `Conectado a la cuenta de Mercado Pago <b>${esc(a.cuenta.nombre || a.cuenta.user_id)}</b> (N° ${esc(a.cuenta.user_id)})${a.cuenta.prueba ? ' — <b>cuenta de prueba</b>: los cobros no son reales.' : '.'}`
    : a.error_cuenta ? `<span class="error">${esc(a.error_cuenta)}</span>` : 'Aún no hay token guardado.';
  const tiendas = a.tiendas.filter((t) => t.activa);
  if (!ok1) { caja.innerHTML = '<p class="nota">Cuando el token quede guardado aparecerán aquí los pasos de cada tienda.</p>'; return; }
  caja.innerHTML = tiendas.map((t) => {
    const s = t.sucursal, ok2 = !!(s && s.completa), ok4 = !!t.mp_terminal;
    return `<div class="mp-tienda" data-tienda="${t.id}"><h3>${esc(t.nombre)}</h3>
      <div class="mp-paso"><div class="mp-paso-cab"><span class="mp-num">2</span><h4>Sucursal y caja en Mercado Pago</h4>${mpMarca(ok2)}</div>
        ${ok2 ? `<p class="nota">Sucursal N° ${esc(s.store_id)} y caja N° ${esc(s.pos_id)} (en Mercado Pago se llaman "${esc(t.nombre)}" y "${esc(t.nombre)} Caja 1").</p>` :
          `<p class="nota">El POS las crea por ti con la dirección real de la tienda.${t.sucursal_otra_cuenta ? ' Esta tienda ya tenía sucursal en otra cuenta (por ejemplo, la de prueba): para esta cuenta hay que crearla de nuevo.' : ''}</p>
           ${modConf ? `<button class="btn primario" data-mpsuc="${t.id}">Crear sucursal y caja en Mercado Pago</button>` : ''}`}
        ${s && modConf ? `<details class="mp-ayuda"><summary>Borrar y crear de nuevo</summary>
          <p class="nota">Borra en Mercado Pago la caja y la sucursal de esta tienda (solo en la cuenta conectada) para crearlas otra vez con datos nuevos.
          Si la máquina ya estaba asociada a esta caja, después hay que asociarla de nuevo (paso 3).</p>
          <button class="btn peligro" data-mpborrar="${t.id}">Borrar sucursal y caja en Mercado Pago</button></details>` : ''}</div>
      <div class="mp-paso ${ok2 ? '' : 'apagado'}"><div class="mp-paso-cab"><span class="mp-num">3</span><h4>Asociar la máquina (en la máquina, con la app de Mercado Pago)</h4>${mpMarca(ok4)}</div>
        ${ok2 && !ok4 ? `<ol class="nota">
          <li>Enciende la Point Smart 2. Aparece "Inicia sesión en este dispositivo con tu cuenta de Mercado Pago".</li>
          <li>Elige <b>Soy el dueño del negocio</b> (o <b>Soy colaborador</b> si te dieron acceso como colaboradora).</li>
          <li>La máquina muestra un código QR. En el celular abre la <b>app de Mercado Pago</b> con la cuenta que recibe el dinero, toca el ícono de QR y escanéalo.</li>
          <li>Elige la sucursal <b>${esc(t.nombre)}</b> y la caja <b>${esc(t.nombre)} Caja 1</b>, confirma la dirección y presiona <b>Confirmar</b>.</li>
          <li>Define una clave para la máquina. Cuando diga "¡Listo! Ya puedes cobrar", sigue con el paso 4.</li></ol>` : ok4 ? '<p class="nota">Máquina asociada.</p>' : '<p class="nota">Primero el paso 2.</p>'}</div>
      <div class="mp-paso ${ok2 ? '' : 'apagado'}"><div class="mp-paso-cab"><span class="mp-num">4</span><h4>Buscar la máquina, pasarla a modo PDV y asignarla a la tienda</h4>${mpMarca(ok4)}</div>
        ${ok4 ? `<p class="nota">Máquina <b>${esc(t.mp_terminal)}</b> asignada a esta tienda.</p>` : ''}
        ${ok2 ? `<div class="acciones"><button class="btn ${ok4 ? '' : 'primario'}" data-mpbuscar="${t.id}">Buscar mi máquina</button></div><div data-mpmaq="${t.id}"></div>` : ''}</div>
      <div class="mp-paso ${ok4 ? '' : 'apagado'}"><div class="mp-paso-cab"><span class="mp-num">5</span><h4>Cobro de prueba</h4>${mpMarca(false, 'Opcional')}</div>
        ${ok4 ? (a.medio ? `<p class="nota">Cobra un monto pequeño con el medio "${esc(a.medio.nombre)}" y devuélvelo al tiro. No crea ninguna venta.</p>
            <button class="btn" data-mpprueba="${t.id}">Hacer un cobro de prueba</button>`
          : `<p class="nota">Falta un medio de pago que se cobre con la máquina.</p>${modConf ? '<button class="btn" data-mpmedio>Crear medio "Tarjeta (Mercado Pago Point)"</button>' : ''}`)
          : '<p class="nota">Primero el paso 4.</p>'}</div></div>`;
  }).join('') + `<p class="nota">${a.webhook_configurado ? '✓ Aviso inmediato (webhook) configurado.' : 'Recomendado cuando el POS esté publicado en internet: configura el webhook (arriba, "Clave secreta del webhook") para que Mercado Pago avise al instante.'}</p>`;
  const recargar = () => asistenteMp(modConf);
  $$('[data-mpsuc]', caja).forEach((b) => b.onclick = () => formSucursalMp(a, a.tiendas.find((t) => t.id === Number(b.dataset.mpsuc)), recargar));
  $$('[data-mpborrar]', caja).forEach((b) => b.onclick = async () => {
    const t = a.tiendas.find((x) => x.id === Number(b.dataset.mpborrar));
    if (!confirm(`¿Borrar en Mercado Pago la sucursal y la caja de ${t.nombre}? Después podrás crearlas de nuevo.`)) return;
    b.disabled = true;
    try {
      const r = await api('mp/sucursales/' + t.id, { method: 'DELETE' });
      aviso(r.borrado.length ? `Listo: se borró ${r.borrado.join(' y ')}. Ahora créalas de nuevo.` : 'No había nada en Mercado Pago. Ahora créalas de nuevo.');
      recargar();
    } catch (ex) { aviso(ex.message, true); b.disabled = false; }
  });
  $$('[data-mpbuscar]', caja).forEach((b) => b.onclick = () => buscarMaquinaMp(Number(b.dataset.mpbuscar), modConf, recargar));
  $$('[data-mpprueba]', caja).forEach((b) => b.onclick = () => cobroPruebaMp(a, a.tiendas.find((t) => t.id === Number(b.dataset.mpprueba))));
  $$('[data-mpmedio]', caja).forEach((b) => b.onclick = async () => {
    try { const m = await api('mp/medio', { body: {} }); aviso(`Medio "${m.nombre}" listo.`); recargar(); } catch (ex) { aviso(ex.message, true); }
  });
}

/* Separa "Av. Providencia 1234, local 5" en calle y número (solo para precargar; la usuaria lo revisa). */
function separarDireccion(txt) {
  const m = /^(.*?\D)\s*#?\s*(\d+[A-Za-z]?)\b\s*,?\s*(.*)$/.exec((txt || '').trim());
  return m ? { calle: m[1].replace(/[\s,#N°º]+$/i, '').trim(), numero: m[2], referencia: m[3] } : { calle: (txt || '').trim(), numero: '', referencia: '' };
}

function formSucursalMp(a, t, alTerminar) {
  const prev = (t.sucursal && t.sucursal.direccion) || {};
  const sep = separarDireccion(t.direccion);
  const d = { calle: prev.calle || sep.calle, numero: prev.numero || sep.numero, referencia: prev.referencia || sep.referencia,
    comuna: prev.comuna || '', region: prev.region || '', ubic: prev.latitud ? `${prev.latitud}, ${prev.longitud}` : '' };
  const f = modal('Sucursal y caja en Mercado Pago · ' + t.nombre, `<form class="campos">
    <p class="nota campo todo">Mercado Pago pide la dirección <b>real</b> de la tienda: la comuna, la región y la ubicación se usan para los impuestos. Revisa que todo esté bien.</p>
    <label class="campo"><span>Calle</span><input name="calle" required maxlength="120" value="${esc(d.calle)}"></label>
    <label class="campo"><span>Número</span><input name="numero" required maxlength="20" value="${esc(d.numero)}"></label>
    <label class="campo"><span>Región</span><select name="region" required><option value="">Elige…</option>
      ${a.regiones.map((r) => `<option ${r === d.region ? 'selected' : ''}>${esc(r)}</option>`).join('')}</select></label>
    <label class="campo"><span>Comuna</span><input name="comuna" required maxlength="80" value="${esc(d.comuna)}" placeholder="Ej: Providencia" list="mp-comunas" autocomplete="off">
      <small>Elígela de la lista: Mercado Pago solo acepta sus nombres.</small></label>
    <datalist id="mp-comunas"></datalist>
    <label class="campo todo"><span>Ubicación (latitud, longitud)</span><input name="ubic" required value="${esc(d.ubic)}" placeholder="Ej: -33.4263, -70.6200" inputmode="decimal"></label>
    <p class="nota campo todo">Cómo obtenerla: abre <a href="https://www.google.com/maps" target="_blank" rel="noopener">Google Maps</a>, busca la tienda, haz <b>clic derecho</b> justo sobre el local (en el celular, mantén presionado) y toca los números que aparecen arriba: quedan copiados. Pégalos aquí.</p>
    <label class="campo todo"><span>Referencia (opcional)</span><input name="referencia" maxlength="120" value="${esc(d.referencia)}" placeholder="Ej: local 5, frente a la plaza"></label>
    <p class="error campo todo" data-err hidden></p>
    <div class="modal-pie campo todo"><button type="button" class="btn" data-cerrar>Cancelar</button><button class="btn primario" type="submit">Crear en Mercado Pago</button></div></form>`);
  const form = $('form', f), err = $('[data-err]', f);
  // Las comunas sugeridas son las del catálogo de Mercado Pago para la región elegida
  const pintarComunas = () => {
    $('#mp-comunas', f).innerHTML = ((a.comunas || {})[form.region.value] || []).map((c) => `<option value="${esc(c)}">`).join('');
  };
  form.region.addEventListener('change', pintarComunas);
  pintarComunas();
  form.onsubmit = async (e) => {
    e.preventDefault();
    err.hidden = true;
    const nums = (form.ubic.value.match(/-?\d+(?:[.,]\d+)?/g) || []).map((x) => x.replace(',', '.'));
    if (nums.length !== 2) { err.textContent = 'Pega la latitud y la longitud separadas por coma, tal como las copia Google Maps (ej: -33.4263, -70.6200).'; err.hidden = false; return; }
    const btn = $('[type=submit]', form);
    btn.disabled = true; btn.textContent = 'Creando…';
    try {
      const r = await api('mp/sucursales', { body: { tienda_id: t.id, calle: form.calle.value, numero: form.numero.value, comuna: form.comuna.value,
        region: form.region.value, referencia: form.referencia.value, latitud: nums[0], longitud: nums[1] } });
      cerrarModal();
      aviso(r.creada_sucursal || r.creada_caja ? 'Sucursal y caja creadas en Mercado Pago.' : 'La sucursal y la caja ya existían en Mercado Pago: quedaron vinculadas.');
      alTerminar();
    } catch (ex) { err.textContent = ex.message; err.hidden = false; btn.disabled = false; btn.textContent = 'Crear en Mercado Pago'; }
  };
}

async function buscarMaquinaMp(tid, modConf, alTerminar) {
  const caja = $(`[data-mpmaq="${tid}"]`);
  caja.innerHTML = '<p class="tenue">Buscando la máquina asociada a esta caja…</p>';
  try {
    const lista = await api(`mp/sucursales/${tid}/maquinas`);
    if (!lista.length) { caja.innerHTML = '<p class="nota">Todavía no hay una máquina asociada a esta caja. Haz el paso 3 en la máquina y vuelve a buscar.</p>'; return; }
    caja.innerHTML = `<div class="tabla-marco"><table><thead><tr><th>Máquina (N° de serie al final)</th><th>Modo</th><th></th></tr></thead><tbody>
      ${lista.map((x) => `<tr><td>${esc(x.id)}</td><td>${x.operating_mode === 'PDV' ? 'PDV (lista para el POS)' : esc(x.operating_mode || '?')}</td>
        <td class="n">${modConf ? `<button class="btn primario" data-mpasig="${esc(x.id)}">${x.operating_mode === 'PDV' ? 'Asignar a esta tienda' : 'Pasar a PDV y asignar'}</button>` : ''}</td></tr>`).join('')}
      </tbody></table></div>`;
    $$('[data-mpasig]', caja).forEach((b) => b.onclick = async () => {
      b.disabled = true;
      try {
        const r = await api(`mp/sucursales/${tid}/asignar`, { body: { terminal_id: b.dataset.mpasig } });
        aviso(r.cambio_pdv ? 'Máquina en modo PDV y asignada. Reiníciala (apágala y préndela) antes de cobrar.' : 'Máquina asignada a la tienda.');
        alTerminar();
      } catch (ex) { b.disabled = false; aviso(ex.message, true); }
    });
  } catch (ex) { caja.innerHTML = `<p class="error">${esc(ex.message)}</p>`; }
}

function cobroPruebaMp(a, t) {
  const f = modal('Cobro de prueba · ' + t.nombre, `<form class="campos">
    <p class="nota campo todo">Se envía el monto a la máquina de ${esc(t.nombre)}. Paga con una tarjeta ${a.cuenta && a.cuenta.prueba ? 'de prueba de Mercado Pago' : 'real (se te devolverá)'}. No se registra ninguna venta.</p>
    <label class="campo"><span>Monto</span><input name="monto" type="number" min="1" step="1" value="${a.cuenta && a.cuenta.prueba ? 1000 : 500}" required></label>
    <div class="campo todo" id="cb-maquina" hidden></div>
    <div class="campo todo" data-res></div>
    <div class="modal-pie campo todo"><button type="button" class="btn" data-cerrar>Cerrar</button><button class="btn primario" type="submit">Enviar a la máquina</button></div></form>`);
  const form = $('form', f), res = $('[data-res]', f), btn = $('[type=submit]', form);
  form.onsubmit = async (e) => {
    e.preventDefault();
    res.innerHTML = '';
    btn.disabled = true;
    try {
      let c = await api('mp/cobros', { body: { tienda_id: t.id, medio_id: a.medio.id, monto: Number(form.monto.value), venta_uuid: 'PRUEBA-' + nuevoUuid().slice(0, 30) } });
      c = await esperarMaquina(f, c, a.medio.nombre);
      mpQuitarSuelto(c.id); // es una prueba: no debe ofrecerse después para una venta
      btn.hidden = true;
      const tj = datosTarjeta({ mp_tipo_tarjeta: c.tipo_tarjeta, mp_tarjeta: c.tarjeta, mp_cuotas: c.cuotas, mp_autorizacion: c.autorizacion });
      res.innerHTML = `<p><b>✓ ¡Funcionó!</b> Pago aprobado · ${esc(tj)}.</p>
        <div class="acciones"><button type="button" class="btn primario" data-dev>Devolver el pago de prueba</button></div>`;
      $('[data-dev]', res).onclick = async (ev) => {
        ev.target.disabled = true;
        try { await api(`mp/cobros/${c.id}/devolver`, { body: {} }); res.innerHTML = '<p><b>✓ Listo:</b> pago de prueba devuelto. La máquina está lista para vender.</p>'; }
        catch (ex) { ev.target.disabled = false; aviso(ex.message, true); }
      };
    } catch (ex) { res.innerHTML = `<p class="error">${esc(ex.message)}</p>`; btn.disabled = false; }
  };
}

/* ------------------------------------------------------------ administración: configuración */
/* Mantención (solo administradores): borrar ventas de un período y tienda, por ejemplo las de prueba.
   Borra en el POS las ventas, sus pagos, cambios e historial y los turnos de caja que queden vacíos; en producción,
   sus movimientos de stock (el stock vuelve a como estaba). No se puede deshacer. */
function seccionBorrarVentas(v) {
  const hoyIso = S.hoy;
  v.insertAdjacentHTML('beforeend', `<section class="tarjeta zona-peligro"><h2>Borrar ventas</h2>
    <p class="nota">Para limpiar ventas de prueba. Borra las ventas del período y la tienda elegidos (con sus pagos, cambios e historial),
      sus <b>movimientos de stock en el sistema de producción</b> (el stock vuelve a como estaba antes de esas ventas)
      y los turnos de caja cerrados que queden sin ventas. <b>No se puede deshacer.</b></p>
    <div class="filtros" style="margin:8px 0">
      <label>Desde<input type="date" id="bv-desde" value="${esc(hoyIso)}" max="${esc(hoyIso)}"></label>
      <label>Hasta<input type="date" id="bv-hasta" value="${esc(hoyIso)}" max="${esc(hoyIso)}"></label>
      <label>Tienda<select id="bv-tienda"><option value="">Todas las tiendas</option>${(S.tiendas || []).map((t) => `<option value="${t.id}">${esc(t.nombre)}</option>`).join('')}</select></label>
      <button type="button" class="btn" id="bv-ver">Ver qué se borra</button></div>
    <div id="bv-resumen"></div></section>`);
  const datos = () => ({ desde: $('#bv-desde', v).value, hasta: $('#bv-hasta', v).value, tienda_id: $('#bv-tienda', v).value });
  const caja = $('#bv-resumen', v);
  $$('#bv-desde, #bv-hasta, #bv-tienda', v).forEach((x) => { x.onchange = () => { caja.innerHTML = ''; }; });
  $('#bv-ver', v).onclick = async () => {
    const d = datos();
    let r;
    try { r = await api('mantencion/ventas?' + new URLSearchParams(Object.entries(d).filter(([, x]) => x))); } catch (e) { aviso(e.message, true); return; }
    const periodo = r.desde === r.hasta ? fechaCorta(r.desde) : `del ${fechaCorta(r.desde)} al ${fechaCorta(r.hasta)}`;
    if (!r.ventas) { caja.innerHTML = `<p class="tenue">No hay ventas ${periodo} en ${esc(r.tienda)}.</p>`; return; }
    caja.innerHTML = `<div class="aviso-caja"><b>Se borrarán ${num(r.ventas)} venta(s) ${periodo} · ${esc(r.tienda)}</b>
        (${r.anuladas ? `${num(r.anuladas)} anulada(s); ` : ''}vendido ${pesos(r.total)}),
        ${num(r.envios_aplicados)} envío(s) de stock ya aplicados en producción y ${num(r.cajas)} turno(s) de caja.
        Se borran sin importar el medio de pago.</div>
      ${r.con_cuenta ? `<p class="nota">${num(r.con_cuenta)} de esas ventas eran a cuenta y ya se pagaron en un pago de cuenta de cliente:
        ${r.pagos_cuenta ? `se borra${r.pagos_cuenta === 1 ? '' : 'n'} también ${num(r.pagos_cuenta)} pago(s) de cuenta que solo pagaban ventas borradas` : ''}${r.pagos_cuenta && r.pagos_cuenta_parciales ? '; ' : ''}${r.pagos_cuenta_parciales ? `${num(r.pagos_cuenta_parciales)} pago(s) de cuenta que también pagaron ventas fuera del período se conservan (solo pierden las ventas borradas)` : ''}.</p>` : ''}
      <label class="campo" style="max-width:320px;margin-top:8px"><span>Para confirmar, escribe <b>BORRAR</b></span><input id="bv-confirmar" autocomplete="off"></label>
      <button type="button" class="btn peligro" id="bv-borrar" disabled>Borrar ${num(r.ventas)} venta(s) definitivamente</button>`;
    const conf = $('#bv-confirmar', v), boton = $('#bv-borrar', v);
    if (!conf) return;
    conf.oninput = () => { boton.disabled = conf.value.trim() !== 'BORRAR'; };
    boton.onclick = async () => {
      boton.disabled = true;
      boton.textContent = 'Borrando…';
      try {
        const x = await api('mantencion/ventas/borrar', { body: { ...d, confirmar: 'BORRAR' }, espera: 90000 });
        caja.innerHTML = `<p class="pos">Listo: se borraron ${num(x.ventas)} venta(s), ${num(x.movimientos)} movimiento(s) de stock en producción,
          ${num(x.cajas)} turno(s) de caja${x.pagos_cuenta ? ` y ${num(x.pagos_cuenta)} pago(s) de cuenta de clientes` : ''}.</p>`;
        aviso('Ventas borradas.');
      } catch (e) { aviso(e.message, true); boton.disabled = false; boton.textContent = `Borrar ${num(r.ventas)} venta(s) definitivamente`; }
    };
  };
}

async function vistaConfig(v) {
  const verMedios = puede('medios_pago.ver'), verConf = puede('configuracion.ver'), modConf = puede('configuracion.modificar');
  const verDesc = puede('descuentos.ver');
  const [conf, medios, tiendas, cola, mp, descTipos] = await Promise.all([verConf ? api('sistema/config') : null, verMedios ? api('medios_pago?todos=1') : [],
    api('tiendas'), verConf ? api('sincronizacion') : { envios: [], cuenta: {} }, verConf ? api('mp/config') : null,
    verDesc ? api('descuentos?todos=1') : []]);
  const prop = verConf ? await api('propina') : null;
  if (!v.isConnected) return;
  S.tiendas = tiendas;
  const c = cola.cuenta;
  const android = /Android/i.test(navigator.userAgent);
  v.innerHTML = `<div class="cabecera"><div><h1>Configuración</h1></div></div>
    ${android ? `<section class="tarjeta"><h2>Impresión en este equipo (Android)</h2>
      <label class="campo check"><input type="checkbox" id="cf-rawbt" ${imprimirConRawbt() ? 'checked' : ''}><span>Imprimir tickets y comandas directo con <b>RawBT</b> (recomendado)</span></label>
      <p class="nota">Envía el ticket a la impresora térmica ya ajustado a su largo, con corte al final. Desmárcalo para usar la ventana de impresión de Android. Se guarda solo en este equipo.</p></section>` : ''}
    ${verMedios ? `<section class="tarjeta"><h2>Medios de pago</h2>
      <div class="tabla-marco"><table><thead><tr><th>Nombre</th><th>Tiendas</th><th class="n">Orden</th><th>Estado</th><th></th></tr></thead><tbody>
      ${medios.map((m) => `<tr class="${m.activo ? '' : 'inactivo'}"><td>${esc(m.nombre)}${m.efectivo ? ' <span class="tenue">(da vuelto)</span>' : ''}${m.mp_point ? ' <span class="tenue">(máquina Mercado Pago)</span>' : ''}</td>
        <td>${(m.tiendas || []).length ? esc(m.tiendas.map((id) => (tiendas.find((t) => t.id === id) || {}).nombre || '?').join(', ')) : '<span class="tenue">Todas</span>'}</td><td class="n">${m.orden}</td>
        <td>${m.activo ? 'Activo' : 'Desactivado'}</td><td class="n"><div class="acciones" style="justify-content:flex-end">
        ${puede('medios_pago.modificar') ? `<button class="btn" data-medio="${m.id}">Editar</button>` : ''}
        ${puede('medios_pago.eliminar') && !m.efectivo ? `<button class="btn peligro" data-borrarmedio="${m.id}">Eliminar</button>` : ''}</div></td></tr>`).join('')}
      </tbody></table></div>
      <div class="modal-pie" ${puede('medios_pago.agregar') ? '' : 'hidden'}><button class="btn primario" id="b-medio">Nuevo medio de pago</button></div></section>` : ''}
    ${prop ? `<section class="tarjeta"><h2>Propina</h2>
      <form id="f-propina"><div class="campos">
        <label class="campo check todo"><input type="checkbox" name="activa" ${prop.activa ? 'checked' : ''} ${modConf ? '' : 'disabled'}><span>Ofrecer propina al cobrar</span></label>
        <label class="campo"><span>Porcentajes sugeridos</span><input name="sugeridas" value="${esc(prop.sugeridas.join(', '))}" placeholder="Ej: 10, 15" ${modConf ? '' : 'disabled'}>
          <small>Hasta 4, separados por coma. Aparecen como botones al cobrar; también se puede escribir otro porcentaje o un monto.</small></label>
      </div>
      <p class="nota">La propina se suma a lo que paga el cliente (con cualquier medio, también en la máquina Mercado Pago), pero no al total vendido: la caja y Pedidos del día la muestran aparte.</p>
      ${modConf ? '<div class="modal-pie"><button class="btn primario" type="submit">Guardar propina</button></div>' : ''}</form></section>` : ''}
    ${verDesc ? `<section class="tarjeta"><h2>Tipos de descuento</h2>
      <p class="nota">Al vender, cada descuento (por producto o al total) se hace eligiendo uno de estos tipos. Puede traer un valor sugerido, que se puede cambiar.</p>
      <div class="tabla-marco"><table><thead><tr><th>Tipo</th><th>Valor sugerido</th><th class="n">Orden</th><th>Estado</th><th></th></tr></thead><tbody>
      ${descTipos.map((t) => `<tr class="${t.activo ? '' : 'inactivo'}"><td>${esc(t.nombre)}</td>
        <td>${t.modo && t.valor ? (t.modo === 'PORCENTAJE' ? t.valor + '%' : pesos(t.valor)) : '<span class="tenue">Se escribe al vender</span>'}</td>
        <td class="n">${t.orden}</td><td>${t.activo ? 'Activo' : 'Desactivado'}</td>
        <td class="n"><div class="acciones" style="justify-content:flex-end">
          ${puede('descuentos.modificar') ? `<button class="btn" data-desctipo="${t.id}">Editar</button>` : ''}
          ${puede('descuentos.eliminar') ? `<button class="btn peligro" data-borrardesc="${t.id}">Eliminar</button>` : ''}</div></td></tr>`).join('')
        || '<tr><td colspan="5" class="vacio">Sin tipos de descuento.</td></tr>'}
      </tbody></table></div>
      <div class="modal-pie" ${puede('descuentos.modificar') ? '' : 'hidden'}><button class="btn primario" id="b-desctipo">Nuevo tipo de descuento</button></div></section>` : ''}
    ${verConf ? `
    <section class="tarjeta"><h2>Conexión con el sistema de producción</h2>
      <p class="nota">Sirve para que las ventas descuenten el stock de la tienda según las recetas. El token debe ser el mismo que está configurado en el sistema de producción.</p>
      <form id="f-conexion" class="campos">
        <label class="campo"><span>Dirección del sistema</span><input name="url" value="${esc(conf.url)}" placeholder="https://nata-schlott.onrender.com" ${conf.desde_entorno ? 'disabled' : ''}></label>
        <label class="campo"><span>Token ${conf.token_configurado ? '(ya configurado; escribe uno nuevo solo para cambiarlo)' : ''}</span><input name="token" type="password" autocomplete="off" placeholder="${conf.token_configurado ? '••••••••' : 'mínimo 16 caracteres'}" ${conf.desde_entorno ? 'disabled' : ''}></label>
        <div class="acciones campo todo"><button class="btn primario" type="submit" ${conf.desde_entorno || !modConf ? 'disabled' : ''}>Guardar</button><button class="btn" type="button" id="b-probar">Probar conexión</button></div>
        ${conf.desde_entorno ? '<p class="nota campo todo">La conexión está definida en las variables de entorno del servidor.</p>' : ''}
      </form></section>

    <section class="tarjeta" id="mp-seccion"><h2>Máquina Mercado Pago (Point) — paso a paso</h2>
      <p class="nota">Al cobrar con un medio marcado "se cobra con la máquina", el monto aparece solo en la máquina de la tienda y la venta se registra cuando el pago queda aprobado.
        Sigue los pasos en orden; cada uno muestra si ya está hecho.</p>
      <div class="mp-paso" id="mp-paso1"><div class="mp-paso-cab"><span class="mp-num">1</span><h3>Crear la aplicación en Mercado Pago y pegar el token</h3><span class="mp-estado" id="mp-estado1"></span></div>
      <details class="mp-ayuda" ${mp.token_configurado ? '' : 'open'}><summary>Cómo crear la aplicación (esto lo haces tú en Mercado Pago)</summary>
        <ol>
          <li>Entra a <a href="https://www.mercadopago.cl/developers/panel/app" target="_blank" rel="noopener">Mercado Pago Developers → Tus integraciones</a> con la cuenta que recibe el dinero.</li>
          <li>Presiona <b>Crear aplicación</b>, ponle un nombre (por ejemplo "POS Nata y Schlott"), elige <b>Pagos presenciales</b> y el producto <b>Point</b>. Mercado Pago puede pedirte verificar tu identidad.</li>
          <li>Dentro de la aplicación, abre <b>Credenciales de prueba</b> y copia el <b>Access Token</b>. Para cobrar de verdad, después usarás el de <b>Credenciales de producción</b>.</li>
          <li>Pégalo abajo y presiona <b>Guardar</b>. Escríbelo solo aquí: nunca lo envíes por chat ni correo. El POS lo guarda en el servidor y no lo vuelve a mostrar.</li>
        </ol></details>
      <form id="f-mp" class="campos">
        <label class="campo"><span>Access Token ${mp.token_configurado ? '(ya configurado; escribe uno nuevo solo para cambiarlo)' : ''}</span><input name="token" type="password" autocomplete="off" placeholder="${mp.token_configurado ? '••••••••' : 'APP_USR-…'}" ${mp.desde_entorno ? 'disabled' : ''}></label>
        <label class="campo"><span>Formato del monto</span><select name="decimales">
          <option value="0" ${mp.decimales !== '2' ? 'selected' : ''}>Chile (pesos sin decimales)</option>
          <option value="2" ${mp.decimales === '2' ? 'selected' : ''}>Otros países (2 decimales)</option></select></label>
        <label class="campo"><span>Clave secreta del webhook ${mp.webhook_configurado ? '(ya configurada)' : '(recomendada)'}</span><input name="webhook" type="password" autocomplete="off" placeholder="${mp.webhook_configurado ? '••••••••' : 'Webhooks → Configurar notificaciones'}" ${mp.webhook_desde_entorno ? 'disabled' : ''}></label>
        <p class="nota campo todo">Webhook (evento <b>Order</b>) en Mercado Pago: <code>${esc(location.origin)}/api/mp/webhook</code>.
          Avisa al POS apenas se paga, cancela o devuelve un cobro; si no está, el POS igual consulta cada pocos segundos mientras espera.
          Para probar antes de cobrar de verdad, usa primero las credenciales de prueba y después cámbialas por las de producción.</p>
        <div class="acciones campo todo"><button class="btn primario" type="submit" ${!modConf ? 'disabled' : ''}>Guardar</button></div>
        ${mp.desde_entorno ? '<p class="nota campo todo">El token está definido en las variables de entorno del servidor.</p>' : ''}
      </form>
      <p id="mp-cuenta" class="nota"></p></div>
      <div id="mp-tiendas"><p class="tenue">Consultando a Mercado Pago…</p></div>
      <details class="mp-ayuda"><summary>Todas las máquinas de la cuenta (avanzado)</summary>
        <div class="acciones" style="margin:8px 0"><button class="btn" type="button" id="b-mp-ver">Ver máquinas de la cuenta</button></div>
        <div id="mp-maquinas"></div></details></section>

    <section class="tarjeta"><h2>Tiendas vinculadas</h2>
      <p class="nota">Indica a qué tienda del sistema de producción corresponde cada tienda del POS (de ahí se descuenta el stock).</p>
      <div id="cf-vinculos"><p class="tenue">Cargando tiendas del sistema…</p></div></section>

    <section class="tarjeta"><h2>Descuentos de stock enviados al sistema</h2>
      <div class="acciones" style="margin-bottom:10px">
        <span class="etq PENDIENTE">Por enviar: ${c.PENDIENTE || 0}</span><span class="etq ANULADO">Con error: ${c.ERROR || 0}</span>
        <span class="etq ENTREGADO">Enviados: ${c.ENVIADO || 0}</span>
        <button class="btn" id="b-sync" ${modConf ? '' : 'hidden'}>Enviar ahora</button></div>
      <div class="tabla-marco"><table><thead><tr><th>Fecha</th><th>Pedido</th><th>Tipo</th><th>Estado</th><th>Detalle</th><th></th></tr></thead><tbody>
      ${cola.envios.length ? cola.envios.map((e) => `<tr><td>${fechaCorta(e.creado)} ${hora(e.creado)}</td><td>${esc(e.tienda)} N° ${e.numero}</td>
        <td>${e.tipo !== 'CONSUMO' ? 'Devolución' : /-C\d+$/.test(e.referencia || '') ? 'Cambio de producto' : 'Descuento'}</td><td>${SYNC[e.estado]}</td><td class="tenue">${esc(e.error)}</td>
        <td class="n">${e.estado === 'ERROR' && modConf ? `<div class="acciones" style="justify-content:flex-end"><button class="btn" data-reintentar="${e.id}">Reintentar</button><button class="btn peligro" data-descartar="${e.id}">Descartar</button></div>` : ''}</td></tr>`).join('')
        : '<tr><td colspan="6" class="vacio">Aún no hay envíos. Se generan al vender productos con receta.</td></tr>'}
      </tbody></table></div></section>` : ''}`;

  if (puede('perfiles.modificar')) seccionBorrarVentas(v);
  if ($('#cf-rawbt')) $('#cf-rawbt').onchange = (e) => {
    try { localStorage.setItem('pos-impresion-android', e.target.checked ? 'rawbt' : 'ventana'); } catch (ex) { /* sin almacenamiento */ }
    aviso(e.target.checked ? 'Este equipo imprimirá directo con RawBT.' : 'Este equipo usará la ventana de impresión.');
  };
  if ($('#b-medio')) $('#b-medio').onclick = () => formMedio(null);
  if ($('#b-desctipo')) $('#b-desctipo').onclick = () => formTipoDescuento(null);
  if ($('#f-propina') && modConf) $('#f-propina').onsubmit = async (e) => {
    e.preventDefault();
    const fp = e.target;
    try {
      const r = await api('propina', { method: 'PUT', body: { activa: fp.activa.checked,
        sugeridas: fp.sugeridas.value.split(/[,;\s]+/).map((x) => x.replace('%', '').trim()).filter(Boolean) } });
      S.propinaAjustes = r;
      cacheGuardar('propina', r);
      aviso('Propina guardada.');
    } catch (ex) { aviso(ex.message, true); }
  };
  $$('[data-desctipo]').forEach((b) => b.onclick = () => formTipoDescuento(descTipos.find((t) => t.id === Number(b.dataset.desctipo))));
  $$('[data-borrardesc]').forEach((b) => b.onclick = () => borrar('descuentos/' + b.dataset.borrardesc,
    'el tipo de descuento ' + descTipos.find((t) => t.id === Number(b.dataset.borrardesc)).nombre, () => vistaConfig($('#vista'))));
  $$('[data-medio]').forEach((b) => b.onclick = () => formMedio(medios.find((m) => m.id === Number(b.dataset.medio))));
  $$('[data-borrarmedio]').forEach((b) => b.onclick = () => borrar('medios_pago/' + b.dataset.borrarmedio, 'el medio de pago', () => vistaConfig(v)));
  if (!verConf) return;
  $('#f-conexion').onsubmit = async (e) => {
    e.preventDefault();
    try {
      await api('sistema/config', { method: 'PUT', body: { url: e.target.url.value, token: e.target.token.value } });
      aviso('Conexión guardada.');
      vistaConfig(v);
    } catch (ex) { aviso(ex.message, true); }
  };
  $('#b-probar').onclick = async () => {
    const f = $('#f-conexion');
    try {
      // Lo escrito y aún no guardado se guarda antes de probar: si no, se probaría la configuración anterior.
      if (modConf && !conf.desde_entorno && (f.url.value.trim().replace(/\/+$/, '') !== (conf.url || '') || f.token.value.trim())) {
        await api('sistema/config', { method: 'PUT', body: { url: f.url.value, token: f.token.value } });
      }
      await api('sistema/probar');
      aviso('Conexión guardada y correcta con el sistema de producción.');
      vistaConfig(v);
    } catch (ex) { aviso(ex.message, true); }
  };
  const guardarMp = async () => {
    const f = $('#f-mp');
    await api('mp/config', { method: 'PUT', body: { token: mp.desde_entorno ? '' : f.token.value, decimales: f.decimales.value,
      webhook_secreto: mp.webhook_desde_entorno ? '' : f.webhook.value } });
    f.token.value = '';
    f.webhook.value = '';
  };
  $('#f-mp').onsubmit = async (e) => {
    e.preventDefault();
    try { await guardarMp(); aviso('Mercado Pago guardado.'); vistaConfig(v); } catch (ex) { aviso(ex.message, true); }
  };
  $('#b-mp-ver').onclick = async () => {
    const caja = $('#mp-maquinas');
    try {
      if (modConf && $('#f-mp').token.value.trim()) await guardarMp();
      caja.innerHTML = '<p class="tenue">Consultando a Mercado Pago…</p>';
      const lista = await api('mp/terminales');
      const tiendaDe = (id) => tiendas.filter((t) => t.mp_terminal === id).map((t) => t.nombre).join(', ');
      caja.innerHTML = lista.length ? `<div class="tabla-marco"><table><thead><tr><th>Máquina</th><th>Modo</th><th>Tienda</th><th></th></tr></thead><tbody>
        ${lista.map((x) => `<tr><td>${esc(x.id)}</td><td>${x.operating_mode === 'PDV' ? 'PDV (lista para el POS)' : esc(x.operating_mode || '?') + ' — falta pasar a PDV'}</td>
          <td>${esc(tiendaDe(x.id)) || '<span class="tenue">Asígnala en Tiendas → Editar</span>'}</td>
          <td class="n">${x.operating_mode !== 'PDV' && modConf ? `<button class="btn" data-pdv="${esc(x.id)}">Pasar a modo PDV</button>` : ''}</td></tr>`).join('')}
        </tbody></table></div><p class="nota">Después de pasar una máquina a modo PDV, reiníciala.</p>`
        : '<p class="tenue">La cuenta no tiene máquinas Point asociadas. Vincula la máquina desde la app de Mercado Pago.</p>';
      $$('[data-pdv]', caja).forEach((b) => b.onclick = async () => {
        try { await api('mp/terminales/pdv', { body: { terminal_id: b.dataset.pdv } }); aviso('Listo. Reinicia la máquina.'); $('#b-mp-ver').click(); } catch (ex) { aviso(ex.message, true); }
      });
    } catch (ex) { caja.innerHTML = `<p class="error">${esc(ex.message)}</p>`; }
  };
  asistenteMp(modConf);
  $('#b-sync').onclick = async () => {
    try {
      const r = await api('sincronizacion/ejecutar', { body: {} });
      aviso(r.configurado ? `Enviados: ${r.enviados} · con error: ${r.errores} · por enviar: ${r.pendientes}` : 'Falta configurar la conexión.', !r.configurado);
      vistaConfig(v);
    } catch (ex) { aviso(ex.message, true); }
  };
  $$('[data-reintentar]').forEach((b) => b.onclick = async () => {
    try { await api(`sincronizacion/${b.dataset.reintentar}/reintentar`, { body: {} }); vistaConfig(v); } catch (ex) { aviso(ex.message, true); }
  });
  $$('[data-descartar]').forEach((b) => b.onclick = async () => {
    if (!confirm('¿Descartar este envío? El stock de esa venta no se descontará en el sistema de producción.')) return;
    try { await api(`sincronizacion/${b.dataset.descartar}/descartar`, { body: {} }); vistaConfig(v); } catch (ex) { aviso(ex.message, true); }
  });

  // Vinculación de tiendas (necesita la conexión)
  let remotas;
  try { remotas = await api('sistema/tiendas'); } catch (ex) {
    if ($('#cf-vinculos')) $('#cf-vinculos').innerHTML = `<p class="tenue">${esc(ex.message)}</p>`;
    return;
  }
  if (!$('#cf-vinculos')) return;
  $('#cf-vinculos').innerHTML = `<div class="tabla-marco"><table><thead><tr><th>Tienda del POS</th><th>Tienda del sistema de producción</th></tr></thead><tbody>
    ${tiendas.map((t) => `<tr><td>${esc(t.nombre)}</td><td><select data-vinculo="${t.id}" ${puede('tiendas.modificar') ? '' : 'disabled'}><option value="">— Sin vincular —</option>
      ${remotas.map((r) => `<option value="${r.id}" ${t.sistema_tienda_id === r.id ? 'selected' : ''}>${esc(r.nombre)}</option>`).join('')}</select></td></tr>`).join('')}
    </tbody></table></div>`;
  $$('[data-vinculo]').forEach((sel) => sel.onchange = async () => {
    const t = tiendas.find((x) => x.id === Number(sel.dataset.vinculo));
    try {
      await api('tiendas/' + t.id, { method: 'PUT', body: { ...t, sistema_tienda_id: sel.value || null } });
      t.sistema_tienda_id = sel.value ? Number(sel.value) : null;
      aviso('Tienda vinculada.');
    } catch (ex) { aviso(ex.message, true); }
  });
}

function formTipoDescuento(t) {
  const f = modal(t ? 'Editar tipo de descuento' : 'Nuevo tipo de descuento', `<form><div class="campos">
      <label class="campo todo"><span>Nombre</span><input name="nombre" maxlength="40" required value="${esc(t ? t.nombre : '')}" placeholder="Ej: Cliente frecuente, Colaborador, Promoción"></label>
      <label class="campo"><span>Valor sugerido</span><select name="modo">
        <option value="" ${!t || !t.modo ? 'selected' : ''}>Ninguno (se escribe al vender)</option>
        <option value="PORCENTAJE" ${t && t.modo === 'PORCENTAJE' ? 'selected' : ''}>Porcentaje (%)</option>
        <option value="MONTO" ${t && t.modo === 'MONTO' ? 'selected' : ''}>Pesos ($)</option></select></label>
      <label class="campo" data-valor><span>Valor</span><input name="valor" inputmode="numeric" pattern="[0-9]*" value="${t && t.valor ? t.valor : ''}" placeholder="Ej: 10"></label>
      <label class="campo"><span>Orden</span><input name="orden" type="number" inputmode="numeric" value="${t ? t.orden : 0}"></label>
      <label class="campo check"><input type="checkbox" name="activo" ${!t || t.activo ? 'checked' : ''}><span>Activo (se puede elegir al vender)</span></label>
    </div>${pieForm()}</form>`);
  const ver = () => { $('[data-valor]', f).hidden = !$('[name=modo]', f).value; };
  $('[name=modo]', f).onchange = ver;
  ver();
  formulario(f, async (d) => {
    await api(t ? 'descuentos/' + t.id : 'descuentos', { method: t ? 'PUT' : 'POST', body: d });
    aviso('Tipo de descuento guardado.');
    setTimeout(() => vistaConfig($('#vista')), 0);
  });
}

function formMedio(m) {
  const f = modal(m ? 'Editar medio de pago' : 'Nuevo medio de pago', `<form><div class="campos">
      <label class="campo todo"><span>Nombre</span><input name="nombre" maxlength="40" required value="${esc(m ? m.nombre : '')}" placeholder="Ej: Pluxee, Junaeb, Cheque"></label>
      <label class="campo"><span>Orden</span><input name="orden" type="number" inputmode="numeric" value="${m ? m.orden : 10}"></label>
      <label class="campo check"><input type="checkbox" name="activo" ${!m || m.activo ? 'checked' : ''} ${m && m.efectivo ? 'disabled' : ''}><span>Activo</span></label>
      ${m && m.efectivo ? '' : `<label class="campo check todo"><input type="checkbox" name="mp_point" ${m && m.mp_point ? 'checked' : ''}><span>Se cobra con la máquina Mercado Pago (el monto aparece en la máquina)</span></label>
      <label class="campo todo" data-mptipo><span>Tarjetas que acepta la máquina con este medio</span><select name="mp_tipo">
        <option value="">Todas (el cliente elige en la máquina)</option>
        <option value="debit_card" ${m && m.mp_tipo === 'debit_card' ? 'selected' : ''}>Solo débito</option>
        <option value="credit_card" ${m && m.mp_tipo === 'credit_card' ? 'selected' : ''}>Solo crédito</option></select>
        <small>Si eliges "solo débito" y el cliente pasa una de crédito, la máquina la rechaza.</small></label>`}
      ${m && m.efectivo ? '<p class="nota campo todo">El efectivo se usa en todas las tiendas.</p>' : `<fieldset class="campo todo tiendas-medio"><span>Tiendas donde se puede usar</span>
        <label class="check"><input type="radio" name="mt-modo" value="todas" ${!m || !(m.tiendas || []).length ? 'checked' : ''}><span>Todas las tiendas</span></label>
        <label class="check"><input type="radio" name="mt-modo" value="algunas" ${m && (m.tiendas || []).length ? 'checked' : ''}><span>Solo en estas tiendas:</span></label>
        <div class="tiendas-lista" data-mt-lista>${S.tiendas.filter((t) => t.activa || (m && (m.tiendas || []).includes(t.id))).map((t) => `<label class="check"><input type="checkbox" data-mt-tienda="${t.id}" ${m && (m.tiendas || []).includes(t.id) ? 'checked' : ''}><span>${esc(t.nombre)}</span></label>`).join('')}</div></fieldset>`}
    </div>${pieForm()}</form>`);
  const listaTiendas = $('[data-mt-lista]', f);
  if (listaTiendas) {
    const verTiendas = () => { listaTiendas.hidden = $('[name=mt-modo]:checked', f).value !== 'algunas'; };
    $$('[name=mt-modo]', f).forEach((r) => { r.onchange = verTiendas; });
    verTiendas();
  }
  const chk = $('[name=mp_point]', f);
  if (chk) {
    const ver = () => { $('[data-mptipo]', f).hidden = !chk.checked; };
    chk.onchange = ver;
    ver();
  }
  formulario(f, async (d) => {
    if (m && m.efectivo) { d.activo = true; delete d.mp_point; }
    if (listaTiendas) {
      const algunas = $('[name=mt-modo]:checked', f).value === 'algunas';
      d.tiendas = algunas ? $$('[data-mt-tienda]:checked', f).map((x) => Number(x.dataset.mtTienda)) : [];
      if (algunas && !d.tiendas.length) throw new Error('Marca al menos una tienda, o elige "Todas las tiendas".');
    }
    delete d['mt-modo'];
    await api(m ? 'medios_pago/' + m.id : 'medios_pago', { method: m ? 'PUT' : 'POST', body: d });
    aviso('Medio de pago guardado.');
    setTimeout(() => vistaConfig($('#vista')), 0);
  });
}

iniciar();
