#!/usr/bin/env node
'use strict';

require('dotenv').config({ path: require('path').resolve(__dirname, '..', '.env') });
if (!String(process.env.NODOS_PUBLIC_BASE_URL || '').trim()) {
    process.env.NODOS_PUBLIC_BASE_URL = 'https://tienda.lamdaser.com';
}

const assert = require('assert');
const http = require('http');
const express = require('express');
const crypto = require('crypto');
const path = require('path');
const puppeteer = require('puppeteer');

const db = require('../src/produccion/config/database');
const nodosService = require('../src/produccion/services/nodosBarrialesService');
const nodosRoutes = require('../src/produccion/routes/nodosBarrialesRoutes');

function logOk(msg) {
    console.log(`✅ [PRE-LANZ] ${msg}`);
}

function logInfo(msg) {
    console.log(`ℹ️ [PRE-LANZ] ${msg}`);
}

async function fetchJson(url, options = {}) {
    const u = new URL(url);
    return new Promise((resolve, reject) => {
        const method = String(options.method || 'GET').toUpperCase();
        const headers = { ...(options.headers || {}) };
        const bodyStr = options.body !== undefined && options.body !== null ? String(options.body) : null;
        if (bodyStr && !headers['Content-Length'] && !headers['content-length']) {
            headers['Content-Length'] = Buffer.byteLength(bodyStr, 'utf8');
        }
        const req = http.request({
            hostname: u.hostname,
            port: u.port ? Number(u.port) : 80,
            path: u.pathname + u.search,
            method,
            headers
        }, (res) => {
            const chunks = [];
            res.on('data', c => chunks.push(c));
            res.on('end', () => {
                const text = Buffer.concat(chunks).toString('utf8');
                let json = null;
                try { json = JSON.parse(text); } catch (_) { json = { raw: text }; }
                resolve({ status: res.statusCode || 0, ok: res.statusCode >= 200 && res.statusCode < 300, data: json });
            });
        });
        req.on('error', reject);
        if (bodyStr) req.write(bodyStr);
        req.end();
    });
}

async function limpiarSinteticos(tracker) {
    if (!tracker) return;
    const pedIds = Array.from(tracker.pedidoIds || []).filter(n => Number(n) > 0);
    const vecIds = Array.from(tracker.vecinoIds || []).filter(n => Number(n) > 0);
    if (pedIds.length > 0) {
        await db.query('DELETE FROM public.nodos_pedidos_envios_postales WHERE pedido_id = ANY($1::int[])', [pedIds]).catch(() => {});
        await db.query('DELETE FROM public.nodos_pedidos_eventos_tracking WHERE pedido_id = ANY($1::int[])', [pedIds]).catch(() => {});
        await db.query('DELETE FROM public.nodos_pedidos_items WHERE pedido_id = ANY($1::int[])', [pedIds]).catch(() => {});
        await db.query('DELETE FROM public.nodos_vecinos_movimientos_cc WHERE pedido_id = ANY($1::int[])', [pedIds]).catch(() => {});
        await db.query('DELETE FROM public.nodos_pedidos_vecinos WHERE id = ANY($1::int[])', [pedIds]).catch(() => {});
    }
    if (vecIds.length > 0) {
        await db.query('DELETE FROM public.nodos_vecinos_movimientos_cc WHERE vecino_id = ANY($1::int[])', [vecIds]).catch(() => {});
        await db.query('DELETE FROM public.nodos_vecinos WHERE id = ANY($1::int[])', [vecIds]).catch(() => {});
    }
}

