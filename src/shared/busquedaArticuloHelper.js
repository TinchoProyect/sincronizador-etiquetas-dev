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
 *     incluyendo nombre largo (valor), colapsado sin espacios, flexión de género (o/a)
 *     y abreviatura corta, ignorando ejes y claves técnicas internas.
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
        'estrategia_busqueda_json',
        'sku_nodo',
        'listas_mayoristas_compartidas',
        'compartido_mayorista',
        'canal_nodos_barriales',
        'abreviatura_principal',
        'obsoleto',
        'etiqueta_nodo'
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

    function expandirAbreviaturasYVariantesNomenclador(baseNorm) {
        if (!baseNorm) return '';
        const extras = [];
        const add = (val) => { if (val) extras.push(val); };

        if (baseNorm.includes('f/scos')) add('frutos secos');
        if (baseNorm.includes('c/cas')) add('con cascara');
        if (baseNorm.includes('s/cas')) add('sin cascara');
        if (baseNorm.includes('c/piel')) add('con piel');
        if (baseNorm.includes('s/piel')) add('sin piel');
        if (baseNorm.includes('c/sal')) add('con sal');
        if (baseNorm.includes('s/sal')) add('sin sal');
        if (baseNorm.includes('tost/sal')) add('tostado salado');
        if (baseNorm.includes('pel/ent')) add('pelada entera');
        if (/\bmpsa\b/.test(baseNorm)) add('mariposa');
        if (/\bchler\b/.test(baseNorm)) add('chandler');
        if (/\b(pada|pela)\b/.test(baseNorm)) add('pelada peladas');
        if (/\bexlight\b/.test(baseNorm)) add('extra light');
        if (/\bamlght\b/.test(baseNorm)) add('ambar light');
        if (/\blht\b/.test(baseNorm) || /\bligth\b/.test(baseNorm)) add('light');
        if (/\blight\b/.test(baseNorm)) add('ligth');
        if (/\bpremiun\b/.test(baseNorm)) add('premium');
        if (/\bpremium\b/.test(baseNorm)) add('premiun');
        if (/\bvgna\b/.test(baseNorm)) add('virginia');
        if (/\bvirginia\b/.test(baseNorm)) add('vgna');
        if (/\breldo\b/.test(baseNorm)) add('repelado');
        if (/\brepelado\b/.test(baseNorm)) add('reldo');
        if (/\bsem\b/.test(baseNorm)) add('semilla semillas');
        if (/\bgra\b/.test(baseNorm)) add('guara');
        if (/\bptda\b/.test(baseNorm)) add('partida');
        if (/\bcrmel\b/.test(baseNorm)) add('carmel');
        if (/\bnp\b/.test(baseNorm)) add('non pareil');
        if (/\ballda\b/.test(baseNorm)) add('arrollada arollada');

        return extras.length > 0 ? `${baseNorm} ${extras.join(' ')}` : baseNorm;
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

        if (pd.posiciones && typeof pd.posiciones === 'object') {
            const keys = Object.keys(pd.posiciones);
            for (let i = 0; i < keys.length; i++) {
                const item = pd.posiciones[keys[i]];
                if (item && typeof item === 'object') {
                    // Incluye atributos silenciosos (silencioso: true) y visibles por igual, sin eje ni claves técnicas
                    if (item.valor) expandirValorAtributo(item.valor, tokens);
                    if (item.abreviatura) tokens.push(item.abreviatura);
                } else if (typeof item === 'string' && item.trim() !== '') {
                    expandirValorAtributo(item, tokens);
                }
            }
        } else {
            const keys = Object.keys(pd);
            for (let i = 0; i < keys.length; i++) {
                const key = keys[i];
                if (esClaveTecnicaInterna(key)) continue;
                const item = pd[key];
                if (item && typeof item === 'object' && !Array.isArray(item)) {
                    if (item.valor) expandirValorAtributo(item.valor, tokens);
                    if (item.abreviatura) tokens.push(item.abreviatura);
                } else if (typeof item === 'string' && item.trim() !== '') {
                    expandirValorAtributo(item, tokens);
                }
            }
        }

        return tokens;
    }

    function esCodigoNumericoLargo(val) {
        if (val === null || val === undefined) return false;
        const compact = String(val).replace(/[\s-]+/g, '');
        return /^\d{5,}$/.test(compact);
    }

    function compactarCodigoLargo(val) {
        if (val === null || val === undefined) return '';
        return String(val).trim().replace(/[\s-]+/g, '');
    }

    function construirRegexNumeroEntero(numStr) {
        const numPat = String(numStr || '').replace(/[.,]/g, '[.,]');
        return new RegExp(`(?<![\\d.,])${numPat}(?!\\d)`, 'i');
    }

    function evaluarCorpusLamda(baseHaystack, longCodesHaystack, terms, usarFonetica = false) {
        if (!terms || terms.length === 0) return true;
        const base = String(baseHaystack || '');
        const longCodes = String(longCodesHaystack || '');
        const basePhon = usarFonetica ? normalizarFoneticaHispana(base) : '';

        for (let i = 0; i < terms.length; i++) {
            const term = terms[i];
            if (typeof term === 'object' && term.type === 'isolated_num') {
                // Tokens numéricos de 1-2 dígitos o explícitos con '#' jamás matchean códigos largos ni decimales (.68)
                if (!term.regex.test(base)) return false;
            } else {
                const strTerm = String(term || '');
                const enBase = base.includes(strTerm);
                if (enBase) continue;
                if (usarFonetica) {
                    const termPhon = normalizarFoneticaHispana(strTerm);
                    if (termPhon && basePhon.includes(termPhon)) continue;
                }
                // Códigos largos (codigo, codigo_barras) solo matchean con tokens >= 3 caracteres
                if (strTerm.length >= 3 && longCodes && longCodes.includes(strTerm)) continue;
                return false;
            }
        }
        return true;
    }

    function construirPartesBusquedaArticulo(art, extraTokens) {
        if (!art) return { base: '', longCodes: '', full: '' };
        const extras = Array.isArray(extraTokens) ? extraTokens : [];
        if (
            extras.length === 0
            && typeof art._searchBaseText === 'string'
            && typeof art._searchLongCodes === 'string'
            && typeof art._searchText === 'string'
        ) {
            return { base: art._searchBaseText, longCodes: art._searchLongCodes, full: art._searchText };
        }

        if (extras.length === 0 && typeof art.texto_busqueda === 'string' && art.texto_busqueda.length > 0) {
            const yaNorm = normalizarTextoLamda(art.texto_busqueda);
            art._searchBaseText = yaNorm;
            art._searchLongCodes = '';
            art._searchText = yaNorm;
            return { base: yaNorm, longCodes: '', full: yaNorm };
        }

        const tokens = [];
        const longTokens = [];
        const pushIdOrCode = (v) => {
            if (!v) return;
            if (esCodigoNumericoLargo(v)) longTokens.push(compactarCodigoLargo(v));
            else tokens.push(v);
        };

        // 1. Identificadores clave (códigos numéricos largos quedan segregados a longTokens >= 3 chars)
        if (art.articulo_id) pushIdOrCode(art.articulo_id);
        if (art.numero && art.numero !== art.articulo_id && art.numero !== art.articulo_numero) pushIdOrCode(art.numero);
        if (art.articulo_numero && art.articulo_numero !== art.articulo_id) pushIdOrCode(art.articulo_numero);
        if (art.sku && art.sku !== art.articulo_id) pushIdOrCode(art.sku);
        if (art.sku_nodo && art.sku_nodo !== art.articulo_id) pushIdOrCode(art.sku_nodo);
        if (art.codigo_barras) pushIdOrCode(art.codigo_barras);
        if (art.codigo) pushIdOrCode(art.codigo);

        // 2. Descripciones y nomenclador oficial
        if (art.descripcion_generada) tokens.push(art.descripcion_generada);
        if (art.descripcion && art.descripcion !== art.descripcion_generada) tokens.push(art.descripcion);
        if (art.description && art.description !== art.descripcion_generada) tokens.push(art.description);
        if (art.nombre && art.nombre !== art.descripcion_generada) tokens.push(art.nombre);
        if (art.nombre_oficial_lamda && art.nombre_oficial_lamda !== art.descripcion_generada) tokens.push(art.nombre_oficial_lamda);
        if (art.nomenclatura_bunker && art.nomenclatura_bunker !== art.descripcion_generada) tokens.push(art.nomenclatura_bunker);
        if (art.nombre_publico && art.nombre_publico !== art.descripcion_generada) tokens.push(art.nombre_publico);
        if (art.descripcion_legacy) tokens.push(art.descripcion_legacy);
        if (art.nombre_legacy && art.nombre_legacy !== art.descripcion_legacy && art.nombre_legacy !== art.descripcion_generada) tokens.push(art.nombre_legacy);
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

        const base = expandirAbreviaturasYVariantesNomenclador(normalizarTextoLamda(tokens.filter(Boolean).join(' ')));
        const longCodes = normalizarTextoLamda(longTokens.filter(Boolean).join(' '));
        const full = longCodes ? `${base} ${longCodes}`.trim() : base;
        if (extras.length === 0) {
            art._searchBaseText = base;
            art._searchLongCodes = longCodes;
            art._searchText = full;
        }
        return { base, longCodes, full };
    }

    /**
     * Construye (y memoiza en art._searchText cuando no hay extraTokens efímeros)
     * el corpus léxico completo del Diccionario para un artículo.
     */
    function construirTextoBusquedaArticulo(art, extraTokens) {
        return construirPartesBusquedaArticulo(art, extraTokens).full;
    }

    /**
     * Parsea una consulta del usuario en tokens AND normalizados:
     * - Soporte de '#' para número aislado explícito (ej: '1#', '#59').
     * - Tokens numéricos puros cortos (1-2 dígitos sin '#') exigen límite de entero/unidad real
     *   (evita falsos positivos dentro de códigos largos 67808223 o decimales como .68 de 22.68).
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
                        explicitHash: true,
                        isShortNum: /^\d{1,2}$/.test(num),
                        regex: construirRegexNumeroEntero(num)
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
                    explicitHash: true,
                    isShortNum: /^\d{1,2}$/.test(num),
                    regex: construirRegexNumeroEntero(num)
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
                    explicitHash: true,
                    isShortNum: /^\d{1,2}$/.test(num),
                    regex: construirRegexNumeroEntero(num)
                });
            } else if (m2) {
                const num = m2[1];
                terms.push({
                    type: 'isolated_num',
                    value: num,
                    explicitHash: true,
                    isShortNum: /^\d{1,2}$/.test(num),
                    regex: construirRegexNumeroEntero(num)
                });
            } else {
                const cleanT = t.replace(/#/g, '').trim();
                if (!cleanT) continue;
                if (/^\d{1,2}$/.test(cleanT)) {
                    terms.push({
                        type: 'isolated_num',
                        value: cleanT,
                        explicitHash: false,
                        isShortNum: true,
                        regex: construirRegexNumeroEntero(cleanT)
                    });
                } else {
                    terms.push(cleanT);
                }
            }
        }
        return terms;
    }

    /**
     * Evalúa términos pre-parseados contra un texto normalizado.
     */
    function cumpleTerminosLamda(textoNormalizado, terms) {
        return evaluarCorpusLamda(textoNormalizado, '', terms, false);
    }

    /**
     * Atajo directo para evaluar un artículo o un string contra una query cruda.
     */
    function cumpleBusquedaLamda(artOrText, queryRaw, extraTokens) {
        const terms = parsearTerminosLamda(queryRaw);
        if (terms.length === 0) return true;
        if (typeof artOrText === 'string') {
            return evaluarCorpusLamda(normalizarTextoLamda(artOrText), '', terms, false);
        }
        const partes = construirPartesBusquedaArticulo(artOrText, extraTokens);
        return evaluarCorpusLamda(partes.base, partes.longCodes, terms, false);
    }

    function construirPartesBusquedaIngrediente(ing, extraTokens) {
        if (!ing) return { base: '', longCodes: '', full: '' };
        const extras = Array.isArray(extraTokens) ? extraTokens : [];
        if (
            extras.length === 0
            && typeof ing._searchBaseTextIng === 'string'
            && typeof ing._searchLongCodesIng === 'string'
            && typeof ing._searchTextIng === 'string'
        ) {
            return { base: ing._searchBaseTextIng, longCodes: ing._searchLongCodesIng, full: ing._searchTextIng };
        }

        const tokens = [];
        const longTokens = [];
        if (ing.id !== undefined && ing.id !== null) {
            tokens.push(String(ing.id), `#${ing.id}`);
        }
        if (ing.ingrediente_id !== undefined && ing.ingrediente_id !== null && ing.ingrediente_id !== ing.id) {
            tokens.push(String(ing.ingrediente_id), `#${ing.ingrediente_id}`);
        }
        if (ing.codigo !== undefined && ing.codigo !== null && String(ing.codigo).trim() !== '') {
            if (esCodigoNumericoLargo(ing.codigo)) longTokens.push(compactarCodigoLargo(ing.codigo));
            else tokens.push(String(ing.codigo));
        }
        if (ing.nombre) tokens.push(ing.nombre);
        if (ing.nombre_ingrediente && ing.nombre_ingrediente !== ing.nombre) tokens.push(ing.nombre_ingrediente);
        if (ing.categoria_nombre || ing.categoria) tokens.push(ing.categoria_nombre || ing.categoria);
        // NOTA: no indexar ing.descripcion (texto libre ej. "para mix sin pasas") para evitar falsos positivos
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

        const base = expandirAbreviaturasYVariantesNomenclador(normalizarTextoLamda(tokens.filter(Boolean).join(' ')));
        const longCodes = normalizarTextoLamda(longTokens.filter(Boolean).join(' '));
        const full = longCodes ? `${base} ${longCodes}`.trim() : base;
        if (extras.length === 0) {
            ing._searchBaseTextIng = base;
            ing._searchLongCodesIng = longCodes;
            ing._searchTextIng = full;
        }
        return { base, longCodes, full };
    }

    /**
     * Construye corpus léxico completo para un ingrediente de fábrica.
     * Indexa id, #id, código (segregado si es largo >=5 cifras), nombre, categoría, rol,
     * unidad, artículo vinculado y vínculos N->1 de bunker_articulos (sin ing.descripcion libre).
     */
    function construirTextoBusquedaIngrediente(ing, extraTokens) {
        return construirPartesBusquedaIngrediente(ing, extraTokens).full;
    }

    /**
     * Evalúa una consulta multi-token contra un ingrediente o corpus libre
     * admitiendo coincidencias exactas sin tildes O equivalencias fonéticas hispanas,
     * y aplicando límite entero real para tokens numéricos cortos (1-2 dígitos).
     */
    function cumpleBusquedaIngredienteLamda(ingOrText, queryRaw, extraTokens) {
        const terms = parsearTerminosLamda(queryRaw);
        if (terms.length === 0) return true;

        if (typeof ingOrText === 'string') {
            return evaluarCorpusLamda(normalizarTextoLamda(ingOrText), '', terms, true);
        }
        const partes = construirPartesBusquedaIngrediente(ingOrText, extraTokens);
        return evaluarCorpusLamda(partes.base, partes.longCodes, terms, true);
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
                                COALESCE(kv.value->>'abreviatura', '')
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

    /**
     * Genera cláusulas SQL parametrizadas equivalentes al motor LamdaBusqueda:
     *   - Tokens numéricos cortos (1-2 dígitos) o explícitos '#' exigen frontera entera real via '~'
     *     exclusivamente sobre exprTexto (sin consultar exprCodigosLargos).
     *   - Tokens de texto de >= 3 caracteres admiten LIKE sobre exprTexto o exprCodigosLargos.
     */
    function construirClausulasSqlBusquedaLamda({ queryRaw, exprTexto, exprCodigosLargos = null, params, startIndex = 0 }) {
        const terms = parsearTerminosLamda(queryRaw);
        const clauses = [];
        let idx = Number(startIndex || 0);
        for (let i = 0; i < terms.length; i++) {
            const term = terms[i];
            if (typeof term === 'object' && term.type === 'isolated_num') {
                const numPat = String(term.value || '').replace(/[.,]/g, '[.,]');
                idx += 1;
                params.push(`(^|[^0-9.,])${numPat}([^0-9]|$)`);
                clauses.push(`${exprTexto} ~ $${idx}`);
            } else {
                const t = String(term || '');
                if (!t) continue;
                idx += 1;
                params.push(`%${t}%`);
                if (exprCodigosLargos && t.length >= 3) {
                    clauses.push(`(${exprTexto} LIKE $${idx} OR ${exprCodigosLargos} LIKE $${idx})`);
                } else {
                    clauses.push(`${exprTexto} LIKE $${idx}`);
                }
            }
        }
        return { clauses, nextIndex: idx };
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
        construirClausulasSqlBusquedaLamda,
        sqlSinTildes,
        normalizarTokenSql
    };
}));
