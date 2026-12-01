"""Pruebas automaticas del POS. Usan una base de datos temporal (nunca la real) y un
"sistema de produccion" simulado que cumple el contrato de /api/pos/*.

Ejecutar:  python -m unittest -v test_pos.py
"""
import base64
import http.cookiejar
import json
import os
import re
import shutil
import sqlite3
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
from datetime import date, datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs

os.environ["POS_SILENCIO"] = "1"
os.environ.pop("POS_SISTEMA_URL", None)
os.environ.pop("POS_SISTEMA_TOKEN", None)
import app  # noqa: E402

TOKEN = "token-de-prueba-0123456789"


class SistemaFalso(BaseHTTPRequestHandler):
    """Imita el sistema de produccion: stock por tienda, consumos idempotentes y anulaciones."""

    def log_message(self, *a):
        pass

    def responder(self, codigo, datos):
        cuerpo = json.dumps(datos).encode()
        self.send_response(codigo)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(cuerpo)))
        self.end_headers()
        self.wfile.write(cuerpo)

    def autorizado(self):
        if self.headers.get("X-POS-Token") != TOKEN:
            self.responder(401, {"error": "Token inválido"})
            return False
        if self.server.caido:
            self.responder(503, {"error": "Mantención"})
            return False
        return True

    def do_GET(self):
        if not self.autorizado():
            return
        s = self.server
        if self.path == "/api/pos/ping":
            return self.responder(200, {"ok": True})
        if self.path == "/api/pos/tiendas":
            return self.responder(200, [{"id": 10, "nombre": "Providencia (sistema)", "activa": True}])
        if self.path == "/api/pos/articulos":
            return self.responder(200, list(s.articulos.values()))
        if self.path.startswith("/api/pos/movimientos?"):
            from urllib.parse import parse_qs, urlparse
            q = {k: v[0] for k, v in parse_qs(urlparse(self.path).query).items()}
            s.consultas_mov.append(q)
            if not hasattr(s, "movimientos"):
                return self.responder(404, {"error": "Ruta no encontrada."})
            return self.responder(200, [m for m in s.movimientos if m["tienda_id"] == int(q["tienda_id"])
                                        and q["desde"] <= m["fecha"][:10] <= q["hasta"]
                                        and ("articulo_id" not in q or m["articulo_id"] == int(q["articulo_id"]))])
        if self.path.startswith("/api/pos/documento?"):
            from urllib.parse import parse_qs, urlparse
            q = {k: v[0] for k, v in parse_qs(urlparse(self.path).query).items()}
            docs = getattr(s, "documentos", None)
            if docs is None:
                return self.responder(404, {"error": "Ruta no encontrada."})
            d = docs.get((q["doc_tipo"], int(q["doc_id"])))
            if not d or int(q["tienda_id"]) not in d["_tiendas"]:
                return self.responder(404, {"error": "Documento no encontrado."})
            return self.responder(200, {k: v for k, v in d.items() if k != "_tiendas"})
        if self.path.startswith("/api/pos/mermas?"):
            from urllib.parse import parse_qs, urlparse
            q = {k: v[0] for k, v in parse_qs(urlparse(self.path).query).items()}
            ms = getattr(s, "mermas", None)
            if ms is None:
                return self.responder(404, {"error": "Ruta no encontrada."})
            return self.responder(200, {"motivos": [{"id": 1, "nombre": "Vencido"}, {"id": 2, "nombre": "Roto"}],
                                        "mermas": [x for x in reversed(ms) if x["_tienda"] == int(q["tienda_id"])]})
        if self.path.startswith("/api/pos/despachos?tienda_id="):
            if not hasattr(s, "despachos"):
                return self.responder(404, {"error": "Ruta no encontrada."})
            t = int(self.path.rsplit("=", 1)[1])
            return self.responder(200, {"recibe_pos": True, "guias": [g for g in s.despachos.values() if g["_tienda"] == t]})
        if self.path.startswith("/api/pos/stock?tienda_id="):
            t = int(self.path.rsplit("=", 1)[1])
            return self.responder(200, [{"articulo_id": a["id"], "codigo": a["codigo"], "nombre": a["nombre"], "tipo": a["tipo"],
                                         "unidad": a["unidad"], "cantidad": s.stock.get((t, a["id"]), 0), "stock_minimo": 2,
                                         "categoria": "Desechables" if a["id"] == 3 else "Insumos de cafetería",
                                         "unidad_receta": a.get("unidad_receta", a["unidad"]), "factor_receta": a.get("factor_receta", 1)}
                                        for a in s.articulos.values()])
        self.responder(404, {"error": "no"})

    def do_POST(self):
        if not self.autorizado():
            return
        s = self.server
        d = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        s.llamadas.append((self.path, d))
        with s.lock:
            if self.path == "/api/pos/mermas" and hasattr(s, "mermas"):
                previas = [x for x in s.mermas if x["referencia"] == d["referencia"]]
                if previas:
                    return self.responder(200, {"ok": True, "repetido": True, "mermas": previas})
                nuevas = []
                for i in d["items"]:
                    k = (d["tienda_id"], i["articulo_id"])
                    s.stock[k] = round(s.stock.get(k, 0) - i["cantidad"], 5)
                    x = {"id": len(s.mermas) + 1, "_tienda": d["tienda_id"], "referencia": d["referencia"], "fecha": d["fecha_hora"][:10],
                         "articulo_id": i["articulo_id"], "nombre": s.articulos[i["articulo_id"]]["nombre"], "codigo": "", "unidad": "un",
                         "cantidad": i["cantidad"], "motivo_id": i["motivo_id"], "motivo": "Vencido", "obs": i["obs"], "valor": 0, "estado": "VIGENTE"}
                    s.mermas.append(x); nuevas.append(x)
                return self.responder(200, {"ok": True, "mermas": nuevas})
            if self.path == "/api/pos/mermas/anular" and hasattr(s, "mermas"):
                x = next((m for m in s.mermas if m["id"] == d["merma_id"] and m["_tienda"] == d["tienda_id"]), None)
                if not x:
                    return self.responder(404, {"error": "Merma no encontrada para esta tienda."})
                if x["estado"] != "ANULADO":
                    x["estado"] = "ANULADO"
                    k = (d["tienda_id"], x["articulo_id"])
                    s.stock[k] = round(s.stock.get(k, 0) + x["cantidad"], 5)
                return self.responder(200, {"ok": True})
            if self.path == "/api/pos/consumos":
                if d["referencia"] in s.consumos:
                    return self.responder(200, {"ok": True, "id": 1})
                for i in d["items"]:
                    if s.stock.get((d["tienda_id"], i["articulo_id"]), 0) < i["cantidad"] - 1e-9:
                        return self.responder(409, {"error": "Stock insuficiente de " + s.articulos[i["articulo_id"]]["nombre"]})
                for i in d["items"]:
                    s.stock[(d["tienda_id"], i["articulo_id"])] -= i["cantidad"]
                s.consumos[d["referencia"]] = d
                return self.responder(200, {"ok": True, "id": len(s.consumos)})
            if self.path == "/api/pos/inventarios":
                if d["referencia"] in s.inventarios:
                    return self.responder(200, {**s.inventarios[d["referencia"]], "repetido": True})
                ajustes = []
                for i in d["items"]:
                    actual = s.stock.get((d["tienda_id"], i["articulo_id"]), 0)
                    ajustes.append({"articulo_id": i["articulo_id"], "stock_sistema": actual, "conteo": i["conteo"],
                                    "diferencia": round(i["conteo"] - actual, 5)})
                    s.stock[(d["tienda_id"], i["articulo_id"])] = i["conteo"]
                s.inventarios[d["referencia"]] = {"ok": True, "id": len(s.inventarios) + 1, "ajustes": ajustes}
                return self.responder(200, s.inventarios[d["referencia"]])
            if self.path == "/api/pos/transferencias":
                if d["referencia"] in s.transferencias:
                    return self.responder(200, {"ok": True, "id": 1, "repetido": True})
                signo = -1 if d["tipo"] == "SALIDA" else 1
                for i in d["items"]:
                    if signo < 0 and s.stock.get((d["tienda_id"], i["articulo_id"]), 0) < i["cantidad"] - 1e-9:
                        return self.responder(409, {"error": "Stock insuficiente de " + s.articulos[i["articulo_id"]]["nombre"]})
                for i in d["items"]:
                    k = (d["tienda_id"], i["articulo_id"])
                    s.stock[k] = round(s.stock.get(k, 0) + signo * i["cantidad"], 5)
                s.transferencias[d["referencia"]] = d
                return self.responder(200, {"ok": True, "id": len(s.transferencias)})
            if self.path == "/api/pos/transferencias/anular":
                t = s.transferencias.get(d["referencia"])
                if not t:
                    return self.responder(404, {"error": "No existe"})
                if not t.get("anulada"):
                    signo = 1 if t["tipo"] == "SALIDA" else -1
                    for i in t["items"]:
                        s.stock[(t["tienda_id"], i["articulo_id"])] += signo * i["cantidad"]
                    t["anulada"] = True
                return self.responder(200, {"ok": True})
            if self.path == "/api/pos/ventas/borrar":
                n = 0
                for ref in d["referencias"]:
                    c = s.consumos.pop(ref, None)
                    if c:  # como si nunca se hubiera vendido: vuelve lo que descontó
                        for i in c["items"]:
                            s.stock[(c["tienda_id"], i["articulo_id"])] = round(s.stock.get((c["tienda_id"], i["articulo_id"]), 0) + i["cantidad"], 5)
                        n += 1
                return self.responder(200, {"ok": True, "documentos": n, "movimientos": n})
            if self.path == "/api/pos/cambios":
                if d["referencia"] in s.consumos:
                    return self.responder(200, {"ok": True, "id": 1, "repetido": True})
                for i in d["entradas"]:
                    s.stock[(d["tienda_id"], i["articulo_id"])] = round(s.stock.get((d["tienda_id"], i["articulo_id"]), 0) + i["cantidad"], 5)
                for i in d["salidas"]:
                    s.stock[(d["tienda_id"], i["articulo_id"])] = round(s.stock.get((d["tienda_id"], i["articulo_id"]), 0) - i["cantidad"], 5)
                # como un consumo: al anularlo se devuelven las salidas y se quitan las entradas
                s.consumos[d["referencia"]] = {**d, "items": [*d["salidas"], *({**i, "cantidad": -i["cantidad"]} for i in d["entradas"])]}
                return self.responder(200, {"ok": True, "id": len(s.consumos)})
            if self.path == "/api/pos/despachos/recibir":
                g = s.despachos.get(d["despacho_id"])
                if not g or g["_tienda"] != d["tienda_id"]:
                    return self.responder(404, {"error": "Guía no encontrada para esta tienda."})
                if g["recepcion"] == "RECIBIDA":
                    if g["_ref"] == d["referencia"]:
                        return self.responder(200, {"ok": True})
                    return self.responder(409, {"error": "Esta guía ya fue recibida."})
                rec = {i["articulo_id"]: i["recibido"] for i in d["items"]}
                for i in g["items"]:
                    if rec.get(i["articulo_id"], i["cantidad"]) > i["cantidad"]:
                        return self.responder(400, {"error": "No se puede recibir más de lo despachado."})
                for i in g["items"]:
                    i["recibido"] = rec.get(i["articulo_id"], i["cantidad"])
                    k = (d["tienda_id"], i["articulo_id"])
                    s.stock[k] = round(s.stock.get(k, 0) + i["recibido"], 5)
                g.update(recepcion="RECIBIDA", recibido="2026-11-17 10:00:00", recibido_por=d["responsable"], obs_recepcion=d["obs"], _ref=d["referencia"])
                return self.responder(200, {"ok": True})
            if self.path == "/api/pos/despachos/editar-recepcion":
                g = s.despachos.get(d["despacho_id"])
                if not g or g["_tienda"] != d["tienda_id"]:
                    return self.responder(404, {"error": "Guía no encontrada para esta tienda."})
                hechas = g.setdefault("_correcciones", {})
                if d["referencia"] in hechas:
                    return self.responder(200, {"ok": True, "cambios": hechas[d["referencia"]]})
                if g["recepcion"] != "RECIBIDA":
                    return self.responder(409, {"error": "Esta guía aún no se recibe."})
                por = {i["articulo_id"]: i for i in g["items"]}
                cambios = []
                for x in d["items"]:
                    i = por[x["articulo_id"]]
                    if x["recibido"] > i["cantidad"]:
                        return self.responder(400, {"error": "No se puede recibir más de lo despachado."})
                for x in d["items"]:
                    i = por[x["articulo_id"]]
                    k = (d["tienda_id"], i["articulo_id"])
                    s.stock[k] = round(s.stock.get(k, 0) + x["recibido"] - i["recibido"], 5)
                    cambios.append(f"{i['nombre']}: recibido {i['recibido']:g} → {x['recibido']:g}")
                    i["recibido"] = x["recibido"]
                hechas[d["referencia"]] = cambios
                return self.responder(200, {"ok": True, "cambios": cambios})
            if self.path == "/api/pos/consumos/anular":
                c = s.consumos.pop(d["referencia"], None)
                if c:
                    for i in c["items"]:
                        s.stock[(c["tienda_id"], i["articulo_id"])] += i["cantidad"]
                return self.responder(200, {"ok": True})
        self.responder(404, {"error": "no"})


class Cliente:
    def __init__(self, base):
        self.base = base
        self.abridor = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
        self.cabeceras = {}  # ej. zona horaria del dispositivo

    def pedir(self, metodo, ruta, datos=None):
        cuerpo = json.dumps(datos).encode() if datos is not None else None
        req = urllib.request.Request(self.base + ruta, data=cuerpo, method=metodo, headers=dict(self.cabeceras))
        if cuerpo is not None:
            req.add_header("Content-Type", "application/json")
        try:
            with self.abridor.open(req, timeout=15) as r:
                return r.status, json.loads(r.read() or b"{}")
        except urllib.error.HTTPError as e:
            return e.code, json.loads(e.read() or b"{}")

    def get(self, ruta):
        return self.pedir("GET", ruta)

    def post(self, ruta, datos=None):
        return self.pedir("POST", ruta, datos if datos is not None else {})

    def put(self, ruta, datos):
        return self.pedir("PUT", ruta, datos)

    def delete(self, ruta):
        return self.pedir("DELETE", ruta)

    def ok(self, metodo, ruta, datos=None):
        codigo, r = self.pedir(metodo, ruta, datos)
        assert codigo == 200, f"{metodo} {ruta} -> {codigo} {r}"
        return r


class Base(unittest.TestCase):
    def setUp(self):
        app.INTENTOS.clear()
        self.dir = tempfile.mkdtemp(prefix="pos_prueba_")
        self.srv = app.crear_servidor("127.0.0.1", 0, os.path.join(self.dir, "prueba.db"))
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()
        self.base = f"http://127.0.0.1:{self.srv.server_address[1]}"
        self.admin = Cliente(self.base)
        # sistema de produccion simulado
        self.sis = ThreadingHTTPServer(("127.0.0.1", 0), SistemaFalso)
        self.sis.caido = False
        self.sis.lock = threading.Lock()
        self.sis.llamadas = []
        self.sis.consumos = {}
        self.sis.inventarios = {}
        self.sis.transferencias = {}
        self.sis.consultas_mov = []
        self.sis.articulos = {1: {"id": 1, "codigo": "IN-0001", "nombre": "Café en grano", "tipo": "INSUMO", "unidad": "kg"},
                              2: {"id": 2, "codigo": "IN-0002", "nombre": "Leche entera", "tipo": "INSUMO", "unidad": "lt"},
                              3: {"id": 3, "codigo": "IN-0003", "nombre": "Vaso 8 oz", "tipo": "INSUMO", "unidad": "un"}}
        self.sis.stock = {(10, 1): 1.0, (10, 2): 5.0, (10, 3): 100.0}
        threading.Thread(target=self.sis.serve_forever, daemon=True).start()
        self.url_sis = f"http://127.0.0.1:{self.sis.server_address[1]}"

    def tearDown(self):
        for s in (self.srv, self.sis):
            s.shutdown()
            s.server_close()
        shutil.rmtree(self.dir, ignore_errors=True)

    # -- ayudas
    def instalar(self):
        self.admin.ok("POST", "/api/instalar", {"nombre": "Dueño", "username": "admin", "clave": "secreta1"})

    def preparar(self):
        """Admin, dos tiendas, vendedores, un encargado, catalogo y medios de pago."""
        self.instalar()
        self.t1 = self.admin.ok("POST", "/api/tiendas", {"nombre": "Providencia", "direccion": "Av. 1"})
        self.t2 = self.admin.ok("POST", "/api/tiendas", {"nombre": "Ñuñoa"})
        for user, rol, t in (("vend1", "VENDEDOR", self.t1), ("enc1", "ENCARGADO", self.t1), ("vend2", "VENDEDOR", self.t2)):
            self.admin.ok("POST", "/api/usuarios", {"nombre": user, "username": user, "clave": "clave123",
                                                    "rol": rol, "tienda_id": t["id"]})
        self.cat = self.admin.ok("POST", "/api/categorias", {"nombre": "Tortas", "orden": 1})
        self.cat2 = self.admin.ok("POST", "/api/categorias", {"nombre": "Café", "orden": 0})
        self.torta = self.admin.ok("POST", "/api/productos", {"nombre": "Torta mil hojas", "precio": "4500", "categoria_id": self.cat["id"]})
        self.cafe = self.admin.ok("POST", "/api/productos", {"nombre": "Café con leche", "precio": 2200, "categoria_id": self.cat2["id"]})
        self.medios = {m["nombre"]: m["id"] for m in self.admin.ok("GET", "/api/medios_pago")}

    def entrar(self, usuario, clave="clave123"):
        c = Cliente(self.base)
        c.ok("POST", "/api/login", {"username": usuario, "clave": clave})
        return c

    def abrir(self, quien, fondo=10000, tienda=None):
        datos = {"fondo_inicial": fondo}
        if tienda:
            datos["tienda_id"] = tienda
        return quien.ok("POST", "/api/caja/abrir", datos)

    def pagar(self, total, medio="Débito"):
        return [{"medio_id": self.medios[medio], "monto": total}]

    def pedido(self, quien, pagos=None, **extra):
        datos = {"items": [{"producto_id": self.torta["id"], "cantidad": 2},
                           {"producto_id": self.cafe["id"], "cantidad": 1, "nota": "sin azúcar"}],
                 "pagos": pagos if pagos is not None else self.pagar(11200)}
        datos.update(extra)
        return quien.ok("POST", "/api/pedidos", datos)

    def conectar_sistema(self):
        self.admin.ok("PUT", "/api/sistema/config", {"url": self.url_sis, "token": TOKEN})
        self.admin.ok("PUT", f"/api/tiendas/{self.t1['id']}", {"nombre": "Providencia", "sistema_tienda_id": 10})

    def sincronizar(self):
        return self.admin.ok("POST", "/api/sincronizacion/ejecutar")


class PruebasBasicas(Base):
    def test_instalacion_unica_y_login(self):
        self.assertTrue(self.admin.ok("GET", "/api/estado")["necesita_instalacion"])
        self.assertEqual(self.admin.get("/api/yo")[0], 401)
        self.instalar()
        yo = self.admin.ok("GET", "/api/yo")["usuario"]
        self.assertEqual(yo["perfil"], "Administrador")
        self.assertIn("perfiles.modificar", yo["permisos"])
        otro = Cliente(self.base)
        self.assertEqual(otro.post("/api/instalar", {"nombre": "X", "username": "x", "clave": "otraclave"})[0], 409)
        self.assertEqual(otro.post("/api/login", {"username": "admin", "clave": "mala"})[0], 401)
        otro.ok("POST", "/api/login", {"username": "ADMIN", "clave": "secreta1"})
        otro.ok("POST", "/api/logout")
        self.assertEqual(otro.get("/api/yo")[0], 401)

    def test_clave_de_instalacion(self):
        original = app.CLAVE_INSTALACION
        app.CLAVE_INSTALACION = "abc-123"
        try:
            self.assertEqual(self.admin.post("/api/instalar", {"nombre": "A", "username": "a", "clave": "secreta1"})[0], 403)
            self.admin.ok("POST", "/api/instalar", {"nombre": "A", "username": "a", "clave": "secreta1", "clave_instalacion": "abc-123"})
        finally:
            app.CLAVE_INSTALACION = original

    def test_bloqueo_por_intentos_fallidos(self):
        self.instalar()
        c = Cliente(self.base)
        for _ in range(8):
            self.assertEqual(c.post("/api/login", {"username": "admin", "clave": "mala"})[0], 401)
        self.assertEqual(c.post("/api/login", {"username": "admin", "clave": "secreta1"})[0], 429)

    def test_cambiar_clave(self):
        self.preparar()
        v = self.entrar("vend1")
        self.assertEqual(v.post("/api/cambiar_clave", {"actual": "mala", "nueva": "nueva123"})[0], 400)
        v.ok("POST", "/api/cambiar_clave", {"actual": "clave123", "nueva": "nueva123"})
        self.entrar("vend1", "nueva123")

    def test_catalogo_y_validaciones(self):
        self.preparar()
        cats = self.admin.ok("GET", "/api/catalogo")["categorias"]
        self.assertEqual([c["nombre"] for c in cats], ["Café", "Tortas"])
        self.assertEqual(cats[1]["productos"][0]["precio"], 4500)
        self.assertEqual(self.admin.post("/api/productos", {"nombre": "X", "precio": "abc", "categoria_id": self.cat["id"]})[0], 400)
        self.assertEqual(self.admin.post("/api/productos", {"nombre": "X", "precio": -1, "categoria_id": self.cat["id"]})[0], 400)
        self.assertEqual(self.admin.post("/api/productos", {"nombre": "torta MIL hojas", "precio": 1, "categoria_id": self.cat["id"]})[0], 400)
        self.assertEqual(self.admin.post("/api/categorias", {"nombre": "tortas"})[0], 400)
        self.admin.ok("PUT", f"/api/productos/{self.cafe['id']}", {**self.cafe, "activo": False})
        self.assertEqual(sum(len(c["productos"]) for c in self.admin.ok("GET", "/api/catalogo")["categorias"]), 1)
        self.assertEqual(sum(len(c["productos"]) for c in self.admin.ok("GET", "/api/catalogo?todos=1")["categorias"]), 2)

    def test_vendedor_no_administra(self):
        self.preparar()
        v = self.entrar("vend1")
        self.assertEqual(v.post("/api/productos", {"nombre": "X", "precio": 1, "categoria_id": self.cat["id"]})[0], 403)
        self.assertEqual(v.post("/api/tiendas", {"nombre": "X"})[0], 403)
        self.assertEqual(v.get("/api/usuarios")[0], 403)
        self.assertEqual(v.get("/api/catalogo?todos=1")[0], 403)
        self.assertEqual(v.post("/api/medios_pago", {"nombre": "Cheque"})[0], 403)
        self.assertEqual(v.get("/api/sistema/config")[0], 403)
        self.assertEqual(v.get("/api/sincronizacion")[0], 403)
        self.assertEqual(v.get(f"/api/productos/{self.torta['id']}/receta")[0], 403)
        self.assertEqual([t["nombre"] for t in v.ok("GET", "/api/tiendas")], ["Providencia"])

    def test_usuarios_y_tiendas_desactivados(self):
        self.preparar()
        v = self.entrar("vend1")
        usuarios = {u["username"]: u for u in self.admin.ok("GET", "/api/usuarios")}
        self.assertEqual(self.admin.post("/api/usuarios", {"nombre": "Z", "username": "z", "clave": "clave123", "rol": "VENDEDOR"})[0], 400)
        self.assertEqual(self.admin.post("/api/usuarios", {"nombre": "Z", "username": "con espacio", "clave": "clave123", "rol": "ADMIN"})[0], 400)
        yo = usuarios["admin"]
        self.assertEqual(self.admin.put(f"/api/usuarios/{yo['id']}", {**yo, "rol": "VENDEDOR", "perfil_id": None, "tienda_id": self.t1["id"]})[0], 409)
        u = usuarios["vend1"]
        self.admin.ok("PUT", f"/api/usuarios/{u['id']}", {**u, "activo": False})
        self.assertEqual(v.get("/api/yo")[0], 401)
        self.assertEqual(Cliente(self.base).post("/api/login", {"username": "vend1", "clave": "clave123"})[0], 403)
        v2 = self.entrar("vend2")
        self.admin.ok("PUT", f"/api/tiendas/{self.t2['id']}", {"nombre": "Ñuñoa", "activa": False})
        self.assertEqual(v2.get("/api/pedidos")[0], 403)

    def test_archivos_estaticos_y_rutas(self):
        with urllib.request.urlopen(self.base + "/") as r:
            self.assertIn(b"POS Nata", r.read())
        with urllib.request.urlopen(self.base + "/app.js") as r:
            self.assertIn("javascript", r.headers["Content-Type"])
        with urllib.request.urlopen(self.base + "/../app.py") as r:
            self.assertNotIn(b"import", r.read())
        self.instalar()
        self.assertEqual(self.admin.get("/api/no-existe")[0], 404)
        self.assertEqual(self.admin.get("/api/pedidos/abc")[0], 404)


class PruebasComposicionProducto(Base):
    def test_composicion_se_guarda_y_se_ve_al_vender(self):
        self.preparar()
        cid = self.cat2["id"]
        nuevo = self.admin.ok("POST", "/api/productos", {"nombre": "Latte", "precio": 3490, "categoria_id": cid,
                                                         "descripcion": "  Espresso doble,\n leche entera   vaporizada y espuma. "})
        self.assertEqual(nuevo["descripcion"], "Espresso doble, leche entera vaporizada y espuma.")
        # sin el campo se conserva; vacío la borra
        self.admin.ok("PUT", f"/api/productos/{nuevo['id']}", {"nombre": "Latte", "precio": 3590, "categoria_id": cid})
        cat = self.entrar("vend1").ok("GET", "/api/catalogo")
        prod = next(p for c in cat["categorias"] for p in c["productos"] if p["id"] == nuevo["id"])
        self.assertEqual((prod["descripcion"], prod["precio"]), ("Espresso doble, leche entera vaporizada y espuma.", 3590))
        self.assertEqual(self.admin.ok("PUT", f"/api/productos/{nuevo['id']}", {"nombre": "Latte", "precio": 3590, "categoria_id": cid,
                                                                                "descripcion": ""})["descripcion"], "")
        self.assertEqual(self.admin.put(f"/api/productos/{nuevo['id']}", {"nombre": "Latte", "precio": 3590, "categoria_id": cid,
                                                                          "descripcion": "x" * 301})[0], 400)
        # los productos de antes quedan sin composición
        self.assertEqual(next(p for c in cat["categorias"] for p in c["productos"] if p["id"] == self.cafe["id"])["descripcion"], "")


class PruebasZonaHoraria(Base):
    def test_zona_dispositivo(self):
        self.assertIsNone(app.zona_dispositivo("", ""))
        self.assertIsNone(app.zona_dispositivo("../../etc/passwd", "abc"))
        self.assertIsNone(app.zona_dispositivo(None, "99999"))
        z = app.zona_dispositivo("Zona/Inexistente", "180")  # nombre desconocido: se usa la diferencia con UTC
        self.assertEqual(z.utcoffset(None), timedelta(hours=-3))
        if app.ZoneInfo:  # el servidor conoce los nombres de zona (Render, Linux)
            self.assertEqual(str(app.zona_dispositivo("Asia/Tokyo", "")), "Asia/Tokyo")
        # al llamar al sistema de producción se manda la zona de la tienda
        app._ZONA.tz = app.zona_dispositivo("", "-540")
        try:
            self.assertEqual(app.cabeceras_zona().get("X-Zona-Offset"), "-540")
        finally:
            app._ZONA.tz = None

    def test_hora_segun_el_dispositivo(self):
        self.preparar()
        v = self.entrar("vend1")
        self.abrir(v)
        # Kiritimati (UTC+14) y Pago Pago (UTC-11): siempre en días distintos
        este, oeste = {"X-Zona-Offset": "-840"}, {"X-Zona-Offset": "660"}
        v.cabeceras = este
        hoy_este = v.ok("GET", "/api/estado")["hoy"]
        p1 = self.pedido(v)
        v.cabeceras = oeste
        hoy_oeste = v.ok("GET", "/api/estado")["hoy"]
        p2 = self.pedido(v)
        # están a 25 h: según la hora UTC quedan a 1 o 2 días; cada una debe ser la fecha de su zona
        utc = datetime.now(timezone.utc)
        self.assertEqual(hoy_este, (utc + timedelta(hours=14)).date().isoformat())
        self.assertEqual(hoy_oeste, (utc - timedelta(hours=11)).date().isoformat())
        self.assertGreaterEqual((date.fromisoformat(hoy_este) - date.fromisoformat(hoy_oeste)).days, 1)
        esperado = (datetime.now(timezone.utc) + timedelta(hours=14)).strftime("%Y-%m-%d %H")
        self.assertEqual(p1["creado"][:13], esperado)
        self.assertEqual(p1["fecha"], hoy_este)
        self.assertEqual(p2["fecha"], hoy_oeste)


