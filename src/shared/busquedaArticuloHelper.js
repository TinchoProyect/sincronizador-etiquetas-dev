/**
 * Motor Léxico Único del Diccionario Búnker LAMDA (Isomórfico: Node.js + Navegador)
 * ----------------------------------------------------------------------------------
 * Fuente única de verdad para indexar y filtrar artículos por su corpus relacional
 * completo del Diccionario Búnker:
 *   - SKU / articulo_id / articulo_numero / codigo_barras
 *   - descripcion_generada / descripcion / nombre / descripcion_legacy / nombre_lomasoft
 *   - familia_nombre + familia_abreviatura (bunker_familias.abreviatura)
 *   - rubro / sub_rubro / articulo_principal + articulo_principal_abreviatura
 *   - kilos_unidad (ej: 18kg, 18 kg)
 *   - TODOS los atributos de propiedades_dinamicas.posiciones (visibles Y silencioso: true),
 *     incluyendo nombre largo (valor), colapsado sin espacios, flexión de género (o/a),
 *     abreviatura corta y eje, ignorando claves técnicas internas.
 *   - Matching multi-token AND separado por espacios, insensible a tildes/mayúsculas,
 *     con soporte de número aislado mediante '#' (ej: '1#' / '#1').
 */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        module.exports = factory();
    } else {
        root.LamdaBusqueda = factory();
    }
}(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this), function () {
    'use strict';

    const CLAVES_TECNICAS_IGN = new Set([
        'articulo_principal',
        'articulo_principal_id',
        'familia_id',
        'familia_nombre',
        'abreviatura_familia',
        'posicion_familia',
        'modo_display_familia',
        'incluir_familia',
        'silencioso_principal',
        'modo_display_principal',
        'codigo_barras_local',
        'sufijo_wip',
        'presentacion_variable_wip',
        'fuente_abastecimiento_ldn4',
        'alias_comercial_vecino',
        'presentacion_etiqueta_nodo',
        'estrategia_busqueda_json'
    ]);

    function esClaveTecnicaInterna(key) {
        if (!key) return true;
        if (CLAVES_TECNICAS_IGN.has(key)) return true;
        return (
            key.startsWith('asistente_') ||
            key.startsWith('rendimiento_') ||
            key.startsWith('tostadero_') ||
            key.startsWith('_meta')
        );
    }

    /**
     * Normaliza texto a minúsculas sin tildes ni diéresis.
     */
    function normalizarTextoLamda(text) {
        if (text === null || text === undefined) return '';
        return String(text)
            .toLowerCase()
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '');
    }

    /**
     * Normalización fonética hispana liviana (para tolerar variantes frecuentes como Damasco/Damazco).
     */
    function normalizarFoneticaHispana(text) {
        const base = normalizarTextoLamda(text);
        if (!base) return '';
        return base
            .replace(/qu([ei])/g, 'k$1')
            .replace(/c([ei])/g, 's$1')
            .replace(/z/g, 's')
            .replace(/v/g, 'b')
            .replace(/ll/g, 'y')
            .replace(/\bh(?=[aeiou])/g, '');
    }

    /**
     * Agrega flexiones de género o/a y forma colapsada para un valor descriptivo.
     */
    function expandirValorAtributo(valor, tokens) {
        if (!valor) return;
        const valStr = String(valor).trim();
        if (!valStr) return;
        tokens.push(valStr);
        if (/\s+/.test(valStr)) {
            tokens.push(valStr.replace(/\s+/g, ''));
        }
        const words = valStr.split(/\s+/);
        for (let i = 0; i < words.length; i++) {
            const w = words[i];
            if (w.length > 4) {
                const lw = w.toLowerCase();
                if (lw.endsWith('os')) {
                    tokens.push(w.slice(0, -2) + 'a');
                    tokens.push(w.slice(0, -2) + 'as');
                    tokens.push(w.slice(0, -2) + 'o');
                } else if (lw.endsWith('as')) {
                    tokens.push(w.slice(0, -2) + 'o');
                    tokens.push(w.slice(0, -2) + 'os');
                    tokens.push(w.slice(0, -2) + 'a');
                } else if (lw.endsWith('o')) {
                    tokens.push(w.slice(0, -1) + 'a');
                    tokens.push(w.slice(0, -1) + 'as');
                } else if (lw.endsWith('a')) {
                    tokens.push(w.slice(0, -1) + 'o');
                    tokens.push(w.slice(0, -1) + 'os');
                }
            }
        }
    }

    /**
     * Extrae los tokens descriptivos de propiedades_dinamicas (visibles Y silencioso: true).
     * Ignora claves técnicas y configuración de layout/display.
     */
    function extraerTokensPropiedadesDinamicas(pdRaw) {
        let pd = pdRaw;
        if (typeof pd === 'string') {
            try {
                pd = JSON.parse(pd);
            } catch (_) {
                return [];
            }
        }
        if (!pd || typeof pd !== 'object') return [];

        const tokens = [];
        if (pd.articulo_principal) tokens.push(pd.articulo_principal);
        if (pd.familia_nombre) tokens.push(pd.familia_nombre);
        if (pd.abreviatura_familia) tokens.push(pd.abreviatura_familia);

        const posObj = (pd.posiciones && typeof pd.posiciones === 'object') ? pd.posiciones : pd;
        if (posObj && typeof posObj === 'object') {
            const keys = Object.keys(posObj);
            for (let i = 0; i < keys.length; i++) {
                const key = keys[i];
                if (esClaveTecnicaInterna(key)) continue;
                const item = posObj[key];
                if (item && typeof item === 'object') {
                    // Incluye atributos silenciosos (silencioso: true) y visibles por igual
                    if (item.valor) expandirValorAtributo(item.valor, tokens);
                    if (item.abreviatura) tokens.push(item.abreviatura);
                    if (item.eje) tokens.push(item.eje);
                } else if (typeof item === 'string' && item.trim() !== '') {
                    expandirValorAtributo(item, tokens);
                }
            }
        }

        return tokens;
    }

    /**
     * Construye (y memoiza en art._searchText cuando no hay extraTokens efímeros)
     * el corpus léxico completo del Diccionario para un artículo.
     */
    function construirTextoBusquedaArticulo(art, extraTokens) {
        if (!art) return '';
        const extras = Array.isArray(extraTokens) ? extraTokens : [];
        if (extras.length === 0 && typeof art._searchText === 'string' && art._searchText.length > 0) {
            return art._searchText;
        }

        if (extras.length === 0 && typeof art.texto_busqueda === 'string' && art.texto_busqueda.length > 0) {
            const yaNorm = normalizarTextoLamda(art.texto_busqueda);
            art._searchText = yaNorm;
            return yaNorm;
        }

        const tokens = [];

        // 1. Identificadores clave
        if (art.articulo_id) tokens.push(art.articulo_id);
        if (art.articulo_numero && art.articulo_numero !== art.articulo_id) tokens.push(art.articulo_numero);
        if (art.sku && art.sku !== art.articulo_id) tokens.push(art.sku);
        if (art.sku_nodo && art.sku_nodo !== art.articulo_id) tokens.push(art.sku_nodo);
        if (art.codigo_barras) tokens.push(art.codigo_barras);
        if (art.codigo) tokens.push(art.codigo);

        // 2. Descripciones y nomenclador oficial
        if (art.descripcion_generada) tokens.push(art.descripcion_generada);
        if (art.descripcion && art.descripcion !== art.descripcion_generada) tokens.push(art.descripcion);
        if (art.description && art.description !== art.descripcion_generada) tokens.push(art.description);
        if (art.nombre && art.nombre !== art.descripcion_generada) tokens.push(art.nombre);
        if (art.nombre_oficial_lamda && art.nombre_oficial_lamda !== art.descripcion_generada) tokens.push(art.nombre_oficial_lamda);
        if (art.nomenclatura_bunker && art.nomenclatura_bunker !== art.descripcion_generada) tokens.push(art.nomenclatura_bunker);
        if (art.nombre_publico && art.nombre_publico !== art.descripcion_generada) tokens.push(art.nombre_publico);
        if (art.descripcion_legacy) tokens.push(art.descripcion_legacy);
        if (art.nombre_lomasoft && art.nombre_lomasoft !== art.descripcion_legacy) tokens.push(art.nombre_lomasoft);

        // 3. Taxonomía de Familia (nombre largo y abreviatura), Rubro y Artículo Principal
        let pd = art.propiedades_dinamicas || art.bunker_propiedades_dinamicas;
        if (typeof pd === 'string') {
            try { pd = JSON.parse(pd); } catch (_) { pd = null; }
        }
        const famNombre = art.familia_nombre || art.bunker_familia_nombre || art.familia || art.nombre_familia || (pd && pd.familia_nombre);
        if (famNombre) tokens.push(famNombre);
        const famAbrev = art.familia_abreviatura || art.bunker_familia_abreviatura || (pd && pd.abreviatura_familia);
        if (famAbrev) tokens.push(famAbrev);

        if (art.rubro || art.bunker_rubro) tokens.push(art.rubro || art.bunker_rubro);
        if (art.sub_rubro || art.bunker_sub_rubro) tokens.push(art.sub_rubro || art.bunker_sub_rubro);

        const artPrincNombre = art.articulo_principal_nombre || art.articulo_principal_bunker || (pd && pd.articulo_principal);
        if (artPrincNombre) tokens.push(artPrincNombre);
        const artPrincAbrev = art.articulo_principal_abreviatura || art.bunker_articulo_principal_abreviatura;
        if (artPrincAbrev) tokens.push(artPrincAbrev);

        // 4. Presentación / Kilos por unidad
        if (art.kilos_unidad !== null && art.kilos_unidad !== undefined) {
            const k = parseFloat(art.kilos_unidad);
            if (!isNaN(k) && k > 0) {
                tokens.push(`${k}kg`, `${k} kg`, String(k));
            }
        }

        // 5. Atributos relacionales de propiedades_dinamicas (visibles + silenciosos)
        const pdTokens = extraerTokensPropiedadesDinamicas(pd);
        for (let i = 0; i < pdTokens.length; i++) {
            tokens.push(pdTokens[i]);
        }

        // 6. Tokens adicionales provistos por el consumidor (recetas, ingredientes, sinónimos)
        for (let i = 0; i < extras.length; i++) {
            if (extras[i]) tokens.push(extras[i]);
        }

        const indexed = normalizarTextoLamda(tokens.filter(Boolean).join(' '));
        if (extras.length === 0) {
            art._searchText = indexed;
        }
        return indexed;
    }

    /**
     * Parsea una consulta del usuario en tokens AND normalizados (con soporte de '#' para número aislado).
     */
    function parsearTerminosLamda(queryRaw) {
        if (!queryRaw) return [];
        const normalized = normalizarTextoLamda(queryRaw);
        const rawTokens = normalized.split(/\s+/).filter(Boolean);

        const terms = [];
        for (let i = 0; i < rawTokens.length; i++) {
            const t = rawTokens[i];
            if (t === '#' && terms.length > 0) {
                const prev = terms[terms.length - 1];
                if (typeof prev === 'string' && /^\d+([.,]\d+)?$/.test(prev)) {
                    const num = terms.pop();
                    terms.push({
                        type: 'isolated_num',
                        value: num,
                        regex: new RegExp(`(?<!\\d)${num.replace('.', '\\.')}(?!\\d)`, 'i')
                    });
                    continue;
                }
            }
            if (t === '#' && i + 1 < rawTokens.length && /^\d+([.,]\d+)?$/.test(rawTokens[i + 1])) {
                const num = rawTokens[i + 1];
                i++;
                terms.push({
                    type: 'isolated_num',
                    value: num,
                    regex: new RegExp(`(?<!\\d)${num.replace('.', '\\.')}(?!\\d)`, 'i')
                });
                continue;
            }
            const m1 = t.match(/^(\d+([.,]\d+)?)#$/);
            const m2 = t.match(/^#(\d+([.,]\d+)?)$/);
            if (m1) {
                const num = m1[1];
                terms.push({
                    type: 'isolated_num',
                    value: num,
                    regex: new RegExp(`(?<!\\d)${num.replace('.', '\\.')}(?!\\d)`, 'i')
                });
            } else if (m2) {
                const num = m2[1];
                terms.push({
                    type: 'isolated_num',
                    value: num,
                    regex: new RegExp(`(?<!\\d)${num.replace('.', '\\.')}(?!\\d)`, 'i')
                });
            } else {
                const cleanT = t.replace(/#/g, '').trim();
                if (cleanT) terms.push(cleanT);
            }
        }
        return terms;
    }

    /**
     * Evalúa términos pre-parseados contra un texto normalizado.
     */
    function cumpleTerminosLamda(textoNormalizado, terms) {
        if (!terms || terms.length === 0) return true;
        const txt = String(textoNormalizado || '');
        for (let i = 0; i < terms.length; i++) {
            const term = terms[i];
            if (typeof term === 'object' && term.type === 'isolated_num') {
                if (!term.regex.test(txt)) return false;
            } else if (!txt.includes(term)) {
                return false;
            }
        }
        return true;
    }

    /**
     * Atajo directo para evaluar un artículo o un string contra una query cruda.
     */
    function cumpleBusquedaLamda(artOrText, queryRaw, extraTokens) {
        const terms = parsearTerminosLamda(queryRaw);
        if (terms.length === 0) return true;
        const haystack = typeof artOrText === 'string'
            ? normalizarTextoLamda(artOrText)
            : construirTextoBusquedaArticulo(artOrText, extraTokens);
        return cumpleTerminosLamda(haystack, terms);
    }

    /**
     * Construye corpus léxico completo para un ingrediente de fábrica.
     * Indexa id, #id, código, nombre, categoría, descripción, rol, unidad, artículo vinculado
     * y los vínculos N->1 de bunker_articulos, añadiendo normalización sin tildes y fonética hispana.
     */
    function construirTextoBusquedaIngrediente(ing, extraTokens) {
        if (!ing) return '';
        const extras = Array.isArray(extraTokens) ? extraTokens : [];
        if (extras.length === 0 && typeof ing._searchTextIng === 'string' && ing._searchTextIng.length > 0) {
            return ing._searchTextIng;
        }

        const tokens = [];
        if (ing.id !== undefined && ing.id !== null) {
            tokens.push(String(ing.id), `#${ing.id}`);
        }
        if (ing.ingrediente_id !== undefined && ing.ingrediente_id !== null && ing.ingrediente_id !== ing.id) {
            tokens.push(String(ing.ingrediente_id), `#${ing.ingrediente_id}`);
        }
        if (ing.codigo !== undefined && ing.codigo !== null && String(ing.codigo).trim() !== '') {
            tokens.push(String(ing.codigo));
        }
        if (ing.nombre) tokens.push(ing.nombre);
        if (ing.nombre_ingrediente && ing.nombre_ingrediente !== ing.nombre) tokens.push(ing.nombre_ingrediente);
        if (ing.categoria_nombre || ing.categoria) tokens.push(ing.categoria_nombre || ing.categoria);
        if (ing.descripcion) tokens.push(ing.descripcion);
        if (ing.rol_ingrediente) tokens.push(ing.rol_ingrediente);
        if (ing.unidad_medida) tokens.push(ing.unidad_medida);
        if (ing.articulo_vinculado_numero) tokens.push(ing.articulo_vinculado_numero);

        const pushListaArt = (arr) => {
            if (!Array.isArray(arr)) return;
            for (let i = 0; i < arr.length; i++) {
                const v = arr[i];
                if (!v || typeof v !== 'object') continue;
                if (v.codigo) tokens.push(v.codigo);
                if (v.articulo_id) tokens.push(v.articulo_id);
                if (v.bunker_articulo_id) tokens.push(v.bunker_articulo_id);
                if (v.descripcion_generada) tokens.push(v.descripcion_generada);
                if (v.descripcion) tokens.push(v.descripcion);
            }
        };
        pushListaArt(ing.bunker_articulos);
        pushListaArt(ing.articulos_vinculados);

        for (let i = 0; i < extras.length; i++) {
            if (extras[i]) tokens.push(extras[i]);
        }

        const baseNorm = normalizarTextoLamda(tokens.filter(Boolean).join(' '));
        if (extras.length === 0) {
            ing._searchTextIng = baseNorm;
        }
        return baseNorm;
    }

    /**
     * Evalúa una consulta multi-token contra un ingrediente o corpus libre
     * admitiendo coincidencias exactas sin tildes O equivalencias fonéticas hispanas.
     */
    function cumpleBusquedaIngredienteLamda(ingOrText, queryRaw, extraTokens) {
        const terms = parsearTerminosLamda(queryRaw);
        if (terms.length === 0) return true;

        const baseHaystack = typeof ingOrText === 'string'
            ? normalizarTextoLamda(ingOrText)
            : construirTextoBusquedaIngrediente(ingOrText, extraTokens);
        const phoneticHaystack = normalizarFoneticaHispana(baseHaystack);

        for (let i = 0; i < terms.length; i++) {
            const term = terms[i];
            if (typeof term === 'object' && term.type === 'isolated_num') {
                if (!term.regex.test(baseHaystack)) return false;
            } else {
                const termPhon = normalizarFoneticaHispana(term);
                if (!baseHaystack.includes(term) && (!termPhon || !phoneticHaystack.includes(termPhon))) {
                    return false;
                }
            }
        }
        return true;
    }

    /**
     * Utilidad SQL (Backend Node): genera un LEFT JOIN hash (no correlacionado) a bunker_diccionario
     * + LEFT JOIN LATERAL que extrae el corpus léxico limpio de posiciones (visibles + silencioso: true,
     * sin nombres de claves JSON) evitando SubPlans por fila (< 5 ms).
     */
    function construirSqlLateralLexicoBunker(aliasBa = 'ba', aliasLat = 'lex_pos') {
        const aliasPrinc = `${aliasLat}_princ`;
        return `LEFT JOIN (
            SELECT DISTINCT ON (LOWER(BTRIM(d.termino)))
                   LOWER(BTRIM(d.termino)) AS termino_norm,
                   d.abreviatura
            FROM public.bunker_diccionario d
            WHERE d.categoria = 'articulo_principal'
              AND COALESCE(BTRIM(d.abreviatura), '') <> ''
            ORDER BY LOWER(BTRIM(d.termino)), d.id ASC
        ) ${aliasPrinc} ON ${aliasPrinc}.termino_norm = LOWER(BTRIM(COALESCE(${aliasBa}.propiedades_dinamicas->>'articulo_principal', ${aliasBa}.descripcion, '')))
        LEFT JOIN LATERAL (
            SELECT
                COALESCE(${aliasPrinc}.abreviatura, '') AS articulo_principal_abreviatura,
                TRIM(
                    COALESCE(${aliasBa}.propiedades_dinamicas->>'articulo_principal', '') || ' ' ||
                    COALESCE(${aliasBa}.propiedades_dinamicas->>'familia_nombre', '') || ' ' ||
                    COALESCE(${aliasBa}.propiedades_dinamicas->>'abreviatura_familia', '') || ' ' ||
                    COALESCE((
                        SELECT string_agg(
                            TRIM(
                                COALESCE(kv.value->>'valor', '') || ' ' ||
                                regexp_replace(COALESCE(kv.value->>'valor', ''), '\\s+', '', 'g') || ' ' ||
                                COALESCE(kv.value->>'abreviatura', '') || ' ' ||
                                COALESCE(kv.value->>'eje', '')
                            ),
                            ' '
                        )
                        FROM jsonb_each(
                            CASE WHEN jsonb_typeof(${aliasBa}.propiedades_dinamicas->'posiciones') = 'object'
                                 THEN ${aliasBa}.propiedades_dinamicas->'posiciones'
                                 ELSE '{}'::jsonb
                            END
                        ) kv
                    ), '') || ' ' ||
                    COALESCE(${aliasPrinc}.abreviatura, '')
                ) AS texto_diccionario
        ) ${aliasLat} ON true`;
    }

    /**
     * Expresión SQL que normaliza tildes y eñes en PostgreSQL sin dependencias de extensiones.
     */
    function sqlSinTildes(exprSql) {
        return `translate(lower(${exprSql}), 'áàäâãéèëêíìïîóòöôõúùüûñç', 'aaaaaeeeeiiiiooooouuuunc')`;
    }

    function normalizarTokenSql(tok) {
        return normalizarTextoLamda(tok).trim();
    }

    return {
        normalizarTextoLamda,
        normalizarFoneticaHispana,
        extraerTokensPropiedadesDinamicas,
        construirTextoBusquedaArticulo,
        construirTextoBusquedaIngrediente,
        parsearTerminosLamda,
        cumpleTerminosLamda,
        cumpleBusquedaLamda,
        cumpleBusquedaIngredienteLamda,
        construirSqlLateralLexicoBunker,
        sqlSinTildes,
        normalizarTokenSql
    };
}));
