'use strict';

/**
 * CLI de Sembrado del Catálogo Base Maestro de Nodos (Etapa 1 / Etapa 6)
 *
 * Uso:
 *   node scripts/sembrarCatalogoBaseNodos.js --nivel=1 --nodo=paraiso --publicar=true --aplicar-reglas-existentes
 *   node scripts/sembrarCatalogoBaseNodos.js --nivel=1 --dry-run
 *   node scripts/sembrarCatalogoBaseNodos.js --nivel=2 --dry-run
 *
 * Blindaje Regla N° 0:
 *   - Nivel 1 inserta únicamente en `nodos_articulos_catalogo`, `Lista 8` (`canal_comercial='NODOS'`)
 *     y `nodos_ofertas_gestor`. Nunca toca `bunker_articulos`, `recetas` ni listas B2B (`lista_id <> 8`).
 *   - Nivel 2 está estrictamente bloqueado sin `--dry-run`.
 */

const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });

const db = require('../src/produccion/config/database');
const seeder = require('../src/produccion/services/nodosCatalogoBaseSeederService');

const LISTA_CURADA_NIVEL2 = [
    // Cereales (500g y 1kg)
    { ingrediente_id: 37, gramajes: [0.5, 1.0] },
    { ingrediente_id: 120, gramajes: [0.5, 1.0] },
    { ingrediente_id: 75, gramajes: [0.5, 1.0] },
    { ingrediente_id: 95, gramajes: [0.5, 1.0] },
    { ingrediente_id: 174, gramajes: [0.5, 1.0] },
    // Harinas y Salvados (500g y 1kg)
    { ingrediente_id: 187, gramajes: [0.5, 1.0] },
    { ingrediente_id: 78, gramajes: [0.5, 1.0] },
    { ingrediente_id: 80, gramajes: [0.5, 1.0] },
    { ingrediente_id: 48, gramajes: [0.5, 1.0] },
    { ingrediente_id: 164, gramajes: [0.5, 1.0] },
    // Endulzantes / Repostería (500g y 1kg)
    { ingrediente_id: 54, gramajes: [0.5, 1.0] },
    { ingrediente_id: 171, gramajes: [0.5, 1.0] },
    // Legumbres (500g y 1kg)
    { ingrediente_id: 186, gramajes: [0.5, 1.0] },
    { ingrediente_id: 88, gramajes: [0.5, 1.0] },
    { ingrediente_id: 94, gramajes: [0.5, 1.0] },
    { ingrediente_id: 90, gramajes: [0.5, 1.0] },
    // Frutos Secos y Coco (250g y 500g)
    { ingrediente_id: 22, gramajes: [0.25, 0.5] },
    { ingrediente_id: 36, gramajes: [0.25, 0.5] },
    { ingrediente_id: 45, gramajes: [0.25, 0.5] },
    // Frutas Disecadas y Chips (250g y 500g)
    { ingrediente_id: 34, gramajes: [0.25, 0.5] },
    { ingrediente_id: 35, gramajes: [0.25, 0.5] },
    { ingrediente_id: 46, gramajes: [0.25, 0.5] },
    // Semillas (250g y 500g)
    { ingrediente_id: 20, gramajes: [0.25, 0.5] }
];

function parseArgs(argv = []) {
    const out = {
        nivel: 1,
        nodo: null,
        publicar: true,
        aplicarReglasExistentes: false,
        dryRun: false,
        curado: false
    };

    for (const raw of argv) {
        const arg = String(raw || '').trim();
        if (arg.startsWith('--nivel=')) {
            out.nivel = Number(arg.split('=')[1]);
        } else if (arg.startsWith('--nodo=')) {
            out.nodo = arg.slice('--nodo='.length).trim();
        } else if (arg.startsWith('--publicar=')) {
            const val = arg.split('=')[1].trim().toLowerCase();
            out.publicar = !(val === 'false' || val === '0' || val === 'no');
        } else if (arg === '--aplicar-reglas-existentes') {
            out.aplicarReglasExistentes = true;
        } else if (arg === '--dry-run') {
            out.dryRun = true;
        } else if (arg === '--curado') {
            out.curado = true;
        }
    }
    return out;
}

async function main() {
    const args = parseArgs(process.argv.slice(2));

    if (args.nivel === 2) {
        if (args.curado) {
            const resCurado = await seeder.sembrarNivel2Curado(db, LISTA_CURADA_NIVEL2, {
                nodoSlug: args.nodo || 'paraiso',
                publicarPorDefecto: args.publicar,
                dryRun: args.dryRun
            });
            console.log(JSON.stringify(resCurado, null, 2));
            return;
        }
        if (!args.dryRun) {
            console.error('❌ BLOQUEADO POR SEGURIDAD (Regla B.1): --nivel=2 masivo exige --dry-run explícito (o --curado). No se crearon artículos en bunker_articulos.');
            process.exitCode = 1;
            return;
        }
        const preview = await seeder.previsualizarNivel2GranelesDryRun(db);
        console.log(JSON.stringify(preview, null, 2));
        return;
    }

    if (args.nivel !== 1) {
        console.error(`❌ Nivel no válido: ${args.nivel}. Use --nivel=1 o --nivel=2 --dry-run.`);
        process.exitCode = 1;
        return;
    }

    const resNivel1 = await seeder.sembrarCatalogoBaseNivel1(db, {
        aplicarReglasExistentes: args.aplicarReglasExistentes,
        dryRun: args.dryRun
    });

    let resNodo = null;
    if (args.nodo) {
        resNodo = await seeder.sembrarCatalogoBaseEnNodo(db, args.nodo, {
            publicarPorDefecto: args.publicar,
            dryRun: args.dryRun
        });
    }

    console.log(JSON.stringify({
        ok: true,
        args,
        catalogo_base_nivel1: resNivel1,
        sembrado_nodo: resNodo
    }, null, 2));
}

main()
    .catch((err) => {
        console.error('❌ Error en sembrarCatalogoBaseNodos:', err);
        process.exitCode = 1;
    })
    .finally(async () => {
        try { await db.end(); } catch (_) {}
    });