class PruebasCobroYCaja(Base):
    def test_no_se_vende_con_caja_cerrada(self):
        self.preparar()
        v = self.entrar("vend1")
        self.assertIsNone(v.ok("GET", "/api/caja")["caja"])
        codigo, r = v.post("/api/pedidos", {"items": [{"producto_id": self.torta["id"], "cantidad": 1}], "pagos": self.pagar(4500)})
        self.assertEqual(codigo, 409)
        self.abrir(v)
        self.assertEqual(v.post("/api/caja/abrir", {"fondo_inicial": 0})[0], 409)  # una caja abierta por tienda
        self.assertEqual(self.pedido(v)["numero"], 1)

    def test_pedido_total_numeracion_y_pago_mixto(self):
        self.preparar()
        v1, v2 = self.entrar("vend1"), self.entrar("vend2")
        self.abrir(v1)
        self.abrir(v2)
        pagos = [{"medio_id": self.medios["Efectivo"], "monto": 5000, "recibido": 10000},
                 {"medio_id": self.medios["Débito"], "monto": 6200}]
        p1 = self.pedido(v1, pagos=pagos, cliente="Ana", precio_trucho=1)
        self.assertEqual(p1["total"], 11200)
        self.assertEqual(p1["numero"], 1)
        self.assertEqual(p1["estado"], "PENDIENTE")
        efectivo = p1["pagos"][0]
        self.assertEqual((efectivo["monto"], efectivo["recibido"], efectivo["vuelto"]), (5000, 10000, 5000))
        self.assertEqual(p1["pagos"][1]["vuelto"], 0)
        self.assertEqual(self.pedido(v1)["numero"], 2)
        self.assertEqual(self.pedido(v2)["numero"], 1)
        self.assertEqual(v1.post("/api/pedidos", {"tienda_id": self.t2["id"], "items": [{"producto_id": self.torta["id"], "cantidad": 1}],
                                                  "pagos": self.pagar(4500)})[0], 403)

    def test_pagos_invalidos(self):
        self.preparar()
        v = self.entrar("vend1")
        self.abrir(v)
        ef, deb = self.medios["Efectivo"], self.medios["Débito"]
        malos = [
            [],                                                     # sin pago
            [{"medio_id": deb, "monto": 11000}],                    # falta plata
            [{"medio_id": deb, "monto": 11300}],                    # sobra (no efectivo)
            [{"medio_id": ef, "monto": 11200, "recibido": 10000}],  # recibio menos
            [{"medio_id": 999, "monto": 11200}],                    # medio inexistente
            [{"medio_id": deb, "monto": 0}, {"medio_id": ef, "monto": 11200}],
        ]
        for pagos in malos:
            codigo, _ = v.post("/api/pedidos", {"items": [{"producto_id": self.torta["id"], "cantidad": 2},
                                                          {"producto_id": self.cafe["id"], "cantidad": 1}], "pagos": pagos})
            self.assertEqual(codigo, 400, pagos)
        for items in ([], [{"producto_id": 9999, "cantidad": 1}], [{"producto_id": self.torta["id"], "cantidad": 1.5}]):
            self.assertEqual(v.post("/api/pedidos", {"items": items, "pagos": self.pagar(4500)})[0], 400, items)

    def test_medios_configurables(self):
        self.preparar()
        nuevo = self.admin.ok("POST", "/api/medios_pago", {"nombre": "Pluxee", "orden": 9})
        self.assertEqual(self.admin.post("/api/medios_pago", {"nombre": "pluxee"})[0], 400)
        self.assertEqual(self.admin.put(f"/api/medios_pago/{self.medios['Efectivo']}", {"nombre": "Efectivo", "activo": False})[0], 400)
        v = self.entrar("vend1")
        self.assertIn("Pluxee", [m["nombre"] for m in v.ok("GET", "/api/medios_pago")])
        self.abrir(v)
        p = self.pedido(v, pagos=[{"medio_id": nuevo["id"], "monto": 11200}])
        self.assertEqual(p["pagos"][0]["nombre"], "Pluxee")
        self.admin.ok("PUT", f"/api/medios_pago/{nuevo['id']}", {"nombre": "Pluxee", "activo": False})
        self.assertNotIn("Pluxee", [m["nombre"] for m in v.ok("GET", "/api/medios_pago")])
        self.assertEqual(v.post("/api/pedidos", {"items": [{"producto_id": self.torta["id"], "cantidad": 1}],
                                                 "pagos": [{"medio_id": nuevo["id"], "monto": 4500}]})[0], 400)

    def test_cierre_de_caja_cuadra_por_medio(self):
        self.preparar()
        v, enc = self.entrar("vend1"), self.entrar("enc1")
        caja = self.abrir(v, fondo=20000)
        self.pedido(v, pagos=[{"medio_id": self.medios["Efectivo"], "monto": 11200, "recibido": 20000}])
        self.pedido(v, pagos=[{"medio_id": self.medios["Efectivo"], "monto": 3000}, {"medio_id": self.medios["Crédito"], "monto": 8200}])
        anulado = self.pedido(v, pagos=self.pagar(11200, "Transferencia"))
        v.ok("POST", f"/api/pedidos/{anulado['id']}/estado", {"estado": "ANULADO", "motivo": "error"})
        actual = v.ok("GET", "/api/caja")["caja"]
        por = {m["nombre"]: m for m in actual["resumen"]["medios"]}
        self.assertEqual(por["Efectivo"]["ventas"], 14200)
        self.assertEqual(por["Efectivo"]["esperado"], 34200)  # fondo + ventas (el vuelto no cuenta)
        self.assertEqual(por["Crédito"]["esperado"], 8200)
        self.assertEqual(por["Transferencia"]["esperado"], 0)  # el anulado no suma
        self.assertEqual(actual["resumen"]["pedidos"], 2)
        self.assertEqual(actual["resumen"]["anulados"], 1)
        # falta un medio en lo contado
        self.assertEqual(v.post(f"/api/caja/{caja['id']}/cerrar", {"contado": {str(self.medios["Efectivo"]): 34000}})[0], 400)
        contado = {str(m["medio_id"]): m["esperado"] for m in actual["resumen"]["medios"]}
        contado[str(self.medios["Efectivo"])] = 34000  # faltan $200
        cerrada = enc.ok("POST", f"/api/caja/{caja['id']}/cerrar", {"contado": contado, "observacion": "faltó una moneda"})
        self.assertEqual(cerrada["estado"], "CERRADA")
        ef = [c for c in cerrada["cierre_detalle"] if c["nombre"] == "Efectivo"][0]
        self.assertEqual(ef["contado"] - ef["esperado"], -200)
        self.assertEqual(v.post(f"/api/caja/{caja['id']}/cerrar", {"contado": contado})[0], 409)
        # con la caja cerrada no se vende, ni se anula ni se corrige el pago de sus pedidos
        p = v.ok("GET", "/api/pedidos")["pedidos"][-1]
        self.assertEqual(enc.post(f"/api/pedidos/{p['id']}/estado", {"estado": "ANULADO", "motivo": "x"})[0], 409)
        self.assertEqual(enc.post(f"/api/pedidos/{p['id']}/pagos", {"pagos": self.pagar(11200)})[0], 409)
        self.assertEqual(v.post("/api/pedidos", {"items": [{"producto_id": self.torta["id"], "cantidad": 1}], "pagos": self.pagar(4500)})[0], 409)
        # el historial del dia muestra la caja; se puede abrir un nuevo turno
        self.assertEqual(len(v.ok("GET", "/api/cajas")), 1)
        self.abrir(v, fondo=0)
        self.assertEqual(self.pedido(v)["numero"], 4)  # la numeracion es por dia, no por caja
        # otra tienda no ve esta caja
        self.assertEqual(self.entrar("vend2").get(f"/api/cajas/{caja['id']}")[0], 404)

    def test_corregir_pago(self):
        self.preparar()
        v = self.entrar("vend1")
        self.abrir(v)
        p = self.pedido(v)
        r = v.ok("POST", f"/api/pedidos/{p['id']}/pagos", {"pagos": self.pagar(11200, "Efectivo")})
        self.assertEqual([x["nombre"] for x in r["pagos"]], ["Efectivo"])
        self.assertEqual(v.post(f"/api/pedidos/{p['id']}/pagos", {"pagos": self.pagar(100)})[0], 400)
        self.assertIn("Pago corregido", r["historial"][-1]["detalle"])


class PruebasEstados(Base):
    def test_estados_y_permisos_de_anulacion(self):
        self.preparar()
        v, enc = self.entrar("vend1"), self.entrar("enc1")
        self.abrir(v)
        p = self.pedido(v)
        ruta = f"/api/pedidos/{p['id']}/estado"
        self.assertEqual(v.ok("POST", ruta, {"estado": "EN_PREPARACION"})["estado"], "EN_PREPARACION")
        self.assertEqual(v.post(ruta, {"estado": "ANULADO", "motivo": "x"})[0], 403)
        self.assertEqual(enc.post(ruta, {"estado": "ANULADO"})[0], 400)
        self.assertEqual(v.ok("POST", ruta, {"estado": "ENTREGADO"})["estado"], "ENTREGADO")
        anulado = enc.ok("POST", ruta, {"estado": "ANULADO", "motivo": "Error de digitación"})
        self.assertEqual(anulado["motivo_anulacion"], "Error de digitación")
        self.assertEqual(enc.post(ruta, {"estado": "PENDIENTE"})[0], 400)
        historial = [h["estado"] for h in enc.ok("GET", f"/api/pedidos/{p['id']}")["historial"]]
        self.assertEqual(historial, ["PENDIENTE", "EN_PREPARACION", "ENTREGADO", "ANULADO"])
        p2 = self.pedido(v)
        self.assertEqual(v.ok("POST", f"/api/pedidos/{p2['id']}/estado", {"estado": "ANULADO", "motivo": "se fue"})["estado"], "ANULADO")

    def test_aislamiento_entre_tiendas(self):
        self.preparar()
        v1, v2 = self.entrar("vend1"), self.entrar("vend2")
        self.abrir(v1)
        p = self.pedido(v1)
        self.assertEqual(v2.get(f"/api/pedidos/{p['id']}")[0], 404)
        self.assertEqual(v2.post(f"/api/pedidos/{p['id']}/estado", {"estado": "ENTREGADO"})[0], 404)
        self.assertEqual(v2.get(f"/api/pedidos?tienda_id={self.t1['id']}")[0], 403)
        self.assertEqual(v2.ok("GET", "/api/pedidos")["pedidos"], [])
        self.assertEqual(len(self.admin.ok("GET", "/api/pedidos")["pedidos"]), 1)

    def test_listado_y_resumen_del_dia(self):
        self.preparar()
        v = self.entrar("vend1")
        self.abrir(v)
        self.pedido(v, pagos=self.pagar(11200, "Efectivo"))
        self.pedido(v)
        c = self.pedido(v)
        v.ok("POST", f"/api/pedidos/{c['id']}/estado", {"estado": "ANULADO", "motivo": "prueba"})
        r = v.ok("GET", "/api/pedidos")
        self.assertEqual(r["fecha"], app.hoy())
        self.assertEqual(len(r["pedidos"]), 3)
        self.assertEqual(r["resumen"]["pedidos"], 2)
        self.assertEqual(r["resumen"]["total"], 22400)
        self.assertEqual(r["resumen"]["por_medio"], {"Efectivo": 11200, "Débito": 11200})
        self.assertEqual(len(v.ok("GET", "/api/pedidos?estado=anulado")["pedidos"]), 1)
        self.assertEqual(v.ok("GET", "/api/pedidos?fecha=2020-01-01")["pedidos"], [])
        self.assertEqual(v.get("/api/pedidos?fecha=ayer")[0], 400)

    def test_vendedor_no_modifica_dias_anteriores(self):
        self.preparar()
        v, enc = self.entrar("vend1"), self.entrar("enc1")
        self.abrir(v)
        p = self.pedido(v)
        db = app.conectar(self.srv.db_path)
        db.execute("UPDATE pedidos SET fecha='2020-01-01' WHERE id=?", (p["id"],))
        db.close()
        self.assertEqual(v.post(f"/api/pedidos/{p['id']}/estado", {"estado": "ENTREGADO"})[0], 403)
        enc.ok("POST", f"/api/pedidos/{p['id']}/estado", {"estado": "ENTREGADO"})


class PruebasRecetasYStock(Base):
    def receta_cafe(self):
        return self.admin.ok("PUT", f"/api/productos/{self.cafe['id']}/receta", {"items": [
            {"articulo_id": 1, "cantidad": "0,018"}, {"articulo_id": 2, "cantidad": 0.2}, {"articulo_id": 3, "cantidad": 1}]})

    def test_conexion_y_receta(self):
        self.preparar()
        # sin conexion configurada no se pueden armar recetas
        self.assertEqual(self.admin.put(f"/api/productos/{self.cafe['id']}/receta", {"items": [{"articulo_id": 1, "cantidad": 1}]})[0], 409)
        self.admin.ok("PUT", "/api/sistema/config", {"url": self.url_sis, "token": "token-equivocado-123456"})
        self.assertEqual(self.admin.get("/api/sistema/probar")[0], 502)
        self.conectar_sistema()
        self.admin.ok("GET", "/api/sistema/probar")
        conf = self.admin.ok("GET", "/api/sistema/config")
        self.assertTrue(conf["token_configurado"])
        self.assertNotIn("token", conf)  # el token nunca vuelve al navegador
        self.assertEqual(self.admin.ok("GET", "/api/sistema/tiendas")[0]["id"], 10)
        r = self.receta_cafe()
        self.assertEqual({i["nombre"]: i["cantidad"] for i in r["items"]},
                         {"Café en grano": 0.018, "Leche entera": 0.2, "Vaso 8 oz": 1})
        self.assertEqual(r["items"][0]["unidad"], "kg")
        cats = self.admin.ok("GET", "/api/catalogo")["categorias"]
        self.assertEqual([p["receta"] for c in cats for p in c["productos"] if p["id"] == self.cafe["id"]], [3])
        # articulo inexistente, repetido o cantidad cero
        for items in ([{"articulo_id": 99, "cantidad": 1}], [{"articulo_id": 1, "cantidad": 1}, {"articulo_id": 1, "cantidad": 2}],
                      [{"articulo_id": 1, "cantidad": 0}]):
            self.assertEqual(self.admin.put(f"/api/productos/{self.cafe['id']}/receta", {"items": items})[0], 400, items)
        # vaciar receta no necesita conexion
        self.assertEqual(self.admin.ok("PUT", f"/api/productos/{self.torta['id']}/receta", {"items": []})["items"], [])

    def test_leche_elegida_descuenta_su_stock(self):
        self.preparar()
        self.conectar_sistema()
        self.sis.articulos[4] = {"id": 4, "codigo": "IN-0004", "nombre": "Leche vegetal (avena)", "tipo": "INSUMO", "unidad": "lt"}
        self.sis.articulos[5] = {"id": 5, "codigo": "IN-0005", "nombre": "Leche sin lactosa", "tipo": "INSUMO", "unidad": "lt"}
        self.sis.stock.update({(10, 4): 5.0, (10, 5): 5.0})
        # opciones con su artículo, medida en ml y precio de venta
        self.assertEqual(self.admin.post("/api/opciones", {"nombre": "Tipo de leche", "opciones": [
            {"nombre": "Leche sin lactosa", "articulo_id": 5}]})[0], 400)  # falta la medida
        self.assertEqual(self.admin.post("/api/opciones", {"nombre": "Tipo de leche", "opciones": [
            {"nombre": "Leche sin lactosa", "articulo_id": 99, "medida": 250}]})[0], 400)  # artículo inexistente
        g = self.admin.ok("POST", "/api/opciones", {"nombre": "Tipo de leche", "obligatorio": True, "opciones": [
            {"nombre": "Leche sin lactosa", "articulo_id": 5, "medida": 250, "extra": 1000, "por_defecto": True},
            {"nombre": "Leche vegetal", "articulo_id": 4, "medida": "250", "extra": 1800}]})
        sl, veg = g["opciones"]
        self.assertEqual((sl["articulo_nombre"], sl["articulo_unidad"], sl["medida"], sl["cantidad"]), ("Leche sin lactosa", "lt", 250, 0.25))
        # café con leche: precio base $2.490 y receta sin leche (la pone la opción elegida)
        latte = self.admin.ok("POST", "/api/productos", {"nombre": "Café latte", "precio": 2490, "categoria_id": self.cat2["id"], "grupos": [g["id"]]})
        self.admin.ok("PUT", f"/api/productos/{latte['id']}/receta", {"items": [{"articulo_id": 1, "cantidad": "0,018"}]})
        v = self.entrar("vend1")
        self.abrir(v)
        p1 = v.ok("POST", "/api/pedidos", {"items": [{"producto_id": latte["id"], "cantidad": 2}], "pagos": self.pagar(6980)})  # 2 × (2490 + 1000)
        self.assertEqual(p1["items"][0]["opciones_detalle"], "Leche sin lactosa 250 ml (+$1.000)")
        p2 = v.ok("POST", "/api/pedidos", {"items": [{"producto_id": latte["id"], "cantidad": 1, "opciones": [veg["id"]]}], "pagos": self.pagar(4290)})
        self.assertEqual(p2["items"][0]["opciones_detalle"], "Leche vegetal 250 ml (+$1.800)")
        self.sincronizar()
        inst = self.admin.ok("GET", "/api/sistema/config")["instancia"]
        c1 = {i["articulo_id"]: i["cantidad"] for i in self.sis.consumos[f"POS-{inst}-{p1['id']}"]["items"]}
        c2 = {i["articulo_id"]: i["cantidad"] for i in self.sis.consumos[f"POS-{inst}-{p2['id']}"]["items"]}
        self.assertEqual(c1, {1: 0.036, 5: 0.5})   # descuenta la leche sin lactosa (por defecto)
        self.assertEqual(c2, {1: 0.018, 4: 0.25})  # descuenta la leche vegetal, no la sin lactosa
        self.assertAlmostEqual(self.sis.stock[(10, 4)], 4.75)

    def test_receta_en_unidad_de_receta_del_sistema(self):
        self.preparar()
        self.conectar_sistema()
        # café de punto de venta: stock en kg, recetas en g (1 kg = 1000 g)
        self.sis.articulos[1].update({"unidad": "kg", "unidad_receta": "g", "factor_receta": 1000})
        self.admin.ok("PUT", f"/api/productos/{self.cafe['id']}/receta", {"items": [
            {"articulo_id": 1, "cantidad_receta": "18"}, {"articulo_id": 3, "cantidad_receta": 1}]})
        rc = self.admin.ok("GET", f"/api/productos/{self.cafe['id']}/receta")
        cafe = next(i for i in rc["items"] if i["articulo_id"] == 1)
        self.assertEqual((cafe["cantidad"], cafe["cantidad_receta"], cafe["unidad_receta"], cafe["factor_receta"]), (0.018, 18, "g", 1000))
        vaso = next(i for i in rc["items"] if i["articulo_id"] == 3)
        self.assertEqual((vaso["cantidad"], vaso["cantidad_receta"], vaso["factor_receta"]), (1, 1, 1))  # sin unidad de receta: la del artículo
        # la venta descuenta el café en kg
        v = self.entrar("vend1")
        self.abrir(v)
        p = v.ok("POST", "/api/pedidos", {"items": [{"producto_id": self.cafe["id"], "cantidad": 2}], "pagos": self.pagar(4400)})
        self.sincronizar()
        inst = self.admin.ok("GET", "/api/sistema/config")["instancia"]
        c = {i["articulo_id"]: i["cantidad"] for i in self.sis.consumos[f"POS-{inst}-{p['id']}"]["items"]}
        self.assertEqual(c[1], 0.036)
        # si el sistema cambia la equivalencia, la receta guardada se pone al día al consultar los artículos
        self.sis.articulos[1].update({"unidad_receta": "cc", "factor_receta": 500})
        self.admin.ok("GET", "/api/sistema/articulos")
        cafe = next(i for i in self.admin.ok("GET", f"/api/productos/{self.cafe['id']}/receta")["items"] if i["articulo_id"] == 1)
        self.assertEqual((cafe["cantidad"], cafe["unidad_receta"], cafe["cantidad_receta"]), (0.018, "cc", 9))

    def test_dosis_del_grupo_por_producto(self):
        self.preparar()
        self.conectar_sistema()
        self.sis.articulos[6] = {"id": 6, "codigo": "IN-0006", "nombre": "Syrup vainilla", "tipo": "INSUMO", "unidad": "ml"}
        self.sis.stock.update({(10, 6): 1000.0})
        g = self.admin.ok("POST", "/api/opciones", {"nombre": "Syrup", "obligatorio": True, "opciones": [
            {"nombre": "Vainilla", "articulo_id": 6, "medida": 15, "por_defecto": True}]})
        chico = self.admin.ok("POST", "/api/productos", {"nombre": "Latte chico", "precio": 2490, "categoria_id": self.cat2["id"], "grupos": [g["id"]]})
        grande = self.admin.ok("POST", "/api/productos", {"nombre": "Latte grande", "precio": 3490, "categoria_id": self.cat2["id"],
                                                          "grupos": [g["id"]], "dosis": {str(g["id"]): 2}})
        self.assertEqual((chico["dosis"], grande["dosis"]), ({str(g["id"]): 1}, {str(g["id"]): 2}))
        self.assertEqual(self.admin.post("/api/productos", {"nombre": "Malo", "precio": 1, "categoria_id": self.cat2["id"],
                                                            "grupos": [g["id"]], "dosis": {str(g["id"]): 0}})[0], 400)
        # editar sin enviar dosis conserva las 2 dosis
        self.admin.ok("PUT", f"/api/productos/{grande['id']}", {"nombre": "Latte grande", "precio": 3490, "categoria_id": self.cat2["id"], "grupos": [g["id"]]})
        v = self.entrar("vend1")
        self.abrir(v)
        p1 = v.ok("POST", "/api/pedidos", {"items": [{"producto_id": chico["id"], "cantidad": 1}], "pagos": self.pagar(2490)})
        p2 = v.ok("POST", "/api/pedidos", {"items": [{"producto_id": grande["id"], "cantidad": 3}], "pagos": self.pagar(10470)})
        self.assertEqual(p1["items"][0]["opciones_detalle"], "Vainilla 15 ml")
        self.assertEqual(p2["items"][0]["opciones_detalle"], "Vainilla x2 30 ml")
        self.sincronizar()
        inst = self.admin.ok("GET", "/api/sistema/config")["instancia"]
        self.assertEqual(self.sis.consumos[f"POS-{inst}-{p1['id']}"]["items"][0]["cantidad"], 15)
        self.assertEqual(self.sis.consumos[f"POS-{inst}-{p2['id']}"]["items"][0]["cantidad"], 90)  # 3 lattes × 2 dosis × 15 ml

    def test_insumos_clave_marcan_productos_sin_stock(self):
        """Galletón: galleta (clave), bolsa y servilleta. Si falta la galleta en la tienda, el producto se marca al vender."""
        import app as pos_app
        self.preparar()
        v = self.entrar("vend1")
        # sin conexión configurada: no se marca nada
        self.assertEqual(v.ok("GET", f"/api/faltantes?tienda_id={self.t1['id']}")["disponible"], False)
        self.conectar_sistema()
        self.receta_cafe()  # sin insumos clave: nada que marcar
        self.assertEqual(v.ok("GET", f"/api/faltantes?tienda_id={self.t1['id']}")["productos"], {})
        r = self.admin.ok("PUT", f"/api/productos/{self.cafe['id']}/receta", {"items": [
            {"articulo_id": 1, "cantidad": "0,018", "clave": True}, {"articulo_id": 2, "cantidad": 0.2}, {"articulo_id": 3, "cantidad": 1}]})
        self.assertEqual({i["articulo_id"]: i["clave"] for i in r["items"]}, {1: 1, 2: 0, 3: 0})
        # hay 1 kg de café: alcanza
        self.assertEqual(v.ok("GET", f"/api/faltantes?tienda_id={self.t1['id']}")["productos"], {})
        # se acaba el café: el producto queda marcado con el insumo que falta
        self.sis.stock[(10, 1)] = 0.01
        pos_app._FALTANTES.clear()
        r = v.ok("GET", f"/api/faltantes?tienda_id={self.t1['id']}")
        self.assertEqual(list(r["productos"].keys()), [str(self.cafe["id"])])
        self.assertEqual(len(r["productos"][str(self.cafe["id"])]), 1)
        # falta un insumo NO clave (los vasos): no se marca
        self.sis.stock[(10, 1)], self.sis.stock[(10, 3)] = 1, 0
        pos_app._FALTANTES.clear()
        self.assertEqual(v.ok("GET", f"/api/faltantes?tienda_id={self.t1['id']}")["productos"], {})
        # sin conexión: no se marca nada (no se sabe) y se avisa
        self.sis.caido = True
        pos_app._FALTANTES.clear()
        r = v.ok("GET", f"/api/faltantes?tienda_id={self.t1['id']}")
        self.assertEqual((r["disponible"], r["productos"]), (False, {}))
        self.sis.caido = False
        # la cocina no vende: no consulta
        self.admin.ok("POST", "/api/usuarios", {"nombre": "Cocina", "username": "cocina1", "clave": "clave123", "rol": "COCINA", "tienda_id": self.t1["id"]})
        self.assertEqual(self.entrar("cocina1").get(f"/api/faltantes?tienda_id={self.t1['id']}")[0], 403)

    def test_venta_descuenta_y_anulacion_devuelve_stock(self):
        self.preparar()
        self.conectar_sistema()
        self.receta_cafe()
        v, enc = self.entrar("vend1"), self.entrar("enc1")
        self.abrir(v)
        sin_receta = v.ok("POST", "/api/pedidos", {"items": [{"producto_id": self.torta["id"], "cantidad": 1}], "pagos": self.pagar(4500)})
        self.assertIsNone(sin_receta["stock"])  # sin receta no hay nada que descontar
        p = v.ok("POST", "/api/pedidos", {"items": [{"producto_id": self.cafe["id"], "cantidad": 3}], "pagos": self.pagar(6600)})
        self.assertEqual(p["stock"]["estado"], "PENDIENTE")
        r = self.sincronizar()
        self.assertEqual((r["enviados"], r["pendientes"]), (1, 0))
        self.assertAlmostEqual(self.sis.stock[(10, 1)], 1 - 0.054)
        self.assertAlmostEqual(self.sis.stock[(10, 2)], 5 - 0.6)
        self.assertAlmostEqual(self.sis.stock[(10, 3)], 97)
        enviado = self.sis.llamadas[-1][1]
        self.assertEqual(enviado["tienda_id"], 10)
        self.assertTrue(enviado["referencia"].startswith("POS-") and enviado["referencia"].endswith(f"-{p['id']}"))
        # reenviar lo mismo no descuenta dos veces (idempotencia del lado del sistema)
        self.assertEqual(self.sincronizar()["enviados"], 0)
        enc.ok("POST", f"/api/pedidos/{p['id']}/estado", {"estado": "ANULADO", "motivo": "devolución"})
        self.sincronizar()
        self.assertAlmostEqual(self.sis.stock[(10, 3)], 100)
        self.assertEqual(self.admin.ok("GET", f"/api/pedidos/{p['id']}")["stock"]["tipo"], "ANULACION")

    def test_cola_sobrevive_caidas_y_errores(self):
        self.preparar()
        self.conectar_sistema()
        self.receta_cafe()
        v = self.entrar("vend1")
        self.abrir(v)
        # sistema caido: la venta igual se hace y queda pendiente
        self.sis.caido = True
        p = v.ok("POST", "/api/pedidos", {"items": [{"producto_id": self.cafe["id"], "cantidad": 1}], "pagos": self.pagar(2200)})
        r = self.sincronizar()
        self.assertEqual((r["enviados"], r["pendientes"]), (0, 1))
        self.sis.caido = False
        self.assertEqual(self.sincronizar()["enviados"], 1)
        # stock insuficiente: queda con error, el admin puede reintentar o descartar
        self.sis.stock[(10, 3)] = 0
        p2 = v.ok("POST", "/api/pedidos", {"items": [{"producto_id": self.cafe["id"], "cantidad": 1}], "pagos": self.pagar(2200)})
        self.assertEqual(self.sincronizar()["errores"], 1)
        cola = self.admin.ok("GET", "/api/sincronizacion?estado=ERROR")
        self.assertEqual(len(cola["envios"]), 1)
        self.assertIn("Stock insuficiente", cola["envios"][0]["error"])
        eid = cola["envios"][0]["id"]
        self.sis.stock[(10, 3)] = 50
        self.assertEqual(self.admin.ok("POST", f"/api/sincronizacion/{eid}/reintentar")["enviados"], 1)
        self.assertEqual(self.admin.post(f"/api/sincronizacion/{eid}/descartar")[0], 400)  # ya no esta en error
        # anular una venta que no alcanzo a enviarse: se descarta, no se llama al sistema
        self.sis.caido = True
        p3 = v.ok("POST", "/api/pedidos", {"items": [{"producto_id": self.cafe["id"], "cantidad": 1}], "pagos": self.pagar(2200)})
        v.ok("POST", f"/api/pedidos/{p3['id']}/estado", {"estado": "ANULADO", "motivo": "x"})
        self.sis.caido = False
        llamadas = len(self.sis.llamadas)
        self.assertEqual(self.sincronizar()["pendientes"], 0)
        self.assertEqual(len(self.sis.llamadas), llamadas)
        self.assertEqual(self.admin.ok("GET", f"/api/pedidos/{p3['id']}")["stock"]["estado"], "DESCARTADO")
        self.assertEqual(p["id"] + 1, p2["id"])

    def test_tienda_sin_vincular_queda_con_error(self):
        self.preparar()
        self.conectar_sistema()
        self.receta_cafe()
        v2 = self.entrar("vend2")  # Ñuñoa no esta vinculada
        self.abrir(v2)
        v2.ok("POST", "/api/pedidos", {"items": [{"producto_id": self.cafe["id"], "cantidad": 1}], "pagos": self.pagar(2200)})
        self.assertEqual(self.sincronizar()["errores"], 1)
        self.assertIn("vinculada", self.admin.ok("GET", "/api/sincronizacion")["envios"][0]["error"])


class PruebasCocina(Base):
    def test_monitor_muestra_pendientes_en_orden_y_listo(self):
        self.preparar()
        self.admin.ok("POST", "/api/usuarios", {"nombre": "Cocina", "username": "cocina1", "clave": "clave123",
                                                "rol": "COCINA", "tienda_id": self.t1["id"]})
        v, k = self.entrar("vend1"), self.entrar("cocina1")
        self.abrir(v)
        a = self.pedido(v, cliente="Ana")
        b = self.pedido(v)
        entregado = self.pedido(v)
        v.ok("POST", f"/api/pedidos/{entregado['id']}/estado", {"estado": "ENTREGADO"})
        m = k.ok("GET", "/api/cocina")
        self.assertEqual([p["numero"] for p in m["pedidos"]], [a["numero"], b["numero"]])  # el mas antiguo primero
        self.assertEqual(m["pedidos"][0]["items"][1]["nota"], "sin azúcar")
        self.assertIn("ahora", m)
        k.ok("POST", f"/api/pedidos/{a['id']}/estado", {"estado": "EN_PREPARACION"})
        self.assertEqual(k.ok("POST", f"/api/pedidos/{a['id']}/estado", {"estado": "LISTO"})["estado"], "LISTO")
        self.assertEqual([p["estado"] for p in k.ok("GET", "/api/cocina")["pedidos"]], ["LISTO", "PENDIENTE"])
        # al entregarlo en el mostrador sale del monitor
        v.ok("POST", f"/api/pedidos/{a['id']}/estado", {"estado": "ENTREGADO"})
        self.assertEqual([p["id"] for p in k.ok("GET", "/api/cocina")["pedidos"]], [b["id"]])
        # la cuenta de cocina no puede vender, entregar, anular ni ver otras pantallas
        self.assertEqual(k.post(f"/api/pedidos/{b['id']}/estado", {"estado": "ENTREGADO"})[0], 403)
        self.assertEqual(k.post(f"/api/pedidos/{b['id']}/estado", {"estado": "ANULADO", "motivo": "x"})[0], 403)
        self.assertEqual(k.get("/api/catalogo")[0], 403)
        self.assertEqual(k.get("/api/pedidos")[0], 403)
        self.assertEqual(k.post("/api/caja/abrir", {})[0], 403)
        self.assertEqual(k.post("/api/pedidos", {"items": []})[0], 403)
        self.assertEqual(k.get("/api/stock")[0], 403)
        # otra tienda no ve estos pedidos
        self.assertEqual(self.entrar("vend2").ok("GET", "/api/cocina")["pedidos"], [])

    def test_estado_por_producto(self):
        """Se entrega una galleta mientras se prepara el café: cada línea avanza sola y el pedido sigue a la más atrasada."""
        self.preparar()
        self.admin.ok("POST", "/api/usuarios", {"nombre": "Cocina", "username": "cocina1", "clave": "clave123",
                                                "rol": "COCINA", "tienda_id": self.t1["id"]})
        v, k = self.entrar("vend1"), self.entrar("cocina1")
        self.abrir(v)
        p = self.pedido(v)
        mon = lambda: next(x for x in k.ok("GET", "/api/cocina")["pedidos"] if x["id"] == p["id"])
        it1, it2 = [i["id"] for i in mon()["items"]][:2]
        self.assertEqual([i["estado"] for i in mon()["items"]], ["PENDIENTE", "PENDIENTE"])
        # cocina no entrega; un producto de otro pedido o un estado raro no sirven
        self.assertEqual(k.post(f"/api/pedidos/{p['id']}/item-estado", {"item_id": it1, "estado": "ENTREGADO"})[0], 403)
        self.assertEqual(v.post(f"/api/pedidos/{p['id']}/item-estado", {"item_id": 999999, "estado": "LISTO"})[0], 404)
        self.assertEqual(v.post(f"/api/pedidos/{p['id']}/item-estado", {"item_id": it1, "estado": "ANULADO"})[0], 400)
        # se entrega el primero (la galleta): el pedido pasa a "en preparación" y sigue en el monitor
        r = v.ok("POST", f"/api/pedidos/{p['id']}/item-estado", {"item_id": it1, "estado": "ENTREGADO"})
        self.assertEqual(r["estado"], "EN_PREPARACION")
        self.assertEqual([(i["id"], i["estado"]) for i in mon()["items"]], [(it1, "ENTREGADO"), (it2, "PENDIENTE")])  # el café aún no empieza
        # cocina marca listo el café: el pedido queda listo, la galleta sigue entregada
        self.assertEqual(k.ok("POST", f"/api/pedidos/{p['id']}/item-estado", {"item_id": it2, "estado": "LISTO"})["estado"], "LISTO")
        self.assertEqual([i["estado"] for i in mon()["items"]], ["ENTREGADO", "LISTO"])
        # "Volver" el pedido completo no devuelve lo ya entregado
        k.ok("POST", f"/api/pedidos/{p['id']}/estado", {"estado": "EN_PREPARACION"})
        self.assertEqual([i["estado"] for i in mon()["items"]], ["ENTREGADO", "EN_PREPARACION"])
        # al entregar el último producto el pedido queda entregado y sale del monitor
        self.assertEqual(v.ok("POST", f"/api/pedidos/{p['id']}/item-estado", {"item_id": it2, "estado": "ENTREGADO"})["estado"], "ENTREGADO")
        self.assertNotIn(p["id"], [x["id"] for x in k.ok("GET", "/api/cocina")["pedidos"]])
        self.assertEqual(v.post(f"/api/pedidos/{p['id']}/item-estado", {"item_id": it1, "estado": "LISTO"})[0], 409)  # ya entregado
        # el botón del pedido completo sigue funcionando como antes
        q = self.pedido(v)
        v.ok("POST", f"/api/pedidos/{q['id']}/estado", {"estado": "ENTREGADO"})
        self.assertNotIn(q["id"], [x["id"] for x in k.ok("GET", "/api/cocina")["pedidos"]])

    def test_migracion_de_base_anterior_conserva_usuarios(self):
        ruta = os.path.join(self.dir, "antigua.db")
        db = app.conectar(ruta)
        db.executescript(app.ESQUEMA.replace(",'COCINA'", ""))
        db.execute("INSERT INTO tiendas(nombre) VALUES('T')")
        db.execute("INSERT INTO usuarios(username,nombre,rol,tienda_id,clave) VALUES('ana','Ana','VENDEDOR',1,'x')")
        db.execute("INSERT INTO sesiones VALUES('tok', 1, 9e12)")
        db.close()
        app.inicializar(ruta)
        app.inicializar(ruta)  # dos veces no hace dano
        db = app.conectar(ruta)
        self.assertEqual(db.execute("SELECT username FROM usuarios").fetchall()[0][0], "ana")
        self.assertEqual(db.execute("SELECT p.nombre FROM usuarios u JOIN perfiles p ON p.id=u.perfil_id").fetchone()[0], "Vendedor")
        self.assertEqual(db.execute("SELECT COUNT(*) FROM sesiones").fetchone()[0], 1)
        db.execute("INSERT INTO usuarios(username,nombre,rol,tienda_id,clave) VALUES('k','K','COCINA',1,'x')")
        self.assertEqual(db.execute("PRAGMA foreign_key_check").fetchall(), [])
        db.close()


