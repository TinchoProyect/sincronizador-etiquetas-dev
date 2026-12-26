/**
 * Configuración y helpers compartidos para el generador multipágina de lamdaser.com
 * Rutas canónicas (sin barra final): /, /comprar, /emprender, /productores
 */

const SITE_URL = process.env.PUBLIC_SITE_URL || 'https://lamdaser.com';
const PORTAL_B2B_URL = 'https://portal.lamdaser.com';
const TIENDA_PUBLICA_BASE_URL = 'https://tienda.lamdaser.com';
const WHATSAPP_DISPLAY = '221 661-5746';
const WHATSAPP_WA = '5492216615746';
const EMAIL_CONTACTO = 'miserrano75@gmail.com';
const DOMICILIO_DEPOSITO = 'Av. 19 N° 406, La Plata (CP 1900)';
const TITULAR_FISCAL = 'Martín Ignacio Serrano · Responsable Inscripto · CUIT 23-24892174-9';

const WA_PLANTILLAS = {
    mayorista: 'Hola LAMDA! Te escribo desde lamdaser.com por abastecimiento MAYORISTA (comercio / gastronomía / producción). Mi nombre y localidad son: ',
    emprender: 'Hola LAMDA! Vi en lamdaser.com/emprender cómo abrir mi propia tienda online de alimentos saludables y quiero conocer más. Mi nombre y zona son: ',
    minorista: 'Hola LAMDA! Te escribo desde lamdaser.com/comprar por una compra MINORISTA (consumo personal / pequeño emprendimiento). Estoy en la zona de: ',
    productores: 'Hola LAMDA! Te escribo desde lamdaser.com/productores como PRODUCTOR / PROVEEDOR para evaluar un lote piloto en el Pool Mayorista o abastecimiento directo al nodo La Plata. Mi nombre, establecimiento y producto son: '
};

const NAV_ITEMS = [
    { id: 'mayorista', href: '/', label: 'Mayorista' },
    { id: 'comprar', href: '/comprar', label: 'Comprar online' },
    { id: 'emprender', href: '/emprender', label: 'Tu propia tienda' },
    { id: 'productores', href: '/productores', label: 'Productores' }
];

// Muestra representativa de 6 productos fraccionados (nombres comerciales limpios, cero SKUs en UI pública)
const SAMPLE_EMPRENDER_SKUS = [
    { sku: 'CCTSx150', nombre: 'Castañas de Cajú Tostadas y Saladas', presentacion: 'Bolsa 150 g', fallbackBase: 3320 },
    { sku: 'MFSX300G', nombre: 'Mix Frutos Secos con Pasas', presentacion: 'Bolsa 300 g', fallbackBase: 3376 },
    { sku: 'MFSTx300', nombre: 'Mix Frutos Secos Tropical', presentacion: 'Bolsa 300 g', fallbackBase: 4470 },
    { sku: 'MFSPx300', nombre: 'Mix Frutos Secos Premium', presentacion: 'Bolsa 300 g', fallbackBase: 8277 },
    { sku: 'APN25/27X150G', nombre: 'Almendras Peladas', presentacion: 'Bolsa 150 g', fallbackBase: 5485 },
    { sku: 'AAIX1', nombre: 'Avena Arrollada Instantánea', presentacion: 'Bolsa 1 kg', fallbackBase: 2804 }
];

// Fórmula exacta del sistema (IVA 21% e IIBB 4% sobre el margen)
const MARGEN_IVA_PCT = 21;
const MARGEN_IIBB_PCT = 4;
const FACTOR_NETO_MARGEN = (1 / (1 + MARGEN_IVA_PCT / 100)) - (MARGEN_IIBB_PCT / 100);

function escHtmlServer(raw) {
    return String(raw || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function fmtARS(val) {
    return '$' + Math.round(Number(val || 0)).toLocaleString('es-AR');
}

function calcularEjemploMargen(costoBase, margenPct = 30) {
    const base = Math.max(0, Math.round(Number(costoBase || 0)));
    const m = Math.max(0, Number(margenPct || 0));
    const precioTienda = Math.round(base * (1 + m / 100));
    const gananciaLimpia = Math.round(Math.max(0, precioTienda - base) * FACTOR_NETO_MARGEN);
    return {
        base,
        margenPct: m,
        precioTienda,
        gananciaLimpia
    };
}

function obtenerFechaActualArg() {
    return new Date().toLocaleDateString('es-AR', {
        timeZone: 'America/Argentina/Buenos_Aires',
        day: '2-digit',
        month: '2-digit',
        year: 'numeric'
    });
}

module.exports = {
    SITE_URL,
    PORTAL_B2B_URL,
    TIENDA_PUBLICA_BASE_URL,
    WHATSAPP_DISPLAY,
    WHATSAPP_WA,
    EMAIL_CONTACTO,
    DOMICILIO_DEPOSITO,
    TITULAR_FISCAL,
    WA_PLANTILLAS,
    NAV_ITEMS,
    SAMPLE_EMPRENDER_SKUS,
    MARGEN_IVA_PCT,
    MARGEN_IIBB_PCT,
    FACTOR_NETO_MARGEN,
    escHtmlServer,
    fmtARS,
    calcularEjemploMargen,
    obtenerFechaActualArg
};