async function main() {
    let server = null;
    let paraisoOrig = null;
    const tracker = {
        pedidoIds: new Set(),
        vecinoIds: new Set()
    };

    try {
        const pRes = await db.query(
            `SELECT id, slug, gestor_token, gestor_usuario, gestor_password_hash, gestor_sesion_version
             FROM public.nodos_maestro
             WHERE slug = 'paraiso'
             LIMIT 1`
        );
        assert.strictEqual(pRes.rows.length, 1, 'Debe existir el nodo paraiso en etiquetas_pruebas');
        paraisoOrig = pRes.rows[0];

        const adminRes = await db.query(
            `SELECT id, usuario, contraseña
             FROM public.usuarios
             WHERE rol_id = 1 AND COALESCE(activo, true) = true
             ORDER BY id ASC
             LIMIT 1`
        );
        assert.strictEqual(adminRes.rows.length, 1, 'Debe existir al menos 1 usuario Superadmin (rol_id = 1) en etiquetas_pruebas');
        const adminRow = adminRes.rows[0];

        const ofertasRes = await db.query(
            `SELECT nm.slug, og.id AS oferta_id, og.articulo_catalogo_id, og.precio_venta_vecino
             FROM public.nodos_ofertas_gestor og
             JOIN public.nodos_maestro nm ON nm.id = og.nodo_id
             WHERE nm.slug IN ('paraiso', 'manso', 'moro')
               AND og.publicado_tienda = true
               AND og.habilitado_lamda = true
             ORDER BY nm.id, og.id`
        );
        const ofertasPorSlug = new Map();
        for (const r of ofertasRes.rows) {
            if (!ofertasPorSlug.has(r.slug)) ofertasPorSlug.set(r.slug, []);
            ofertasPorSlug.get(r.slug).push(r);
        }
        assert.ok((ofertasPorSlug.get('paraiso') || []).length >= 1, 'paraiso necesita >=1 oferta activa');
        assert.ok((ofertasPorSlug.get('manso') || []).length >= 2, 'manso necesita >=2 ofertas activas');
        assert.ok((ofertasPorSlug.get('moro') || []).length >= 1, 'moro necesita >=1 oferta activa');

        // Levantar router Express efímero en memoria
        const app = express();
        app.use(express.json({ limit: '5mb' }));
        app.use('/api/produccion/nodos', nodosRoutes);
        app.use(express.static(path.join(__dirname, '..', 'src', 'produccion')));
        app.get(['/tienda/:slug', '/tienda/:slug/mi-cuenta/:token', '/seguimiento/:token'], (_req, res) => {
            res.sendFile(path.join(__dirname, '..', 'src', 'produccion', 'pages', 'nodo-tienda-vecino.html'));
        });
        await new Promise((resolve) => {
            server = app.listen(0, '127.0.0.1', resolve);
        });
        const port = server.address().port;
        const baseUrl = `http://127.0.0.1:${port}/api/produccion/nodos`;
        const publicHeaders = { Host: 'tienda.lamdaser.com', 'Content-Type': 'application/json' };

        logInfo(`Servidor de prueba montado en 127.0.0.1:${port}`);

        // =====================================================================
        // FRENTE 1: Auth Multi-Dispositivo + Superadmin + QR + Bloqueo Público
        // =====================================================================
        const tempUsuario = 'matias.test.' + crypto.randomBytes(2).toString('hex');
        const tempPass1 = 'ClaveLab!' + crypto.randomBytes(3).toString('hex');
        const tempPass2 = 'NuevaLab!' + crypto.randomBytes(3).toString('hex');

        // 1A) Configuración desde host público debe bloquearse con 403
        const blkRes = await fetchJson(`${baseUrl}/maestro/paraiso/credenciales-gestor`, {
            method: 'PUT',
            headers: publicHeaders,
            body: JSON.stringify({ gestor_usuario: tempUsuario, password_nueva: tempPass1 })
        });
        assert.strictEqual(blkRes.status, 403, `PUT credenciales desde host público debe dar 403 (dio ${blkRes.status})`);

        // 1B) Configuración desde host interno LAMDA
        const cfgRes = await fetchJson(`${baseUrl}/maestro/paraiso/credenciales-gestor`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ gestor_usuario: tempUsuario, password_nueva: tempPass1 })
        });
        assert.strictEqual(cfgRes.status, 200);
        assert.strictEqual(cfgRes.data.ok, true);
        assert.strictEqual(cfgRes.data.gestor_usuario, tempUsuario);
        assert.strictEqual(cfgRes.data.tiene_password_gestor, true);

        // 1C) Verificar que GET /accesos-qr no filtre el hash
        const qrRes = await fetchJson(`${baseUrl}/accesos-qr/nodo/paraiso`);
        assert.strictEqual(qrRes.status, 200);
        assert.strictEqual(qrRes.data.nodo?.gestor_usuario, tempUsuario);
        assert.strictEqual(qrRes.data.nodo?.tiene_password_gestor, true);
        assert.strictEqual(qrRes.data.nodo?.gestor_password_hash, undefined, 'Nunca debe exponer gestor_password_hash');

        // 1D) Dos sesiones simultáneas del mismo usuario de nodo (ej. Matías + esposa)
        const loginDev1 = await fetchJson(`${baseUrl}/gestor/paraiso/login`, {
            method: 'POST',
            headers: publicHeaders,
            body: JSON.stringify({ usuario: tempUsuario, password: tempPass1 })
        });
        await new Promise(r => setTimeout(r, 1100)); // iat distinto
        const loginDev2 = await fetchJson(`${baseUrl}/gestor/paraiso/login`, {
            method: 'POST',
            headers: publicHeaders,
            body: JSON.stringify({ usuario: tempUsuario, password: tempPass1 })
        });
        assert.strictEqual(loginDev1.status, 200);
        assert.strictEqual(loginDev2.status, 200);
        assert.strictEqual(loginDev1.data.es_superadmin, false);
        assert.notStrictEqual(loginDev1.data.token, loginDev2.data.token, 'Dos logins deben emitir tokens independientes');

        for (const [idx, tok] of [loginDev1.data.token, loginDev2.data.token].entries()) {
            const pGet = await fetchJson(`${baseUrl}/portal/paraiso?vista=gestor`, {
                headers: { Host: 'tienda.lamdaser.com', 'X-Nodo-Gestor-Token': tok, 'X-Nodo-Context-Slug': 'paraiso' }
            });
            assert.strictEqual(pGet.status, 200, `Dispositivo ${idx + 1} debe abrir /portal/paraiso`);
            assert.strictEqual(pGet.data.sesion_gestor?.usuario, tempUsuario);

            const lGet = await fetchJson(`${baseUrl}/liquidacion/tablero?nodo_slug=paraiso`, {
                headers: { Host: 'tienda.lamdaser.com', 'X-Nodo-Gestor-Token': tok, 'X-Nodo-Context-Slug': 'paraiso' }
            });
            assert.strictEqual(lGet.status, 200, `Dispositivo ${idx + 1} debe leer /liquidacion/tablero`);

            const wrongNode = await fetchJson(`${baseUrl}/portal/manso?vista=gestor`, {
                headers: { Host: 'tienda.lamdaser.com', 'X-Nodo-Gestor-Token': tok, 'X-Nodo-Context-Slug': 'manso' }
            });
            assert.strictEqual(wrongNode.status, 403, 'Token de paraiso no debe abrir manso');
        }

        // 1E) Cambio de clave / revocar sesiones invalida ambos JWT previos
        const revRes = await fetchJson(`${baseUrl}/maestro/paraiso/credenciales-gestor`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ gestor_usuario: tempUsuario, password_nueva: tempPass2, revocar_sesiones: true })
        });
        assert.strictEqual(revRes.status, 200);
        assert.ok(Number(revRes.data.gestor_sesion_version) > Number(cfgRes.data.gestor_sesion_version));

        for (const tok of [loginDev1.data.token, loginDev2.data.token]) {
            const staleGet = await fetchJson(`${baseUrl}/portal/paraiso?vista=gestor`, {
                headers: { Host: 'tienda.lamdaser.com', 'X-Nodo-Gestor-Token': tok }
            });
            assert.strictEqual(staleGet.status, 403, 'Tokens previos deben quedar revocados');
        }
        const reLogin = await fetchJson(`${baseUrl}/gestor/paraiso/login`, {
            method: 'POST',
            headers: publicHeaders,
            body: JSON.stringify({ usuario: tempUsuario, password: tempPass2 })
        });
        assert.strictEqual(reLogin.status, 200, 'Nueva clave debe permitir login inmediato');

        // 1F) Superadmin LAMDA transversal (rol_id = 1) entra en paraiso, manso y moro
        const saLogin = await fetchJson(`${baseUrl}/gestor/paraiso/login`, {
            method: 'POST',
            headers: publicHeaders,
            body: JSON.stringify({ usuario: adminRow.usuario, password: adminRow.contraseña })
        });
        assert.strictEqual(saLogin.status, 200, 'Superadmin LAMDA debe autenticar en /gestor/:slug/login');
        assert.strictEqual(saLogin.data.es_superadmin, true);
        const saTok = saLogin.data.token;

        for (const slugTarget of ['paraiso', 'manso', 'moro']) {
            const saPortal = await fetchJson(`${baseUrl}/portal/${slugTarget}?vista=gestor`, {
                headers: { Host: 'tienda.lamdaser.com', 'X-Nodo-Gestor-Token': saTok, 'X-Nodo-Context-Slug': slugTarget }
            });
            assert.strictEqual(saPortal.status, 200, `Superadmin debe acceder a ${slugTarget}`);
            assert.strictEqual(saPortal.data.sesion_gestor?.es_superadmin, true);

            const saLiq = await fetchJson(`${baseUrl}/liquidacion/tablero?nodo_slug=${slugTarget}`, {
                headers: { Host: 'tienda.lamdaser.com', 'X-Nodo-Gestor-Token': saTok, 'X-Nodo-Context-Slug': slugTarget }
            });
            assert.strictEqual(saLiq.status, 200, `Superadmin debe acceder a liquidacion/tablero de ${slugTarget}`);
        }

        // 1G) Retrocompatibilidad QR gestor_token clásico
        const qrAccessRes = await fetchJson(`${baseUrl}/portal/paraiso?vista=gestor`, {
            headers: { Host: 'tienda.lamdaser.com', 'X-Nodo-Gestor-Token': paraisoOrig.gestor_token }
        });
        assert.strictEqual(qrAccessRes.status, 200, 'QR gestor_token clásico debe seguir funcionando');
        logOk('Frente 1 verificado: sesiones simultáneas, revocación, Superadmin LAMDA transversal, bloqueo host público y QR clásico.');

        // =====================================================================
        // FRENTE 2: Libreta Multi-Domicilio en Paraíso + Arquetipo Retiro Moro
        // =====================================================================
        const telTestBarrial = '2219988771';
        const ofertaParaiso = ofertasPorSlug.get('paraiso')[0];
        const domCasa = {
            id: 'dom_casa_test',
            ambito: 'BARRIAL',
            etiqueta: 'Casa',
            es_default: true,
            tipo_domicilio: 'CASA',
            domicilio_calle: 'Calle 14',
            domicilio_altura: '1234',
            domicilio_sin_numero: false,
            domicilio_entrecalles: '50 y 51',
            domicilio_referencia: 'Portón blanco',
            latitud: -34.9181123,
            longitud: -57.9522123,
            gps_origen: 'VECINO_PIN_MAPA'
        };
        const domTrabajo = {
            id: 'dom_trabajo_test',
            ambito: 'BARRIAL',
            etiqueta: 'Trabajo',
            es_default: false,
            tipo_domicilio: 'LOCAL',
            domicilio_calle: 'Av. 7',
            domicilio_altura: '880',
            domicilio_sin_numero: false,
            domicilio_piso_depto: 'Oficina 2',
            domicilio_entrecalles: '49 y 50',
            domicilio_referencia: 'Vidriera',
            latitud: -34.9144556,
            longitud: -57.9499111,
            gps_origen: 'VECINO_GPS'
        };

        const pedParaisoRes = await fetchJson(`${baseUrl}/tienda/paraiso/pedido`, {
            method: 'POST',
            headers: publicHeaders,
            body: JSON.stringify({
                vecino_nombre: 'Vecino Libreta Test',
                vecino_telefono: telTestBarrial,
                modalidad_entrega: 'ENVIO_BARRIAL',
                medio_pago: 'TRANSFERENCIA',
                tipo_domicilio: 'CASA',
                domicilio_calle: domCasa.domicilio_calle,
                domicilio_altura: domCasa.domicilio_altura,
                domicilio_sin_numero: false,
                domicilio_entrecalles: domCasa.domicilio_entrecalles,
                domicilio_referencia: domCasa.domicilio_referencia,
                latitud: domCasa.latitud,
                longitud: domCasa.longitud,
                gps_origen: domCasa.gps_origen,
                domicilios_guardados: [domCasa, domTrabajo],
                items: [{ oferta_id: ofertaParaiso.oferta_id, cantidad: 1 }]
            })
        });
        assert.strictEqual(pedParaisoRes.status, 200, `Pedido barrial test falló: ${JSON.stringify(pedParaisoRes.data)}`);
        const pedParaiso = pedParaisoRes.data.pedido;
        tracker.pedidoIds.add(pedParaiso.id);
        tracker.vecinoIds.add(pedParaiso.vecino_id);
        assert.strictEqual(Array.isArray(pedParaiso.domicilios_guardados), true);
        assert.strictEqual(pedParaiso.domicilios_guardados.length, 2, 'Deben persistirse 2 domicilios guardados');

        // Cambiar predeterminado a Trabajo vía PUT .../domicilios desde dominio público
        const domActualizados = [
            { ...domCasa, es_default: false },
            { ...domTrabajo, es_default: true }
        ];
        const putDomRes = await fetchJson(`${baseUrl}/tienda/paraiso/mi-cuenta/${encodeURIComponent(pedParaiso.portal_token)}/domicilios`, {
            method: 'PUT',
            headers: publicHeaders,
            body: JSON.stringify({ domicilios_guardados: domActualizados })
        });
        assert.strictEqual(putDomRes.status, 200, `PUT domicilios falló: ${JSON.stringify(putDomRes.data)}`);
        assert.strictEqual(putDomRes.data.ok, true);
        assert.strictEqual(Array.isArray(putDomRes.data.domicilios_guardados), true, 'Respuesta PUT domicilios no debe estar doblemente envuelta');
        assert.strictEqual(putDomRes.data.domicilios_guardados.find(d => d.id === 'dom_trabajo_test')?.es_default, true);

        const vecDbPost = (await db.query(
            `SELECT domicilio_calle, domicilio_altura, latitud::numeric AS lat, longitud::numeric AS lng, domicilios_guardados
             FROM public.nodos_vecinos
             WHERE id = $1::int`,
            [pedParaiso.vecino_id]
        )).rows[0];
        assert.strictEqual(vecDbPost.domicilio_calle, 'Av. 7', 'Columna clásica domicilio_calle debe espejar el nuevo predeterminado');
        assert.strictEqual(vecDbPost.domicilio_altura, '880');
        assert.ok(Math.abs(Number(vecDbPost.lat) - domTrabajo.latitud) < 0.0001, 'Latitud debe espejar pin propio de Trabajo');

        // Arquetipo RETIRO (Moro) sin domicilio ni GPS
        const ofertaMoro = ofertasPorSlug.get('moro')[0];
        const pedMoroRes = await fetchJson(`${baseUrl}/tienda/moro/pedido`, {
            method: 'POST',
            headers: publicHeaders,
            body: JSON.stringify({
                vecino_nombre: 'Vecino Retiro Moro Test',
                vecino_telefono: '2219988772',
                modalidad_entrega: 'RETIRO_NODO',
                medio_pago: 'TRANSFERENCIA',
                items: [{ oferta_id: ofertaMoro.oferta_id, cantidad: 1 }]
            })
        });
        assert.strictEqual(pedMoroRes.status, 200, `Pedido retiro moro falló: ${JSON.stringify(pedMoroRes.data)}`);
        tracker.pedidoIds.add(pedMoroRes.data.pedido.id);
        tracker.vecinoIds.add(pedMoroRes.data.pedido.vecino_id);
        assert.strictEqual(pedMoroRes.data.pedido.modalidad_entrega, 'RETIRO_NODO');
        logOk('Frente 2 verificado: libreta multi-domicilio con espejo automático y arquetipo retiro (moro) limpio.');

        // =====================================================================
        // FRENTES 4 & 5: Manso Real NB-1001 (SOLO LECTURA) + Edición/Bloqueo Postal
        // =====================================================================
        const waMansoRes = await fetchJson(`${baseUrl}/tienda/manso/seguimiento-whatsapp`, {
            method: 'POST',
            headers: publicHeaders,
            body: JSON.stringify({ telefono: '2216615746' })
        });
        assert.strictEqual(waMansoRes.status, 200, `Consulta WA manso falló: ${JSON.stringify(waMansoRes.data)}`);
        const todosManso = waMansoRes.data.pedidos_todos || [];
        const nb1001 = todosManso.find(x => x.pedido?.codigo_pedido === 'NB-1001');
        assert.ok(nb1001, 'Debe encontrar pedido real NB-1001 en seguimiento WA de manso');
        assert.ok(Array.isArray(nb1001.seguimiento?.pasos) && nb1001.seguimiento.pasos.length >= 5, 'Manso postal debe devolver arreglo dinámico de pasos');
        assert.strictEqual(Number(nb1001.seguimiento?.total_pasos), nb1001.seguimiento.pasos.length, 'total_pasos debe coincidir exactamente con pasos.length');
        assert.strictEqual(nb1001.seguimiento?.anulado, false);
        assert.strictEqual(nb1001.pedido?.capacidades_gestion?.vecino?.puede_editar, true, 'NB-1001 en Paso 1 debe permitir Modificar');
        assert.strictEqual(nb1001.pedido?.capacidades_gestion?.vecino?.puede_cancelar, true, 'NB-1001 en Paso 1 debe permitir Cancelar');
        assert.ok(Array.isArray(nb1001.items) && nb1001.items.length > 0 && Number(nb1001.items[0].articulo_catalogo_id) > 0, 'Items WA deben incluir articulo_catalogo_id para edición');

        // Pedido sintético postal en manso para validar recálculo de envío/peso y bloqueo por tracking
        const ofertasManso = ofertasPorSlug.get('manso');
        const pedMansoRes = await fetchJson(`${baseUrl}/tienda/manso/pedido`, {
            method: 'POST',
            headers: publicHeaders,
            body: JSON.stringify({
                vecino_nombre: 'Cliente Postal Test',
                vecino_telefono: '2219988773',
                vecino_email: 'postal.test@example.com',
                destinatario_dni: '33111222',
                modalidad_entrega: 'PAQUETERIA_DOMICILIO',
                medio_pago: 'TRANSFERENCIA',
                postal: {
                    operador_postal: 'CORREO_ARGENTINO',
                    modalidad_postal: 'DOMICILIO',
                    cp_destino: '1900',
                    provincia_codigo: 'AR-B',
                    provincia_nombre: 'Buenos Aires',
                    localidad_nombre: 'La Plata',
                    calle: 'Calle 12',
                    altura: '750',
                    sin_numero: false
                },
                items: [{ oferta_id: ofertasManso[0].oferta_id, cantidad: 1 }]
            })
        });
        assert.strictEqual(pedMansoRes.status, 200, `Pedido postal sintético falló: ${JSON.stringify(pedMansoRes.data)}`);
        const pedManso = pedMansoRes.data.pedido;
        tracker.pedidoIds.add(pedManso.id);
        tracker.vecinoIds.add(pedManso.vecino_id);

        const envAntes = (await db.query(
            `SELECT peso_gramos, valor_declarado, costo_envio_cliente FROM public.nodos_pedidos_envios_postales WHERE pedido_id = $1::int`,
            [pedManso.id]
        )).rows[0];
        assert.ok(envAntes, 'Debe haberse creado fila en nodos_pedidos_envios_postales');

        // Editar agregando unidades/productos -> debe recalcular peso_gramos, valor_declarado y total
        const editMansoRes = await fetchJson(`${baseUrl}/tienda/manso/pedidos/${encodeURIComponent(pedManso.tracking_token)}/editar`, {
            method: 'PUT',
            headers: publicHeaders,
            body: JSON.stringify({
                tracking_token: pedManso.tracking_token,
                items: [
                    { oferta_id: ofertasManso[0].oferta_id, cantidad: 3 },
                    { oferta_id: ofertasManso[1].oferta_id, cantidad: 2 }
                ]
            })
        });
        assert.strictEqual(editMansoRes.status, 200, `Edición postal falló: ${JSON.stringify(editMansoRes.data)}`);

        const envDespues = (await db.query(
            `SELECT peso_gramos, valor_declarado, costo_envio_cliente FROM public.nodos_pedidos_envios_postales WHERE pedido_id = $1::int`,
            [pedManso.id]
        )).rows[0];
        assert.ok(Number(envDespues.peso_gramos) > Number(envAntes.peso_gramos), `peso_gramos debe crecer tras editar (${envAntes.peso_gramos} -> ${envDespues.peso_gramos})`);
        assert.ok(Number(envDespues.valor_declarado) > Number(envAntes.valor_declarado), `valor_declarado debe crecer tras editar`);

        // Simular despacho postal con numero_tracking -> debe bloquear edición y anulación
        await db.query(
            `UPDATE public.nodos_pedidos_envios_postales
             SET numero_tracking = 'TEST-CARRIER-999', estado_envio = 'DESPACHADO'
             WHERE pedido_id = $1::int`,
            [pedManso.id]
        );
        const segBloqueadoRes = await fetchJson(`${baseUrl}/tienda/manso/seguimiento/${encodeURIComponent(pedManso.tracking_token)}`, {
            headers: { Host: 'tienda.lamdaser.com' }
        });
        assert.strictEqual(segBloqueadoRes.status, 200);
        assert.strictEqual(segBloqueadoRes.data.pedido?.capacidades_gestion?.vecino?.puede_editar, false, 'Tracking despachado debe bloquear Modificar');
        assert.strictEqual(segBloqueadoRes.data.pedido?.capacidades_gestion?.vecino?.puede_cancelar, false, 'Tracking despachado debe bloquear Cancelar');

        const editBloqueadoRes = await fetchJson(`${baseUrl}/tienda/manso/pedidos/${encodeURIComponent(pedManso.tracking_token)}/editar`, {
            method: 'PUT',
            headers: publicHeaders,
            body: JSON.stringify({
                tracking_token: pedManso.tracking_token,
                items: [{ oferta_id: ofertasManso[0].oferta_id, cantidad: 1 }]
            })
        });
        assert.ok(editBloqueadoRes.status >= 400 && editBloqueadoRes.status < 500, 'Backend debe rechazar edición tras despacho postal');
        logOk(`Frentes 4 y 5 verificados: NB-1001 intacto (${nb1001.seguimiento.total_pasos} pasos dinámicos + Modificar/Cancelar por WA), recálculo postal y bloqueo tras despacho.`);

        // =====================================================================
        // FRENTE 6: Resiliencia Cancelación y Edición por WhatsApp + Token + E2E
        // =====================================================================
        const telWaResil = '2219988774';
        const pedWaApiRes = await fetchJson(`${baseUrl}/tienda/manso/pedido`, {
            method: 'POST',
            headers: publicHeaders,
            body: JSON.stringify({
                vecino_nombre: 'Vecino WA Cancel Test',
                vecino_telefono: telWaResil,
                vecino_email: 'wa.resil@example.com',
                destinatario_dni: '34123456',
                modalidad_entrega: 'PAQUETERIA_DOMICILIO',
                medio_pago: 'TRANSFERENCIA',
                postal: {
                    operador_postal: 'CORREO_ARGENTINO',
                    modalidad_postal: 'DOMICILIO',
                    cp_destino: '1900',
                    provincia_codigo: 'AR-B',
                    provincia_nombre: 'Buenos Aires',
                    localidad_nombre: 'La Plata',
                    calle: 'Calle 50',
                    altura: '910',
                    sin_numero: false
                },
                items: [{ oferta_id: ofertasManso[0].oferta_id, cantidad: 1 }]
            })
        });
        assert.strictEqual(pedWaApiRes.status, 200, `Pedido WA resil falló: ${JSON.stringify(pedWaApiRes.data)}`);
        const pedWaApi = pedWaApiRes.data.pedido;
        tracker.pedidoIds.add(pedWaApi.id);
        tracker.vecinoIds.add(pedWaApi.vecino_id);

        // 6A) Editar entrando solo por WhatsApp (tracking_token: null, solo telefono + codigo_pedido)
        const editSoloWaRes = await fetchJson(`${baseUrl}/tienda/manso/pedidos/${encodeURIComponent(pedWaApi.codigo_pedido)}/editar`, {
            method: 'PUT',
            headers: publicHeaders,
            body: JSON.stringify({
                tracking_token: null,
                telefono: telWaResil,
                items: [{ oferta_id: ofertasManso[0].oferta_id, cantidad: 2 }]
            })
        });
        assert.strictEqual(editSoloWaRes.status, 200, `Edición por solo WhatsApp falló: ${JSON.stringify(editSoloWaRes.data)}`);
        const postEditWaSeg = await fetchJson(`${baseUrl}/tienda/manso/seguimiento-whatsapp`, {
            method: 'POST',
            headers: publicHeaders,
            body: JSON.stringify({ telefono: telWaResil, codigo_pedido: pedWaApi.codigo_pedido })
        });
        assert.strictEqual(postEditWaSeg.status, 200);
        assert.strictEqual(Number(postEditWaSeg.data.pedido_especifico?.items?.[0]?.cantidad || 0), 2, 'Edición por WA debe reflejar cantidad=2');

        // 6B) Cancelar único pedido entrando solo por WhatsApp (tracking_token: null)
        const cancelSoloWaRes = await fetchJson(`${baseUrl}/tienda/manso/pedidos/${encodeURIComponent(pedWaApi.codigo_pedido)}/cancelar`, {
            method: 'POST',
            headers: publicHeaders,
            body: JSON.stringify({
                tracking_token: null,
                telefono: telWaResil,
                motivo: 'Cancelado test por WA'
            })
        });
        assert.strictEqual(cancelSoloWaRes.status, 200, `Cancelación por solo WhatsApp falló: ${JSON.stringify(cancelSoloWaRes.data)}`);
        assert.strictEqual(cancelSoloWaRes.data.codigo_pedido, pedWaApi.codigo_pedido);

        const rowCancelDb = (await db.query(
            `SELECT npv.estado_operativo, npep.estado_envio
             FROM public.nodos_pedidos_vecinos npv
             LEFT JOIN public.nodos_pedidos_envios_postales npep ON npep.pedido_id = npv.id
             WHERE npv.id = $1::int`,
            [pedWaApi.id]
        )).rows[0];
        assert.strictEqual(rowCancelDb.estado_operativo, 'ANULADO', 'Pedido cancelado debe quedar ANULADO');
        assert.strictEqual(rowCancelDb.estado_envio, 'CANCELADO', 'Fila postal debe quedar en estado_envio = CANCELADO');

        // Sin codigo_pedido -> excluye anulados del listado general (400)
        const lookupSinCodPostCancel = await fetchJson(`${baseUrl}/tienda/manso/seguimiento-whatsapp`, {
            method: 'POST',
            headers: publicHeaders,
            body: JSON.stringify({ telefono: telWaResil })
        });
        assert.strictEqual(lookupSinCodPostCancel.status, 400, 'Listado general WA sin código debe seguir excluyendo pedidos ANULADOS');

        // Con codigo_pedido explícito -> devuelve pedido_especifico anulado (200)
        const lookupConCodPostCancel = await fetchJson(`${baseUrl}/tienda/manso/seguimiento-whatsapp`, {
            method: 'POST',
            headers: publicHeaders,
            body: JSON.stringify({ telefono: telWaResil, codigo_pedido: pedWaApi.codigo_pedido })
        });
        assert.strictEqual(lookupConCodPostCancel.status, 200, 'Consulta puntual WA con codigo_pedido debe devolver pedido_especifico anulado');
        assert.strictEqual(lookupConCodPostCancel.data.pedido_especifico?.seguimiento?.anulado, true);
        assert.strictEqual(lookupConCodPostCancel.data.pedidos_en_transito?.length, 0);

        // 6C) Cancelación por tracking_token directo en Paraíso
        const pedTokParRes = await fetchJson(`${baseUrl}/tienda/paraiso/pedido`, {
            method: 'POST',
            headers: publicHeaders,
            body: JSON.stringify({
                vecino_nombre: 'Vecino Token Cancel Test',
                vecino_telefono: '2219988775',
                modalidad_entrega: 'ENVIO_BARRIAL',
                tipo_domicilio: 'CASA',
                domicilio_calle: 'Calle 15',
                domicilio_altura: '500',
                domicilio_sin_numero: false,
                medio_pago: 'TRANSFERENCIA',
                items: [{ oferta_id: ofertaParaiso.oferta_id, cantidad: 1 }]
            })
        });
        assert.strictEqual(pedTokParRes.status, 200);
        const pedTokPar = pedTokParRes.data.pedido;
        tracker.pedidoIds.add(pedTokPar.id);
        tracker.vecinoIds.add(pedTokPar.vecino_id);
        const cancelTokRes = await fetchJson(`${baseUrl}/tienda/paraiso/pedidos/${encodeURIComponent(pedTokPar.tracking_token)}/cancelar`, {
            method: 'POST',
            headers: publicHeaders,
            body: JSON.stringify({ tracking_token: pedTokPar.tracking_token })
        });
        assert.strictEqual(cancelTokRes.status, 200);
        const segTokPost = await fetchJson(`${baseUrl}/tienda/paraiso/seguimiento/${encodeURIComponent(pedTokPar.tracking_token)}`, {
            headers: { Host: 'tienda.lamdaser.com' }
        });
        assert.strictEqual(segTokPost.status, 200);
        assert.strictEqual(segTokPost.data.seguimiento?.anulado, true);

        // 6D) Puppeteer móvil 390x844 en /tienda/manso: entrar por WhatsApp (tracking_token=null) y cancelar único pedido -> cero loader colgado
        const telPuppWa = '2219988776';
        const pedPuppRes = await fetchJson(`${baseUrl}/tienda/manso/pedido`, {
            method: 'POST',
            headers: publicHeaders,
            body: JSON.stringify({
                vecino_nombre: 'Puppeteer Cancel WA Test',
                vecino_telefono: telPuppWa,
                vecino_email: 'pupp.wa@example.com',
                destinatario_dni: '35111222',
                modalidad_entrega: 'PAQUETERIA_DOMICILIO',
                medio_pago: 'TRANSFERENCIA',
                postal: {
                    operador_postal: 'CORREO_ARGENTINO',
                    modalidad_postal: 'DOMICILIO',
                    cp_destino: '1900',
                    provincia_codigo: 'AR-B',
                    provincia_nombre: 'Buenos Aires',
                    localidad_nombre: 'La Plata',
                    calle: 'Calle 8',
                    altura: '1100',
                    sin_numero: false
                },
                items: [{ oferta_id: ofertasManso[0].oferta_id, cantidad: 1 }]
            })
        });
        assert.strictEqual(pedPuppRes.status, 200);
        const pedPupp = pedPuppRes.data.pedido;
        tracker.pedidoIds.add(pedPupp.id);
        tracker.vecinoIds.add(pedPupp.vecino_id);

        const browserPupp = await puppeteer.launch({ headless: 'new', args: ['--no-sandbox', '--disable-setuid-sandbox'] });
        try {
            const page = await browserPupp.newPage();
            await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
            const pageErrorsPupp = [];
            page.on('pageerror', err => pageErrorsPupp.push(err.message));
            page.on('dialog', async (d) => { await d.accept(); });

            await page.goto(`http://127.0.0.1:${port}/tienda/manso`, { waitUntil: 'networkidle2', timeout: 30000 });
            await page.waitForSelector('#bnav-pedido', { timeout: 10000 });
            await page.click('#bnav-pedido');
            await page.waitForSelector('#trk-solo-whatsapp', { timeout: 6000 });
            await page.type('#trk-solo-whatsapp', telPuppWa);
            await page.click('#btn-ejecutar-busqueda-trk');

            await page.waitForSelector('[data-testid="acordeon-mas-opciones-pedido"]', { timeout: 10000 });
            await page.$eval('[data-testid="acordeon-mas-opciones-pedido"]', el => { el.open = true; });
            await page.waitForSelector(`[data-testid="btn-opcion-vecino-editar-pedido-${pedPupp.codigo_pedido}"]`, { timeout: 4000 });
            await page.waitForSelector(`[data-testid="btn-vecino-cancelar-pedido-${pedPupp.codigo_pedido}"]`, { timeout: 4000 });

            await page.click(`[data-testid="btn-vecino-cancelar-pedido-${pedPupp.codigo_pedido}"]`);
            await page.waitForSelector('[data-testid="confirmacion-pedido-cancelado"]', { timeout: 10000 });

            const txtConfirm = await page.$eval('[data-testid="confirmacion-pedido-cancelado"]', el => el.innerText || '');
            assert.ok(txtConfirm.includes(`Pedido #${pedPupp.codigo_pedido} cancelado`), `Texto inesperado tras cancelar: ${txtConfirm}`);
            assert.strictEqual(txtConfirm.includes('Consultando el estado en vivo'), false, 'No debe quedar texto de loader colgado');
            assert.strictEqual(txtConfirm.includes('⏳'), false, 'No debe mostrar emoji reloj de arena');

            await page.click('[data-testid="btn-volver-tienda-tras-cancelar"]');
            await page.waitForFunction(() => document.getElementById('tracking-modal')?.style.display === 'none', { timeout: 4000 });
            assert.strictEqual(pageErrorsPupp.length, 0, `Errores JS detectados en Puppeteer Frente 6: ${pageErrorsPupp.join(' | ')}`);
        } finally {
            await browserPupp.close();
        }
        logOk('Frente 6 verificado: edición/cancelación sin tracking_token (solo WhatsApp) + token directo + E2E Puppeteer 390x844 sin loader colgado.');

        console.log('\n🎉 SUITE PRE-LANZAMIENTO MULTI-NODO 100% VERIFICADA.');
    } finally {
        await limpiarSinteticos(tracker);
        if (paraisoOrig) {
            await db.query(
                `UPDATE public.nodos_maestro
                 SET gestor_usuario = $2,
                     gestor_password_hash = $3,
                     gestor_sesion_version = $4,
                     updated_at = NOW()
                 WHERE id = $1::int`,
                [
                    paraisoOrig.id,
                    paraisoOrig.gestor_usuario || null,
                    paraisoOrig.gestor_password_hash || null,
                    Number(paraisoOrig.gestor_sesion_version || 1)
                ]
            ).catch(() => {});
        }
        if (server) {
            try { server.closeAllConnections?.(); } catch (_) {}
            await new Promise((r) => server.close(r));
        }
        await db.end().catch(() => {});
    }
}

main()
    .then(() => process.exit(0))
    .catch((err) => {
        console.error('❌ [PRE-LANZ] Fallo en verificación:', err);
        process.exit(1);
    });