class PruebasStockEInventario(Base):
    def preparar_stock(self):
        self.preparar()
        self.conectar_sistema()
        self.v, self.enc = self.entrar("vend1"), self.entrar("enc1")

    def test_ver_stock_de_la_tienda(self):
        self.preparar_stock()
        r = self.v.ok("GET", "/api/stock")
        self.assertEqual({i["nombre"]: i["cantidad"] for i in r["items"]}, {"Café en grano": 1.0, "Leche entera": 5.0, "Vaso 8 oz": 100.0})
        self.assertEqual(r["envios_pendientes"], 0)
        self.assertEqual(self.entrar("vend2").get("/api/stock")[0], 409)  # Ñuñoa no esta vinculada
        self.assertEqual(self.v.get(f"/api/stock?tienda_id={self.t2['id']}")[0], 403)

    def test_toma_de_inventario_ajusta_el_stock(self):
        self.preparar_stock()
        inv = self.v.ok("POST", "/api/inventarios", {"obs": "cierre", "comentario": "falta la bodega"})
        self.assertEqual((inv["estado"], inv["obs"], inv["comentario"]), ("BORRADOR", "cierre", "falta la bodega"))
        # el comentario se puede cambiar mientras se cuenta
        self.assertEqual(self.v.ok("PUT", f"/api/inventarios/{inv['id']}", {"comentario": "faltó la bodega chica"})["comentario"], "faltó la bodega chica")
        self.assertEqual(len(inv["items"]), 3)
        # cada artículo guarda su categoría del sistema de producción (para filtrar la toma por categoría)
        self.assertEqual({i["nombre"]: i["categoria"] for i in inv["items"]},
                         {"Café en grano": "Insumos de cafetería", "Leche entera": "Insumos de cafetería", "Vaso 8 oz": "Desechables"})
        self.assertEqual(self.enc.post("/api/inventarios", {})[0], 409)  # una toma en curso por tienda
        leche, vaso = 2, 3
        self.v.ok("PUT", f"/api/inventarios/{inv['id']}", {"items": [{"articulo_id": leche, "conteo": "4,5"}]})
        self.assertEqual(self.v.put(f"/api/inventarios/{inv['id']}", {"items": [{"articulo_id": vaso, "conteo": -1}]})[0], 400)
        self.assertEqual(self.v.put(f"/api/inventarios/{inv['id']}", {"items": [{"articulo_id": 99, "conteo": 1}]})[0], 400)
        # el vendedor cuenta pero no confirma
        self.assertEqual(self.v.post(f"/api/inventarios/{inv['id']}/enviar", {})[0], 403)
        r = self.enc.ok("POST", f"/api/inventarios/{inv['id']}/enviar", {"items": [{"articulo_id": vaso, "conteo": 98}]})
        self.assertEqual((r["estado"], r["folio"]), ("ENVIADO", 1))  # folio correlativo al confirmar
        doc = self.v.ok("GET", f"/api/inventarios/{inv['id']}/documento")
        self.assertEqual(doc["titulo"], "Toma de inventario N° 000001")
        self.assertIn(["Motivo", "cierre"], doc["campos"])  # el motivo de la toma (el mismo que recibe producción)
        self.assertIn(["Comentario", "faltó la bodega chica"], doc["campos"])
        # producción tiene un solo campo: recibe el motivo y el comentario
        self.assertEqual([d["obs"] for p, d in self.sis.llamadas if p == "/api/pos/inventarios"][0], "cierre · faltó la bodega chica")
        self.assertEqual(sorted((l["codigo"], l["cantidad"], l["diferencia"]) for l in doc["lineas"]),
                         [("IN-0002", 4.5, -0.5), ("IN-0003", 98, -2)])
        dif = {i["articulo_id"]: i["diferencia"] for i in r["items"]}
        self.assertEqual((dif[leche], dif[vaso], dif[1]), (-0.5, -2, None))  # el cafe no se conto: no se toca
        self.assertEqual((self.sis.stock[(10, leche)], self.sis.stock[(10, vaso)], self.sis.stock[(10, 1)]), (4.5, 98, 1.0))
        enviado = self.sis.llamadas[-1][1]
        self.assertTrue(enviado["referencia"].startswith("POSINV-"))
        self.assertEqual(len(enviado["items"]), 2)
        # ya enviada: no se modifica, no se reenvia, no se descarta
        self.assertEqual(self.enc.put(f"/api/inventarios/{inv['id']}", {"items": [{"articulo_id": leche, "conteo": 1}]})[0], 409)
        self.assertEqual(self.enc.post(f"/api/inventarios/{inv['id']}/enviar", {})[0], 409)
        self.assertEqual(self.enc.post(f"/api/inventarios/{inv['id']}/descartar")[0], 409)
        lista = self.v.ok("GET", "/api/inventarios")
        self.assertEqual((lista[0]["contados"], lista[0]["con_diferencia"]), (2, 2))
        # ahora se puede abrir otra; una descartada no gasta numero y la siguiente confirmada es la 2
        otra = self.v.ok("POST", "/api/inventarios", {})
        self.assertEqual(self.v.get(f"/api/inventarios/{otra['id']}/documento")[0], 409)  # borrador: aun no es documento
        self.enc.ok("POST", f"/api/inventarios/{otra['id']}/descartar")
        otra = self.v.ok("POST", "/api/inventarios", {})
        r2 = self.enc.ok("POST", f"/api/inventarios/{otra['id']}/enviar", {"items": [{"articulo_id": leche, "conteo": 4.5}]})
        self.assertEqual(r2["folio"], 2)
        self.assertNotEqual(self.sis.llamadas[-1][1]["referencia"], enviado["referencia"])

    def test_inventario_en_unidad_de_receta(self):
        self.preparar_stock()
        # café de punto de venta: stock en kg (1 kg en la tienda), se cuenta en g
        self.sis.articulos[1].update({"unidad": "kg", "unidad_receta": "g", "factor_receta": 1000})
        st = {i["articulo_id"]: i for i in self.v.ok("GET", "/api/stock")["items"]}
        self.assertEqual((st[1]["cantidad"], st[1]["unidad"], st[1]["cantidad_receta"], st[1]["unidad_receta"]), (1.0, "kg", 1000, "g"))
        self.assertEqual((st[3]["cantidad_receta"], st[3]["factor_receta"]), (st[3]["cantidad"], 1))  # sin unidad de receta: igual
        inv = self.v.ok("POST", "/api/inventarios", {})
        cafe = next(i for i in inv["items"] if i["articulo_id"] == 1)
        self.assertEqual((cafe["unidad"], cafe["stock_sistema"], cafe["factor_receta"], cafe["unidad_articulo"]), ("g", 1000, 1000, "kg"))
        # se cuentan 750 g: producción recibe 0,75 kg y el POS muestra la diferencia en g
        r = self.enc.ok("POST", f"/api/inventarios/{inv['id']}/enviar", {"items": [{"articulo_id": 1, "conteo": "750"}, {"articulo_id": 3, "conteo": 98}]})
        enviado = {i["articulo_id"]: i["conteo"] for i in self.sis.llamadas[-1][1]["items"]}
        self.assertEqual((enviado[1], enviado[3]), (0.75, 98))
        self.assertEqual((self.sis.stock[(10, 1)], self.sis.stock[(10, 3)]), (0.75, 98))
        cafe = next(i for i in r["items"] if i["articulo_id"] == 1)
        self.assertEqual((cafe["conteo"], cafe["stock_sistema"], cafe["diferencia"]), (750, 1000, -250))
        doc = self.v.ok("GET", f"/api/inventarios/{inv['id']}/documento")
        self.assertIn(("IN-0001", "g", 750, -250), [(l["codigo"], l["unidad"], l["cantidad"], l["diferencia"]) for l in doc["lineas"]])
        st = {i["articulo_id"]: i for i in self.v.ok("GET", "/api/stock")["items"]}
        self.assertEqual((st[1]["cantidad"], st[1]["cantidad_receta"]), (0.75, 750))  # el stock se ve igual en ambos sistemas

    def test_inventario_espera_ventas_sin_enviar_y_reintenta(self):
        self.preparar_stock()
        self.admin.ok("PUT", f"/api/productos/{self.cafe['id']}/receta", {"items": [{"articulo_id": 3, "cantidad": 1}]})
        self.abrir(self.v)
        inv = self.enc.ok("POST", "/api/inventarios", {})
        self.sis.caido = True
        self.v.ok("POST", "/api/pedidos", {"items": [{"producto_id": self.cafe["id"], "cantidad": 1}], "pagos": self.pagar(2200)})
        codigo, r = self.enc.post(f"/api/inventarios/{inv['id']}/enviar", {"items": [{"articulo_id": 3, "conteo": 50}]})
        self.assertEqual(codigo, 409)
        self.assertIn("sin aplicar", r["error"])
        self.sis.caido = False
        # al confirmar se envia primero la venta pendiente y luego la toma
        r = self.enc.ok("POST", f"/api/inventarios/{inv['id']}/enviar", {})
        self.assertEqual([x["diferencia"] for x in r["items"] if x["articulo_id"] == 3], [-49])  # 100 - 1 vendido = 99 -> 50
        self.assertEqual(self.sis.stock[(10, 3)], 50)

    def test_descartar_borrador(self):
        self.preparar_stock()
        inv = self.v.ok("POST", "/api/inventarios", {})
        self.assertEqual(self.entrar("vend2").post(f"/api/inventarios/{inv['id']}/descartar")[0], 404)
        self.v.ok("POST", f"/api/inventarios/{inv['id']}/descartar")
        self.assertEqual(self.v.get(f"/api/inventarios/{inv['id']}")[0], 404)
        self.assertEqual(self.v.ok("GET", "/api/inventarios"), [])


class PruebasClientesACuenta(Base):
    def setUp(self):
        super().setUp()
        self.preparar()
        self.cuenta = next(m for m in self.admin.ok("GET", "/api/medios_pago") if m["cuenta_cliente"])["id"]
        self.v1, self.v2 = self.entrar("vend1"), self.entrar("vend2")
        self.abrir(self.v1)
        self.abrir(self.v2)

    def venta(self, quien, cliente_id, pagos, producto=None, cantidad=1, **extra):
        prod = producto or self.cafe
        return quien.post("/api/pedidos", {"items": [{"producto_id": prod["id"], "cantidad": cantidad}], "pagos": pagos,
                                           "cliente_id": cliente_id, **extra})

    def test_clientes_y_venta_a_cuenta(self):
        # el vendedor crea clientes (permiso por defecto), con RUT validado
        self.assertEqual(self.v1.post("/api/clientes", {"nombre": "Clínica", "rut": "12.345.678-9"})[0], 400)
        cli = self.v1.ok("POST", "/api/clientes", {"nombre": "Clínica Sur", "rut": "12.345.678-5", "telefono": "+56 9 1234 5678"})
        self.assertEqual((cli["rut"], cli["deuda"]), ("12345678-5", 0))
        self.assertEqual(self.v1.post("/api/clientes", {"nombre": "clínica sur"})[0], 400)  # repetido
        self.assertEqual(self.v1.put(f"/api/clientes/{cli['id']}", {"nombre": "Otra"})[0], 403)  # editar: solo admin
        # a cuenta exige cliente registrado
        codigo, r = self.venta(self.v1, None, [{"medio_id": self.cuenta, "monto": 2200}])
        self.assertEqual(codigo, 400, r)
        self.assertIn("cliente registrado", r["error"])
        # pago mixto: parte ahora, parte a cuenta
        codigo, p1 = self.venta(self.v1, cli["id"], [{"medio_id": self.medios["Efectivo"], "monto": 1000},
                                                     {"medio_id": self.cuenta, "monto": 3500}], self.torta)
        self.assertEqual(codigo, 200, p1)
        self.assertEqual((p1["cliente"], p1["cliente_id"]), ("Clínica Sur", cli["id"]))
        self.assertTrue(any(x["cuenta_cliente"] and not x["liquidacion_id"] for x in p1["pagos"]))
        codigo, p2 = self.venta(self.v2, cli["id"], [{"medio_id": self.cuenta, "monto": 2200}])  # otra tienda
        self.assertEqual(codigo, 200, p2)
        codigo, p3 = self.venta(self.v1, cli["id"], [{"medio_id": self.cuenta, "monto": 4400}], cantidad=2)
        self.assertEqual(codigo, 200, p3)
        db = sqlite3.connect(os.path.join(self.dir, "prueba.db"))  # p3 pasa a un mes anterior
        db.execute("UPDATE pedidos SET fecha='2020-01-15' WHERE id=?", (p3["id"],))
        db.commit()
        db.close()
        # la caja no cuenta lo vendido a cuenta como dinero
        caja = self.v1.ok("GET", f"/api/caja?tienda_id={self.t1['id']}")["caja"]["resumen"]
        self.assertEqual(caja["a_cuenta"], 3500 + 4400)
        self.assertNotIn(self.cuenta, [m["medio_id"] for m in caja["medios"]])
        # cuenta del cliente
        lista = self.admin.ok("GET", "/api/clientes?con_deuda=1")
        self.assertEqual([(c["nombre"], c["deuda"]) for c in lista], [("Clínica Sur", 3500 + 2200 + 4400)])
        mes = app.hoy()[:7]
        r = self.v1.ok("GET", f"/api/clientes/{cli['id']}/cuenta?mes={mes}")
        self.assertEqual((r["total"], r["deuda"], len(r["pendientes"])), (5700, 10100, 2))
        self.assertEqual(r["meses"], [{"mes": "2020-01", "total": 4400}, {"mes": mes, "total": 5700}])
        # filtro por rango de fechas (lista de clientes y cuenta)
        lista = self.admin.ok("GET", "/api/clientes?desde=2020-01-01&hasta=2020-01-31")
        self.assertEqual((lista[0]["deuda_periodo"], lista[0]["deuda"]), (4400, 10100))
        self.assertEqual(self.admin.ok("GET", "/api/clientes?con_deuda=1&desde=2021-01-01&hasta=2021-12-31"), [])
        self.assertEqual(len(self.admin.ok("GET", "/api/clientes?con_deuda=1&desde=2020-01-01")), 1)
        rr = self.v1.ok("GET", f"/api/clientes/{cli['id']}/cuenta?desde=2020-01-10&hasta=2020-01-20")
        self.assertEqual((rr["total"], [x["numero"] for x in rr["pendientes"]]), (4400, [p3["numero"]]))
        rr = self.v1.ok("GET", f"/api/clientes/{cli['id']}/cuenta?desde={app.hoy()}&hasta=2020-01-01")  # al revés: se ordena
        self.assertEqual(rr["total"], 10100)
        self.assertEqual(self.v1.get(f"/api/clientes/{cli['id']}/cuenta?desde=ayer")[0], 400)
        self.assertEqual(self.v1.ok("GET", f"/api/clientes/{cli['id']}/cuenta?desde={app.hoy()}")["total"], 5700)
        ids = [x["pago_id"] for x in r["pendientes"]]
        # cobrar el mes: los pagos deben sumar exacto y no pueden ser otra vez "a cuenta"
        uuid = "LIQ-0f0e5f2c11114a5b9c9d00000001"
        datos = {"uuid": uuid, "tienda_id": self.t1["id"], "pago_ids": ids}
        self.assertEqual(self.v1.post(f"/api/clientes/{cli['id']}/pagar", {**datos, "pagos": self.pagar(5000, "Efectivo")})[0], 400)
        self.assertEqual(self.v1.post(f"/api/clientes/{cli['id']}/pagar", {**datos, "pagos": [{"medio_id": self.cuenta, "monto": 5700}]})[0], 400)
        doc = self.v1.ok("POST", f"/api/clientes/{cli['id']}/pagar",
                         {**datos, "pagos": [{"medio_id": self.medios["Efectivo"], "monto": 5700, "recibido": 10000}]})
        self.assertEqual((doc["folio"], doc["total"], doc["ventas"], doc["cliente"]), (1, 5700, 2, "Clínica Sur"))
        self.assertEqual(sorted(x["numero"] for x in doc["ventas_detalle"]), sorted([p1["numero"], p2["numero"]]))
        self.assertEqual(doc["pagos"][0]["vuelto"], 4300)
        # el comprobante trae el detalle de cada venta (productos, precio y cuánto quedó a cuenta)
        v1 = next(x for x in doc["ventas_detalle"] if x["numero"] == p1["numero"])
        self.assertEqual([(i["nombre"], i["cantidad"], i["precio"]) for i in v1["items"]], [("Torta mil hojas", 1, 4500)])
        self.assertEqual((v1["total"], v1["monto"], v1["vendedor"]), (4500, 3500, "vend1"))
        # reintento con el mismo uuid: no cobra dos veces
        self.assertTrue(self.v1.ok("POST", f"/api/clientes/{cli['id']}/pagar", {**datos, "pagos": self.pagar(5700, "Efectivo")})["repetido"])
        codigo, r = self.v1.post(f"/api/clientes/{cli['id']}/pagar", {**datos, "uuid": "LIQ-0f0e5f2c11114a5b9c9d00000002",
                                                                       "pagos": self.pagar(5700, "Efectivo")})
        self.assertEqual(codigo, 409, r)
        # queda debiendo solo lo del mes anterior
        r = self.v1.ok("GET", f"/api/clientes/{cli['id']}/cuenta")
        self.assertEqual((r["deuda"], len(r["pagos"])), (4400, 1))
        # la venta pagada lo muestra y ya no se anula ni se corrige su pago
        p = self.v1.ok("GET", f"/api/pedidos/{p1['id']}")
        self.assertEqual(next(x for x in p["pagos"] if x["cuenta_cliente"])["liquidacion_folio"], 1)
        enc = self.entrar("enc1")
        self.assertEqual(enc.post(f"/api/pedidos/{p1['id']}/estado", {"estado": "ANULADO", "motivo": "x"})[0], 409)
        self.assertEqual(enc.post(f"/api/pedidos/{p1['id']}/pagos", {"pagos": self.pagar(4500, "Efectivo")})[0], 409)
        # el cobro de la cuenta entra a la caja donde se cobró
        caja = self.v1.ok("GET", f"/api/caja?tienda_id={self.t1['id']}")["caja"]["resumen"]
        self.assertEqual(caja["pagos_cuenta"], 5700)
        efectivo = next(m for m in caja["medios"] if m["efectivo"])
        self.assertEqual(efectivo["ventas"], 1000 + 5700)
        # comprobante
        self.assertEqual(self.v1.ok("GET", f"/api/pagos_cuenta/{doc['id']}")["titulo"], "Pago de cuenta N° 000001")
        # un cliente con ventas no se elimina; el medio cuenta no se elimina
        self.assertEqual(self.admin.delete(f"/api/clientes/{cli['id']}")[0], 409)
        self.assertEqual(self.admin.delete(f"/api/medios_pago/{self.cuenta}")[0], 400)
        # anular una venta a cuenta aun no pagada la saca de la deuda
        enc.ok("POST", f"/api/pedidos/{p3['id']}/estado", {"estado": "ANULADO", "motivo": "error"})
        self.assertEqual(self.v1.ok("GET", f"/api/clientes/{cli['id']}/cuenta")["deuda"], 0)


class PruebasDescuentos(Base):
    def setUp(self):
        super().setUp()
        self.preparar()
        self.vend, self.enc = self.entrar("vend1"), self.entrar("enc1")
        self.abrir(self.enc)
        self.tipos = {t["nombre"]: t for t in self.vend.ok("GET", "/api/descuentos")}

    def d(self, tipo, modo, valor):
        return {"tipo_id": self.tipos[tipo]["id"], "modo": modo, "valor": valor}

    def test_descuentos_por_item_y_al_total(self):
        self.assertEqual(set(self.tipos), {"Cliente frecuente", "Colaborador", "Promoción", "Producto con detalle", "Cortesía"})
        items = [{"producto_id": self.torta["id"], "cantidad": 2, "descuento": self.d("Cliente frecuente", "PORCENTAJE", 10)},  # 9000 - 900
                 {"producto_id": self.cafe["id"], "cantidad": 1, "descuento": self.d("Promoción", "MONTO", 200)}]           # 2200 - 200
        total_desc = self.d("Colaborador", "PORCENTAJE", 5)  # 5% de 10100 = 505
        # el vendedor no puede descontar (permiso por defecto: administrador y encargado)
        codigo, r = self.vend.post("/api/pedidos", {"items": items, "pagos": self.pagar(9595)})
        self.assertEqual(codigo, 403, r)
        # los pagos deben calzar con el total con descuentos
        self.assertEqual(self.enc.post("/api/pedidos", {"items": items, "descuento": total_desc, "pagos": self.pagar(11200)})[0], 400)
        p = self.enc.ok("POST", "/api/pedidos", {"items": items, "descuento": total_desc, "pagos": self.pagar(9595)})
        self.assertEqual((p["subtotal"], p["descuento"], p["total"]), (10100, 505, 9595))
        self.assertEqual(p["descuento_detalle"], "Colaborador 5%")
        self.assertEqual([(i["descuento"], i["descuento_detalle"]) for i in p["items"]],
                         [(900, "Cliente frecuente 10%"), (200, "Promoción $200")])
        # validaciones
        malo = lambda **x: self.enc.post("/api/pedidos", {"items": [{"producto_id": self.cafe["id"], "cantidad": 1, **x}], "pagos": self.pagar(2200)})
        self.assertEqual(malo(descuento=self.d("Promoción", "PORCENTAJE", 101))[0], 400)
        self.assertEqual(malo(descuento=self.d("Promoción", "MONTO", 2201))[0], 400)
        self.assertEqual(malo(descuento={"modo": "MONTO", "valor": 100})[0], 400)  # sin tipo
        self.assertEqual(malo(descuento=self.d("Promoción", "OTRO", 100))[0], 400)
        # cortesía 100%: total 0, sin pagos
        c = self.enc.ok("POST", "/api/pedidos", {"items": [{"producto_id": self.cafe["id"], "cantidad": 1,
                                                            "descuento": self.d("Cortesía", "PORCENTAJE", 100)}], "pagos": []})
        self.assertEqual(c["total"], 0)
        # el total vendido del día usa los totales con descuento
        self.assertEqual(self.enc.ok("GET", f"/api/pedidos?tienda_id={self.t1['id']}")["resumen"]["total"], 9595)
        # venta sin conexion de un vendedor sin permiso: entra y queda para revisar
        off = self.vend.ok("POST", "/api/pedidos", {"uuid": "0f0e5f2c-4444-4a5b-9c9d-000000000001", "offline": True,
                                                    "items": [{"producto_id": self.cafe["id"], "cantidad": 1, "precio": 2200, "nombre": "Café",
                                                               "descuento": self.d("Promoción", "MONTO", 200)}], "pagos": self.pagar(2000)})
        self.assertEqual(off["total"], 2000)
        self.assertIn("sin permiso de descuentos", off["revisar"])

    def test_tipos_de_descuento(self):
        # el encargado aplica pero no crea tipos
        self.assertEqual(self.enc.post("/api/descuentos", {"nombre": "Cumpleaños"})[0], 403)
        t = self.admin.ok("POST", "/api/descuentos", {"nombre": "Cumpleaños", "modo": "PORCENTAJE", "valor": 15})
        self.assertEqual((t["modo"], t["valor"]), ("PORCENTAJE", 15))
        self.assertEqual(self.admin.post("/api/descuentos", {"nombre": "cumpleaños"})[0], 400)  # repetido
        self.assertEqual(self.admin.post("/api/descuentos", {"nombre": "X", "modo": "PORCENTAJE", "valor": 150})[0], 400)
        # desactivado: no aparece al vender y no se puede usar
        self.admin.ok("PUT", f"/api/descuentos/{t['id']}", {"nombre": "Cumpleaños", "modo": "PORCENTAJE", "valor": 15, "activo": False})
        self.assertNotIn("Cumpleaños", [x["nombre"] for x in self.vend.ok("GET", "/api/descuentos")])
        self.assertIn("Cumpleaños", [x["nombre"] for x in self.admin.ok("GET", "/api/descuentos?todos=1")])
        codigo, r = self.enc.post("/api/pedidos", {"items": [{"producto_id": self.cafe["id"], "cantidad": 1,
                                                             "descuento": {"tipo_id": t["id"], "modo": "PORCENTAJE", "valor": 15}}], "pagos": self.pagar(1870)})
        self.assertEqual(codigo, 400, r)
        # eliminar: solo si no se usó
        self.enc.ok("POST", "/api/pedidos", {"items": [{"producto_id": self.cafe["id"], "cantidad": 1, "descuento": self.d("Promoción", "MONTO", 100)}],
                                             "pagos": self.pagar(2100)})
        self.assertEqual(self.admin.delete(f"/api/descuentos/{self.tipos['Promoción']['id']}")[0], 409)
        self.admin.ok("DELETE", f"/api/descuentos/{t['id']}")
        # perfiles: administrador y encargado tienen el permiso de aplicar; el vendedor no
        perfiles = {p["nombre"]: p["permisos"] for p in self.admin.ok("GET", "/api/perfiles")["perfiles"]}
        self.assertIn("descuentos.agregar", perfiles["Encargado de tienda"])
        self.assertNotIn("descuentos.agregar", perfiles["Vendedor"])
        self.assertIn("descuentos.modificar", perfiles["Administrador"])


class PruebasOpcionesProducto(Base):
    def test_latte_con_leche_y_syrup(self):
        self.preparar()
        v = self.entrar("vend1")
        self.abrir(v)
        self.assertEqual(v.post("/api/opciones", {"nombre": "X", "opciones": [{"nombre": "a"}]})[0], 403)
        leche = self.admin.ok("POST", "/api/opciones", {"nombre": "Tipo de leche", "obligatorio": True, "opciones": [
            {"nombre": "Leche sin lactosa", "extra": 0, "por_defecto": True}, {"nombre": "Leche vegetal", "extra": 800}]})
        syrup = self.admin.ok("POST", "/api/opciones", {"nombre": "Sabor syrup", "obligatorio": True, "opciones": [
            {"nombre": "Vainilla"}, {"nombre": "Caramelo"}, {"nombre": "Avellana"}]})
        op = {o["nombre"]: o["id"] for g in (leche, syrup) for o in g["opciones"]}
        self.assertEqual(self.admin.post("/api/opciones", {"nombre": "Y", "opciones": [{"nombre": "a", "por_defecto": True},
                                                                                       {"nombre": "b", "por_defecto": True}]})[0], 400)
        latte = self.admin.ok("POST", "/api/productos", {"nombre": "Café latte", "precio": 3490, "categoria_id": self.cat2["id"],
                                                         "grupos": [leche["id"]]})
        sabor = self.admin.ok("POST", "/api/productos", {"nombre": "Latte sabor", "precio": 3890, "categoria_id": self.cat2["id"],
                                                         "grupos": [leche["id"], syrup["id"]]})
        self.assertEqual(sorted(sabor["grupo_ids"]), sorted([leche["id"], syrup["id"]]))
        prods = {p["nombre"]: p for c in v.ok("GET", "/api/catalogo")["categorias"] for p in c["productos"]}
        self.assertEqual([g["nombre"] for g in prods["Latte sabor"]["grupos"]], ["Sabor syrup", "Tipo de leche"])

        def vender(prod, opciones, total, **extra):
            return v.post("/api/pedidos", {"items": [{"producto_id": prod["id"], "cantidad": 1, "opciones": opciones}],
                                           "pagos": self.pagar(total), **extra})
        # latte sin elegir: leche sin lactosa (por defecto) a $3.490; con leche vegetal, +$800
        codigo, p = vender(latte, [], 3490)
        self.assertEqual((codigo, p["items"][0]["opciones_detalle"]), (200, "Leche sin lactosa"))
        codigo, p = vender(latte, [op["Leche vegetal"]], 4290)
        self.assertEqual((codigo, p["items"][0]["precio"], p["items"][0]["opciones_detalle"]), (200, 4290, "Leche vegetal (+$800)"))
        # latte con sabor: el syrup es obligatorio
        codigo, r = vender(sabor, [], 3890)
        self.assertEqual(codigo, 400, r)
        self.assertIn("Sabor syrup", r["error"])
        codigo, p = vender(sabor, [op["Caramelo"], op["Leche vegetal"]], 4690)
        self.assertEqual((codigo, p["total"], p["items"][0]["opciones_detalle"]), (200, 4690, "Caramelo, Leche vegetal (+$800)"))
        # no se aceptan opciones de grupos que el producto no tiene, ni dos del mismo grupo
        self.assertEqual(vender(latte, [op["Vainilla"]], 3490)[0], 400)
        self.assertEqual(vender(sabor, [op["Vainilla"], op["Caramelo"]], 3890)[0], 400)
        # la cocina ve lo elegido
        cocina = self.admin.ok("GET", f"/api/cocina?tienda_id={self.t1['id']}")["pedidos"]
        self.assertIn("Caramelo, Leche vegetal (+$800)", [i["opciones_detalle"] for x in cocina for i in x["items"]])
        # sin conexión con un precio antiguo: entra y queda para revisar
        off = v.ok("POST", "/api/pedidos", {"uuid": "0f0e5f2c-6666-4a5b-9c9d-000000000001", "offline": True,
                                            "items": [{"producto_id": latte["id"], "cantidad": 1, "precio": 3490, "nombre": "Café latte",
                                                       "opciones": [op["Leche vegetal"]]}], "pagos": self.pagar(3490)})
        self.assertIn("vigente", off["revisar"])
        # editar el grupo conserva las opciones (mismo id); quitar el grupo del producto deja de preguntarlo
        g2 = self.admin.ok("PUT", f"/api/opciones/{leche['id']}", {"nombre": "Tipo de leche", "opciones": [
            {"id": op["Leche sin lactosa"], "nombre": "Sin lactosa", "por_defecto": True},
            {"id": op["Leche vegetal"], "nombre": "Vegetal (avena)", "extra": 900}]})
        self.assertEqual([o["id"] for o in g2["opciones"]], [op["Leche sin lactosa"], op["Leche vegetal"]])
        self.assertEqual(vender(latte, [op["Leche vegetal"]], 4390)[0], 200)
        self.admin.ok("PUT", f"/api/productos/{latte['id']}", {"nombre": "Café latte", "precio": 3490, "categoria_id": self.cat2["id"], "grupos": []})
        self.assertEqual(vender(latte, [], 3490)[1]["items"][0]["opciones_detalle"], "")
        # eliminar un grupo: las ventas hechas conservan lo elegido
        self.admin.ok("DELETE", f"/api/opciones/{syrup['id']}")
        self.assertEqual(v.ok("GET", f"/api/pedidos/{p['id']}")["items"][0]["opciones_detalle"], "Caramelo, Leche vegetal (+$800)")
        # informe Mix de productos: cuántas se vendieron con cada opción (con el nombre que tenía la opción al vender)
        mix = {g["producto"]: g for g in self.admin.ok("GET", "/api/informes/gestion")["mix"]}
        leches = {gr["grupo"]: {o["nombre"]: o["unidades"] for o in gr["opciones"]} for gr in mix["Café latte"]["opciones"]}
        self.assertEqual(leches, {"Tipo de leche": {"Leche vegetal": 2, "Leche sin lactosa": 1, "Vegetal (avena)": 1}})
        self.assertEqual(mix["Café latte"]["unidades"], 5)  # la última venta, sin grupos, no tiene opciones
        self.assertEqual([gr["opciones"][0]["nombre"] for gr in mix["Latte sabor"]["opciones"]], ["Caramelo", "Leche vegetal"])
        caramelo = mix["Latte sabor"]["opciones"][0]["opciones"][0]
        self.assertEqual((caramelo["venta"], caramelo["bruto"], caramelo["descuento"], caramelo["tickets"]), (4690, 4690, 0, 1))
        self.assertGreater(caramelo["participacion"], 0)


class PruebasSubcategorias(Base):
    def test_subcategorias(self):
        self.preparar()
        tortas, cafe = self.cat["id"], self.cat2["id"]
        sub = self.admin.ok("POST", "/api/categorias", {"nombre": "Chocolate", "padre_id": tortas})
        self.assertEqual(sub["padre_id"], tortas)
        prod = self.admin.ok("POST", "/api/productos", {"nombre": "Torta trufa", "precio": 5000, "categoria_id": sub["id"]})
        # catálogo: cada subcategoría va después de su categoría y trae el nombre de la principal
        cats = self.admin.ok("GET", "/api/catalogo")["categorias"]
        self.assertEqual([(c["nombre"], c["padre"]) for c in cats], [("Café", None), ("Tortas", None), ("Chocolate", "Tortas")])
        # validaciones
        self.assertEqual(self.admin.post("/api/categorias", {"nombre": "Amargo", "padre_id": sub["id"]})[0], 400)  # un solo nivel
        self.assertEqual(self.admin.put(f"/api/categorias/{tortas}", {"nombre": "Tortas", "padre_id": tortas})[0], 400)
        self.assertEqual(self.admin.put(f"/api/categorias/{tortas}", {"nombre": "Tortas", "padre_id": cafe})[0], 400)  # tiene subcategorías
        self.assertEqual(self.admin.post("/api/categorias", {"nombre": "X", "padre_id": 999})[0], 404)
        self.assertEqual(self.admin.post("/api/categorias", {"nombre": "chocolate"})[0], 400)  # nombre repetido
        self.assertEqual(self.admin.delete(f"/api/categorias/{tortas}")[0], 409)
        # editar sin padre_id conserva la categoría principal; mover a otra
        self.assertEqual(self.admin.ok("PUT", f"/api/categorias/{sub['id']}", {"nombre": "Chocolate", "orden": 2})["padre_id"], tortas)
        self.assertEqual(self.admin.ok("PUT", f"/api/categorias/{sub['id']}", {"nombre": "Chocolate", "padre_id": cafe})["padre_id"], cafe)
        self.admin.ok("PUT", f"/api/categorias/{sub['id']}", {"nombre": "Chocolate", "padre_id": tortas})
        # vender un producto de una subcategoría
        v = self.entrar("vend1")
        self.abrir(v)
        v.ok("POST", "/api/pedidos", {"items": [{"producto_id": prod["id"], "cantidad": 1}], "pagos": self.pagar(5000)})
        # si se desactiva la categoría principal, sus subcategorías no se venden
        self.admin.ok("PUT", f"/api/categorias/{tortas}", {"nombre": "Tortas", "orden": 1, "activa": False})
        self.assertEqual([c["nombre"] for c in v.ok("GET", "/api/catalogo")["categorias"]], ["Café"])
        self.assertEqual(v.post("/api/pedidos", {"items": [{"producto_id": prod["id"], "cantidad": 1}], "pagos": self.pagar(5000)})[0], 400)
        # pasar a categoría principal
        self.assertIsNone(self.admin.ok("PUT", f"/api/categorias/{sub['id']}", {"nombre": "Chocolate", "padre_id": ""})["padre_id"])


class PruebasPropina(Base):
    def test_propina_en_porcentaje_y_monto(self):
        self.preparar()
        v = self.entrar("vend1")
        self.abrir(v)
        self.assertEqual(v.ok("GET", "/api/propina"), {"activa": True, "sugeridas": [10]})
        items = [{"producto_id": self.torta["id"], "cantidad": 2}, {"producto_id": self.cafe["id"], "cantidad": 1}]  # 11200
        # los pagos deben cubrir la venta más la propina
        self.assertEqual(v.post("/api/pedidos", {"items": items, "propina": {"modo": "PORCENTAJE", "valor": 10},
                                                 "pagos": self.pagar(11200)})[0], 400)
        p = v.ok("POST", "/api/pedidos", {"items": items, "propina": {"modo": "PORCENTAJE", "valor": 10},
                                          "pagos": [{"medio_id": self.medios["Efectivo"], "monto": 5000, "recibido": 5000},
                                                    {"medio_id": self.medios["Débito"], "monto": 7320}]})
        self.assertEqual((p["total"], p["propina"], p["propina_detalle"]), (11200, 1120, "10%"))
        p2 = v.ok("POST", "/api/pedidos", {"items": items[1:], "propina": {"modo": "MONTO", "valor": 500}, "pagos": self.pagar(2700)})
        self.assertEqual((p2["total"], p2["propina"]), (2200, 500))
        self.assertEqual(v.post("/api/pedidos", {"items": items, "propina": {"modo": "PORCENTAJE", "valor": 101}, "pagos": self.pagar(22512)})[0], 400)
        # el total vendido no incluye propinas; la caja sí las tiene en sus medios
        r = self.admin.ok("GET", f"/api/pedidos?tienda_id={self.t1['id']}")["resumen"]
        self.assertEqual((r["total"], r["propinas"]), (13400, 1620))
        caja = v.ok("GET", f"/api/caja?tienda_id={self.t1['id']}")["caja"]["resumen"]
        self.assertEqual(caja["propinas"], 1620)
        self.assertEqual(sum(m["ventas"] for m in caja["medios"]), 13400 + 1620)
        # corregir el pago: debe seguir cubriendo la propina
        enc = self.entrar("enc1")
        self.assertEqual(enc.post(f"/api/pedidos/{p2['id']}/pagos", {"pagos": self.pagar(2200)})[0], 400)
        enc.ok("POST", f"/api/pedidos/{p2['id']}/pagos", {"pagos": self.pagar(2700, "Efectivo")})
        # desactivar la propina (solo configuración); sin conexión igual entra, para revisar
        self.assertEqual(v.put("/api/propina", {"activa": False, "sugeridas": [10]})[0], 403)
        self.assertEqual(self.admin.put("/api/propina", {"activa": True, "sugeridas": [10, 15, 20, 25, 30]})[0], 400)
        self.assertEqual(self.admin.ok("PUT", "/api/propina", {"activa": False, "sugeridas": [15, "10"]}), {"activa": False, "sugeridas": [10, 15]})
        self.assertEqual(v.post("/api/pedidos", {"items": items[1:], "propina": {"modo": "MONTO", "valor": 500}, "pagos": self.pagar(2700)})[0], 400)
        off = v.ok("POST", "/api/pedidos", {"uuid": "0f0e5f2c-5555-4a5b-9c9d-000000000001", "offline": True,
                                            "items": [{"producto_id": self.cafe["id"], "cantidad": 1, "precio": 2200, "nombre": "Café"}],
                                            "propina": {"modo": "MONTO", "valor": 300}, "pagos": self.pagar(2500)})
        self.assertEqual(off["propina"], 300)
        self.assertIn("propina", off["revisar"])


class PruebasInformes(Base):
    def test_informe_de_gestion(self):
        self.preparar()
        sub = self.admin.ok("POST", "/api/categorias", {"nombre": "Chocolate", "padre_id": self.cat["id"]})
        trufa = self.admin.ok("POST", "/api/productos", {"nombre": "Torta trufa", "precio": 5000, "categoria_id": sub["id"]})
        enc, vend, vend2 = self.entrar("enc1"), self.entrar("vend1"), self.entrar("vend2")
        self.abrir(enc)
        self.abrir(vend2)
        tipos = {t["nombre"]: t["id"] for t in enc.ok("GET", "/api/descuentos")}
        # venta 1 (encargado): torta x2 con 10% (9000 - 900) + café 2200 = 10300; 5% al total = 515 -> 9785; propina 500
        enc.ok("POST", "/api/pedidos", {"items": [
            {"producto_id": self.torta["id"], "cantidad": 2, "descuento": {"tipo_id": tipos["Cliente frecuente"], "modo": "PORCENTAJE", "valor": 10}},
            {"producto_id": self.cafe["id"], "cantidad": 1}],
            "descuento": {"tipo_id": tipos["Colaborador"], "modo": "PORCENTAJE", "valor": 5},
            "propina": {"modo": "MONTO", "valor": 500}, "pagos": self.pagar(10285)})
        # venta 2 (vendedor): trufa + 2 cafés = 9400 en efectivo; venta 3 anulada; venta 4 en la otra tienda
        vend.ok("POST", "/api/pedidos", {"items": [{"producto_id": trufa["id"], "cantidad": 1}, {"producto_id": self.cafe["id"], "cantidad": 2}],
                                         "pagos": self.pagar(9400, "Efectivo")})
        anulada = vend.ok("POST", "/api/pedidos", {"items": [{"producto_id": self.cafe["id"], "cantidad": 1}], "pagos": self.pagar(2200)})
        enc.ok("POST", f"/api/pedidos/{anulada['id']}/estado", {"estado": "ANULADO", "motivo": "error"})
        vend2.ok("POST", "/api/pedidos", {"items": [{"producto_id": self.cafe["id"], "cantidad": 1}], "pagos": self.pagar(2200)})

        r = self.admin.ok("GET", "/api/informes/gestion")  # por defecto: hoy, todas las tiendas
        s = r["resumen"]
        self.assertEqual((s["venta"], s["tickets"], s["unidades"], s["bruto"]), (21385, 3, 7, 22800))
        self.assertEqual((s["descuentos"], s["propinas"], s["con_propina"], s["anulados"], s["total_anulado"]), (1415, 500, 1, 1, 2200))
        self.assertEqual(s["promedio"], round(21385 / 3))
        self.assertEqual((s["neta"], s["iva"], r["iva_pct"]), (17971, 21385 - 17971, 19))  # venta neta = bruta sin IVA
        # mix: el descuento al total se reparte entre los productos y la suma calza con la venta
        mix = {g["producto"]: g for g in r["mix"]}
        self.assertEqual([g["producto"] for g in r["mix"]], ["Café con leche", "Torta mil hojas", "Torta trufa"])
        self.assertEqual((mix["Café con leche"]["unidades"], mix["Café con leche"]["venta"]), (4, 2090 + 4400 + 2200))
        self.assertEqual((mix["Torta mil hojas"]["venta"], mix["Torta mil hojas"]["descuento"]), (7695, 900 + 405))
        self.assertEqual((mix["Torta trufa"]["categoria"], mix["Torta trufa"]["subcategoria"]), ("Tortas", "Chocolate"))
        self.assertEqual(sum(g["venta"] for g in r["mix"]), s["venta"])
        self.assertAlmostEqual(sum(g["participacion"] for g in r["mix"]), 100, delta=0.05)
        cats = {(c["categoria"], c["subcategoria"]): c["venta"] for c in r["categorias"]}
        self.assertEqual(cats, {("Café", ""): 8690, ("Tortas", ""): 12695, ("Tortas", "Chocolate"): 5000})
        # día y hora
        self.assertEqual(len(r["por_dia"]), 1)
        self.assertEqual(r["por_dia"][0]["venta"], 21385)
        self.assertEqual(sum(h["tickets"] for h in r["horas"]), 3)
        self.assertEqual(sum(d["dias"] for d in r["semana"]), 1)
        # medios (incluyen la propina), descuentos por motivo y por usuario
        self.assertEqual({m["nombre"]: (m["ventas"], m["monto"]) for m in r["medios"]}, {"Débito": (2, 12485), "Efectivo": (1, 9400)})
        self.assertEqual({d["nombre"]: d["monto"] for d in r["descuentos_motivo"]}, {"Cliente frecuente": 900, "Colaborador": 515})
        self.assertEqual([(d["nombre"], d["veces"], d["monto"]) for d in r["descuentos_usuario"]], [("enc1", 2, 1415)])
        # tiendas y cajeros
        self.assertEqual([(t["nombre"], t["tickets"], t["venta"]) for t in r["tiendas"]], [("Providencia", 2, 19185), ("Ñuñoa", 1, 2200)])
        caj = {c["nombre"]: c for c in r["cajeros"]}
        self.assertEqual((caj["enc1"]["venta"], caj["enc1"]["propina"], caj["enc1"]["descuento"]), (9785, 500, 1415))
        self.assertEqual((caj["vend1"]["venta"], caj["vend1"]["unidades"]), (9400, 3))
        # filtro por categoría: la principal incluye sus subcategorías; el descuento al total va en su parte
        self.assertIn({"id": sub["id"], "nombre": "Chocolate", "padre_id": self.cat["id"]}, r["categorias_filtro"])
        t = self.admin.ok("GET", f"/api/informes/gestion?categoria_id={self.cat['id']}")
        self.assertEqual(t["categoria"], "Tortas")
        self.assertEqual([g["producto"] for g in t["mix"]], ["Torta mil hojas", "Torta trufa"])
        self.assertEqual((t["resumen"]["venta"], t["resumen"]["tickets"], t["resumen"]["unidades"]), (12695, 2, 3))
        self.assertEqual((t["resumen"]["descuentos"], t["resumen"]["propinas"], t["resumen"]["anulados"]), (900 + 405, 0, None))
        self.assertEqual(t["medios"], [])
        self.assertEqual({d["nombre"]: (d["veces"], d["monto"]) for d in t["descuentos_motivo"]},
                         {"Cliente frecuente": (1, 900), "Colaborador": (1, 405)})
        self.assertEqual({c["nombre"]: (c["venta"], c["propina"]) for c in t["cajeros"]}, {"enc1": (7695, 0), "vend1": (5000, 0)})
        self.assertEqual(sum(d["venta"] for d in t["por_dia"]), 12695)
        ch = self.admin.ok("GET", f"/api/informes/gestion?categoria_id={sub['id']}")
        self.assertEqual((ch["categoria"], [g["producto"] for g in ch["mix"]], ch["resumen"]["venta"]), ("Tortas › Chocolate", ["Torta trufa"], 5000))
        self.assertEqual(self.admin.ok("GET", f"/api/informes/gestion?categoria_id={self.cat2['id']}")["resumen"]["venta"], 8690)
        self.assertEqual(self.admin.get("/api/informes/gestion?categoria_id=9999")[0], 404)
        # sin filtro: los descuentos al total se cuentan una vez por venta
        self.assertEqual({d["nombre"]: d["veces"] for d in r["descuentos_motivo"]}, {"Cliente frecuente": 1, "Colaborador": 1})
        # filtros
        self.assertEqual(self.admin.ok("GET", f"/api/informes/gestion?tienda_id={self.t2['id']}")["resumen"]["venta"], 2200)
        ayer = (app.ahora().date() - app.timedelta(days=1)).isoformat()
        self.assertEqual(self.admin.ok("GET", f"/api/informes/gestion?desde={ayer}&hasta={ayer}")["resumen"]["tickets"], 0)
        semana = self.admin.ok("GET", f"/api/informes/gestion?desde={ayer}")  # hasta = desde
        self.assertEqual(semana["dias"], 1)
        self.assertEqual(self.admin.get("/api/informes/gestion?desde=2026-13-01")[0], 400)
        self.assertEqual(self.admin.get("/api/informes/gestion?desde=2020-01-01&hasta=2026-01-01")[0], 400)
        # permisos: el encargado ve solo su tienda; el vendedor no tiene el informe
        self.assertEqual(enc.ok("GET", "/api/informes/gestion")["resumen"]["venta"], 19185)
        self.assertEqual(enc.get(f"/api/informes/gestion?tienda_id={self.t2['id']}")[0], 403)
        self.assertEqual(vend.get("/api/informes/gestion")[0], 403)
        perfiles = {p["nombre"]: p["permisos"] for p in self.admin.ok("GET", "/api/perfiles")["perfiles"]}
        self.assertIn("informes.ver", perfiles["Encargado de tienda"])
        self.assertNotIn("informes.ver", perfiles["Vendedor"])

    def test_informe_de_productos_con_cmv(self):
        self.preparar()
        self.conectar_sistema()
        # costos que entrega el sistema de producción (por unidad del artículo)
        for aid, costo in ((1, 20000), (2, 1000), (3, 50)):
            self.sis.articulos[aid]["costo"] = costo
        self.sis.articulos[4] = {"id": 4, "codigo": "IN-0004", "nombre": "Leche vegetal (avena)", "tipo": "INSUMO", "unidad": "lt", "costo": 3000}
        self.sis.articulos[5] = {"id": 5, "codigo": "IN-0005", "nombre": "Leche sin lactosa", "tipo": "INSUMO", "unidad": "lt", "costo": 1600}
        # café: 18 g de café + 200 ml de leche + vaso = 360 + 200 + 50 = $610; la torta no tiene receta
        self.admin.ok("PUT", f"/api/productos/{self.cafe['id']}/receta", {"items": [
            {"articulo_id": 1, "cantidad": 0.018}, {"articulo_id": 2, "cantidad": 0.2}, {"articulo_id": 3, "cantidad": 1}]})
        g = self.admin.ok("POST", "/api/opciones", {"nombre": "Tipo de leche", "obligatorio": True, "opciones": [
            {"nombre": "Leche sin lactosa", "articulo_id": 5, "medida": 250, "extra": 1000, "por_defecto": True},
            {"nombre": "Leche vegetal", "articulo_id": 4, "medida": 250, "extra": 1800}]})
        veg = g["opciones"][1]
        latte = self.admin.ok("POST", "/api/productos", {"nombre": "Café latte", "precio": 2490, "categoria_id": self.cat2["id"], "grupos": [g["id"]]})
        self.admin.ok("PUT", f"/api/productos/{latte['id']}/receta", {"items": [{"articulo_id": 1, "cantidad": 0.018}]})  # $360
        # la receta muestra el costo de cada ingrediente y el del producto, frente al precio sin IVA
        rc = self.admin.ok("GET", f"/api/productos/{self.cafe['id']}/receta")
        self.assertEqual({i["nombre"]: (i["costo_unit"], i["costo"]) for i in rc["items"]},
                         {"Café en grano": (20000, 360), "Leche entera": (1000, 200), "Vaso 8 oz": (50, 50)})
        self.assertEqual((rc["costo"], rc["completo"], rc["precio"], rc["precio_neto"], rc["margen"], rc["cmv_pct"]),
                         (610, True, 2200, 1849, 1849 - 610, 33.0))
        costos = self.admin.ok("GET", "/api/recetas/costos")
        self.assertEqual(costos["productos"][str(self.cafe["id"])], {"costo": 610, "completo": True, "opciones": 0})
        self.assertNotIn(str(self.torta["id"]), costos["productos"])
        # latte: café $360 + promedio de las leches del grupo (250 ml sin lactosa $400 y vegetal $750 → $575) = $935
        self.assertEqual(costos["productos"][str(latte["id"])], {"costo": 935, "completo": True, "opciones": 575})
        rl = self.admin.ok("GET", f"/api/productos/{latte['id']}/receta")
        self.assertEqual(([(o["grupo"], o["opciones"], o["dosis"], o["costo"]) for o in rl["opciones"]], rl["costo"]),
                         ([("Tipo de leche", 2, 1, 575)], 935))
        # con 2 dosis el promedio se duplica
        self.admin.ok("PUT", f"/api/productos/{latte['id']}", {"nombre": "Café latte", "precio": 2490, "categoria_id": self.cat2["id"],
                                                                "grupos": [g["id"]], "dosis": {str(g["id"]): 2}})
        self.assertEqual(self.admin.ok("GET", "/api/recetas/costos")["productos"][str(latte["id"])]["costo"], 360 + 1150)
        self.admin.ok("PUT", f"/api/productos/{latte['id']}", {"nombre": "Café latte", "precio": 2490, "categoria_id": self.cat2["id"],
                                                                "grupos": [g["id"]], "dosis": {str(g["id"]): 1}})
        self.assertEqual(self.entrar("vend1").get("/api/recetas/costos")[0], 403)
        v = self.entrar("vend1")
        caja = self.abrir(v)
        v.ok("POST", "/api/pedidos", {"items": [{"producto_id": self.cafe["id"], "cantidad": 2}, {"producto_id": self.torta["id"], "cantidad": 1}],
                                      "pagos": self.pagar(8900)})
        v.ok("POST", "/api/pedidos", {"items": [{"producto_id": latte["id"], "cantidad": 2}], "pagos": self.pagar(6980)})  # 2 × (2490 + 1000)
        v.ok("POST", "/api/pedidos", {"items": [{"producto_id": latte["id"], "cantidad": 1, "opciones": [veg["id"]]}], "pagos": self.pagar(4290)})

        r = self.admin.ok("GET", "/api/informes/productos")
        s = r["resumen"]
        prods = {x["nombre"]: x for x in r["productos"]}
        self.assertEqual([x["nombre"] for x in r["productos"]], ["Café latte", "Café con leche", "Torta mil hojas"])  # por unidades
        self.assertEqual((s["unidades"], s["venta"], s["cmv"], s["top3_pct"], s["sin_receta"]), (6, 20170, 1220 + 2630, 100, 1))
        # venta bruta con IVA; venta neta sin IVA (19%); el CMV % y el margen van sobre la neta (los costos son sin IVA)
        self.assertEqual((s["neta"], s["iva"], r["iva_pct"]), (16950, 20170 - 16950, 19))
        self.assertEqual((s["cmv_pct"], s["margen"]), (round(3850 * 100 / 16950, 1), 16950 - 3850))
        self.assertTrue(s["con_costos"])
        self.assertIsNone(s["costos_aviso"])
        # el latte suma su receta y la leche elegida: 3 × 360 + 2 × 250 ml × 1600 + 250 ml × 3000
        self.assertEqual((prods["Café latte"]["unidades"], prods["Café latte"]["venta"], prods["Café latte"]["costo"]), (3, 11270, 2630))
        cafe = prods["Café con leche"]
        self.assertEqual((cafe["venta"], cafe["neta"], cafe["costo"], cafe["costo_unitario"]), (4400, 3697, 1220, 610))
        self.assertEqual((cafe["margen"], cafe["cmv_pct"], cafe["markup"]), (3697 - 1220, 33.0, 203.0))
        self.assertEqual((prods["Torta mil hojas"]["costo"], prods["Torta mil hojas"]["cmv_pct"]), (None, None))  # sin receta
        self.assertEqual(sum(x["venta"] for x in r["productos"]), s["venta"])
        # sin ventas antes de hoy: no hay comparación
        self.assertEqual((s["unidades_anterior"], s["variacion"]), (0, None))
        # categorías (con subcategorías aparte) y evolución por hora del día
        self.assertEqual([(c["nombre"], c["venta"]) for c in r["categorias"]], [("Café", 15670), ("Tortas", 4500)])
        self.assertEqual(r["subcategorias"], [])
        self.assertEqual((r["evolucion"]["escala"], len(r["evolucion"]["etiquetas"])), ("hora", 24))
        self.assertEqual(sum(r["evolucion"]["series"][f"p:{latte['id']}"]), 3)
        # productos y modificadores: el extra de la leche y su costo pasan a la línea de la opción (la suma no cambia)
        t = self.admin.ok("GET", "/api/informes/productos?modo=todos")
        filas_t = {x["nombre"]: x for x in t["productos"]}
        self.assertEqual((filas_t["Café latte"]["venta"], filas_t["Café latte"]["costo"]), (11270 - 3800, 1080))
        self.assertEqual((filas_t["Leche sin lactosa"]["tipo"], filas_t["Leche sin lactosa"]["grupo"]), ("modificador", "Tipo de leche"))
        self.assertEqual({n: (filas_t[n]["unidades"], filas_t[n]["venta"], filas_t[n]["costo"]) for n in ("Leche sin lactosa", "Leche vegetal")},
                         {"Leche sin lactosa": (2, 2000, 800), "Leche vegetal": (1, 1800, 750)})
        self.assertEqual((t["resumen"]["venta"], t["resumen"]["unidades"], t["resumen"]["cmv"]), (20170, 6, 3850))
        m = self.admin.ok("GET", "/api/informes/productos?modo=modificadores")
        self.assertEqual(([x["nombre"] for x in m["productos"]], m["resumen"]["unidades"], m["resumen"]["venta"]), (["Leche sin lactosa", "Leche vegetal"], 3, 3800))
        self.assertEqual(self.admin.get("/api/informes/productos?modo=otro")[0], 400)
        # filtro por categoría y por turno (caja)
        self.assertEqual([x["nombre"] for x in self.admin.ok("GET", f"/api/informes/productos?categoria_id={self.cat['id']}")["productos"]], ["Torta mil hojas"])
        self.assertEqual([x["id"] for x in r["turnos"]], [caja["id"]])
        tr = self.admin.ok("GET", f"/api/informes/productos?caja_id={caja['id']}")
        self.assertEqual((tr["resumen"]["unidades"], tr["resumen"]["unidades_anterior"]), (6, None))
        self.assertEqual(self.admin.get("/api/informes/productos?caja_id=999")[0], 404)
        # período anterior: ayer no hubo ventas, hoy sí (variación respecto de un período con ventas)
        ayer = (app.ahora().date() - app.timedelta(days=1)).isoformat()
        self.assertEqual(self.admin.ok("GET", f"/api/informes/productos?desde={ayer}")["resumen"]["unidades"], 0)
        # si el sistema de producción no responde se usan los últimos costos guardados
        self.sis.caido = True
        db = sqlite3.connect(os.path.join(self.dir, "prueba.db"))
        db.execute("DELETE FROM config WHERE clave IN ('costos_actualizados','costos_intento')")
        db.commit()
        db.close()
        r2 = self.admin.ok("GET", "/api/informes/productos")
        self.assertEqual(r2["resumen"]["cmv"], 3850)
        self.assertIn("No se pudo conectar", r2["resumen"]["costos_aviso"])
        # el sincronizador trae los costos nuevos en su vuelta (cada 15 s)
        self.sis.caido = False
        self.sis.articulos[2]["costo"] = 1500
        ruta = os.path.join(self.dir, "prueba.db")
        db = sqlite3.connect(ruta)
        db.execute("UPDATE config SET valor='2000-01-01 00:00:00' WHERE clave IN ('costos_actualizados','costos_intento')")
        db.commit()
        db.close()
        app.refrescar_costos(ruta)
        db = sqlite3.connect(ruta)
        self.assertEqual(db.execute("SELECT costo FROM costos_articulos WHERE articulo_id=2").fetchone()[0], 1500)
        db.close()
        self.assertEqual(self.admin.ok("GET", "/api/informes/productos")["resumen"]["cmv"], 3850 + 2 * 0.2 * 500)
        self.assertIsNone(self.admin.ok("GET", "/api/informes/productos")["resumen"]["costos_aviso"])
        self.assertEqual(app.SYNC_CADA, 15)
        # permisos: el vendedor no tiene informes
        self.assertEqual(v.get("/api/informes/productos")[0], 403)


class PruebasCambioProducto(Base):
    def test_cambiar_producto_pagado(self):
        self.preparar()
        self.conectar_sistema()
        self.admin.ok("PUT", f"/api/productos/{self.cafe['id']}/receta", {"items": [{"articulo_id": 1, "cantidad": 0.018}, {"articulo_id": 3, "cantidad": 1}]})
        capu = self.admin.ok("POST", "/api/productos", {"nombre": "Cappuccino", "precio": 2700, "categoria_id": self.cat2["id"]})
        agua = self.admin.ok("POST", "/api/productos", {"nombre": "Agua", "precio": 1500, "categoria_id": self.cat2["id"]})
        v = self.entrar("vend1")
        self.abrir(v)
        p = v.ok("POST", "/api/pedidos", {"items": [{"producto_id": self.cafe["id"], "cantidad": 2}, {"producto_id": self.torta["id"], "cantidad": 1}],
                                          "pagos": self.pagar(8900)})
        self.sincronizar()
        inst = self.admin.ok("GET", "/api/sistema/config")["instancia"]
        self.assertIn(f"POS-{inst}-{p['id']}", self.sis.consumos)
        linea_cafe = next(i for i in p["items"] if i["producto_id"] == self.cafe["id"])
        cambio = {"item_id": linea_cafe["id"], "cantidad": 1, "producto_id": capu["id"]}
        # el café todavía no permite cambios
        self.assertEqual(linea_cafe["permite_cambio"], 0)
        self.assertEqual(v.post(f"/api/pedidos/{p['id']}/cambio", cambio)[0], 409)
        self.admin.ok("PUT", f"/api/productos/{self.cafe['id']}", {"nombre": "Café con leche", "precio": 2200, "categoria_id": self.cat2["id"], "permite_cambio": True})
        prod = {x["nombre"]: x for c in v.ok("GET", "/api/catalogo")["categorias"] for x in c["productos"]}
        self.assertEqual((prod["Café con leche"]["permite_cambio"], prod["Cappuccino"]["permite_cambio"]), (1, 0))
        # editar el producto sin el campo conserva la marca
        self.admin.ok("PUT", f"/api/productos/{self.cafe['id']}", {"nombre": "Café con leche", "precio": 2200, "categoria_id": self.cat2["id"]})
        # más caro (2.700 por 2.200): hay que pagar la diferencia de $500
        codigo, r = v.post(f"/api/pedidos/{p['id']}/cambio", cambio)
        self.assertEqual(codigo, 400, r)
        self.assertEqual(v.post(f"/api/pedidos/{p['id']}/cambio", {**cambio, "pagos": self.pagar(400, "Efectivo")})[0], 400)
        r = v.ok("POST", f"/api/pedidos/{p['id']}/cambio", {**cambio, "pagos": [{"medio_id": self.medios["Efectivo"], "monto": 500, "recibido": 1000}]})
        self.assertEqual((r["total"], r["cambio"]["diferencia"]), (9400, 500))
        lineas = {i["nombre"]: (i["cantidad"], i["precio"]) for i in r["items"]}
        self.assertEqual(lineas, {"Café con leche": (1, 2200), "Torta mil hojas": (1, 4500), "Cappuccino": (1, 2700)})
        self.assertEqual(sorted((x["nombre"], x["monto"]) for x in r["pagos"]), [("Débito", 8900), ("Efectivo", 500)])
        self.assertTrue(any("Cambio: 1 × Café con leche → 1 × Cappuccino; diferencia pagada $500" in h["detalle"] for h in r["historial"]))
        # el historial dice qué le pasa al stock: entra lo del café devuelto (el cappuccino no tiene receta: no sale nada)
        self.assertIn("stock: entra 0,018 kg Café en grano, 1 un Vaso 8 oz", r["cambio"]["detalle"])
        # más barato (agua $1.500 por el café de $2.200): se cambia sin devolver dinero; la línea conserva lo pagado
        linea_cafe = next(i for i in r["items"] if i["nombre"] == "Café con leche")
        r = v.ok("POST", f"/api/pedidos/{p['id']}/cambio", {"item_id": linea_cafe["id"], "producto_id": agua["id"]})
        self.assertEqual((r["total"], r["cambio"]["diferencia"]), (9400, 0))
        self.assertEqual({i["nombre"]: i["precio"] for i in r["items"]}["Agua"], 2200)
        self.assertIn("sin devolución", r["cambio"]["detalle"])
        # el cappuccino no está marcado: no se puede cambiar
        linea_capu = next(i for i in r["items"] if i["nombre"] == "Cappuccino")
        self.assertEqual(v.post(f"/api/pedidos/{p['id']}/cambio", {"item_id": linea_capu["id"], "producto_id": agua["id"]})[0], 409)
        # stock: la venta original queda; cada cambio va aparte y devuelve los 2 cafés (entradas), sin salidas
        self.sincronizar()
        self.assertIn(f"POS-{inst}-{p['id']}", self.sis.consumos)
        cambios = [self.sis.consumos[k] for k in (f"POS-{inst}-{p['id']}-C1", f"POS-{inst}-{p['id']}-C2")]
        self.assertEqual([({i["articulo_id"]: i["cantidad"] for i in c["entradas"]}, c["salidas"]) for c in cambios],
                         [({1: 0.018, 3: 1}, []), ({1: 0.018, 3: 1}, [])])
        self.assertAlmostEqual(self.sis.stock[(10, 3)], 100)  # 2 vasos de la venta, devueltos en los 2 cambios
        # caja: la diferencia en efectivo suma en el cuadre
        caja = v.ok("GET", f"/api/caja?tienda_id={self.t1['id']}")["caja"]["resumen"]
        self.assertEqual(sum(m["ventas"] for m in caja["medios"]), 9400)
        # con la caja cerrada ya no se puede cambiar
        db = sqlite3.connect(os.path.join(self.dir, "prueba.db"))
        db.execute("UPDATE cajas SET estado='CERRADA'")
        db.commit()
        db.close()
        linea_torta = next(i for i in r["items"] if i["nombre"] == "Torta mil hojas")
        self.admin.ok("PUT", f"/api/productos/{self.torta['id']}", {"nombre": "Torta mil hojas", "precio": 4500, "categoria_id": self.cat["id"], "permite_cambio": True})
        self.assertEqual(v.post(f"/api/pedidos/{p['id']}/cambio", {"item_id": linea_torta["id"], "producto_id": agua["id"]})[0], 409)

    def test_cambio_parcial_conserva_descuento_y_corrige_stock(self):
        self.preparar()
        self.conectar_sistema()
        self.admin.ok("PUT", f"/api/productos/{self.cafe['id']}/receta", {"items": [{"articulo_id": 3, "cantidad": 1}]})
        capu = self.admin.ok("POST", "/api/productos", {"nombre": "Cappuccino", "precio": 2200, "categoria_id": self.cat2["id"]})
        self.admin.ok("PUT", f"/api/productos/{capu['id']}/receta", {"items": [{"articulo_id": 2, "cantidad": 0.2}, {"articulo_id": 3, "cantidad": 1}]})
        self.admin.ok("PUT", f"/api/productos/{self.cafe['id']}", {"nombre": "Café con leche", "precio": 2200, "categoria_id": self.cat2["id"], "permite_cambio": True})
        enc = self.entrar("enc1")
        self.abrir(enc)
        tipos = {t["nombre"]: t["id"] for t in enc.ok("GET", "/api/descuentos")}
        # 3 cafés con $600 de descuento; se cambia 1 por un cappuccino del mismo precio
        p = enc.ok("POST", "/api/pedidos", {"items": [{"producto_id": self.cafe["id"], "cantidad": 3,
                                                        "descuento": {"tipo_id": tipos["Colaborador"], "modo": "MONTO", "valor": 600}}],
                                            "pagos": self.pagar(6000)})
        self.sincronizar()
        r = enc.ok("POST", f"/api/pedidos/{p['id']}/cambio", {"item_id": p["items"][0]["id"], "cantidad": 1, "producto_id": capu["id"]})
        self.assertEqual((r["total"], r["cambio"]["diferencia"]), (6000, 0))
        self.assertIn("mismo precio", r["cambio"]["detalle"])
        # lo devuelto entra y lo nuevo sale, cada uno con su movimiento (aunque los dos usen vaso)
        self.assertIn("stock: entra 1 un Vaso 8 oz; sale 0,2 lt Leche entera, 1 un Vaso 8 oz", r["cambio"]["detalle"])
        lineas = {i["nombre"]: (i["cantidad"], i["descuento"]) for i in r["items"]}
        self.assertEqual(lineas, {"Café con leche": (2, 400), "Cappuccino": (1, 200)})  # el descuento se reparte
        self.sincronizar()
        inst = self.admin.ok("GET", "/api/sistema/config")["instancia"]
        cambio = self.sis.consumos[f"POS-{inst}-{p['id']}-C1"]
        self.assertEqual(({i["articulo_id"]: i["cantidad"] for i in cambio["entradas"]}, {i["articulo_id"]: i["cantidad"] for i in cambio["salidas"]}),
                         ({3: 1}, {2: 0.2, 3: 1}))
        self.assertIn(f"POS-{inst}-{p['id']}", self.sis.consumos)  # la venta original no se toca
        self.assertAlmostEqual(self.sis.stock[(10, 3)], 100 - 3)  # 3 vasos vendidos; el devuelto entra y el nuevo sale
        self.assertAlmostEqual(self.sis.stock[(10, 2)], 5 - 0.2)
        # si después se anula la venta, se revierte todo: la venta y el cambio
        enc.ok("POST", f"/api/pedidos/{p['id']}/estado", {"estado": "ANULADO", "motivo": "prueba"})
        self.sincronizar()
        self.assertAlmostEqual(self.sis.stock[(10, 3)], 100)
        self.assertAlmostEqual(self.sis.stock[(10, 2)], 5)


class PruebasBorrarVentas(Base):
    def test_borrar_ventas_de_prueba(self):
        self.preparar()
        self.conectar_sistema()
        self.admin.ok("PUT", f"/api/productos/{self.cafe['id']}/receta", {"items": [{"articulo_id": 3, "cantidad": 1}]})
        v = self.entrar("vend1")
        self.abrir(v)
        p1 = self.pedido(v)  # torta x2 + café
        v.ok("POST", "/api/pedidos", {"items": [{"producto_id": self.cafe["id"], "cantidad": 3}], "pagos": self.pagar(6600)})
        self.sincronizar()
        self.assertAlmostEqual(self.sis.stock[(10, 3)], 100 - 4)
        # otra tienda: no se toca
        v2 = self.entrar("vend2")
        self.abrir(v2)
        otra = v2.ok("POST", "/api/pedidos", {"items": [{"producto_id": self.torta["id"], "cantidad": 1}], "pagos": self.pagar(4500)})
        q = f"tienda_id={self.t1['id']}"
        prev = self.admin.ok("GET", f"/api/mantencion/ventas?{q}")
        self.assertEqual((prev["ventas"], prev["total"], prev["envios_aplicados"], prev["cajas"]), (2, 11200 + 6600, 2, 0))  # la caja sigue abierta
        # solo administradores, y hay que escribir BORRAR
        self.assertEqual(self.entrar("enc1").get(f"/api/mantencion/ventas?{q}")[0], 403)
        self.assertEqual(self.admin.post("/api/mantencion/ventas/borrar", {"tienda_id": self.t1["id"]})[0], 400)
        # sin conexión con producción no se borra nada
        self.sis.caido = True
        self.assertEqual(self.admin.post("/api/mantencion/ventas/borrar", {"tienda_id": self.t1["id"], "confirmar": "BORRAR"})[0], 502)
        self.assertEqual(self.admin.ok("GET", f"/api/mantencion/ventas?{q}")["ventas"], 2)
        self.sis.caido = False
        r = self.admin.ok("POST", "/api/mantencion/ventas/borrar", {"tienda_id": self.t1["id"], "confirmar": "BORRAR"})
        self.assertEqual((r["ventas"], r["movimientos"]), (2, 2))
        self.assertAlmostEqual(self.sis.stock[(10, 3)], 100)  # el stock vuelve a como estaba
        self.assertEqual(self.admin.ok("GET", f"/api/pedidos?{q}")["pedidos"], [])
        self.assertEqual(self.admin.get(f"/api/pedidos/{p1['id']}")[0], 404)
        self.assertEqual([x["id"] for x in self.admin.ok("GET", f"/api/pedidos?tienda_id={self.t2['id']}")["pedidos"]], [otra["id"]])
        # la caja abierta queda (sin ventas) y se sigue vendiendo
        self.assertEqual(v.ok("GET", f"/api/caja?tienda_id={self.t1['id']}")["caja"]["estado"], "ABIERTA")
        self.pedido(v)
        # un turno cerrado que queda sin ventas también se borra
        db = sqlite3.connect(os.path.join(self.dir, "prueba.db"))
        db.execute("UPDATE cajas SET estado='CERRADA' WHERE tienda_id=?", (self.t1["id"],))
        db.commit()
        db.close()
        self.assertEqual(self.admin.ok("GET", f"/api/mantencion/ventas?{q}")["cajas"], 1)
        self.assertEqual(self.admin.ok("POST", "/api/mantencion/ventas/borrar", {"tienda_id": self.t1["id"], "confirmar": "BORRAR"})["cajas"], 1)
        db = sqlite3.connect(os.path.join(self.dir, "prueba.db"))
        self.assertEqual(db.execute("SELECT COUNT(*) FROM cajas WHERE tienda_id=?", (self.t1["id"],)).fetchone()[0], 0)
        db.close()


class PruebasBorrarVentasCuenta(Base):
    def test_borra_ventas_pagadas_en_pago_de_cuenta(self):
        self.preparar()
        v = self.entrar("vend1")
        self.abrir(v)
        cuenta = next(m["id"] for m in self.admin.ok("GET", "/api/medios_pago") if m.get("cuenta_cliente"))
        cli = self.admin.ok("POST", "/api/clientes", {"nombre": "Clínica Sur"})
        v.ok("POST", "/api/pedidos", {"items": [{"producto_id": self.cafe["id"], "cantidad": 1}], "cliente_id": cli["id"],
                                      "pagos": [{"medio_id": cuenta, "monto": 2200}]})
        self.pedido(v, pagos=[{"medio_id": self.medios["Efectivo"], "monto": 11200, "recibido": 20000}])
        pend = v.ok("GET", f"/api/clientes/{cli['id']}/cuenta")["pendientes"]
        v.ok("POST", f"/api/clientes/{cli['id']}/pagar", {"uuid": "LIQ-0f0e5f2c11114a5b9c9d00000099", "tienda_id": self.t1["id"],
                                                         "pago_ids": [x["pago_id"] for x in pend],
                                                         "pagos": [{"medio_id": self.medios["Débito"], "monto": 2200}]})
        prev = self.admin.ok("GET", f"/api/mantencion/ventas?tienda_id={self.t1['id']}")
        self.assertEqual((prev["ventas"], prev["con_cuenta"], prev["pagos_cuenta"], prev["pagos_cuenta_parciales"]), (2, 1, 1, 0))
        r = self.admin.ok("POST", "/api/mantencion/ventas/borrar", {"tienda_id": self.t1["id"], "confirmar": "BORRAR"})
        self.assertEqual((r["ventas"], r["pagos_cuenta"]), (2, 1))  # efectivo, a cuenta y el pago de cuenta: todo se borra
        db = sqlite3.connect(os.path.join(self.dir, "prueba.db"))
        self.assertEqual([db.execute(f"SELECT COUNT(*) FROM {t}").fetchone()[0] for t in ("pedidos", "pagos", "liquidaciones", "liquidacion_pagos")],
                         [0, 0, 0, 0])
        db.close()
        self.assertEqual(self.admin.ok("GET", f"/api/clientes/{cli['id']}/cuenta")["deuda"], 0)


class PruebasRecepcionDespachos(Base):
    def test_recibir_guia_de_la_central(self):
        self.preparar()
        self.conectar_sistema()
        enc, vend = self.entrar("enc1"), self.entrar("vend1")
        # producción aún sin la función: el POS lo avisa sin fallar
        r = enc.ok("GET", f"/api/despachos?tienda_id={self.t1['id']}")
        self.assertEqual((r["disponible"], r["guias"]), (False, []))
        self.sis.despachos = {7: {"id": 7, "_tienda": 10, "_ref": None, "fecha": "2026-11-17", "transportista": "Juan", "patente": "AB1234",
                                  "obs": "", "recepcion": "EN_CAMINO", "recibido": None, "recibido_por": "", "obs_recepcion": "", "usuario": "Central",
                                  "items": [{"articulo_id": 2, "codigo": "IN-0002", "nombre": "Leche entera", "unidad": "lt", "categoria": "Lácteos",
                                             "cantidad": 6, "recibido": None},
                                            {"articulo_id": 3, "codigo": "IN-0003", "nombre": "Vaso 8 oz", "unidad": "un", "categoria": "Desechables",
                                             "cantidad": 50, "recibido": None}]}}
        r = vend.ok("GET", f"/api/despachos?tienda_id={self.t1['id']}")
        self.assertEqual((r["disponible"], r["recibe_pos"], [g["id"] for g in r["guias"]]), (True, True, [7]))
        # recibir usa el permiso "Recibir transferencias y despachos": sin él no se puede
        datos = {"tienda_id": self.t1["id"], "obs": "faltó un litro", "items": [{"articulo_id": 2, "recibido": "5"}, {"articulo_id": 3, "recibido": 50}]}
        perfiles = {p["nombre"]: p for p in self.admin.ok("GET", "/api/perfiles")["perfiles"]}
        vendedor = perfiles["Vendedor"]
        self.admin.ok("PUT", f"/api/perfiles/{vendedor['id']}", {"nombre": "Vendedor",
                                                                 "permisos": [x for x in vendedor["permisos"] if x != "transferencias.modificar"]})
        self.assertEqual(self.entrar("vend1").post("/api/despachos/7/recibir", datos)[0], 403)
        # el encargado recibe: llegaron 5 de 6 litros de leche
        self.assertEqual(enc.post("/api/despachos/7/recibir", {**datos, "items": [{"articulo_id": 2, "recibido": -1}]})[0], 400)
        self.assertEqual(enc.post("/api/despachos/7/recibir", {**datos, "items": [{"articulo_id": 2, "recibido": 9}]})[0], 400)  # más de lo despachado
        antes = dict(self.sis.stock)
        enc.ok("POST", "/api/despachos/7/recibir", datos)
        self.assertAlmostEqual(self.sis.stock[(10, 2)], antes[(10, 2)] + 5)
        self.assertAlmostEqual(self.sis.stock[(10, 3)], antes[(10, 3)] + 50)
        enviado = [b for p, b in self.sis.llamadas if p == "/api/pos/despachos/recibir"][-1]
        self.assertEqual((enviado["tienda_id"], enviado["responsable"], enviado["obs"]), (10, "enc1", "faltó un litro"))
        self.assertTrue(enviado["referencia"].startswith("POSREC-"))
        # reintento con la misma referencia: no suma de nuevo
        enc.ok("POST", "/api/despachos/7/recibir", datos)
        self.assertAlmostEqual(self.sis.stock[(10, 2)], antes[(10, 2)] + 5)
        g = enc.ok("GET", f"/api/despachos?tienda_id={self.t1['id']}")["guias"][0]
        self.assertEqual((g["recepcion"], g["items"][0]["recibido"]), ("RECIBIDA", 5))
        # corregir lo recibido: permiso especial (encargado sí, vendedor no), motivo y clave obligatorios, idempotente por clave
        corr = {"tienda_id": self.t1["id"], "clave": "abc123def456", "motivo": "apareció el litro", "items": [{"articulo_id": 2, "recibido": "6"}]}
        self.assertIn("especial.editar_recepciones", perfiles["Encargado de tienda"]["permisos"])
        self.assertNotIn("especial.editar_recepciones", perfiles["Vendedor"]["permisos"])
        self.assertEqual(self.entrar("vend1").post("/api/despachos/7/editar-recepcion", corr)[0], 403)
        self.assertEqual(enc.post("/api/despachos/7/editar-recepcion", {**corr, "motivo": ""})[0], 400)
        self.assertEqual(enc.post("/api/despachos/7/editar-recepcion", {**corr, "clave": "x"})[0], 400)
        self.assertEqual(enc.post("/api/despachos/7/editar-recepcion", {**corr, "items": [{"articulo_id": 2, "recibido": -2}]})[0], 400)
        self.assertEqual(enc.post("/api/despachos/7/editar-recepcion", {**corr, "items": [{"articulo_id": 2, "recibido": 7}]})[0], 400)  # más de lo despachado
        r = enc.ok("POST", "/api/despachos/7/editar-recepcion", corr)
        self.assertEqual(r["cambios"], ["Leche entera: recibido 5 → 6"])
        self.assertAlmostEqual(self.sis.stock[(10, 2)], antes[(10, 2)] + 6)
        enviado = [b for p, b in self.sis.llamadas if p == "/api/pos/despachos/editar-recepcion"][-1]
        self.assertEqual((enviado["responsable"], enviado["motivo"], enviado["referencia"].endswith("-7-abc123def456")), ("enc1", "apareció el litro", True))
        enc.ok("POST", "/api/despachos/7/editar-recepcion", corr)  # reintento con la misma clave: no se aplica dos veces
        self.assertAlmostEqual(self.sis.stock[(10, 2)], antes[(10, 2)] + 6)
        # otra tienda no puede recibir guías ajenas (ni sin vincular)
        self.assertEqual(self.entrar("vend2").get(f"/api/despachos?tienda_id={self.t1['id']}")[0], 403)
        # sin conexión no se puede recibir (se avisa para reintentar)
        self.sis.caido = True
        self.sis.despachos[7]["recepcion"] = "EN_CAMINO"
        codigo, r = enc.post("/api/despachos/7/recibir", datos)
        self.assertEqual(codigo, 502)
        self.assertIn("intenta de nuevo", r["error"])


class PruebasMermas(Base):
    def test_registrar_y_anular_mermas(self):
        self.preparar()
        self.conectar_sistema()
        enc, vend = self.entrar("enc1"), self.entrar("vend1")
        t = self.t1["id"]
        # producción aún sin la función: se avisa sin fallar
        codigo, r = enc.get(f"/api/mermas?tienda_id={t}")
        self.assertEqual(codigo, 502)
        self.assertIn("publicar", r["error"])
        self.sis.mermas = []
        r = vend.ok("GET", f"/api/mermas?tienda_id={t}")
        self.assertEqual((len(r["motivos"]), r["mermas"]), (2, []))
        self.assertTrue(vend.ok("GET", f"/api/mermas/articulos?tienda_id={t}")["items"])
        # permisos por defecto: el vendedor registra; el encargado además anula
        perfiles = {p["nombre"]: p for p in self.admin.ok("GET", "/api/perfiles")["perfiles"]}
        self.assertTrue({"mermas.ver", "mermas.agregar"} <= set(perfiles["Vendedor"]["permisos"]))
        self.assertNotIn("mermas.eliminar", perfiles["Vendedor"]["permisos"])
        self.assertIn("mermas.eliminar", perfiles["Encargado de tienda"]["permisos"])
        antes = self.sis.stock.get((10, 3), 0)
        datos = {"tienda_id": t, "clave": "abc123def4", "items": [{"articulo_id": 3, "cantidad": "2,5", "motivo_id": 2, "obs": "se rompieron"}]}
        self.assertEqual(vend.post("/api/mermas", {**datos, "clave": "x"})[0], 400)
        self.assertEqual(vend.post("/api/mermas", {**datos, "items": [{"articulo_id": 3, "cantidad": 0, "motivo_id": 2}]})[0], 400)
        self.assertEqual(vend.post("/api/mermas", {**datos, "items": []})[0], 400)
        r = vend.ok("POST", "/api/mermas", datos)
        self.assertEqual(len(r["mermas"]), 1)
        self.assertAlmostEqual(self.sis.stock[(10, 3)], antes - 2.5)
        enviado = [b for p, b in self.sis.llamadas if p == "/api/pos/mermas"][-1]
        self.assertEqual((enviado["tienda_id"], enviado["responsable"], enviado["referencia"].endswith("-abc123def4")), (10, "vend1", True))
        self.assertEqual(enviado["items"][0], {"articulo_id": 3, "cantidad": 2.5, "motivo_id": 2, "obs": "se rompieron"})
        vend.ok("POST", "/api/mermas", datos)  # reintento con la misma clave: no descuenta dos veces
        self.assertAlmostEqual(self.sis.stock[(10, 3)], antes - 2.5)
        mid = vend.ok("GET", f"/api/mermas?tienda_id={t}")["mermas"][0]["id"]
        # anular: el vendedor no puede; el encargado sí, con motivo
        self.assertEqual(vend.post(f"/api/mermas/{mid}/anular", {"tienda_id": t, "motivo": "error"})[0], 403)
        self.assertEqual(enc.post(f"/api/mermas/{mid}/anular", {"tienda_id": t, "motivo": ""})[0], 400)
        enc.ok("POST", f"/api/mermas/{mid}/anular", {"tienda_id": t, "motivo": "se registró por error"})
        self.assertAlmostEqual(self.sis.stock[(10, 3)], antes)
        # sin conexión no se registra nada (se avisa para reintentar)
        self.sis.caido = True
        codigo, r = vend.post("/api/mermas", {**datos, "clave": "otraclave1"})
        self.assertEqual(codigo, 502)
        self.assertIn("intenta de nuevo", r["error"])


class PruebasMediosPorTienda(Base):
    def test_medios_habilitados_por_tienda(self):
        self.preparar()
        deb = self.medios["Débito"]
        self.assertTrue(all(m["tiendas"] == [] for m in self.admin.ok("GET", "/api/medios_pago")))  # sin asignar = todas
        # solo en Providencia
        m = self.admin.ok("PUT", f"/api/medios_pago/{deb}", {"nombre": "Débito", "orden": 1, "tiendas": [self.t1["id"]]})
        self.assertEqual(m["tiendas"], [self.t1["id"]])
        self.assertEqual(next(x for x in self.admin.ok("GET", "/api/medios_pago") if x["id"] == deb)["tiendas"], [self.t1["id"]])
        # editar sin el campo conserva las tiendas
        self.assertEqual(self.admin.ok("PUT", f"/api/medios_pago/{deb}", {"nombre": "Débito", "orden": 2})["tiendas"], [self.t1["id"]])
        # Ñuñoa no puede venderlo; Providencia si
        v1, v2 = self.entrar("vend1"), self.entrar("vend2")
        self.abrir(v1)
        self.abrir(v2)
        codigo, r = v2.post("/api/pedidos", {"items": [{"producto_id": self.cafe["id"], "cantidad": 1}], "pagos": self.pagar(2200)})
        self.assertEqual(codigo, 400, r)
        self.assertIn("no está habilitado en esta tienda", r["error"])
        v1.ok("POST", "/api/pedidos", {"items": [{"producto_id": self.cafe["id"], "cantidad": 1}], "pagos": self.pagar(2200)})
        # venta sin conexion (el equipo tenia la lista antigua): entra, queda para revisar
        off = v2.ok("POST", "/api/pedidos", {"uuid": "0f0e5f2c-3333-4a5b-9c9d-000000000001", "offline": True,
                                             "items": [{"producto_id": self.cafe["id"], "cantidad": 1, "precio": 2200, "nombre": "Café"}],
                                             "pagos": self.pagar(2200)})
        self.assertIn("no está habilitado en esta tienda", off["revisar"])
        # validaciones
        self.assertEqual(self.admin.put(f"/api/medios_pago/{deb}", {"nombre": "Débito", "tiendas": [9999]})[0], 404)
        self.assertEqual(self.admin.put(f"/api/medios_pago/{deb}", {"nombre": "Débito", "tiendas": "todas"})[0], 400)
        efe = self.medios["Efectivo"]
        self.assertEqual(self.admin.put(f"/api/medios_pago/{efe}", {"nombre": "Efectivo", "tiendas": [self.t1["id"]]})[0], 400)
        # nuevo medio en una tienda; volver a todas
        nuevo = self.admin.ok("POST", "/api/medios_pago", {"nombre": "Fidelización", "tiendas": [self.t2["id"]]})
        self.assertEqual(nuevo["tiendas"], [self.t2["id"]])
        self.assertEqual(self.admin.ok("PUT", f"/api/medios_pago/{deb}", {"nombre": "Débito", "tiendas": []})["tiendas"], [])
        v2.ok("POST", "/api/pedidos", {"items": [{"producto_id": self.cafe["id"], "cantidad": 1}], "pagos": self.pagar(2200)})


class PruebasSinConexion(Base):
    def venta(self, **extra):
        datos = {"uuid": "0f0e5f2c-1111-4a5b-9c9d-000000000001", "offline": True, "numero_provisorio": "A-1",
                 "creado_cliente": app.marca_tiempo(), "cliente": "Ana",
                 "items": [{"producto_id": self.torta["id"], "cantidad": 2, "precio": 4500, "nombre": "Torta mil hojas"}],
                 "pagos": [{"medio_id": self.medios["Efectivo"], "monto": 9000, "recibido": 10000}]}
        datos.update(extra)
        return datos

    def test_venta_sin_conexion_idempotente(self):
        self.preparar()
        v = self.entrar("vend1")
        caja = self.abrir(v)
        p = v.ok("POST", "/api/pedidos", self.venta(caja_id=caja["id"]))
        self.assertEqual((p["numero"], p["numero_provisorio"], p["total"], p["revisar"]), (1, "A-1", 9000, ""))
        self.assertIn("sin conexión", p["historial"][0]["detalle"])
        # se reenvia (se corto la respuesta): no se duplica
        otra = v.ok("POST", "/api/pedidos", self.venta(caja_id=caja["id"]))
        self.assertEqual((otra["id"], otra.get("repetido")), (p["id"], True))
        self.assertEqual(len(v.ok("GET", "/api/pedidos")["pedidos"]), 1)
        # el uuid tambien sirve en ventas normales (reintento tras un corte)
        datos = {"uuid": "0f0e5f2c-1111-4a5b-9c9d-000000000002", "items": [{"producto_id": self.cafe["id"], "cantidad": 1}], "pagos": self.pagar(2200)}
        a, b = v.ok("POST", "/api/pedidos", datos), v.ok("POST", "/api/pedidos", datos)
        self.assertEqual(a["id"], b["id"])
        self.assertEqual(v.post("/api/pedidos", {**datos, "uuid": "x y"})[0], 400)

    def test_cambios_mientras_no_habia_conexion_quedan_para_revisar(self):
        self.preparar()
        v = self.entrar("vend1")
        caja = self.abrir(v)
        # mientras la tablet estaba sin internet: sube el precio, se desactiva un producto y se cierra la caja
        self.admin.ok("PUT", f"/api/productos/{self.torta['id']}", {**self.torta, "precio": 5000})
        self.admin.ok("PUT", f"/api/productos/{self.cafe['id']}", {**self.cafe, "activo": False})
        contado = {str(m["medio_id"]): m["esperado"] for m in v.ok("GET", "/api/caja")["caja"]["resumen"]["medios"]}
        v.ok("POST", f"/api/caja/{caja['id']}/cerrar", {"contado": contado})
        datos = self.venta(caja_id=caja["id"], items=[
            {"producto_id": self.torta["id"], "cantidad": 2, "precio": 4500, "nombre": "Torta mil hojas"},
            {"producto_id": self.cafe["id"], "cantidad": 1, "precio": 2200, "nombre": "Café con leche"},
            {"producto_id": 9999, "cantidad": 1, "precio": 1000, "nombre": "Galleta borrada"}],
            pagos=[{"medio_id": self.medios["Débito"], "monto": 12200}])
        # sin caja abierta no se puede registrar: queda pendiente en la tablet
        self.assertEqual(v.post("/api/pedidos", datos)[0], 409)
        nueva = self.abrir(v)
        p = v.ok("POST", "/api/pedidos", datos)
        self.assertEqual(p["total"], 12200)  # se respeta lo que se cobro
        self.assertEqual(p["caja_id"], nueva["id"])
        for texto in ("precio vigente en Lista general es $5.000", "Café con leche: estaba desactivado", "Galleta borrada: el producto ya no existe", "caja original"):
            self.assertIn(texto, p["revisar"])
        self.assertIsNone(p["items"][2]["producto_id"])
        # una venta normal (con conexion) si rechaza el producto desactivado
        self.assertEqual(v.post("/api/pedidos", {"items": [{"producto_id": self.cafe["id"], "cantidad": 1}], "pagos": self.pagar(2200)})[0], 400)

    def test_fecha_permisos_y_anulacion_sin_conexion(self):
        self.preparar()
        self.conectar_sistema()
        self.admin.ok("PUT", f"/api/productos/{self.torta['id']}/receta", {"items": [{"articulo_id": 3, "cantidad": 1}]})
        v = self.entrar("vend1")
        self.abrir(v)
        # venta de ayer que se envia hoy: queda con su fecha y hora
        ayer = (datetime.strptime(app.hoy(), "%Y-%m-%d") - timedelta(days=1)).strftime("%Y-%m-%d") + " 19:45:00"
        p = v.ok("POST", "/api/pedidos", self.venta(creado_cliente=ayer))
        self.assertEqual((p["fecha"], p["creado"]), (ayer[:10], ayer))
        # al sistema de producción le llega con la hora en que se vendió (no la del envío)
        self.sincronizar()
        inst = self.admin.ok("GET", "/api/sistema/config")["instancia"]
        self.assertEqual(self.sis.consumos[f"POS-{inst}-{p['id']}"]["fecha_hora"], ayer)
        # fecha absurda: se usa la del servidor
        p2 = v.ok("POST", "/api/pedidos", self.venta(uuid="0f0e5f2c-1111-4a5b-9c9d-000000000009", creado_cliente="2020-01-01 10:00:00"))
        self.assertEqual(p2["fecha"], app.hoy())
        # anulada antes de enviarse: llega anulada, con motivo, y no descuenta stock
        p3 = v.ok("POST", "/api/pedidos", self.venta(uuid="0f0e5f2c-1111-4a5b-9c9d-000000000010", anulado_motivo="se equivocó de producto"))
        self.assertEqual((p3["estado"], p3["motivo_anulacion"]), ("ANULADO", "se equivocó de producto"))
        self.assertIsNone(p3["stock"])
        self.assertIsNotNone(p2["stock"])
        # los permisos se revisan al enviar: sin permiso de vender, la venta no entra (y la tablet la deja en conflicto)
        cocina = {p["nombre"]: p for p in self.admin.ok("GET", "/api/perfiles")["perfiles"]}["Cocina"]
        self.admin.ok("POST", "/api/usuarios", {"nombre": "K", "username": "k1", "clave": "clave123", "perfil_id": cocina["id"], "tienda_id": self.t1["id"]})
        self.assertEqual(self.entrar("k1").post("/api/pedidos", self.venta(uuid="0f0e5f2c-1111-4a5b-9c9d-000000000011"))[0], 403)
        # anular al enviar requiere permiso de anular
        sin_anular = self.admin.ok("POST", "/api/perfiles", {"nombre": "Solo vende", "permisos": ["ventas.ver", "ventas.agregar"]})
        self.admin.ok("POST", "/api/usuarios", {"nombre": "S", "username": "s1", "clave": "clave123", "perfil_id": sin_anular["id"], "tienda_id": self.t1["id"]})
        self.assertEqual(self.entrar("s1").post("/api/pedidos", self.venta(uuid="0f0e5f2c-1111-4a5b-9c9d-000000000012", anulado_motivo="x"))[0], 403)

    def test_archivos_para_funcionar_sin_conexion(self):
        for ruta, tipo in (("/sw.js", "javascript"), ("/manifest.webmanifest", "manifest+json"), ("/icono-180.png", "image/png")):
            with urllib.request.urlopen(self.base + ruta) as r:
                self.assertIn(tipo, r.headers["Content-Type"])
        # /.well-known: un archivo que no existe da 404 (no la pagina de inicio)
        with self.assertRaises(urllib.error.HTTPError) as e:
            urllib.request.urlopen(self.base + "/.well-known/no-existe.json")
        self.assertEqual(e.exception.code, 404)
        # el enlace con la app Android, si existe, es JSON valido con la huella de la llave
        if (app.STATIC / "assetlinks.json").exists():
            with urllib.request.urlopen(self.base + "/.well-known/assetlinks.json") as r:
                self.assertIn("json", r.headers["Content-Type"])
                datos = json.loads(r.read())
            self.assertEqual(datos[0]["target"]["namespace"], "android_app")
            self.assertEqual(len(datos[0]["target"]["sha256_cert_fingerprints"][0].split(":")), 32)


class PruebasListasPrecios(Base):
    def listas(self):
        return {l["nombre"]: l for l in self.admin.ok("GET", "/api/listas")}

    def precio_en(self, quien, producto, tienda=None):
        q = f"?tienda_id={tienda}" if tienda else ""
        cats = quien.ok("GET", "/api/catalogo" + q)["categorias"]
        return {p["id"]: p["precio"] for c in cats for p in c["productos"]}[producto["id"]]

    def test_lista_por_tienda_en_venta_y_catalogo(self):
        self.preparar()
        general = self.listas()["Lista general"]
        self.assertEqual(general["tiendas"], ["Providencia", "Ñuñoa"])  # sin lista propia = general
        mall = self.admin.ok("POST", "/api/listas", {"nombre": "Mall"})
        r = self.admin.ok("PUT", f"/api/listas/{mall['id']}/precios", {"precios": [{"producto_id": self.torta["id"], "precio": "5200"}]})
        por = {p["id"]: p for p in r["productos"]}
        self.assertEqual((por[self.torta["id"]]["precio"], por[self.cafe["id"]]["precio"]), (5200, None))  # el cafe usa la general
        self.admin.ok("PUT", f"/api/tiendas/{self.t1['id']}", {"nombre": "Providencia", "lista_id": mall["id"]})
        v1, v2 = self.entrar("vend1"), self.entrar("vend2")
        self.assertEqual((self.precio_en(v1, self.torta), self.precio_en(v1, self.cafe)), (5200, 2200))
        self.assertEqual(self.precio_en(v2, self.torta), 4500)
        self.assertEqual(self.precio_en(self.admin, self.torta, self.t1["id"]), 5200)
        self.assertEqual(self.precio_en(self.admin, self.torta), 4500)  # admin sin tienda: general
        # la venta cobra con la lista de la tienda (lo que mande el navegador no importa)
        self.abrir(v1)
        p = self.pedido(v1, pagos=self.pagar(2 * 5200 + 2200))
        self.assertEqual(p["total"], 12600)
        self.assertEqual(p["lista_id"], mall["id"])
        # cambiar la lista no cambia las ventas ya hechas
        self.admin.ok("PUT", f"/api/listas/{mall['id']}/precios", {"precios": [{"producto_id": self.torta["id"], "precio": 6000}]})
        self.assertEqual(v1.ok("GET", f"/api/pedidos/{p['id']}")["items"][0]["precio"], 5200)
        # venta sin conexion con el precio antiguo: entra y queda para revisar
        off = v1.ok("POST", "/api/pedidos", {"uuid": "0f0e5f2c-2222-4a5b-9c9d-000000000001", "offline": True,
                                             "items": [{"producto_id": self.torta["id"], "cantidad": 1, "precio": 5200, "nombre": "Torta"}],
                                             "pagos": self.pagar(5200)})
        self.assertIn("vigente en Mall es $6.000", off["revisar"])
        # quitar el precio de la lista: vuelve al general
        self.admin.ok("PUT", f"/api/listas/{mall['id']}/precios", {"precios": [{"producto_id": self.torta["id"], "precio": None}]})
        self.assertEqual(self.precio_en(v1, self.torta), 4500)
        self.assertEqual(self.listas()["Mall"]["tiendas"], ["Providencia"])

    def test_lista_general_duplicar_copiar_y_reglas(self):
        self.preparar()
        general = self.listas()["Lista general"]
        # la Lista general es el precio base del producto
        self.admin.ok("PUT", f"/api/listas/{general['id']}/precios", {"precios": [{"producto_id": self.cafe["id"], "precio": 2300}]})
        self.assertEqual(self.precio_en(self.entrar("vend1"), self.cafe), 2300)
        self.assertEqual(self.admin.put(f"/api/listas/{general['id']}/precios", {"precios": [{"producto_id": self.cafe["id"], "precio": None}]})[0], 400)
        self.assertEqual(self.admin.put(f"/api/listas/{general['id']}", {"nombre": "Lista general", "activa": False})[0], 400)
        self.assertEqual(self.admin.delete(f"/api/listas/{general['id']}")[0], 400)
        # crear copiando la general: queda con todos los precios
        a = self.admin.ok("POST", "/api/listas", {"nombre": "Delivery", "copiar_de": general["id"]})
        precios = {p["id"]: p["precio"] for p in self.admin.ok("GET", f"/api/listas/{a['id']}/precios")["productos"]}
        self.assertEqual(precios, {self.torta["id"]: 4500, self.cafe["id"]: 2300})
        # duplicar y copiar de otra lista
        self.admin.ok("PUT", f"/api/listas/{a['id']}/precios", {"precios": [{"producto_id": self.torta["id"], "precio": 4990}]})
        b = self.admin.ok("POST", f"/api/listas/{a['id']}/duplicar", {"nombre": "Delivery 2"})
        self.assertEqual({p["id"]: p["precio"] for p in self.admin.ok("GET", f"/api/listas/{b['id']}/precios")["productos"]}[self.torta["id"]], 4990)
        c = self.admin.ok("POST", "/api/listas", {"nombre": "Vacía"})
        r = self.admin.ok("POST", f"/api/listas/{c['id']}/copiar", {"desde_id": b["id"]})
        self.assertEqual({p["id"]: p["precio"] for p in r["productos"]}[self.torta["id"]], 4990)
        self.assertEqual(self.admin.post("/api/listas", {"nombre": "delivery"})[0], 400)  # nombre repetido
        # asignada: no se desactiva ni se elimina; con ventas: no se elimina
        self.admin.ok("PUT", f"/api/tiendas/{self.t1['id']}", {"nombre": "Providencia", "lista_id": a["id"]})
        self.assertEqual(self.admin.put(f"/api/listas/{a['id']}", {"nombre": "Delivery", "activa": False})[0], 409)
        self.assertEqual(self.admin.delete(f"/api/listas/{a['id']}")[0], 409)
        v = self.entrar("vend1")
        self.abrir(v)
        self.pedido(v, pagos=self.pagar(2 * 4990 + 2300))
        self.admin.ok("PUT", f"/api/tiendas/{self.t1['id']}", {"nombre": "Providencia", "lista_id": None})
        self.assertEqual(self.admin.delete(f"/api/listas/{a['id']}")[0], 409)
        self.admin.ok("PUT", f"/api/listas/{a['id']}", {"nombre": "Delivery", "activa": False})
        self.assertEqual(self.admin.put(f"/api/tiendas/{self.t1['id']}", {"nombre": "Providencia", "lista_id": a["id"]})[0], 400)
        self.admin.ok("DELETE", f"/api/listas/{c['id']}")
        # el formulario de tienda (sin lista_id) conserva la lista asignada
        self.admin.ok("PUT", f"/api/tiendas/{self.t2['id']}", {"nombre": "Ñuñoa", "lista_id": b["id"]})
        self.admin.ok("PUT", f"/api/tiendas/{self.t2['id']}", {"nombre": "Ñuñoa", "direccion": "Irarrázaval 1"})
        self.assertEqual(self.listas()["Delivery 2"]["tiendas"], ["Ñuñoa"])

    def test_permisos_de_listas(self):
        self.preparar()
        mall = self.admin.ok("POST", "/api/listas", {"nombre": "Mall"})
        v, enc = self.entrar("vend1"), self.entrar("enc1")
        self.assertEqual(v.get("/api/listas")[0], 403)
        self.assertEqual(enc.get(f"/api/listas/{mall['id']}/precios")[0], 403)
        self.assertEqual(enc.put(f"/api/listas/{mall['id']}/precios", {"precios": []})[0], 403)
        self.assertEqual(enc.delete(f"/api/listas/{mall['id']}")[0], 403)
        perfiles = {p["nombre"]: p for p in self.admin.ok("GET", "/api/perfiles")["perfiles"]}
        self.assertIn("listas_precios.eliminar", perfiles["Administrador"]["permisos"])

    def test_migracion_da_permisos_de_listas_a_administradores(self):
        ruta = os.path.join(self.dir, "previa.db")
        app.inicializar(ruta)
        db = app.conectar(ruta)
        sin = [p for p in app.PERFILES_INICIALES["Administrador"] if not p.startswith("listas_precios.")]
        db.execute("UPDATE perfiles SET permisos=? WHERE nombre='Administrador'", (json.dumps(sin),))
        db.execute("DELETE FROM config WHERE clave='migracion_listas_permisos'")
        db.close()
        app.inicializar(ruta)
        db = app.conectar(ruta)
        permisos = json.loads(db.execute("SELECT permisos FROM perfiles WHERE nombre='Administrador'").fetchone()[0])
        vendedor = json.loads(db.execute("SELECT permisos FROM perfiles WHERE nombre='Vendedor'").fetchone()[0])
        self.assertIn("listas_precios.modificar", permisos)
        self.assertFalse(any(p.startswith("listas_precios") for p in vendedor))
        self.assertEqual(db.execute("SELECT COUNT(*) FROM listas_precios WHERE general=1").fetchone()[0], 1)
        db.close()


class PruebasPerfiles(Base):
    def perfiles(self):
        return {p["nombre"]: p for p in self.admin.ok("GET", "/api/perfiles")["perfiles"]}

    def test_perfiles_iniciales_y_catalogo(self):
        self.preparar()
        r = self.admin.ok("GET", "/api/perfiles")
        self.assertEqual({p["nombre"] for p in r["perfiles"]}, {"Administrador", "Encargado de tienda", "Vendedor", "Cocina"})
        self.assertEqual(r["acciones"], ["ver", "agregar", "modificar", "eliminar"])
        self.assertIn("perfiles", [m["clave"] for m in r["modulos"]])
        self.assertIn("confirmar_inventario", [e["clave"] for e in r["especiales"]])
        p = {x["nombre"]: x for x in r["perfiles"]}
        self.assertEqual(p["Vendedor"]["usuarios"], 2)
        self.assertNotIn("especial.anular_todo", p["Vendedor"]["permisos"])
        self.assertIn("especial.confirmar_inventario", p["Encargado de tienda"]["permisos"])

    def test_perfil_a_medida_se_aplica_en_el_servidor(self):
        self.preparar()
        cajero = self.admin.ok("POST", "/api/perfiles", {"nombre": "Cajero", "permisos": [
            "ventas.ver", "ventas.agregar", "pedidos.ver", "caja.ver", "caja.agregar"]})
        self.admin.ok("POST", "/api/usuarios", {"nombre": "Caja", "username": "caja1", "clave": "clave123",
                                                "perfil_id": cajero["id"], "tienda_id": self.t1["id"]})
        c = self.entrar("caja1")
        self.assertEqual(set(c.ok("GET", "/api/yo")["usuario"]["permisos"]), set(cajero["permisos"]))
        self.abrir(c)
        p = self.pedido(c)
        r = c.ok("GET", "/api/pedidos")
        self.assertIsNone(r["resumen"]["total"])  # sin "total de ventas" no ve los totales
        self.assertEqual(r["resumen"]["por_medio"], {})
        self.assertEqual(c.post(f"/api/pedidos/{p['id']}/estado", {"estado": "ENTREGADO"})[0], 403)
        self.assertEqual(c.post(f"/api/pedidos/{p['id']}/estado", {"estado": "ANULADO", "motivo": "x"})[0], 403)
        self.assertEqual(c.post(f"/api/pedidos/{p['id']}/pagos", {"pagos": self.pagar(11200)})[0], 403)
        self.assertEqual(c.post(f"/api/caja/{p['caja_id']}/cerrar", {"contado": {}})[0], 403)
        self.assertEqual(c.get("/api/cocina")[0], 403)
        self.assertEqual(c.get("/api/usuarios")[0], 403)
        # el cambio del perfil rige de inmediato, sin volver a ingresar
        self.admin.ok("PUT", f"/api/perfiles/{cajero['id']}", {"nombre": "Cajero", "permisos": cajero["permisos"] + ["pedidos.eliminar", "reportes.ver"]})
        self.assertEqual(c.ok("GET", "/api/pedidos")["resumen"]["total"], 11200)
        c.ok("POST", f"/api/pedidos/{p['id']}/estado", {"estado": "ANULADO", "motivo": "cliente se fue"})

    def test_validaciones_de_perfil(self):
        self.preparar()
        self.assertEqual(self.admin.post("/api/perfiles", {"nombre": "X", "permisos": ["ventas.volar"]})[0], 400)
        self.assertEqual(self.admin.post("/api/perfiles", {"nombre": "X", "permisos": "todo"})[0], 400)
        self.assertEqual(self.admin.post("/api/perfiles", {"nombre": "vendedor", "permisos": []})[0], 400)
        sin_tienda = self.admin.ok("POST", "/api/perfiles", {"nombre": "Solo stock", "permisos": ["stock.ver"]})
        self.assertEqual(self.admin.post("/api/usuarios", {"nombre": "S", "username": "s", "clave": "clave123",
                                                           "perfil_id": sin_tienda["id"]})[0], 400)  # sin todas las tiendas necesita tienda
        v = self.entrar("vend1")
        self.assertEqual(v.get("/api/perfiles")[0], 403)
        self.assertEqual(v.post("/api/perfiles", {"nombre": "Yo mando", "permisos": sorted(app.PERMISOS_VALIDOS)})[0], 403)

    def test_siempre_queda_un_administrador(self):
        self.preparar()
        p = self.perfiles()
        admin = p["Administrador"]
        sin_perfiles = [x for x in admin["permisos"] if x != "perfiles.modificar"]
        # nadie mas tiene acceso a perfiles: no se puede quitar
        self.assertEqual(self.admin.put(f"/api/perfiles/{admin['id']}", {"nombre": "Administrador", "permisos": sin_perfiles})[0], 409)
        yo = [u for u in self.admin.ok("GET", "/api/usuarios") if u["username"] == "admin"][0]
        self.assertEqual(self.admin.put(f"/api/usuarios/{yo['id']}", {**yo, "perfil_id": p["Vendedor"]["id"], "tienda_id": self.t1["id"]})[0], 409)
        self.assertEqual(self.admin.delete(f"/api/usuarios/{yo['id']}")[0], 400)
        self.assertEqual(self.admin.delete(f"/api/perfiles/{admin['id']}")[0], 409)  # tiene usuarios
        # con un segundo administrador, el primero sigue sin poder quitarse el acceso a si mismo
        self.admin.ok("POST", "/api/usuarios", {"nombre": "Admin 2", "username": "admin2", "clave": "clave123", "perfil_id": admin["id"]})
        self.assertEqual(self.admin.put(f"/api/usuarios/{yo['id']}", {**yo, "perfil_id": p["Vendedor"]["id"], "tienda_id": self.t1["id"]})[0], 409)
        # pero el otro administrador si puede cambiarlo
        a2 = self.entrar("admin2")
        a2.ok("PUT", f"/api/usuarios/{yo['id']}", {**yo, "perfil_id": p["Vendedor"]["id"], "tienda_id": self.t1["id"]})
        self.assertEqual(self.admin.get("/api/usuarios")[0], 403)  # el primero ya es vendedor
        # y nadie deja el sistema sin administradores
        self.assertEqual(a2.put(f"/api/perfiles/{admin['id']}", {"nombre": "Administrador", "permisos": sin_perfiles})[0], 409)
        a2_datos = [u for u in a2.ok("GET", "/api/usuarios") if u["username"] == "admin2"][0]
        self.assertEqual(a2.put(f"/api/usuarios/{a2_datos['id']}", {**a2_datos, "activo": False})[0], 400)

    def test_eliminar_registros(self):
        self.preparar()
        v = self.entrar("vend1")
        self.abrir(v)
        self.pedido(v)
        # producto ya vendido no se elimina; uno nuevo si
        self.assertEqual(self.admin.delete(f"/api/productos/{self.torta['id']}")[0], 409)
        nuevo = self.admin.ok("POST", "/api/productos", {"nombre": "Nuevo", "precio": 1, "categoria_id": self.cat["id"]})
        self.admin.ok("DELETE", f"/api/productos/{nuevo['id']}")
        # categoria con productos no; vacia si
        self.assertEqual(self.admin.delete(f"/api/categorias/{self.cat['id']}")[0], 409)
        vacia = self.admin.ok("POST", "/api/categorias", {"nombre": "Vacía"})
        self.admin.ok("DELETE", f"/api/categorias/{vacia['id']}")
        # medios de pago
        self.assertEqual(self.admin.delete(f"/api/medios_pago/{self.medios['Efectivo']}")[0], 400)
        self.assertEqual(self.admin.delete(f"/api/medios_pago/{self.medios['Débito']}")[0], 409)
        m = self.admin.ok("POST", "/api/medios_pago", {"nombre": "Cheque"})
        self.admin.ok("DELETE", f"/api/medios_pago/{m['id']}")
        # tiendas y usuarios con historia no; nuevos si
        self.assertEqual(self.admin.delete(f"/api/tiendas/{self.t1['id']}")[0], 409)
        t = self.admin.ok("POST", "/api/tiendas", {"nombre": "Pop-up"})
        self.admin.ok("DELETE", f"/api/tiendas/{t['id']}")
        usuarios = {u["username"]: u for u in self.admin.ok("GET", "/api/usuarios")}
        self.assertEqual(self.admin.delete(f"/api/usuarios/{usuarios['vend1']['id']}")[0], 409)
        self.admin.ok("DELETE", f"/api/usuarios/{usuarios['vend2']['id']}")
        self.assertEqual(self.entrar_falla("vend2"), 401)
        # perfil sin usuarios se elimina
        x = self.admin.ok("POST", "/api/perfiles", {"nombre": "Temporal", "permisos": []})
        self.admin.ok("DELETE", f"/api/perfiles/{x['id']}")
        # sin permiso de eliminar, no se elimina
        self.assertEqual(self.entrar("enc1").delete(f"/api/productos/{self.cafe['id']}")[0], 403)

    def entrar_falla(self, usuario):
        return Cliente(self.base).post("/api/login", {"username": usuario, "clave": "clave123"})[0]


class PruebasTransferencias(Base):
    def setUp(self):
        super().setUp()
        self.preparar()
        self.conectar_sistema()  # Providencia -> tienda 10 del sistema
        self.admin.ok("PUT", f"/api/tiendas/{self.t2['id']}", {"nombre": "Ñuñoa", "sistema_tienda_id": 20})
        self.sis.stock.update({(20, 1): 0.0, (20, 2): 1.0})
        self.vend1, self.vend2 = self.entrar("vend1"), self.entrar("vend2")

    def nueva(self, quien, items, enviar=True, destino=None):
        return quien.ok("POST", "/api/transferencias", {"destino_id": destino or self.t2["id"], "obs": "préstamo",
                                                        "items": items, "enviar": enviar})

    def test_enviar_y_recibir_completo(self):
        t = self.nueva(self.vend1, [{"articulo_id": 2, "cantidad": "2,5"}, {"articulo_id": 3, "cantidad": 10}])
        self.assertEqual(t["estado"], "ENVIADA")
        self.assertEqual(self.sis.stock[(10, 2)], 2.5)   # salio del origen
        self.assertEqual(self.sis.stock[(10, 3)], 90.0)
        self.assertEqual(self.sis.stock[(20, 2)], 1.0)   # aun no entra al destino
        # el origen no puede recibir; el destino ve la transferencia en su lista
        self.assertEqual(self.vend1.post(f"/api/transferencias/{t['id']}/recibir", {})[0], 403)
        lista = self.vend2.ok("GET", "/api/transferencias")
        self.assertEqual([x["id"] for x in lista], [t["id"]])
        r = self.vend2.ok("POST", f"/api/transferencias/{t['id']}/recibir", {})  # sin detalle = llego todo
        self.assertEqual(r["estado"], "RECIBIDA")
        self.assertEqual(self.sis.stock[(20, 2)], 3.5)
        self.assertEqual(self.sis.stock[(20, 3)], 10.0)
        tipos = [x["tipo"] for x in self.sis.transferencias.values()]
        self.assertEqual(tipos, ["SALIDA", "ENTRADA"])
        # recibir dos veces no suma dos veces
        self.vend2.ok("POST", f"/api/transferencias/{t['id']}/recibir", {})
        self.assertEqual(self.sis.stock[(20, 2)], 3.5)

    def test_recepcion_con_faltante(self):
        t = self.nueva(self.vend1, [{"articulo_id": 2, "cantidad": 3}, {"articulo_id": 3, "cantidad": 5}])
        self.assertEqual(self.vend2.post(f"/api/transferencias/{t['id']}/recibir",
                                         {"items": [{"articulo_id": 2, "recibido": 4}]})[0], 400)  # mas de lo enviado
        r = self.vend2.ok("POST", f"/api/transferencias/{t['id']}/recibir",
                          {"items": [{"articulo_id": 2, "recibido": 2}, {"articulo_id": 3, "recibido": 0}], "obs": "llegó roto"})
        self.assertEqual({i["articulo_id"]: i["recibido"] for i in r["items"]}, {2: 2, 3: 0})
        self.assertEqual(self.sis.stock[(20, 2)], 3.0)
        self.assertNotIn((20, 3), self.sis.stock)  # no llego nada de vasos
        self.assertEqual(self.vend2.ok("GET", "/api/transferencias")[0]["faltantes"], 2)

    def test_borrador_stock_insuficiente_y_anular(self):
        # sin stock suficiente: queda como borrador y el sistema no cambia
        codigo, r = self.vend1.post("/api/transferencias", {"destino_id": self.t2["id"], "items": [{"articulo_id": 1, "cantidad": 5}], "enviar": True})
        self.assertEqual(codigo, 409)
        self.assertIn("insuficiente", r["error"])
        borrador = self.vend1.ok("GET", "/api/transferencias")[0]
        self.assertEqual(r["borrador_id"], borrador["id"])
        self.assertEqual(borrador["estado"], "BORRADOR")
        # el destino no ve borradores ajenos como recibibles ni puede editarlos
        self.assertEqual(self.vend2.put(f"/api/transferencias/{borrador['id']}", {"destino_id": self.t1["id"], "items": [{"articulo_id": 1, "cantidad": 1}]})[0], 403)
        t = self.vend1.ok("PUT", f"/api/transferencias/{borrador['id']}", {"destino_id": self.t2["id"], "items": [{"articulo_id": 1, "cantidad": 0.5}], "enviar": True})
        self.assertEqual(t["estado"], "ENVIADA")
        self.assertEqual(self.sis.stock[(10, 1)], 0.5)
        # el vendedor no puede anular (no tiene permiso); el encargado de origen si, con motivo
        self.assertEqual(self.vend1.post(f"/api/transferencias/{t['id']}/anular", {"motivo": "x"})[0], 403)
        enc = self.entrar("enc1")
        self.assertEqual(enc.post(f"/api/transferencias/{t['id']}/anular", {})[0], 400)
        r = enc.ok("POST", f"/api/transferencias/{t['id']}/anular", {"motivo": "se envió por error"})
        self.assertEqual(r["estado"], "ANULADA")
        self.assertEqual(self.sis.stock[(10, 1)], 1.0)  # volvio al origen
        self.assertEqual(self.vend2.post(f"/api/transferencias/{t['id']}/recibir", {})[0], 409)
        # descartar un borrador; si su numero se reutiliza, la referencia es otra (no choca en el sistema)
        b = self.nueva(self.vend1, [{"articulo_id": 3, "cantidad": 1}], enviar=False)
        self.vend1.ok("POST", f"/api/transferencias/{b['id']}/anular", {})
        self.assertEqual(self.vend1.get(f"/api/transferencias/{b['id']}")[0], 404)
        b2 = self.nueva(self.vend1, [{"articulo_id": 3, "cantidad": 1}], enviar=False)
        self.assertNotEqual(b2["referencia"], b["referencia"])

    def test_folios_correlativos(self):
        borrador = self.nueva(self.vend1, [{"articulo_id": 3, "cantidad": 1}], enviar=False)
        self.assertIsNone(borrador["folio"])  # un borrador no gasta numero
        t1 = self.nueva(self.vend1, [{"articulo_id": 3, "cantidad": 1}])
        # envio que falla por stock: toma el folio 2 y queda como borrador con ese numero
        codigo, r = self.vend1.post("/api/transferencias", {"destino_id": self.t2["id"], "items": [{"articulo_id": 1, "cantidad": 50}], "enviar": True})
        self.assertEqual(codigo, 409)
        fallido = self.vend1.ok("GET", f"/api/transferencias/{r['borrador_id']}")
        self.assertEqual((fallido["estado"], fallido["folio"]), ("BORRADOR", 2))
        # descartarlo no lo borra: queda ANULADA y su numero en la secuencia
        an = self.vend1.ok("POST", f"/api/transferencias/{fallido['id']}/anular", {})
        self.assertEqual((an["estado"], an["folio"]), ("ANULADA", 2))
        self.assertTrue(any(ruta == "/api/pos/transferencias/anular" for ruta, _ in self.sis.llamadas))
        t3 = self.nueva(self.vend2, [{"articulo_id": 2, "cantidad": 0.5}], destino=self.t1["id"])  # otra tienda, misma secuencia
        enviado_borrador = self.vend1.ok("POST", f"/api/transferencias/{borrador['id']}/enviar")
        self.assertEqual([t1["folio"], t3["folio"], enviado_borrador["folio"]], [1, 3, 4])
        # el sistema recibe el folio en el detalle
        salidas = [d["detalle"] for ruta, d in self.sis.llamadas if ruta == "/api/pos/transferencias" and d["tipo"] == "SALIDA"]
        self.assertTrue(salidas[0].startswith("Traspaso N° 000001"))
        # documento: cabecera + detalle
        doc = self.vend1.ok("GET", f"/api/transferencias/{t1['id']}/documento")
        self.assertEqual(doc["titulo"], "Traspaso N° 000001")
        self.assertIn(["Hacia", "Ñuñoa"], doc["campos"])
        self.assertEqual([(l["codigo"], l["cantidad"]) for l in doc["lineas"]], [("IN-0003", 1)])
        self.assertEqual(self.entrar("vend2").get(f"/api/transferencias/{fallido['id']}/documento")[0], 200)  # destino tambien lo ve

    def test_validaciones(self):
        self.assertEqual(self.vend1.post("/api/transferencias", {"destino_id": self.t1["id"], "items": [{"articulo_id": 1, "cantidad": 1}]})[0], 400)
        self.assertEqual(self.vend1.post("/api/transferencias", {"destino_id": self.t2["id"], "items": []})[0], 400)
        self.assertEqual(self.vend1.post("/api/transferencias", {"destino_id": self.t2["id"], "items": [{"articulo_id": 99, "cantidad": 1}]})[0], 400)
        self.assertEqual(self.vend1.post("/api/transferencias", {"destino_id": self.t2["id"], "items": [{"articulo_id": 1, "cantidad": 0}]})[0], 400)
        # el vendedor solo envia desde su tienda
        self.assertEqual(self.vend2.post("/api/transferencias", {"origen_id": self.t1["id"], "destino_id": self.t2["id"],
                                                                 "items": [{"articulo_id": 2, "cantidad": 1}]})[0], 403)
        t = self.vend2.ok("POST", "/api/transferencias", {"destino_id": self.t1["id"], "items": [{"articulo_id": 2, "cantidad": 1}]})
        self.assertEqual((t["origen_id"], t["destino_id"]), (self.t2["id"], self.t1["id"]))
        # destinos posibles: solo tiendas vinculadas
        self.assertEqual(len(self.vend1.ok("GET", "/api/transferencias/tiendas")), 2)
        # cocina no tiene acceso
        self.admin.ok("POST", "/api/usuarios", {"nombre": "coc", "username": "coc", "clave": "clave123", "rol": "COCINA", "tienda_id": self.t1["id"]})
        self.assertEqual(self.entrar("coc").get("/api/transferencias")[0], 403)
        # sistema caido: el envio falla con mensaje y el borrador queda
        self.sis.caido = True
        codigo, r = self.vend1.post("/api/transferencias", {"destino_id": self.t2["id"], "items": [{"articulo_id": 3, "cantidad": 1}], "enviar": True})
        self.assertEqual(codigo, 502)


class PruebasMovimientos(Base):
    def setUp(self):
        super().setUp()
        self.preparar()
        self.conectar_sistema()
        self.vend = self.entrar("vend1")
        hoy = app.hoy()
        self.url = f"/api/stock/movimientos?tienda_id={self.t1['id']}&desde={hoy}&hasta={hoy}"

    def test_sin_la_ruta_en_el_sistema(self):
        codigo, r = self.vend.get(self.url)
        self.assertEqual(codigo, 502)
        self.assertIn("todavía no tiene el historial", r["error"])

    def test_historial_de_la_tienda(self):
        hoy = app.hoy()
        mov = lambda i, art, tipo, cant, saldo, tienda=10, fecha=hoy: {  # noqa: E731
            "id": i, "fecha": fecha + " 10:00:00", "articulo_id": art, "codigo": "X", "nombre": "Leche entera" if art == 2 else "Café",
            "unidad": "lt", "tipo": tipo, "cantidad": cant, "saldo": saldo, "referencia": "", "obs": "", "otra_tienda": None,
            "usuario": None, "tienda_id": tienda}
        self.sis.movimientos = [mov(3, 2, "VENTA", -0.5, 4.5), mov(2, 2, "RECEPCION_TIENDA", 5, 5), mov(1, 1, "MERMA", -1, 0),
                                mov(9, 2, "VENTA", -1, 1, tienda=20), mov(0, 2, "VENTA", -1, 0, fecha="2020-01-01")]
        r = self.vend.ok("GET", self.url)
        self.assertEqual([m["id"] for m in r["movimientos"]], [3, 2, 1])  # solo su tienda (sistema 10) y el rango
        self.assertEqual(self.sis.consultas_mov[-1]["tienda_id"], "10")   # se traduce a la tienda del sistema
        r = self.vend.ok("GET", self.url + "&articulo_id=2")
        self.assertEqual([m["id"] for m in r["movimientos"]], [3, 2])
        # validaciones
        self.assertEqual(self.vend.get(f"/api/stock/movimientos?tienda_id={self.t1['id']}&desde=2026-02-01&hasta=2026-01-01")[0], 400)
        self.assertEqual(self.vend.get(f"/api/stock/movimientos?tienda_id={self.t1['id']}&desde=2024-01-01&hasta=2026-01-01")[0], 400)
        self.assertEqual(self.vend.get(f"/api/stock/movimientos?tienda_id={self.t1['id']}&desde=x&hasta={hoy}")[0], 400)
        # otra tienda: sin acceso; tienda no vinculada: aviso
        self.assertEqual(self.vend.get(f"/api/stock/movimientos?tienda_id={self.t2['id']}&desde={hoy}&hasta={hoy}")[0], 403)
        self.assertEqual(self.entrar("vend2").get(f"/api/stock/movimientos?tienda_id={self.t2['id']}&desde={hoy}&hasta={hoy}")[0], 409)
        # sin permiso de ver stock
        self.admin.ok("POST", "/api/usuarios", {"nombre": "coc", "username": "coc", "clave": "clave123", "rol": "COCINA", "tienda_id": self.t1["id"]})
        self.assertEqual(self.entrar("coc").get(self.url)[0], 403)


class PruebasDocumentos(Base):
    def setUp(self):
        super().setUp()
        self.preparar()
        self.conectar_sistema()
        self.admin.ok("PUT", f"/api/tiendas/{self.t2['id']}", {"nombre": "Ñuñoa", "sistema_tienda_id": 20})
        self.inst = self.admin.ok("GET", "/api/sistema/config")["instancia"]
        self.enc, self.vend = self.entrar("enc1"), self.entrar("vend1")
        self.base_url = f"/api/stock/documento?tienda_id={self.t1['id']}"

    def doc(self, quien, **q):
        from urllib.parse import urlencode
        return quien.get(self.base_url + "&" + urlencode(q))

    def test_permiso_del_perfil(self):
        self.assertEqual(self.doc(self.vend, referencia="x", doc_tipo="MERMA", doc_id=1)[0], 403)  # vendedor: sin permiso
        perfiles = self.admin.ok("GET", "/api/perfiles")["perfiles"]
        self.assertIn("documentos_stock.ver", next(p for p in perfiles if p["nombre"] == "Encargado de tienda")["permisos"])
        self.assertNotIn("documentos_stock.ver", next(p for p in perfiles if p["nombre"] == "Vendedor")["permisos"])

    def test_venta_y_transferencia_del_pos(self):
        self.abrir(self.vend)
        p = self.pedido(self.vend, cliente="Ana")
        codigo, d = self.doc(self.enc, referencia=f"POS POS-{self.inst}-{p['id']}", doc_tipo="POS", doc_id=99)
        self.assertEqual(codigo, 200, d)
        self.assertEqual((d["origen"], d["titulo"]), ("POS", f"Venta POS N° {p['numero']}"))
        self.assertEqual(sum(l["monto"] for l in d["lineas"]), 11200)
        self.assertIn(["Cliente", "Ana"], d["campos"])
        # anulacion del consumo: misma venta
        self.assertEqual(self.doc(self.enc, referencia=f"Anula POS POS-{self.inst}-{p['id']}")[1]["titulo"], d["titulo"])
        # transferencia
        t = self.vend.ok("POST", "/api/transferencias", {"destino_id": self.t2["id"], "items": [{"articulo_id": 3, "cantidad": 4}], "enviar": True})
        codigo, d = self.doc(self.enc, referencia=f"POS {t['referencia']}-S", doc_tipo="POS_TRF", doc_id=1)
        self.assertEqual(codigo, 200, d)
        self.assertEqual(d["titulo"], "Traspaso N° 000001")
        self.assertIn(["Hacia", "Ñuñoa"], d["campos"])

    def test_documento_del_sistema(self):
        # ruta aun no disponible en el sistema
        codigo, r = self.doc(self.enc, referencia="Despacho 41", doc_tipo="DESPACHO", doc_id=41)
        self.assertEqual(codigo, 502)
        self.assertIn("todavía no permite", r["error"])
        self.sis.documentos = {("DESPACHO", 41): {"doc_tipo": "DESPACHO", "doc_id": 41, "titulo": "Despacho N° 41", "fecha": "2026-11-03",
                                                  "estado": "VIGENTE", "campos": [["Desde", "Bodega central"]], "obs": "",
                                                  "lineas": [{"codigo": "IN-0002", "nombre": "Leche entera", "unidad": "lt", "cantidad": 10}],
                                                  "lineas_otras_bodegas": True, "_tiendas": [10]}}
        codigo, d = self.doc(self.enc, referencia="Despacho 41", doc_tipo="DESPACHO", doc_id=41)
        self.assertEqual(codigo, 200, d)
        self.assertEqual((d["origen"], d["titulo"]), ("SISTEMA", "Despacho N° 41"))
        # documento de otra tienda o inexistente: no se ve
        self.sis.documentos[("MERMA", 5)] = dict(self.sis.documentos[("DESPACHO", 41)], _tiendas=[20])
        self.assertEqual(self.doc(self.enc, referencia="Merma #5", doc_tipo="MERMA", doc_id=5)[0], 404)
        # sin documento (ajuste directo) y tipo invalido
        self.assertEqual(self.doc(self.enc, referencia="Actualización de stock")[0], 404)
        self.assertEqual(self.doc(self.enc, referencia="x", doc_tipo="mal tipo", doc_id=1)[0], 400)
        # una venta de otra tienda no se muestra con los datos del POS
        vend2 = self.entrar("vend2")
        self.abrir(vend2)
        p2 = self.pedido(vend2)
        self.assertEqual(self.doc(self.enc, referencia=f"POS POS-{self.inst}-{p2['id']}")[0], 404)


MP_TOKEN = "APP_USR-1234567890-prueba-abcdefghijklmnop"
MAQUINA = "NEWLAND_N950__N950NCB801293324"
_NOTIF = 0  # contador de avisos de prueba (id de notificacion unico)
MP_USUARIO = "99887766"


PNG_MINI = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==")
JPEG_FALSO = b"\xff\xd8\xff\xe0" + b"\x00" * 200  # basta la cabecera: el servidor no decodifica la imagen
WEBP_FALSO = b"RIFF\x24\x00\x00\x00WEBPVP8 " + b"\x00" * 40


def b64(datos):
    return base64.b64encode(datos).decode()


class PruebasFotos(Base):
    def setUp(self):
        super().setUp()
        self.preparar()
        self.vend = self.entrar("vend1")
        self.ruta = f"/api/productos/{self.torta['id']}/foto"

    def foto_de(self, quien, ruta):
        try:
            with quien.abridor.open(urllib.request.Request(self.base + ruta), timeout=15) as r:
                return r.status, r.headers, r.read()
        except urllib.error.HTTPError as e:
            return e.code, e.headers, e.read()

    def version_en_venta(self, quien=None):
        cats = (quien or self.vend).ok("GET", f"/api/catalogo?tienda_id={self.t1['id']}")["categorias"]
        return {p["id"]: p["foto"] for c in cats for p in c["productos"]}

    def test_subir_cambiar_y_quitar(self):
        self.assertIsNone(self.version_en_venta()[self.torta["id"]])
        self.assertEqual(self.foto_de(self.vend, self.ruta)[0], 404)
        # subir (como data URL, igual que la pantalla)
        r = self.admin.ok("PUT", self.ruta, {"imagen": "data:image/png;base64," + b64(PNG_MINI)})
        v1 = r["foto"]
        self.assertEqual((r["tipo"], r["bytes"]), ("image/png", len(PNG_MINI)))
        self.assertEqual(self.version_en_venta(), {self.torta["id"]: v1, self.cafe["id"]: None})
        self.assertEqual(self.admin.ok("GET", "/api/catalogo?todos=1")["categorias"][1]["productos"][0]["foto"], v1)
        # servirla: tipo correcto, nosniff y cache larga ligada a la version
        codigo, cab, cuerpo = self.foto_de(self.vend, f"{self.ruta}?v={v1}")
        self.assertEqual((codigo, cuerpo, cab["Content-Type"]), (200, PNG_MINI, "image/png"))
        self.assertEqual(cab["X-Content-Type-Options"], "nosniff")
        self.assertIn("immutable", cab["Cache-Control"])
        self.assertIn("no-cache", self.foto_de(self.vend, f"{self.ruta}?v=vieja")[1]["Cache-Control"])
        # cambiar: nueva version (el tipo declarado da igual: manda la cabecera de bytes)
        r = self.admin.ok("PUT", self.ruta, {"imagen": "data:image/png;base64," + b64(JPEG_FALSO)})
        self.assertEqual(r["tipo"], "image/jpeg")
        self.assertNotEqual(r["foto"], v1)
        self.assertEqual(self.version_en_venta()[self.torta["id"]], r["foto"])
        codigo, cab, cuerpo = self.foto_de(self.vend, f"{self.ruta}?v={r['foto']}")
        self.assertEqual((cab["Content-Type"], cuerpo), ("image/jpeg", JPEG_FALSO))
        self.assertEqual(self.admin.ok("PUT", self.ruta, {"imagen": b64(WEBP_FALSO)})["tipo"], "image/webp")
        # quitar
        self.admin.ok("DELETE", self.ruta)
        self.assertIsNone(self.version_en_venta()[self.torta["id"]])
        self.assertEqual(self.foto_de(self.vend, self.ruta)[0], 404)
        # al eliminar el producto se va su foto
        self.admin.ok("PUT", f"/api/productos/{self.cafe['id']}/foto", {"imagen": b64(PNG_MINI)})
        self.admin.ok("DELETE", f"/api/productos/{self.cafe['id']}")
        db = sqlite3.connect(os.path.join(self.dir, "prueba.db"))
        try:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM producto_fotos").fetchone()[0], 0)
        finally:
            db.close()

    def test_rechaza_tipos_no_permitidos(self):
        svg = b'<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"></svg>'
        html = b"<html><script>alert(1)</script></html>"
        for datos in (svg, html, b"GIF89a" + b"\x00" * 20, b"no es imagen"):
            for prefijo in ("", "data:image/png;base64,", "data:image/svg+xml;base64,"):
                codigo, r = self.admin.put(self.ruta, {"imagen": prefijo + b64(datos)})
                self.assertEqual(codigo, 415, (datos[:10], prefijo, r))
        self.assertEqual(self.admin.put(self.ruta, {"imagen": "%%%no-base64%%%"})[0], 400)
        self.assertEqual(self.admin.put(self.ruta, {})[0], 400)
        self.assertEqual(self.admin.put("/api/productos/9999/foto", {"imagen": b64(PNG_MINI)})[0], 404)
        self.assertIsNone(self.version_en_venta()[self.torta["id"]])

    def test_tope_de_tamano(self):
        grande = b"\xff\xd8\xff\xe0" + b"\x00" * (app.MAX_FOTO + 1)
        codigo, r = self.admin.put(self.ruta, {"imagen": b64(grande)})
        self.assertEqual(codigo, 413, r)
        justo = b"\xff\xd8\xff\xe0" + b"\x00" * (app.MAX_FOTO - 4)
        self.admin.ok("PUT", self.ruta, {"imagen": b64(justo)})
        enorme = b"\xff\xd8\xff\xe0" + b"\x00" * 900_000  # mas grande que el cuerpo permitido
        self.assertEqual(self.admin.put(self.ruta, {"imagen": b64(enorme)})[0], 413)

    def test_permisos(self):
        self.assertEqual(self.vend.put(self.ruta, {"imagen": b64(PNG_MINI)})[0], 403)
        v = self.admin.ok("PUT", self.ruta, {"imagen": b64(PNG_MINI)})["foto"]
        self.assertEqual(self.vend.delete(self.ruta)[0], 403)
        self.assertEqual(self.foto_de(self.vend, f"{self.ruta}?v={v}")[0], 200)  # el vendedor la ve al vender
        self.assertEqual(self.foto_de(Cliente(self.base), f"{self.ruta}?v={v}")[0], 401)  # sin sesion, no
        self.assertIsNotNone(self.version_en_venta()[self.torta["id"]])


class MercadoPagoFalso(BaseHTTPRequestHandler):
    """Imita la API de ordenes de Mercado Pago Point (POST/GET /v1/orders, cancel, refund, terminales)."""

    def log_message(self, *a):
        pass

    def responder(self, codigo, datos):
        cuerpo = json.dumps(datos).encode()
        self.send_response(codigo)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(cuerpo)))
        self.end_headers()
        self.wfile.write(cuerpo)

    def leer(self):
        n = int(self.headers.get("Content-Length") or 0)
        return json.loads(self.rfile.read(n)) if n else None

    def autorizado(self):
        if self.headers.get("Authorization") != "Bearer " + MP_TOKEN:
            self.responder(401, {"message": "invalid token"})
            return False
        return True

    def orden(self, oid):
        o = self.server.ordenes[oid]
        pago = {"id": "PAY" + oid, "amount": o.get("monto_falso") or o["cuerpo"]["transactions"]["payments"][0]["amount"],
                "status": o["status"], "status_detail": o.get("detalle") or o["status"]}
        if o["status"] in ("processed", "refunded"):
            pago["payment_method"] = {"id": "master", "type": "credit_card", "installments": 3}
            pago["reference"] = {"id": "778899"}
        return {"id": oid, "type": "point", "status": o["status"], "status_detail": o["status"],
                "external_reference": o["cuerpo"]["external_reference"], "transactions": {"payments": [pago]},
                "config": {"point": {"terminal_id": o["cuerpo"]["config"]["point"]["terminal_id"]}}}

    def do_GET(self):
        if not self.autorizado():
            return
        s = self.server
        ruta, _, consulta = self.path.partition("?")
        q = {k: v[0] for k, v in parse_qs(consulta).items()}
        if ruta == "/users/me":
            return self.responder(200, {"id": MP_USUARIO, "nickname": "TESTUSER4455", "email": "test_user@testuser.com"})
        if ruta == f"/users/{MP_USUARIO}/stores/search":
            res = [x for x in s.stores.values() if x["external_id"] == q.get("external_id")]
            if not res:
                return self.responder(404, {"error": "store_not_found", "message": "Store not found."})
            return self.responder(200, [{"paging": {"total": len(res)}, "results": res}])
        if ruta == "/pos":
            res = [x for x in s.cajas.values() if x["external_id"] == q.get("external_id")]
            return self.responder(200, {"paging": {"total": len(res)}, "results": res})
        if ruta == "/terminals/v1/list":
            t = {"id": MAQUINA, "operating_mode": s.modo}
            if s.maq_pos:
                t.update(pos_id=s.maq_pos, store_id=s.maq_store)
            lista = [t] if not q.get("pos_id") or q.get("pos_id") == s.maq_pos else []
            return self.responder(200, {"data": {"terminals": lista}, "paging": {"total": len(lista)}})
        if self.path.startswith("/v1/orders/"):
            s.consultas += 1
            if s.orden_caida:  # Mercado Pago no responde: el aviso queda pendiente y se reintenta
                return self.responder(500, {"message": "internal_error"})
            oid = self.path.rsplit("/", 1)[1]
            if oid in s.ordenes:
                return self.responder(200, self.orden(oid))
        self.responder(404, {"message": "not found"})

    def do_DELETE(self):
        if not self.autorizado():
            return
        s = self.server
        s.llamadas.append((self.path, None, dict(self.headers)))
        partes = self.path.strip("/").split("/")
        if len(partes) == 2 and partes[0] == "pos":
            if s.maq_pos == partes[1]:
                return self.responder(400, {"error": "pos_has_devices", "message": "POS has linked devices"})
            return self.responder(200 if s.cajas.pop(partes[1], None) else 404, {})
        if len(partes) == 4 and partes[2] == "stores":
            if any(str(c["store_id"]) == partes[3] for c in s.cajas.values()):
                return self.responder(400, {"error": "store_has_pos", "message": "store has POS"})
            return self.responder(200 if s.stores.pop(partes[3], None) else 404, {})
        self.responder(404, {"message": "not found"})

    def do_PATCH(self):
        if not self.autorizado():
            return
        d = self.leer()
        if self.path == "/terminals/v1/setup" and d["terminals"][0]["operating_mode"] == "PDV":
            self.server.modo = "PDV"
            return self.responder(200, d)
        self.responder(400, {"message": "bad"})

    def do_POST(self):
        if not self.autorizado():
            return
        s = self.server
        d = self.leer()
        clave = self.headers.get("X-Idempotency-Key")
        s.llamadas.append((self.path, d, dict(self.headers)))
        if self.path == f"/users/{MP_USUARIO}/stores":
            loc = d.get("location") or {}
            if s.falla_store:
                return self.responder(400, {"error": "INVALID_CITY_NAME", "message": "city_name is invalid"})
            if not all(loc.get(k) for k in ("city_name", "state_name", "latitude", "longitude", "street_name", "street_number")):
                return self.responder(400, {"error": "VALIDATION_ERROR", "message": "location incomplete"})
            # como el real: region y comuna deben ser las del catalogo de Mercado Libre Chile
            s.estados_probados.append(loc["state_name"])
            if loc["state_name"] not in (s.estados_validos or app.COMUNAS_MP):
                return self.responder(400, {"error": "bad_request", "message": "location.state_name was invalid."})
            if loc["state_name"] in app.COMUNAS_MP and loc["city_name"] not in app.COMUNAS_MP[loc["state_name"]]:
                return self.responder(400, {"error": "bad_request", "message": "location.city_name was invalid."})
            sid = str(5550000 + len(s.stores) + 1)
            s.stores[sid] = {"id": int(sid), "name": d["name"], "external_id": d.get("external_id"), "location": loc}
            if s.corte_store:  # se crea pero la respuesta no llega bien
                s.corte_store = False
                return self.responder(502, {"message": "bad gateway"})
            return self.responder(200, s.stores[sid])
        if self.path == "/pos":
            # como la referencia de Mercado Pago: store_id numerico, fixed_amount booleano, external_store_id de esa sucursal
            if not isinstance(d.get("store_id"), int):
                return self.responder(400, {"error": "bad_request", "message": "Invalid value for property",
                                            "cause": [{"code": "pos_invalid_store_id", "description": "STORE_ID must be numeric"}]})
            if not isinstance(d.get("fixed_amount"), bool):
                return self.responder(400, {"error": "invalid_fixed_amount", "message": "Invalid value for property"})
            sucursal = s.stores.get(str(d["store_id"]))
            if not sucursal or sucursal["external_id"] != d.get("external_store_id"):
                return self.responder(400, {"error": "external_store_id_not_match", "message": "external_store_id not match"})
            if not re.fullmatch(r"[A-Za-z0-9_\- ]{1,45}", d.get("name") or "") or d["name"] != d["name"].strip():
                return self.responder(400, {"error": "invalid_name", "message": "name invalid"})
            if any(x["external_id"] == d.get("external_id") for x in s.cajas.values()):
                return self.responder(409, {"error": "point_of_sale_exists", "message": "pos already exists"})
            pid = str(7770000 + len(s.cajas) + 1)
            s.cajas[pid] = {"id": int(pid), "name": d["name"], "store_id": d["store_id"], "external_id": d["external_id"]}
            return self.responder(201, s.cajas[pid])
        if self.path == "/v1/orders":
            if not clave:
                return self.responder(400, {"message": "missing idempotency"})
            if s.ocupada:
                return self.responder(409, {"errors": [{"code": "terminal_busy", "message": "terminal has a queued order"}]})
            if not re.fullmatch(r"[A-Za-z0-9]+(?:_[A-Za-z0-9]+)*__[A-Za-z0-9]+", d["config"]["point"]["terminal_id"]):
                return self.responder(400, {"errors": [{"code": "property_value", "message": "Invalid value for property",
                                                        "details": ["'$.config.point.terminal_id' - does not match pattern"]}]})
            if not d.get("taxes"):  # en Chile es requerido
                return self.responder(400, {"errors": [{"code": "required_properties", "message": "Required properties are missing",
                                                        "details": ["taxes is required"]}]})
            if not re.fullmatch(r"[A-Za-z0-9 ]*", d.get("description") or ""):
                return self.responder(400, {"errors": [{"code": "property_value", "message": "Invalid value for property",
                                                        "details": ["description has invalid characters"]}]})
            oid = "ORD" + str(len(s.ordenes) + 1).zfill(6)
            s.ordenes[oid] = {"status": "created", "cuerpo": d}
            return self.responder(201, self.orden(oid))
        partes = self.path.strip("/").split("/")  # v1 orders ID accion
        if len(partes) == 4 and partes[3] in ("cancel", "refund") and partes[2] in s.ordenes:
            o = s.ordenes[partes[2]]
            if partes[3] == "cancel":
                if o["status"] == "created":
                    o.update(status="canceled", detalle="canceled_by_api")
                    return self.responder(200, self.orden(partes[2]))
                if o["status"] == "at_terminal" and self.headers.get("x-allow-cancelable-status") == "at_terminal":
                    o["detalle"] = "cancellation_requested"
                    return self.responder(202, self.orden(partes[2]))
                return self.responder(409, {"errors": [{"code": "cannot_cancel_order", "message": "cannot cancel"}]})
            if o["status"] != "processed":
                return self.responder(409, {"errors": [{"code": "cannot_refund", "message": "not processed"}]})
            o.update(status="refunded", detalle="refunded")
            return self.responder(201, self.orden(partes[2]))
        self.responder(404, {"message": "not found"})


class PruebasMercadoPago(Base):
    def setUp(self):
        super().setUp()
        self.mp = ThreadingHTTPServer(("127.0.0.1", 0), MercadoPagoFalso)
        self.mp.ordenes, self.mp.llamadas, self.mp.modo, self.mp.ocupada = {}, [], "STANDALONE", False
        self.mp.stores, self.mp.cajas, self.mp.maq_pos, self.mp.maq_store = {}, {}, None, None
        self.mp.falla_store = self.mp.corte_store = False
        self.mp.estados_validos, self.mp.estados_probados = None, []
        self.mp.consultas, self.mp.orden_caida = 0, False
        app.CUENTAS_MP.clear()
        threading.Thread(target=self.mp.serve_forever, daemon=True).start()
        os.environ.pop("MP_ACCESS_TOKEN", None)
        os.environ.pop("MP_WEBHOOK_SECRET", None)
        os.environ["MP_API_URL"] = f"http://127.0.0.1:{self.mp.server_address[1]}"
        app.MP_INTERVALO.update(con_webhook=0, sin_webhook=0)  # en pruebas se consulta siempre
        app.CONSULTAS_MP.clear()
        self.preparar()
        self.admin.ok("PUT", "/api/mp/config", {"token": MP_TOKEN})
        self.admin.ok("PUT", f"/api/medios_pago/{self.medios['Débito']}", {"nombre": "Débito", "orden": 1, "mp_point": True, "mp_tipo": "debit_card"})
        self.admin.ok("PUT", f"/api/tiendas/{self.t1['id']}", {"nombre": "Providencia", "mp_terminal": MAQUINA})
        self.vend = self.entrar("vend1")
        self.abrir(self.vend)

    def tearDown(self):
        os.environ.pop("MP_API_URL", None)
        self.mp.shutdown()
        self.mp.server_close()
        super().tearDown()

    def cobro(self, quien, monto, estado="processed", detalle=None, medio="Débito"):
        c = quien.ok("POST", "/api/mp/cobros", {"medio_id": self.medios[medio], "monto": monto})
        oid = self.mp_orden(c)
        self.mp.ordenes[oid].update(status=estado, detalle=detalle)
        return quien.ok("GET", f"/api/mp/cobros/{c['id']}")

    def mp_orden(self, c):
        return sorted(self.mp.ordenes)[-1]

    def test_configuracion_y_maquinas(self):
        conf = self.admin.ok("GET", "/api/mp/config")
        self.assertTrue(conf["token_configurado"])
        self.assertNotIn(MP_TOKEN, json.dumps(conf))  # el token nunca vuelve al navegador
        self.assertEqual(self.admin.put("/api/mp/config", {"token": "corto"})[0], 400)
        maquinas = self.admin.ok("GET", "/api/mp/terminales")
        self.assertEqual(maquinas[0]["operating_mode"], "STANDALONE")
        self.admin.ok("POST", "/api/mp/terminales/pdv", {"terminal_id": MAQUINA})
        self.assertEqual(self.admin.ok("GET", "/api/mp/terminales")[0]["operating_mode"], "PDV")
        self.assertEqual(self.vend.get("/api/mp/config")[0], 403)
        # editar la tienda sin el campo conserva la maquina
        self.admin.ok("PUT", f"/api/tiendas/{self.t1['id']}", {"nombre": "Providencia"})
        self.assertEqual(next(t for t in self.admin.ok("GET", "/api/tiendas") if t["id"] == self.t1["id"])["mp_terminal"], MAQUINA)

    def sucursal(self, tienda, **extra):
        datos = {"tienda_id": tienda["id"], "calle": "Av. Irarrázaval", "numero": "2401", "comuna": "Ñuñoa",
                 "region": "Metropolitana de Santiago", "latitud": "-33.4543", "longitud": "-70.5975"}
        datos.update(extra)
        return self.admin.post("/api/mp/sucursales", datos)

    def test_asistente_sucursal_caja_y_maquina(self):
        t2 = self.t2
        # solo con permiso de configuracion
        self.assertEqual(self.vend.get("/api/mp/asistente")[0], 403)
        self.assertEqual(self.vend.post("/api/mp/sucursales", {"tienda_id": t2["id"]})[0], 403)
        a = self.admin.ok("GET", "/api/mp/asistente")
        self.assertNotIn(MP_TOKEN, json.dumps(a))
        self.assertEqual((a["cuenta"]["user_id"], a["cuenta"]["prueba"]), (MP_USUARIO, True))
        self.assertIsNone(next(t for t in a["tiendas"] if t["id"] == t2["id"])["sucursal"])
        self.assertEqual(a["medio"]["id"], self.medios["Débito"])
        # datos de ubicacion: obligatorios, reales y de Chile (no se inventan coordenadas)
        self.assertEqual(self.sucursal(t2, latitud="")[0], 400)
        codigo, r = self.sucursal(t2, latitud="27.1751", longitud="78.0421")
        self.assertEqual(codigo, 400, r)
        self.assertIn("Chile", r["error"])
        self.assertEqual(self.sucursal(t2, region="Santiago")[0], 400)
        self.assertEqual(self.sucursal(t2, comuna="")[0], 400)
        codigo, r = self.sucursal(t2, comuna="Narnia")  # no esta en el catalogo de Mercado Pago: se avisa antes de llamar
        self.assertEqual(codigo, 400, r)
        self.assertIn("Narnia", r["error"])
        self.assertEqual(self.mp.stores, {})
        # todas las regiones de la lista tienen su nombre en el catalogo de Mercado Pago, con comunas sugeridas
        self.assertEqual({app.REGION_MP.get(x, x) for x in app.REGIONES_CHILE}, set(app.COMUNAS_MP))
        self.assertIn("Ñuñoa", a["comunas"]["Metropolitana de Santiago"])
        # error de Mercado Pago en espanol
        self.mp.falla_store = True
        codigo, r = self.sucursal(t2)
        self.assertEqual(codigo, 502, r)
        self.assertIn("comuna", r["error"])
        self.mp.falla_store = False
        # creacion: sucursal + caja con identificadores fijos por tienda
        # si Mercado Pago rechaza todas las formas de la region: error claro con lo que se probo, sin crear nada
        self.mp.estados_validos = {"Otra"}
        codigo, r = self.sucursal(t2)
        self.assertEqual(codigo, 502, r)
        self.assertIn("«Región Metropolitana»", r["error"])
        self.assertEqual(self.mp.stores, {})
        # si rechaza la primera forma, prueba la siguiente (ej. la del ejemplo de su documentacion)
        self.mp.estados_validos, self.mp.estados_probados = {"Región Metropolitana"}, []
        s = self.sucursal(t2, comuna=" nunoa ")[1]  # sin tilde ni mayuscula: se envia el nombre del catalogo
        self.assertTrue(s["completa"], s)
        self.assertEqual(self.mp.estados_probados, ["RM (Metropolitana)", "Región Metropolitana"])
        self.assertEqual(self.mp.stores[s["store_id"]]["location"]["state_name"], "Región Metropolitana")
        self.assertEqual(self.mp.stores[s["store_id"]]["location"]["city_name"], "Ñuñoa")
        self.mp.estados_validos = None
        self.assertEqual((s["store_external_id"], s["pos_external_id"]), (f"NSTIENDA{t2['id']}", f"NSTIENDA{t2['id']}CAJA1"))
        store = self.mp.stores[s["store_id"]]
        self.assertEqual((store["location"]["city_name"], store["location"]["latitude"]), ("Ñuñoa", -33.4543))
        caja = self.mp.cajas[s["pos_id"]]
        self.assertEqual((caja["name"], str(caja["store_id"])), ("Nunoa Caja 1", s["store_id"]))
        ruta, cuerpo, cab = [x for x in self.mp.llamadas if x[0] == "/pos"][-1]
        self.assertEqual((cuerpo["store_id"], cuerpo["fixed_amount"], cuerpo["external_store_id"]),
                         (int(s["store_id"]), False, f"NSTIENDA{t2['id']}"))
        self.assertTrue(cab.get("X-Idempotency-Key"))
        # presionar otra vez no duplica nada
        s2 = self.sucursal(t2)[1]
        self.assertEqual((s2["store_id"], s2["pos_id"], s2["creada_sucursal"], s2["creada_caja"]), (s["store_id"], s["pos_id"], False, False))
        self.assertEqual((len(self.mp.stores), len(self.mp.cajas)), (1, 1))
        # corte de red al crear la sucursal: se creo igual en Mercado Pago y el POS la encuentra (no la duplica)
        self.mp.corte_store = True
        s1 = self.sucursal(self.t1, comuna="Providencia")[1]
        self.assertTrue(s1["completa"], s1)
        self.assertEqual((len(self.mp.stores), len(self.mp.cajas)), (2, 2))
        # si se pierde el registro local (o se cambia de cuenta y se vuelve), se reutiliza lo que ya existe
        db = sqlite3.connect(os.path.join(self.dir, "prueba.db"))
        db.execute("DELETE FROM mp_sucursales WHERE tienda_id=?", (t2["id"],))
        db.commit()
        db.close()
        s3 = self.sucursal(t2)[1]
        self.assertEqual((s3["store_id"], s3["pos_id"], s3["creada_sucursal"]), (s["store_id"], s["pos_id"], False))
        self.assertEqual((len(self.mp.stores), len(self.mp.cajas)), (2, 2))
        a = self.admin.ok("GET", "/api/mp/asistente")
        self.assertTrue(next(t for t in a["tiendas"] if t["id"] == t2["id"])["sucursal"]["completa"])
        # paso 4: la maquina aun no esta asociada a la caja
        self.assertEqual(self.admin.ok("GET", f"/api/mp/sucursales/{t2['id']}/maquinas"), [])
        self.mp.maq_pos, self.mp.maq_store = s["pos_id"], s["store_id"]  # se asocio con la app de Mercado Pago
        maqs = self.admin.ok("GET", f"/api/mp/sucursales/{t2['id']}/maquinas")
        self.assertEqual([m["id"] for m in maqs], [MAQUINA])
        self.assertEqual(self.admin.ok("GET", f"/api/mp/sucursales/{self.t1['id']}/maquinas"), [])  # es de otra caja
        # ya esta asignada a otra tienda (Providencia, en setUp)
        self.assertEqual(self.admin.post(f"/api/mp/sucursales/{t2['id']}/asignar", {"terminal_id": MAQUINA})[0], 409)
        self.admin.ok("PUT", f"/api/tiendas/{self.t1['id']}", {"nombre": "Providencia", "mp_terminal": ""})
        self.assertEqual(self.admin.post(f"/api/mp/sucursales/{t2['id']}/asignar", {"terminal_id": "OTRA__X1"})[0], 409)
        self.assertEqual(self.vend.post(f"/api/mp/sucursales/{t2['id']}/asignar", {"terminal_id": MAQUINA})[0], 403)
        r = self.admin.ok("POST", f"/api/mp/sucursales/{t2['id']}/asignar", {"terminal_id": MAQUINA})
        self.assertTrue(r["cambio_pdv"])
        self.assertEqual(self.mp.modo, "PDV")
        self.assertEqual(next(t for t in self.admin.ok("GET", "/api/tiendas") if t["id"] == t2["id"])["mp_terminal"], MAQUINA)
        self.assertFalse(self.admin.ok("POST", f"/api/mp/sucursales/{t2['id']}/asignar", {"terminal_id": MAQUINA})["cambio_pdv"])
        # paso 5: cobro de prueba (sin venta) y devolucion
        c = self.admin.ok("POST", "/api/mp/cobros", {"tienda_id": t2["id"], "medio_id": self.medios["Débito"], "monto": 1000,
                                                     "venta_uuid": "PRUEBA-1a2b3c"})
        oid = self.mp_orden(c)
        self.assertEqual(self.mp.ordenes[oid]["cuerpo"]["config"]["point"]["terminal_id"], MAQUINA)
        self.mp.ordenes[oid]["status"] = "processed"
        self.assertEqual(self.admin.ok("GET", f"/api/mp/cobros/{c['id']}")["estado"], "APROBADO")
        self.assertEqual(self.admin.ok("POST", f"/api/mp/cobros/{c['id']}/devolver", {})["estado"], "DEVUELTO")
        # medio de pago con la maquina: si ya existe se reutiliza
        self.assertEqual(self.admin.ok("POST", "/api/mp/medio", {})["id"], self.medios["Débito"])

    def test_borrar_sucursal_y_crear_de_nuevo(self):
        t2 = self.t2
        s = self.sucursal(t2)[1]
        self.assertEqual(self.vend.delete(f"/api/mp/sucursales/{t2['id']}")[0], 403)
        # con la maquina asociada a la caja, Mercado Pago no deja borrarla: se explica que hay que desvincularla
        self.mp.maq_pos, self.mp.maq_store = s["pos_id"], s["store_id"]
        codigo, r = self.admin.delete(f"/api/mp/sucursales/{t2['id']}")
        self.assertEqual(codigo, 502, r)
        self.assertIn("desvincúlala", r["error"])
        self.mp.maq_pos = self.mp.maq_store = None
        r = self.admin.ok("DELETE", f"/api/mp/sucursales/{t2['id']}")
        self.assertEqual(r["borrado"], ["caja", "sucursal"])
        self.assertEqual((self.mp.stores, self.mp.cajas), ({}, {}))
        a = self.admin.ok("GET", "/api/mp/asistente")
        self.assertIsNone(next(t for t in a["tiendas"] if t["id"] == t2["id"])["sucursal"])
        # borrar otra vez no falla; crear de nuevo da sucursal y caja nuevas
        self.assertEqual(self.admin.ok("DELETE", f"/api/mp/sucursales/{t2['id']}")["borrado"], [])
        s2 = self.sucursal(t2)[1]
        self.assertTrue(s2["completa"] and s2["creada_sucursal"] and s2["creada_caja"], s2)
        self.assertEqual((len(self.mp.stores), len(self.mp.cajas)), (1, 1))

    def test_maquina_escrita_solo_con_el_numero_de_serie(self):
        # a mano en Tiendas: se guarda el identificador completo que exige Mercado Pago
        t = self.admin.ok("PUT", f"/api/tiendas/{self.t1['id']}", {"nombre": "Providencia", "mp_terminal": "n950ncb801293324"})
        self.assertEqual(t["mp_terminal"], MAQUINA)
        codigo, r = self.admin.put(f"/api/tiendas/{self.t1['id']}", {"nombre": "Providencia", "mp_terminal": "OTRA123"})
        self.assertEqual(codigo, 409, r)
        self.assertIn("Buscar mi máquina", r["error"])
        # guardada antes con solo la serie: al cobrar se corrige y Mercado Pago recibe el identificador completo
        db = sqlite3.connect(os.path.join(self.dir, "prueba.db"))
        db.execute("UPDATE tiendas SET mp_terminal='N950NCB801293324' WHERE id=?", (self.t1["id"],))
        db.commit()
        db.close()
        self.vend.ok("POST", "/api/mp/cobros", {"medio_id": self.medios["Débito"], "monto": 1500})
        orden = list(self.mp.ordenes.values())[-1]["cuerpo"]
        self.assertEqual(orden["config"]["point"]["terminal_id"], MAQUINA)
        self.assertEqual(orden["taxes"], [{"payer_condition": "payment_taxable_iva"}])
        self.assertNotIn("&", orden["description"])
        tiendas = self.admin.ok("GET", "/api/tiendas")
        self.assertEqual(next(x for x in tiendas if x["id"] == self.t1["id"])["mp_terminal"], MAQUINA)

    def test_error_de_mercado_pago_dice_el_campo(self):
        msj = app.mp_error(400, {"errors": [{"code": "property_value", "message": "Invalid value for property",
                                             "details": ["config.point.terminal_id has invalid value"]}]})
        self.assertIn("terminal_id", msj)

    def test_asistente_sin_token_y_medio_nuevo(self):
        self.admin.ok("PUT", "/api/mp/config", {"borrar_token": True})
        a = self.admin.ok("GET", "/api/mp/asistente")
        self.assertEqual((a["token_configurado"], a["cuenta"]), (False, None))
        self.assertEqual(self.sucursal(self.t2)[0], 409)
        # token de otra cuenta / invalido: error claro, no se cae el asistente
        self.admin.ok("PUT", "/api/mp/config", {"token": "APP_USR-0000000000-otra-cuenta-invalida"})
        a = self.admin.ok("GET", "/api/mp/asistente")
        self.assertIsNone(a["cuenta"])
        self.assertIn("token", a["error_cuenta"])
        # sin medio con maquina: el asistente lo crea
        self.admin.ok("PUT", f"/api/medios_pago/{self.medios['Débito']}", {"nombre": "Débito", "orden": 1, "mp_point": False})
        self.assertIsNone(self.admin.ok("GET", "/api/mp/asistente")["medio"])
        m = self.admin.ok("POST", "/api/mp/medio", {})
        self.assertEqual(m["nombre"], "Tarjeta (Mercado Pago Point)")
        self.assertEqual(self.admin.ok("POST", "/api/mp/medio", {})["id"], m["id"])
        self.assertEqual(self.vend.post("/api/mp/medio", {})[0], 403)

    def test_venta_con_tarjeta_en_la_maquina(self):
        # sin pasar por la maquina no se puede registrar el pago con debito
        self.assertEqual(self.vend.post("/api/pedidos", {"items": [{"producto_id": self.torta["id"], "cantidad": 1}],
                                                          "pagos": self.pagar(4500)})[0], 400)
        c = self.vend.ok("POST", "/api/mp/cobros", {"medio_id": self.medios["Débito"], "monto": 4500})
        self.assertEqual(c["estado"], "ENVIADO")
        ruta, cuerpo, cab = self.mp.llamadas[-1]
        self.assertEqual(cuerpo["transactions"]["payments"][0]["amount"], "4500")  # Chile: sin decimales
        self.assertEqual(cuerpo["config"]["point"]["terminal_id"], MAQUINA)
        self.assertEqual(cuerpo["config"]["payment_method"]["default_type"], "debit_card")
        self.assertEqual(cuerpo["type"], "point")
        self.assertTrue(cab.get("X-Idempotency-Key"))
        oid = self.mp_orden(c)
        self.mp.ordenes[oid]["status"] = "at_terminal"
        self.assertEqual(self.vend.ok("GET", f"/api/mp/cobros/{c['id']}")["estado"], "EN_MAQUINA")
        # sin aprobar todavia: no se acepta
        pagos = [{"medio_id": self.medios["Débito"], "monto": 4500, "mp_cobro_id": c["id"]}]
        self.assertEqual(self.vend.post("/api/pedidos", {"items": [{"producto_id": self.torta["id"], "cantidad": 1}], "pagos": pagos})[0], 400)
        self.mp.ordenes[oid].update(status="processed", detalle="accredited")
        self.assertEqual(self.vend.ok("GET", f"/api/mp/cobros/{c['id']}")["estado"], "APROBADO")
        p = self.vend.ok("POST", "/api/pedidos", {"items": [{"producto_id": self.torta["id"], "cantidad": 1}], "pagos": pagos})
        self.assertEqual(p["pagos"][0]["mp_cobro_id"], c["id"])
        # el mismo pago no sirve para otra venta
        codigo, r = self.vend.post("/api/pedidos", {"items": [{"producto_id": self.torta["id"], "cantidad": 1}], "pagos": pagos})
        self.assertEqual(codigo, 409, r)
        # otra tienda no ve el cobro
        self.assertEqual(self.entrar("vend2").get(f"/api/mp/cobros/{c['id']}")[0], 404)

    def test_pago_mixto_efectivo_y_maquina(self):
        c = self.cobro(self.vend, 6200)
        # el monto de la linea debe ser el mismo cobrado en la maquina
        malo = [{"medio_id": self.medios["Efectivo"], "monto": 5200, "recibido": 10000},
                {"medio_id": self.medios["Débito"], "monto": 6000, "mp_cobro_id": c["id"]}]
        self.assertEqual(self.vend.post("/api/pedidos", self.datos(malo))[0], 400)
        bien = [{"medio_id": self.medios["Efectivo"], "monto": 5000, "recibido": 10000},
                {"medio_id": self.medios["Débito"], "monto": 6200, "mp_cobro_id": c["id"]}]
        p = self.vend.ok("POST", "/api/pedidos", self.datos(bien))
        self.assertEqual(sum(x["vuelto"] for x in p["pagos"]), 5000)
        # corregir el pago conservando el de la maquina
        enc = self.entrar("enc1")
        enc.ok("POST", f"/api/pedidos/{p['id']}/pagos", {"pagos": [
            {"medio_id": self.medios["Crédito"], "monto": 5000}, {"medio_id": self.medios["Débito"], "monto": 6200, "mp_cobro_id": c["id"]}]})

    def test_pago_mixto_a_mercado_pago_solo_va_su_parte(self):
        # Venta de $11.200 pagada con $6.000 en la maquina y $5.200 en efectivo: a Mercado Pago solo van los $6.000
        venta = "venta-mixta-0000000000001"
        c = self.vend.ok("POST", "/api/mp/cobros", {"medio_id": self.medios["Débito"], "monto": 6000, "venta_uuid": venta})
        oid = self.mp_orden(c)
        cuerpo = self.mp.ordenes[oid]["cuerpo"]
        self.assertEqual(cuerpo["transactions"]["payments"][0]["amount"], "6000")  # no el total de la venta
        self.assertEqual(len(self.mp.ordenes), 1)  # el efectivo no genera ninguna orden en Mercado Pago
        self.mp.ordenes[oid].update(status="processed", detalle="accredited")
        self.assertEqual(self.vend.ok("GET", f"/api/mp/cobros/{c['id']}")["estado"], "APROBADO")
        pagos = [{"medio_id": self.medios["Efectivo"], "monto": 5200, "recibido": 10000},
                 {"medio_id": self.medios["Débito"], "monto": 6000, "mp_cobro_id": c["id"]}]
        # la parte de la maquina no puede declararse mayor ni menor a lo cobrado en Mercado Pago
        otro = [{"medio_id": self.medios["Efectivo"], "monto": 200, "recibido": 200},
                {"medio_id": self.medios["Débito"], "monto": 11000, "mp_cobro_id": c["id"]}]
        self.assertEqual(self.vend.post("/api/pedidos", {**self.datos(otro), "uuid": venta})[0], 400)
        p = self.vend.ok("POST", "/api/pedidos", {**self.datos(pagos), "uuid": venta})
        self.assertEqual(p["total"], 11200)
        por_medio = {x["medio_id"]: x for x in p["pagos"]}
        self.assertEqual((por_medio[self.medios["Débito"]]["monto"], por_medio[self.medios["Débito"]]["mp_orden"]), (6000, oid))
        self.assertEqual((por_medio[self.medios["Efectivo"]]["monto"], por_medio[self.medios["Efectivo"]]["vuelto"]), (5200, 4800))
        self.assertEqual(len(self.mp.ordenes), 1)  # registrar la venta no envio nada mas a Mercado Pago

    def datos(self, pagos):
        return {"items": [{"producto_id": self.torta["id"], "cantidad": 2}, {"producto_id": self.cafe["id"], "cantidad": 1}], "pagos": pagos}

    def test_rechazo_cancelacion_y_maquina_ocupada(self):
        c = self.cobro(self.vend, 4500, "failed", "rejected_by_issuer")
        self.assertEqual(c["estado"], "RECHAZADO")
        self.assertIn("banco", c["detalle"])
        # cancelar antes de que la maquina lo tome
        c2 = self.vend.ok("POST", "/api/mp/cobros", {"medio_id": self.medios["Débito"], "monto": 4500})
        self.assertEqual(self.vend.ok("POST", f"/api/mp/cobros/{c2['id']}/cancelar")["estado"], "CANCELADO")
        # cancelar cuando ya esta en la maquina: queda pedido y se confirma despues
        c3 = self.vend.ok("POST", "/api/mp/cobros", {"medio_id": self.medios["Débito"], "monto": 4500})
        self.mp.ordenes[self.mp_orden(c3)]["status"] = "at_terminal"
        r = self.vend.ok("POST", f"/api/mp/cobros/{c3['id']}/cancelar")
        self.assertEqual(r["estado"], "EN_MAQUINA")
        self.assertIn("cancelación", r["detalle"])
        self.mp.ordenes[self.mp_orden(c3)].update(status="canceled", detalle="canceled_on_terminal")
        self.assertEqual(self.vend.ok("GET", f"/api/mp/cobros/{c3['id']}")["estado"], "CANCELADO")
        # maquina ocupada: mensaje claro
        self.mp.ocupada = True
        codigo, r = self.vend.post("/api/mp/cobros", {"medio_id": self.medios["Débito"], "monto": 4500})
        self.assertEqual(codigo, 502)
        self.assertIn("otro cobro", r["error"])
        # tienda sin maquina y medio que no es de maquina
        self.assertEqual(self.entrar("vend2").post("/api/mp/cobros", {"medio_id": self.medios["Débito"], "monto": 10})[0], 409)
        self.assertEqual(self.vend.post("/api/mp/cobros", {"medio_id": self.medios["Crédito"], "monto": 10})[0], 400)

    def test_confirmar_en_la_maquina(self):
        c = self.cobro(self.vend, 4500, "action_required", "check_on_terminal")
        self.assertEqual(c["estado"], "REVISAR")
        oid = self.mp_orden(c)
        # el cajero dice "sí" pero Mercado Pago aún no confirma: no se da por pagado
        codigo, r = self.vend.post(f"/api/mp/cobros/{c['id']}/confirmar", {"aprobado": True})
        self.assertEqual(codigo, 409, r)
        self.assertEqual(self.vend.ok("GET", f"/api/mp/cobros/{c['id']}")["estado"], "REVISAR")
        # Mercado Pago confirma el pago: ahora sí queda aprobado
        self.mp.ordenes[oid].update(status="processed", detalle="accredited")
        r = self.vend.ok("POST", f"/api/mp/cobros/{c['id']}/confirmar", {"aprobado": True})
        self.assertEqual(r["estado"], "APROBADO")

    def test_confirmar_no_aprobado_lo_corrige_mercado_pago(self):
        c = self.cobro(self.vend, 4500, "action_required", "check_on_terminal")
        oid = self.mp_orden(c)
        # el cajero dice "no" pero Mercado Pago dice que sí se cobró: manda Mercado Pago
        self.mp.ordenes[oid].update(status="processed", detalle="accredited")
        codigo, r = self.vend.post(f"/api/mp/cobros/{c['id']}/confirmar", {"aprobado": False})
        self.assertEqual(codigo, 409)
        self.assertIn("SÍ se aprobó", r["error"])
        self.assertEqual(self.vend.ok("GET", f"/api/mp/cobros/{c['id']}")["estado"], "APROBADO")
        # otro cobro: "no" con Mercado Pago aún sin resolver queda rechazado; si después Mercado Pago lo aprueba, se corrige
        c2 = self.cobro(self.vend, 3000, "action_required", "check_on_terminal")
        self.assertEqual(self.vend.ok("POST", f"/api/mp/cobros/{c2['id']}/confirmar", {"aprobado": False})["estado"], "RECHAZADO")
        self.mp.ordenes[self.mp_orden(c2)].update(status="processed", detalle="accredited")
        db = app.conectar(self.srv.db_path)
        try:
            app.refrescar_cobro_mp(db, app.fila(db, "SELECT * FROM mp_cobros WHERE id=?", c2["id"]))
        finally:
            db.close()
        self.assertEqual(self.vend.ok("GET", f"/api/mp/cobros/{c2['id']}")["estado"], "APROBADO")

    def test_cuenta_del_mes_en_un_solo_pago_con_la_maquina(self):
        cuenta = next(m for m in self.admin.ok("GET", "/api/medios_pago") if m["cuenta_cliente"])["id"]
        cli = self.vend.ok("POST", "/api/clientes", {"nombre": "Oficina Norte"})
        for monto, cant in ((4500, 1), (9000, 2)):
            self.vend.ok("POST", "/api/pedidos", {"items": [{"producto_id": self.torta["id"], "cantidad": cant}],
                                                  "pagos": [{"medio_id": cuenta, "monto": monto}], "cliente_id": cli["id"]})
        r = self.vend.ok("GET", f"/api/clientes/{cli['id']}/cuenta?mes={app.hoy()[:7]}")
        ids = [x["pago_id"] for x in r["pendientes"]]
        # un solo cobro en la máquina por la suma del mes
        uuid = "LIQ-aa0e5f2c11114a5b9c9d00000001"
        c = self.vend.ok("POST", "/api/mp/cobros", {"medio_id": self.medios["Débito"], "monto": 13500, "venta_uuid": uuid})
        self.mp.ordenes[self.mp_orden(c)].update(status="processed")
        self.assertEqual(self.vend.ok("GET", f"/api/mp/cobros/{c['id']}")["estado"], "APROBADO")
        self.assertEqual(self.mp.ordenes[self.mp_orden(c)]["cuerpo"]["transactions"]["payments"][0]["amount"], "13500")
        doc = self.vend.ok("POST", f"/api/clientes/{cli['id']}/pagar", {"uuid": uuid, "tienda_id": self.t1["id"], "pago_ids": ids,
                                                                        "pagos": [{"medio_id": self.medios["Débito"], "monto": 13500, "mp_cobro_id": c["id"]}]})
        self.assertEqual((doc["total"], doc["ventas"]), (13500, 2))
        self.assertEqual(doc["pagos"][0]["mp_tipo_tarjeta"], "Crédito")
        # el pago de la máquina no sirve para otra venta ni se devuelve suelto
        codigo, _ = self.vend.post("/api/pedidos", self.datos([{"medio_id": self.medios["Débito"], "monto": 11200, "mp_cobro_id": c["id"]}]))
        self.assertIn(codigo, (400, 409))
        self.assertEqual(self.vend.post(f"/api/mp/cobros/{c['id']}/devolver")[0], 409)
        # el informe lo muestra como pago de cuenta
        fila = next(x for x in self.admin.ok("GET", "/api/mp/informe")["cobros"] if x["id"] == c["id"])
        self.assertEqual((fila["origen"], fila["cliente"], fila["pago_cuenta"]), ("Pago de cuenta", "Oficina Norte", "N° 000001"))
        self.assertEqual(self.vend.ok("GET", f"/api/clientes/{cli['id']}/cuenta")["deuda"], 0)

    def test_informe_de_cobros(self):
        c1 = self.cobro(self.vend, 11200)
        p = self.vend.ok("POST", "/api/pedidos", self.datos([{"medio_id": self.medios["Débito"], "monto": 11200, "mp_cobro_id": c1["id"]}]))
        c2 = self.cobro(self.vend, 3000, estado="failed", detalle="rejected_by_bank")
        c3 = self.cobro(self.vend, 1000)
        self.vend.ok("POST", f"/api/mp/cobros/{c3['id']}/devolver")
        # permiso: el vendedor no lo ve; el administrador y el encargado si (migracion de permisos)
        self.assertEqual(self.vend.get("/api/mp/informe")[0], 403)
        enc = self.entrar("enc1")
        self.assertEqual(len(enc.ok("GET", "/api/mp/informe")["cobros"]), 3)
        r = self.admin.ok("GET", "/api/mp/informe")
        self.assertEqual([x["id"] for x in r["cobros"]], [c3["id"], c2["id"], c1["id"]])  # lo mas nuevo arriba
        f1 = next(x for x in r["cobros"] if x["id"] == c1["id"])
        self.assertEqual((f1["venta_numero"], f1["tipo"], f1["marca"], f1["cuotas"], f1["estado_nombre"], f1["monto"], f1["tienda"]),
                         (p["numero"], "Crédito", "Mastercard", 3, "Aprobado", 11200, "Providencia"))
        self.assertTrue(f1["pago_mp_id"])
        self.assertEqual(r["resumen"]["aprobados"], 1)
        self.assertEqual(r["resumen"]["total_aprobado"], 11200)
        self.assertEqual(r["resumen"]["devuelto"], 1000)
        self.assertEqual(r["resumen"]["por_tipo"], {"Crédito": {"cantidad": 1, "total": 11200}})
        self.assertEqual(set(r["opciones"]["estado_nombre"]), {"Aprobado", "Rechazado", "Devuelto"})
        # filtros
        self.assertEqual([x["id"] for x in self.admin.ok("GET", "/api/mp/informe?estado=Rechazado")["cobros"]], [c2["id"]])
        self.assertEqual(len(self.admin.ok("GET", "/api/mp/informe?marca=Mastercard&tipo=Cr%C3%A9dito")["cobros"]), 2)
        self.assertEqual([x["id"] for x in self.admin.ok("GET", f"/api/mp/informe?buscar={f1['pago_mp_id']}")["cobros"]], [c1["id"]])
        self.assertEqual(len(self.admin.ok("GET", f"/api/mp/informe?tienda_id={self.t2['id']}")["cobros"]), 0)
        self.assertEqual(len(self.admin.ok("GET", "/api/mp/informe?desde=2020-01-01&hasta=2020-01-02")["cobros"]), 0)
        self.assertEqual(self.admin.get("/api/mp/informe?desde=ayer")[0], 400)
        # el encargado de otra tienda no ve otra tienda
        self.assertEqual(enc.get(f"/api/mp/informe?tienda_id={self.t2['id']}")[0], 403)

    def test_devoluciones(self):
        # pago aprobado que no quedo en ninguna venta: se devuelve
        suelto = self.cobro(self.vend, 1000)
        self.assertEqual(self.vend.ok("POST", f"/api/mp/cobros/{suelto['id']}/devolver")["estado"], "DEVUELTO")
        # pago de una venta vigente: no se devuelve sin anular
        c = self.cobro(self.vend, 11200)
        p = self.vend.ok("POST", "/api/pedidos", self.datos([{"medio_id": self.medios["Débito"], "monto": 11200, "mp_cobro_id": c["id"]}]))
        self.assertEqual(self.vend.post(f"/api/mp/cobros/{c['id']}/devolver")[0], 409)
        # al anular con devolucion, se devuelve a la tarjeta
        r = self.entrar("enc1").ok("POST", f"/api/pedidos/{p['id']}/estado", {"estado": "ANULADO", "motivo": "error", "devolver_mp": True})
        self.assertEqual(r["estado"], "ANULADO")
        self.assertIn("Se devolvieron $11.200", r["devoluciones"][0])
        self.assertEqual(self.vend.ok("GET", f"/api/mp/cobros/{c['id']}")["estado"], "DEVUELTO")
        self.assertTrue(any(ruta.endswith("/refund") for ruta, _, _ in self.mp.llamadas))

    def webhook(self, data_id, secreto, request_id="req-123", ts="1742505638683", firma=None, notif_id=None, cuerpo=None, con_respuesta=False):
        import hashlib
        import hmac as _hmac
        partes = ([f"id:{data_id.lower()}"] if data_id else []) + [f"request-id:{request_id}", f"ts:{ts}"]
        manifiesto = ";".join(partes) + ";"
        v1 = firma or _hmac.new(secreto.encode(), manifiesto.encode(), hashlib.sha256).hexdigest()
        global _NOTIF
        _NOTIF += 1
        cuerpo = cuerpo or {"action": "order.processed", "type": "order", "id": notif_id or f"notif-{_NOTIF}",
                            "data": {"id": data_id, "status": "processed"}}
        url = f"{self.base}/api/mp/webhook?type=order" + (f"&data.id={data_id}" if data_id else "")
        req = urllib.request.Request(url, method="POST", data=json.dumps(cuerpo).encode())
        req.add_header("Content-Type", "application/json")
        req.add_header("x-signature", f"ts={ts},v1={v1}")
        req.add_header("x-request-id", request_id)
        try:
            with urllib.request.urlopen(req, timeout=15) as r:
                return (r.status, json.loads(r.read() or b"{}")) if con_respuesta else r.status
        except urllib.error.HTTPError as e:
            return (e.code, {}) if con_respuesta else e.code

    def eventos(self):
        db = app.conectar(self.srv.db_path)
        try:
            return app.filas(db, "SELECT * FROM mp_webhook_eventos ORDER BY id")
        finally:
            db.close()

    def esperar_evento(self, estado="PROCESADO", n=None):
        """El aviso se procesa en otro hilo despues de responder 200: se espera a que termine."""
        for _ in range(100):
            ev = self.eventos()
            ultimo = ev[n] if n is not None and len(ev) > n else (ev[-1] if ev and n is None else None)
            if ultimo and ultimo["estado"] == estado:
                return ultimo
            time.sleep(0.05)
        self.fail(f"el aviso no llegó a {estado}: {self.eventos()}")

    def test_webhook_con_firma(self):
        secreto = "clave-secreta-del-webhook-1234567890"
        c = self.vend.ok("POST", "/api/mp/cobros", {"medio_id": self.medios["Débito"], "monto": 4500, "venta_uuid": "venta-abc-000000000001"})
        oid = self.mp_orden(c)
        self.assertEqual(self.webhook(oid, secreto), 503)  # sin clave configurada no se acepta nada
        self.admin.ok("PUT", "/api/mp/config", {"webhook_secreto": secreto})
        conf = self.admin.ok("GET", "/api/mp/config")
        self.assertTrue(conf["webhook_configurado"])
        self.assertNotIn(secreto, json.dumps(conf))
        self.mp.ordenes[oid].update(status="processed", detalle="accredited")
        self.assertEqual(self.webhook(oid, secreto, firma="0" * 64), 401)  # firma falsa
        self.assertEqual(self.webhook(oid, "otra-clave-que-no-es-la-correcta"), 401)
        llamadas = len(self.mp.llamadas)
        self.assertEqual(self.webhook(oid, secreto), 200)
        self.esperar_evento("PROCESADO")
        # se reconsulto la orden (no se confio en el cuerpo) y quedo aprobada con los datos de la tarjeta
        db = app.conectar(self.srv.db_path)
        fila = dict(db.execute("SELECT * FROM mp_cobros WHERE id=?", (c["id"],)).fetchone())
        db.close()
        self.assertEqual((fila["estado"], fila["tipo_tarjeta"], fila["tarjeta"], fila["cuotas"], fila["autorizacion"], fila["pago_mp_id"]),
                         ("APROBADO", "Crédito", "master", 3, "778899", "PAY" + oid))
        self.assertEqual(len(self.mp.llamadas), llamadas)  # el GET no queda en 'llamadas' (solo POST): no se creo otra orden
        # la venta muestra los datos de la tarjeta en el pago
        venta = {"items": [{"producto_id": self.torta["id"], "cantidad": 1}],
                 "pagos": [{"medio_id": self.medios["Débito"], "monto": 4500, "mp_cobro_id": c["id"]}]}
        # el cobro se creo para la venta 'venta-abc-...': no sirve para otra venta (ni para una sin identificador)
        self.assertEqual(self.vend.post("/api/pedidos", venta)[0], 409)
        self.assertEqual(self.vend.post("/api/pedidos", dict(venta, uuid="otra-venta-0000000001"))[0], 409)
        p = self.vend.ok("POST", "/api/pedidos", dict(venta, uuid="venta-abc-000000000001"))
        self.assertEqual((p["pagos"][0]["mp_tipo_tarjeta"], p["pagos"][0]["mp_cuotas"], p["pagos"][0]["mp_orden"]), ("Crédito", 3, oid))
        # una devolucion hecha en la app de Mercado Pago tambien se refleja
        self.mp.ordenes[oid]["status"] = "refunded"
        self.assertEqual(self.webhook(oid, secreto), 200)
        self.esperar_evento("PROCESADO", n=1)
        self.assertEqual(self.vend.ok("GET", f"/api/mp/cobros/{c['id']}")["estado"], "DEVUELTO")

    def preparar_webhook(self, monto=4500, venta="venta-xyz-00000000001", por_entorno=False):
        secreto = "clave-secreta-del-webhook-1234567890"
        if por_entorno:
            os.environ["MP_WEBHOOK_SECRET"] = secreto
            self.addCleanup(os.environ.pop, "MP_WEBHOOK_SECRET", None)
        else:
            self.admin.ok("PUT", "/api/mp/config", {"webhook_secreto": secreto})
        c = self.vend.ok("POST", "/api/mp/cobros", {"medio_id": self.medios["Débito"], "monto": monto, "venta_uuid": venta})
        return secreto, c, self.mp_orden(c)

    def estado_cobro(self, c):
        """Lee el estado guardado (sin consultar a Mercado Pago, que en algunas pruebas está caído)."""
        db = app.conectar(self.srv.db_path)
        try:
            return db.execute("SELECT estado FROM mp_cobros WHERE id=?", (c["id"],)).fetchone()[0]
        finally:
            db.close()

    def test_webhook_clave_de_entorno_y_duplicados(self):
        secreto, c, oid = self.preparar_webhook(por_entorno=True)
        self.assertTrue(self.admin.ok("GET", "/api/mp/config")["webhook_desde_entorno"])
        self.mp.ordenes[oid].update(status="processed", detalle="accredited")
        codigo, r = self.webhook(oid, secreto, notif_id="aviso-1", con_respuesta=True)
        self.assertEqual((codigo, r.get("duplicado")), (200, None))
        self.esperar_evento("PROCESADO")
        consultas = self.mp.consultas
        # Mercado Pago reintenta el MISMO aviso (mismo id, otro x-request-id): 200 sin volver a procesarlo
        codigo, r = self.webhook(oid, secreto, notif_id="aviso-1", request_id="req-reintento", con_respuesta=True)
        self.assertEqual((codigo, r.get("duplicado")), (200, True))
        time.sleep(0.3)
        self.assertEqual(len(self.eventos()), 1)
        self.assertEqual(self.mp.consultas, consultas)  # no se reconsulto la orden
        self.assertEqual(self.estado_cobro(c), "APROBADO")
        # con la clave del entorno, una firma hecha con otra clave no pasa
        self.assertEqual(self.webhook(oid, "clave-guardada-que-no-es-la-del-entorno", notif_id="aviso-2"), 401)

    def test_webhook_se_guarda_antes_de_responder(self):
        secreto, c, oid = self.preparar_webhook()
        self.mp.ordenes[oid].update(status="processed", detalle="accredited")
        self.mp.orden_caida = True  # Mercado Pago no responde la consulta de la orden
        self.assertEqual(self.webhook(oid, secreto, notif_id="aviso-caida"), 200)
        self.assertEqual(len(self.eventos()), 1)  # ya estaba guardado al recibir el 200
        for _ in range(100):  # se espera el primer intento de proceso (falla: Mercado Pago no responde)
            ev = self.eventos()[0]
            if ev["intentos"] >= 1 and ev["estado"] == "PENDIENTE":
                break
            time.sleep(0.05)
        self.assertEqual((ev["estado"], ev["intentos"], ev["orden_id"], ev["accion"]), ("PENDIENTE", 1, oid, "order.processed"))
        self.assertIn("500", ev["detalle"])
        self.assertEqual(self.estado_cobro(c), "ENVIADO")  # sin verificar la orden, no se marca pagado
        # el respaldo del sincronizador lo reintenta cuando Mercado Pago vuelve
        self.mp.orden_caida = False
        app.procesar_eventos_mp_pendientes(self.srv.db_path)
        self.assertEqual(self.eventos()[-1]["estado"], "PROCESADO")
        self.assertEqual(self.estado_cobro(c), "APROBADO")

    def test_webhook_no_aprueba_orden_que_no_calza(self):
        secreto, c, oid = self.preparar_webhook(monto=4500)
        # el cuerpo del aviso dice "processed" pero Mercado Pago dice que sigue en la maquina: manda la consulta
        self.mp.ordenes[oid].update(status="at_terminal")
        self.assertEqual(self.webhook(oid, secreto, notif_id="aviso-a"), 200)
        self.esperar_evento("PROCESADO")
        self.assertEqual(self.estado_cobro(c), "EN_MAQUINA")
        # la orden aprobada trae otro monto: el cobro queda en error, nunca aprobado
        self.mp.ordenes[oid].update(status="processed", detalle="accredited", monto_falso="100")
        self.assertEqual(self.webhook(oid, secreto, notif_id="aviso-b"), 200)
        self.esperar_evento("PROCESADO", n=1)
        r = self.vend.ok("GET", f"/api/mp/cobros/{c['id']}")
        self.assertEqual(r["estado"], "ERROR")
        self.assertIn("monto", r["detalle"])
        # y no se puede usar en una venta
        self.assertEqual(self.vend.post("/api/pedidos", {"uuid": "venta-xyz-00000000001", "items": [{"producto_id": self.torta["id"], "cantidad": 1}],
                                                          "pagos": [{"medio_id": self.medios["Débito"], "monto": 4500, "mp_cobro_id": c["id"]}]})[0], 400)

    def test_webhook_orden_desconocida_o_sin_id(self):
        secreto, c, oid = self.preparar_webhook()
        consultas = self.mp.consultas
        self.assertEqual(self.webhook("ORD999999999", secreto, notif_id="aviso-x"), 200)  # orden de otro sistema
        self.assertEqual(self.esperar_evento("IGNORADO")["detalle"], "la orden no corresponde a ningún cobro de este POS")
        self.assertEqual(self.mp.consultas, consultas)
        self.assertEqual(self.webhook("", secreto, notif_id="aviso-y"), 200)  # aviso sin data.id: se guarda e ignora
        self.assertEqual(self.esperar_evento("IGNORADO", n=1)["detalle"], "aviso sin id de orden")
        self.assertEqual(self.estado_cobro(c), "ENVIADO")

    def test_no_cobra_dos_veces(self):
        datos = {"medio_id": self.medios["Débito"], "monto": 4500, "venta_uuid": "0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0"}
        c1 = self.vend.ok("POST", "/api/mp/cobros", datos)
        c2 = self.vend.ok("POST", "/api/mp/cobros", datos)  # doble clic / reintento tras un corte
        self.assertEqual(c2["id"], c1["id"])
        self.assertTrue(c2.get("repetido"))
        self.assertEqual(len(self.mp.ordenes), 1)
        ref = self.mp.ordenes[self.mp_orden(c1)]["cuerpo"]["external_reference"]
        self.assertTrue(ref.startswith("POS-") and "0f1e2d3c4b5a69788796" in ref and len(ref) <= 64)
        # otra venta mientras la maquina tiene un cobro en curso: no se envia
        codigo, r = self.vend.post("/api/mp/cobros", dict(datos, venta_uuid="otra-venta"))
        self.assertEqual(codigo, 409)
        self.assertIn("otro cobro en curso", r["error"])
        # ya aprobado y sin usar: el reintento devuelve el mismo cobro, no crea otra orden
        self.mp.ordenes[self.mp_orden(c1)].update(status="processed", detalle="accredited")
        c3 = self.vend.ok("POST", "/api/mp/cobros", datos)
        self.assertEqual((c3["id"], c3["estado"]), (c1["id"], "APROBADO"))
        self.assertEqual(len(self.mp.ordenes), 1)
        # la maquina ya esta libre para otra venta
        self.vend.ok("POST", "/api/mp/cobros", dict(datos, venta_uuid="otra-venta"))
        self.assertEqual(len(self.mp.ordenes), 2)

    def test_venta_sin_conexion_con_maquina_queda_para_revisar(self):
        items = [{"producto_id": self.torta["id"], "cantidad": 2, "precio": 4500, "nombre": "Torta mil hojas"},
                 {"producto_id": self.cafe["id"], "cantidad": 1, "precio": 2200, "nombre": "Café con leche"}]
        v = self.vend.ok("POST", "/api/pedidos", {"items": items, "pagos": self.pagar(11200), "uuid": "0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0",
                                                  "offline": True, "numero_provisorio": "K-1"})
        self.assertIn("sin comprobar con la máquina", v["revisar"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
