'use strict';

/**
 * Fuente Única de Verdad (Single Source of Truth) — Centro de Ayuda y Manual PDF Exclusivo de Paraíso
 * ---------------------------------------------------------------------------------------------------
 * Alimenta simultáneamente:
 *  1. La Ayuda Digital Interactiva dentro del Panel del Gestor (`/gestor/paraiso`).
 *  2. El generador reproducible del Manual Oficial en PDF (`scripts/generarManualAyudaParaiso.js`).
 */

const SLUG = 'paraiso';
const NOMBRE_PDF = 'Manual_Usuario_Tienda_Paraiso.pdf';

function fmtPesos(n) {
    const val = Math.round(Number(n || 0));
    return '$' + val.toLocaleString('es-AR');
}

function construirGuiaParaiso(ctx = {}) {
    const nombreMarca = String(ctx.nombre_marca || 'Paraíso').trim();
    const gestorNombre = String(ctx.gestor_nombre || 'Matías Ferronato').trim();
    const primerNombre = gestorNombre.split(/\s+/)[0] || 'Matías';
    const barrioZona = String(ctx.barrio_zona || 'Barrio Paraíso').trim();
    const direccionRetiro = String(ctx.direccion_retiro || '72 (e/ Esq 182 bis)').trim();

    const prodPublicados = Number.isFinite(Number(ctx.productos_publicados)) ? Number(ctx.productos_publicados) : 118;
    const totalOfertas = Number.isFinite(Number(ctx.total_ofertas)) ? Number(ctx.total_ofertas) : 119;
    const categoriasCount = Number.isFinite(Number(ctx.categorias_count)) ? Number(ctx.categorias_count) : 8;
    const alertasCosto = Number.isFinite(Number(ctx.alertas_costo)) ? Number(ctx.alertas_costo) : 0;

    const ventanaResumen = String(
        ctx.ventana_corte_resumen || 'Cierre Martes 23:59 hs → Entrega Jueves y Viernes'
    ).trim();

    const empaqueActual = String(ctx.empaque_modalidad_actual || 'Sin empaque adicional ($0)').trim();
    const bolsaNeto = Number.isFinite(Number(ctx.bolsa_estandar_neto)) ? Number(ctx.bolsa_estandar_neto) : 300;
    const bolsaIvaPct = Number.isFinite(Number(ctx.bolsa_estandar_iva_pct)) ? Number(ctx.bolsa_estandar_iva_pct) : 21;
    const bolsaFinal = Number.isFinite(Number(ctx.bolsa_estandar_final))
        ? Number(ctx.bolsa_estandar_final)
        : Math.round(bolsaNeto * (1 + bolsaIvaPct / 100));

    const videoDuracion = Number.isFinite(Number(ctx.video_duracion_seg)) && Number(ctx.video_duracion_seg) > 0
        ? Number(ctx.video_duracion_seg)
        : 35;
    const soloTransferencia = ctx.solo_transferencia !== false;

    const bolsaNetoTxt = fmtPesos(bolsaNeto);
    const bolsaFinalTxt = fmtPesos(bolsaFinal);

    const filtros_rapidos = [
        'Todos',
        'Arranque',
        'Difusión',
        'Mapa',
        'Empaque',
        'Precios',
        'Reparto',
        'Ganancias',
        'Clientes'
    ];

    const bienvenida = {
        titulo: `¡Bienvenido a bordo, ${primerNombre}!`,
        parrafos: [
            `Hoy damos un paso enorme: ${nombreMarca} sale a la calle de verdad. Todo el trabajo que ya hiciste —tu catálogo curado, tus márgenes, las fotos, la estética cálida de la marca y tu video de presentación— ya está listo para que tus vecinos empiecen a pedir sin complicaciones.`,
            `Apenas pasemos de Modo Prueba a Modo Activo, el sistema limpia automáticamente los pedidos y movimientos de ensayo para arrancar en cero, pero conserva intactos tus productos publicados, precios, fotos, diseño, video y a los vecinos que ya validaron su WhatsApp.`,
            `No tenés que acordarte de todo de memoria: en este manual interactivo tenés cada operación explicada paso a paso con capturas reales, y también podés descargar la versión completa en PDF.`
        ],
        kpis: [
            { valor: String(prodPublicados), etiqueta: 'Productos listos en vidriera' },
            { valor: String(categoriasCount), etiqueta: 'Categorías activas' },
            { valor: `${videoDuracion} s`, etiqueta: 'Video con sonido cargado' },
            { valor: soloTransferencia ? '100%' : 'Digital', etiqueta: 'Cobro digital (Transferencia)' }
        ]
    };

    const capitulos = [
        {
            id: 'cap-1',
            numero: '1',
            titulo: 'Checklist de Arranque y Códigos de Ingreso',
            subtitulo: 'Los 5 puntos clave antes de invitar vecinos y la transición de WhatsApp / Meta.',
            articulos: [
                {
                    id: '1-1',
                    codigo: '1.1',
                    titulo: 'Checklist de arranque (5 pasos antes de abrir las puertas)',
                    tag_filtro: 'Arranque',
                    secciones_panel: ['inicio'],
                    palabras_clave: 'arranque checklist inicio lanzar activar modo prueba pasar a produccion configuracion inicial',
                    resumen: 'Repaso rápido de los 5 ajustes previos antes de difundir tu tienda en grupos o redes.',
                    pasos: [
                        {
                            titulo: 'Terminar de cerrar tu Mapa de Influencia (Logística → Zona de cobertura)',
                            detalle: `Administración dejó una zona prearmada de referencia, pero vos conocés las calles exactas de ${barrioZona} que querés recorrer. Entrá al mapa, ajustá los vértices y guardá para que la tienda valide automáticamente si cada cliente está dentro de tu cobertura.`
                        },
                        {
                            titulo: 'Elegir tu modalidad de empaque en depósito (Logística → Empaque de pedidos)',
                            detalle: `Configuración vigente actual: ${empaqueActual}. Podés dejarla en Sin empaque adicional ($0), pasar a Bolsa papel madera estándar LAMDA (${bolsaNetoTxt} + IVA ${bolsaIvaPct}% = ${bolsaFinalTxt} final c/u) o vincular bolsas propias ($0).`
                        },
                        {
                            titulo: 'Revisar alertas de costo y precios (Mi oferta y márgenes)',
                            detalle: alertasCosto > 0
                                ? `Actualmente tenés ${alertasCosto} producto(s) con aviso de cambio de costo base. Revisá su margen o ganancia en pesos antes de difundir.`
                                : 'Si algún producto muestra aviso de cambio de costo base, revisá su margen o ganancia en pesos antes de difundir.'
                        },
                        {
                            titulo: 'Verificar Mi Perfil y Contacto (Menú ☰ → Mi Perfil y Contacto)',
                            detalle: 'Confirmá qué WhatsApp de atención querés mostrar en la tienda y si querés sumar tu @Instagram o correo oficial.'
                        },
                        {
                            titulo: 'Instalar el acceso directo en tu celular (Menú ☰ → Crear acceso directo)',
                            detalle: `Te deja el ícono de Gestión ${nombreMarca} en la pantalla de inicio para entrar en 1 toque sin buscar enlaces.`
                        }
                    ],
                    avisos: [
                        {
                            tipo: 'ok',
                            titulo: 'Al pasar de Modo Prueba a Modo Activo',
                            texto: `Se purgan automáticamente los pedidos y movimientos de ensayo, pero se conservan intactos tus ${prodPublicados} productos publicados, precios, fotos, diseño, video de ${videoDuracion}s y los vecinos ya verificados (con saldo en $0).`
                        }
                    ],
                    capturas: []
                },
                {
                    id: '1-2',
                    codigo: '1.2',
                    titulo: 'Aviso importante: Códigos de verificación (WhatsApp / Meta)',
                    tag_filtro: 'Arranque',
                    secciones_panel: ['inicio', 'compradores'],
                    palabras_clave: 'token codigo otp whatsapp meta numero neutro telefono lamda logueo ingreso 90 dias link magico email',
                    resumen: 'Desde qué número salen los códigos de acceso durante los primeros 1 a 2 días y qué respaldos tienen tus clientes.',
                    pasos: [
                        {
                            titulo: 'Primeros 1 a 2 días (número temporal de LAMDA)',
                            detalle: 'Mientras Meta finaliza la aprobación del número neutro oficial, los primeros mensajes con el código (token) saldrán desde el teléfono de LAMDA (nunca desde tu teléfono personal).'
                        },
                        {
                            titulo: 'Apenas Meta apruebe el número (máximo 2 días)',
                            detalle: 'El sistema pasa automáticamente al número neutro oficial dedicado exclusivamente para validar logins.'
                        },
                        {
                            titulo: 'Respaldo inmediato y sesión de 90 días',
                            detalle: 'Si algún vecino prefiere o tiene demora, siempre puede validar por Email o entrar con un Link Mágico que vos le enviás desde Clientes de mi tienda. Una vez validado, su sesión dura 90 días.'
                        }
                    ],
                    avisos: [
                        {
                            tipo: 'warn',
                            titulo: 'Qué responder si un vecino pregunta por el remitente del código',
                            texto: 'Explicarle con tranquilidad que en los primeros 1–2 días sale desde el teléfono verificado de administración mientras Meta termina de habilitar el número neutro exclusivo.'
                        }
                    ],
                    capturas: []
                }
            ]
        },
        {
            id: 'cap-2',
            numero: '2',
            titulo: 'Tu Panel de Gestión de un Vistazo',
            subtitulo: 'Cómo moverte por la portada principal y el menú lateral.',
            articulos: [
                {
                    id: '2-1',
                    codigo: '2.1',
                    titulo: 'Mapa completo de pantallas del Gestor',
                    tag_filtro: 'Arranque',
                    secciones_panel: ['inicio'],
                    palabras_clave: 'panel portada menu hamburguesa pantalla principal accesos secciones navegar',
                    resumen: 'Vista rápida de las 4 tarjetas principales, el botón de difusión, postventa y todas las opciones del menú lateral (☰).',
                    pasos: [
                        {
                            titulo: 'En la Portada Principal (grilla 2×2 + botones directos)',
                            detalle: 'Accedés directo a: 🏷️ Mi oferta y márgenes, ⚖️ Pedir fracción o combo, 📦 Pedidos y entregas, 👥 Clientes de mi tienda, 📣 Invitar vecinos y compartir tienda, y 💬 Opiniones y Reclamos.'
                        },
                        {
                            titulo: 'En el Menú Lateral (botón ☰ arriba a la derecha)',
                            detalle: 'Concentra configuración y finanzas: 🚚 Horarios, entrega y pagos (Logística), 🚗 Modo Reparto / Hoja de ruta, 📒 Estado de cuenta operativo, 💰 Liquidaciones y ganancias, 🎨 Apariencia y Video, 👤 Mi Perfil y Contacto, 🏪 Ver mi tienda, 📣 Difundir tienda, 🔗 Compartir link, ❓ Centro de Ayuda y 📲 Acceso directo.'
                        }
                    ],
                    avisos: [],
                    capturas: [
                        { archivo: '01_gestor_inicio.png', pie: 'Portada principal: 4 accesos + difusión + postventa' },
                        { archivo: '02_gestor_menu.png', pie: 'Menú lateral ☰: Logística, Reparto, Finanzas, Perfil y Ayuda' }
                    ]
                }
            ]
        },
        {
            id: 'cap-3',
            numero: '3',
            titulo: 'Invitar Vecinos y Difundir tu Tienda',
            subtitulo: 'Kit de Difusión por WhatsApp, video promocional de 35s y Afiche QR.',
            articulos: [
                {
                    id: '3-1',
                    codigo: '3.1',
                    titulo: 'Cómo usar el Kit de Difusión (Link, Video y Afiche QR)',
                    tag_filtro: 'Difusión',
                    secciones_panel: ['inicio'],
                    palabras_clave: 'difundir invitar compartir link whatsapp video promocional afiche qr instagram mensaje sugerido',
                    resumen: 'Enviá invitaciones listas por WhatsApp, estados o Instagram en menos de 10 segundos sin redactar textos desde cero.',
                    pasos: [
                        {
                            titulo: 'Abrí "Invitar vecinos y compartir tienda"',
                            detalle: 'Lo encontrás en el botón terracota destacado de la portada o en Menú ☰ → Difundir tienda.'
                        },
                        {
                            titulo: 'Elegí qué querés compartir',
                            detalle: 'Podés mandar el enlace de la 🏪 Tienda completa o elegir un 🛍️ Producto / oferta puntual con su precio y link directo.'
                        },
                        {
                            titulo: 'Elegí con o sin Video Promocional',
                            detalle: `Tu video de presentación de ${videoDuracion} segundos con sonido ya está cargado. Desde el celular podés elegir "Con video promocional" para adjuntar el MP4 junto al texto en 1 toque, o "Solo link + mensaje" si preferís algo liviano.`
                        },
                        {
                            titulo: 'Revisá o editá el mensaje automático',
                            detalle: 'El texto ya trae el enlace de Paraíso, la próxima fecha de entrega y el cierre de pedidos (y tu @Instagram al pie si lo activaste en Mi Perfil).'
                        },
                        {
                            titulo: 'Descargá o compartí tu Afiche QR de Paraíso',
                            detalle: 'Dentro del mismo modal podés abrir en grande y descargar el afiche PNG con el logo de Paraíso y el QR listo para estados de WhatsApp, Instagram o imprimir.'
                        }
                    ],
                    avisos: [
                        {
                            tipo: 'ok',
                            titulo: 'Atajo de 1 toque',
                            texto: 'Si querés copiar solamente la URL limpia de la tienda para pegarla rápido en un chat, tocá 🔗 Compartir link dentro del menú ☰.'
                        }
                    ],
                    capturas: [
                        { archivo: '03_gestor_difusion.png', pie: 'Kit de Difusión con selector de video y mensaje listo' }
                    ]
                }
            ]
        },
        {
            id: 'cap-4',
            numero: '4',
            titulo: 'Horarios de Corte y Mapa de Influencia',
            subtitulo: 'Ventanas semanales, ajuste del polígono de cobertura, rutas y 2° anillo.',
            articulos: [
                {
                    id: '4-1',
                    codigo: '4.1',
                    titulo: 'Ventanas de corte, días de entrega y modalidades',
                    tag_filtro: 'Mapa',
                    secciones_panel: ['logistica'],
                    palabras_clave: 'horario corte entrega martes jueves viernes canasto consolidado retiro domicilio envio barrial costo envio',
                    resumen: 'Cómo funcionan los cortes semanales para que ningún pedido entre fuera de fecha sin aviso.',
                    pasos: [
                        {
                            titulo: 'Corte semanal automático',
                            detalle: `Tu esquema vigente es: ${ventanaResumen}. Todo pedido que ingrese después del horario de corte pasa automáticamente a la siguiente fecha de entrega.`
                        },
                        {
                            titulo: 'Editar días o costo de reparto propio',
                            detalle: 'En Menú ☰ → Horarios, entrega y pagos podés sumar días de entrega, activar/desactivar el retiro en tu punto de entrega o definir un costo de reparto a domicilio (que se acredita 100% a tu favor).'
                        }
                    ],
                    avisos: [],
                    capturas: [
                        { archivo: '04_gestor_logistica_cobertura.png', pie: 'Sección Logística: ventanas de corte, retiro/reparto y acceso al mapa' }
                    ]
                },
                {
                    id: '4-2',
                    codigo: '4.2',
                    titulo: 'Cómo terminar de cerrar tu Mapa de Influencia',
                    tag_filtro: 'Mapa',
                    secciones_panel: ['logistica'],
                    palabras_clave: 'mapa influencia zona cobertura poligono vertices calles corredores rutas segundo anillo alrededores fuera de zona',
                    resumen: 'Administración dejó la zona prearmada; ajustá las calles exactas que cubrís para validar automáticamente a cada cliente.',
                    pasos: [
                        {
                            titulo: 'Abrí "Zona de cobertura del reparto"',
                            detalle: 'Dentro de Logística tocá el botón Configurar / Editar zona en el mapa.'
                        },
                        {
                            titulo: 'Ajustá el polígono prearmado',
                            detalle: `Arrastrá los puntos verdes sobre las calles límite de ${barrioZona} (o tocá el mapa para sumar vértices) hasta cubrir exactamente las manzanas que recorrés.`
                        },
                        {
                            titulo: 'Opcionales avanzados (Rutas y 2° Anillo)',
                            detalle: 'Podés agregar hasta 3 corredores o rutas de paso (avenidas o accesos) y habilitar un 2° anillo ("Alrededores") con un recargo de envío propio o envío bonificado desde cierto monto.'
                        },
                        {
                            titulo: 'Tocá "💾 Guardar zona"',
                            detalle: 'Apenas guardás, el filtro queda activo: cuando un cliente cargue su domicilio en la tienda, el sistema le confirma al instante si está dentro de tu servicio o fuera de cobertura.'
                        }
                    ],
                    avisos: [
                        {
                            tipo: 'warn',
                            titulo: 'Paso obligatorio antes de difundir',
                            texto: 'Como vos conocés mejor que nadie hasta qué calles llegás, revisar y guardar este mapa evita recibir pedidos fuera de tu zona.'
                        }
                    ],
                    capturas: [
                        { archivo: '05_gestor_mapa_cobertura.png', pie: 'Editor interactivo del Mapa de Influencia sobre Barrio Paraíso' }
                    ]
                }
            ]
        },
        {
            id: 'cap-5',
            numero: '5',
            titulo: 'Empaque en Depósito y Cobro 100% por Transferencia',
            subtitulo: 'Cómo prepara LAMDA los paquetes, costos de bolsa y entrega sin efectivo ni recibos.',
            articulos: [
                {
                    id: '5-1',
                    codigo: '5.1',
                    titulo: 'Opciones de empaque de pedidos en depósito',
                    tag_filtro: 'Empaque',
                    secciones_panel: ['logistica', 'liquidacion'],
                    palabras_clave: 'empaque bolsa paquete papel madera 300 363 iva sin empaque bolsas propias descuento liquidacion',
                    resumen: `LAMDA siempre fracciona y rotula por pedido; además elegís entre 3 opciones de empaque en depósito (vigente: ${empaqueActual}).`,
                    pasos: [
                        {
                            titulo: 'Entrá a Menú ☰ → Logística → Empaque de pedidos en depósito',
                            detalle: 'Ahí elegís en un toque cómo salen embalados los pedidos cuando se arma tu canasto.'
                        },
                        {
                            titulo: 'Tené en cuenta el momento de aplicación',
                            detalle: 'Cualquier cambio de modalidad aplica únicamente sobre pedidos nuevos armados a partir de ese momento (no modifica lotes anteriores).'
                        }
                    ],
                    tabla: {
                        columnas: ['Opción', 'Costo', 'Cómo funciona'],
                        filas: [
                            [
                                'Sin empaque adicional (Actual)',
                                '$0',
                                'Los pedidos se preparan en depósito sin bolsa externa adicional ni cargos en tu liquidación.'
                            ],
                            [
                                'Bolsa papel madera estándar LAMDA (38 × 25,5 cm)',
                                `${bolsaNetoTxt} + IVA ${bolsaIvaPct}% (${bolsaFinalTxt} final c/u)`,
                                'El depósito embolsa cada pedido con bolsa estándar a tarifa vigente. Se computa 1 bolsa base por pedido (o consumo real si lleva más) y se descuenta automáticamente de tu ganancia en la liquidación.'
                            ],
                            [
                                'Bolsas propias del gestor',
                                '$0',
                                'Si entregás tus propias bolsas en depósito para vincularlas a tu stock, el armado sale $0 y el sistema descuenta de tu inventario (con alerta al bajar a 30 u.).'
                            ]
                        ]
                    },
                    avisos: [],
                    capturas: [
                        { archivo: '06_gestor_empaque.png', pie: 'Selector de empaque y medios de pago en Logística' }
                    ]
                },
                {
                    id: '5-2',
                    codigo: '5.2',
                    titulo: 'Operatoria 100% por Transferencia (sin efectivo ni recibo en puerta)',
                    tag_filtro: 'Empaque',
                    secciones_panel: ['logistica', 'pedidos', 'reparto'],
                    palabras_clave: 'transferencia efectivo desactivado recibo cobro puerta notificar entrega entregado',
                    resumen: 'Paraíso opera exclusivamente por transferencia bancaria: no cobrás efectivo ni emitís recibos en la puerta.',
                    pasos: [
                        {
                            titulo: 'Todos los pedidos se pagan por transferencia bancaria',
                            detalle: 'El cobro en efectivo está desactivado en la tienda. Los vecinos transfieren antes de la entrega al alias de recaudación y el sistema concilia el pago.'
                        },
                        {
                            titulo: 'Sin emisión de recibo de cobro en puerta',
                            detalle: 'Como no cobrás dinero en efectivo al entregar, en la puerta no se genera ni entrega recibo de cobro.'
                        },
                        {
                            titulo: 'Notificación de entrega al cliente',
                            detalle: 'Al dejar el paquete en el domicilio, simplemente tocás "✅ Entregado" en tu celular: esto registra la entrega y le notifica al cliente que su pedido fue entregado.'
                        }
                    ],
                    avisos: [
                        {
                            tipo: 'ok',
                            titulo: 'Reparto más rápido y seguro',
                            texto: 'Al no llevar cambio ni manejar efectivo en calle, cada parada dura segundos: entregás la bolsa y marcás Entregado.'
                        }
                    ],
                    capturas: []
                }
            ]
        },
        {
            id: 'cap-6',
            numero: '6',
            titulo: 'Precios, Márgenes y Pedir Fracciones / Combos',
            subtitulo: 'Control de rentabilidad, alertas de costo, catálogo base y nuevos gramajes.',
            articulos: [
                {
                    id: '6-1',
                    codigo: '6.1',
                    titulo: 'Cómo manejar tus precios, márgenes y alertas de costo',
                    tag_filtro: 'Precios',
                    secciones_panel: ['ofertas'],
                    palabras_clave: 'precio margen ganancia porcentaje pesos alerta cambio costo pausar publicar nombre vidriera foto',
                    resumen: `Tenés ${prodPublicados} productos publicados (sobre ${totalOfertas} cargados). Ajustá por % o pesos exactos y reactivá alertas en segundos.`,
                    pasos: [
                        {
                            titulo: 'Ajustar por % de margen o por pesos ($) limpios',
                            detalle: 'En cada tarjeta de "Mi oferta y márgenes" podés modificar el porcentaje de margen (tu base promedio es ~28%) o escribir directo cuántos pesos querés ganar por unidad; el sistema recalcula automáticamente el precio final al vecino contemplando impuestos sobre el margen.'
                        },
                        {
                            titulo: 'Activar, pausar o personalizar sin perder datos',
                            detalle: 'Podés pausar o reactivar artículos con un interruptor sin perder sus fotos ni su descripción, cambiar el nombre comercial o categoría visible para tus clientes, o marcarlos como destacados.'
                        },
                        {
                            titulo: 'Revisar Alertas de cambio de costo',
                            detalle: 'Cuando cambia un costo base de LAMDA aparece un aviso en el artículo afectado para que verifiques tu precio antes de que entren nuevas compras. Todo cambio aplica solo a pedidos nuevos.'
                        }
                    ],
                    avisos: [],
                    capturas: [
                        { archivo: '07_gestor_ofertas.png', pie: `Mi oferta y márgenes (${prodPublicados} productos publicados)` }
                    ]
                },
                {
                    id: '6-2',
                    codigo: '6.2',
                    titulo: 'Sumar del Catálogo Base y Pedir Nueva Fracción o Combo',
                    tag_filtro: 'Precios',
                    secciones_panel: ['propuestas', 'ofertas'],
                    palabras_clave: 'catalogo base sumar fraccion gramaje combo pack nuevo producto solicitud cotizacion',
                    resumen: 'Cómo incorporar presentaciones ya cotizadas o pedir nuevos gramajes y combos propios.',
                    pasos: [
                        {
                            titulo: 'Catálogo Base Disponible (1 clic)',
                            detalle: 'Al pie de "Mi oferta y márgenes" ves presentaciones oficiales ya cotizadas por LAMDA listas para sumar a tu tienda con el botón "+ Sumar".'
                        },
                        {
                            titulo: 'Pedir Nueva Fracción',
                            detalle: 'Desde portada → "Pedir fracción o combo", elegís familia/producto y el gramaje que necesitás (ej. 250 g o 500 g) mediante pasos guiados para que LAMDA lo cotice y habilite.'
                        },
                        {
                            titulo: 'Armar Combo Propio',
                            detalle: 'En la pestaña "Combo" combinás varios productos de tu catálogo en un pack promocional con nombre y precio propio para aumentar el ticket promedio.'
                        }
                    ],
                    avisos: [],
                    capturas: [
                        { archivo: '08_gestor_propuestas.png', pie: 'Formulario guiado paso a paso para pedir fracción o combo' }
                    ]
                }
            ]
        },
        {
            id: 'cap-7',
            numero: '7',
            titulo: 'Gestión de Pedidos, Retiro y Modo Reparto',
            subtitulo: 'Desde que el vecino compra hasta la entrega en puerta con Hoja de Ruta y Radar.',
            articulos: [
                {
                    id: '7-1',
                    codigo: '7.1',
                    titulo: 'Pedidos semanales, edición y confirmación de recepción del lote',
                    tag_filtro: 'Reparto',
                    secciones_panel: ['pedidos'],
                    palabras_clave: 'pedidos editar suspender cancelar saldo a favor lote canasto confirmar recepcion deposito retirar',
                    resumen: 'Cómo controlar los pedidos de la semana, resolver cambios antes del cierre y recibir el lote preparado por LAMDA.',
                    pasos: [
                        {
                            titulo: 'Control de pedidos y modificaciones antes del cierre',
                            detalle: 'En "Pedidos y entregas" ves todas las órdenes de la tanda actual. Si un vecino te pide cambiar cantidades, suspender o cancelar antes del cierre, lo resolvés ahí mismo (si ya transfirió, su plata queda automáticamente resguardada como Saldo a Favor).'
                        },
                        {
                            titulo: 'Confirmar recepción del lote al retirar en LAMDA',
                            detalle: 'Cuando retirás los paquetes del depósito, tocás "📥 Confirmar recepción del lote" en tu panel. En ese instante los pedidos pasan a estar listos en tu Hoja de Ruta.'
                        }
                    ],
                    avisos: [],
                    capturas: []
                },
                {
                    id: '7-2',
                    codigo: '7.2',
                    titulo: 'Modo Reparto / Hoja de Ruta y Conducción Nocturna',
                    tag_filtro: 'Reparto',
                    secciones_panel: ['reparto'],
                    palabras_clave: 'hoja de ruta reparto conduccion nocturna acomodar ruta mapa gps google maps radar en vivo whatsapp puerta ausente entregado',
                    resumen: 'Ordená tus paradas en el mapa, navegá con Google Maps, avisá por WhatsApp en 1 toque y marcá cada entrega.',
                    pasos: [
                        {
                            titulo: 'Agrupación automática y orden en mapa',
                            detalle: 'El panel agrupa automáticamente distintos pedidos que van a una misma puerta, te indica si falta algún pin GPS para fijarlo rápido, y con "🗺️ Acomodar Ruta" ordenás la secuencia de paradas en el mapa.'
                        },
                        {
                            titulo: 'Iniciar Ruta → Modo Conducción Nocturna',
                            detalle: 'Pantalla de botones grandes diseñada para el auto: 📍 Abrir GPS Domicilio (abre directo Google Maps), 📡 Radar en vivo opcional (el cliente ve cuántas paradas faltan) y 💬 WhatsApp en 1 toque ("En 5 minutos llego" y "Ya estoy en la puerta").'
                        },
                        {
                            titulo: 'Cerrar cada parada',
                            detalle: 'Entregás el pedido y tocás ✅ Entregado (notifica automáticamente la entrega al cliente, sin recibo de cobro) o 🏡 Ausente si no respondió para coordinar retiro.'
                        }
                    ],
                    avisos: [],
                    capturas: [
                        { archivo: '09_gestor_reparto.png', pie: 'Menú ☰ → Modo Reparto / Hoja de ruta' }
                    ]
                }
            ]
        },
        {
            id: 'cap-8',
            numero: '8',
            titulo: 'Liquidaciones, Ganancias y Formas de Cobro',
            subtitulo: 'Cómo calcula LAMDA tu ganancia limpia, cómo te la paga y dónde consultarla.',
            articulos: [
                {
                    id: '8-1',
                    codigo: '8.1',
                    titulo: 'Cómo cobrás tus ganancias: transferencia o efectivo al retirar',
                    tag_filtro: 'Ganancias',
                    secciones_panel: ['liquidacion'],
                    palabras_clave: 'cobrar ganancias comisiones liquidacion transferencia efectivo al retirar paquetes formula impuestos retenciones',
                    resumen: 'LAMDA consolida cada lote cerrado y te liquida el saldo neto por transferencia bancaria o en efectivo cuando retirás los paquetes.',
                    pasos: [
                        {
                            titulo: 'Fórmula transparente lote por lote',
                            detalle: 'Tu Ganancia Limpia = Ventas a Vecinos − Costo Base LAMDA − Retenciones s/ Margen (IVA / IIBB) − Empaque (solo si elegiste bolsa estándar LAMDA). Si cobrás envío barrial propio, ese importe suma 100% a tu favor.'
                        },
                        {
                            titulo: 'Dos formas de cobro a tu elección',
                            detalle: 'Al cerrar cada lote, LAMDA te liquida el saldo neto a tu favor por transferencia bancaria a tu cuenta o directamente en efectivo en mano cuando vas a retirar los paquetes al depósito, quedando todo registrado con fecha y referencia.'
                        }
                    ],
                    tabla: {
                        columnas: ['Concepto (ejemplo 10 pedidos)', 'Sin Empaque ($0)', `Bolsa Estándar (${bolsaFinalTxt})`],
                        filas: [
                            ['Total vendido a vecinos (transferido)', '$128.000', '$128.000'],
                            ['Costo Base LAMDA + Retención fiscal s/ margen', '− $105.600', '− $105.600'],
                            [`Empaque en depósito (10 bolsas × ${bolsaFinalTxt})`, '$0', `− ${fmtPesos(10 * bolsaFinal)}`],
                            ['Ganancia limpia liquidada (transferencia o efectivo al retirar)', '+ $22.400', `+ ${fmtPesos(22400 - 10 * bolsaFinal)}`]
                        ]
                    },
                    avisos: [],
                    capturas: [
                        { archivo: '10_gestor_liquidacion.png', pie: 'Menú ☰ → Liquidaciones y ganancias: detalle por lote' }
                    ]
                },
                {
                    id: '8-2',
                    codigo: '8.2',
                    titulo: 'Estado de cuenta operativo y movimientos históricos',
                    tag_filtro: 'Ganancias',
                    secciones_panel: ['ctacte'],
                    palabras_clave: 'estado de cuenta operativo saldo a favor historial movimientos cuenta personal alias recaudacion',
                    resumen: 'Consultá tu saldo consolidado en tiempo real y cada movimiento acreditado o rendido.',
                    pasos: [
                        {
                            titulo: 'Liquidaciones y ganancias (Menú ☰ → Liquidaciones y ganancias)',
                            detalle: 'Muestra lote por lote: proyección en vivo mientras el lote está abierto y el desglose definitivo al cerrarse.'
                        },
                        {
                            titulo: 'Estado de cuenta operativo (Menú ☰ → Estado de cuenta operativo)',
                            detalle: 'Muestra tu saldo actual (a tu favor o al día), el alias de recaudación configurado y el listado cronológico de todos los movimientos y pagos liquidados.'
                        }
                    ],
                    avisos: [],
                    capturas: [
                        { archivo: '10b_gestor_ctacte.png', pie: 'Menú ☰ → Estado de cuenta operativo: saldo e historial' }
                    ]
                }
            ]
        },
        {
            id: 'cap-9',
            numero: '9',
            titulo: 'Mi Perfil, Clientes, Link Mágico y Postventa',
            subtitulo: 'Redes sociales, apariencia de tienda, video de bienvenida, Link Mágico y opiniones.',
            articulos: [
                {
                    id: '9-1',
                    codigo: '9.1',
                    titulo: 'Mi Perfil, WhatsApp comercial, Instagram y Apariencia',
                    tag_filtro: 'Clientes',
                    secciones_panel: ['perfil'],
                    palabras_clave: 'perfil contacto whatsapp comercial instagram email apariencia video bienvenida diseno',
                    resumen: 'Personalizá cómo te ven tus vecinos en la tienda pública sin alterar jamás tus datos titulares con LAMDA.',
                    pasos: [
                        {
                            titulo: 'Nombre de contacto y WhatsApp de atención',
                            detalle: 'En Menú ☰ → Mi Perfil y Contacto podés definir el nombre visible para tus clientes y agregar un WhatsApp comercial exclusivo para alternar en un toque sin tocar tu número titular con LAMDA.'
                        },
                        {
                            titulo: 'Instagram y Email opcionales',
                            detalle: 'Si cargás tu @Instagram y activás incluirlo en difusión, aparece discreto en la tienda y se suma al pie de los mensajes de WhatsApp y del Afiche QR.'
                        },
                        {
                            titulo: 'Apariencia y Video de Presentación',
                            detalle: `Al pie de Mi Perfil ajustás el diseño de tarjetas de la vidriera y podés prender o apagar tu video de ${videoDuracion}s tanto en la tienda como en el Kit de Difusión.`
                        }
                    ],
                    avisos: [],
                    capturas: [
                        { archivo: '11_gestor_perfil.png', pie: 'Menú ☰ → Mi Perfil y Contacto' }
                    ]
                },
                {
                    id: '9-2',
                    codigo: '9.2',
                    titulo: 'Clientes de mi tienda (Link Mágico) y Opiniones / Reclamos',
                    tag_filtro: 'Clientes',
                    secciones_panel: ['compradores', 'postventa'],
                    palabras_clave: 'clientes compradores recurrentes link magico acceso directo postventa opiniones reclamos estrellas',
                    resumen: 'Ayudá en 1 toque a cualquier vecino con su acceso y respondé rápido comentarios o consultas postventa.',
                    pasos: [
                        {
                            titulo: 'Link Mágico en Clientes de mi tienda',
                            detalle: 'Desde Portada → "Clientes de mi tienda" ves quiénes ya compraron y quiénes son recurrentes. Si a alguien le cuesta ingresar el código, tocás ✨ Link Mágico y le mandás un acceso directo de 1 solo toque.'
                        },
                        {
                            titulo: 'Opiniones y Reclamos (Postventa)',
                            detalle: 'Tras la entrega, el vecino puede dejar estrellas o comentarios. Desde la tarjeta en portada ves enseguida las opiniones nuevas o reclamos abiertos para resolver rápido y cuidar tu reputación.'
                        }
                    ],
                    avisos: [],
                    capturas: []
                }
            ]
        },
        {
            id: 'cap-10',
            numero: '10',
            titulo: 'Guía Práctica para tus Clientes',
            subtitulo: 'Qué explicarles a tus vecinos cuando preguntan "¿Cómo compro en Paraíso?".',
            articulos: [
                {
                    id: '10-1',
                    codigo: '10.1',
                    titulo: 'Paso a paso de compra del vecino (para explicar en 1 minuto)',
                    tag_filtro: 'Clientes',
                    secciones_panel: ['compradores', 'pedidos'],
                    palabras_clave: 'cliente vecino como comprar que contiene ingredientes libreta direcciones transferencia seguimiento radar saldo a favor',
                    resumen: 'Resumen claro de la experiencia del comprador en /tienda/paraiso para responder cualquier duda por WhatsApp.',
                    pasos: [
                        {
                            titulo: '1. Ingreso por única vez (sesión de 90 días)',
                            detalle: 'Ingresa con su WhatsApp (los primeros 1–2 días recibe el código desde el número de LAMDA y luego desde el número neutro; también cuenta con respaldo por Email o Link Mágico).'
                        },
                        {
                            titulo: '2. Explorar categorías y botón "🥣 ¿Qué contiene?"',
                            detalle: 'En mixes y combos puede tocar "¿Qué contiene?" para ver exactamente todos los ingredientes reales antes de agregar al carrito.'
                        },
                        {
                            titulo: '3. Libreta de direcciones y validación instantánea del mapa',
                            detalle: 'Carga su dirección una sola vez, el mapa confirma al instante que está dentro de tu cobertura en Barrio Paraíso y guarda su horario preferido para futuras compras.'
                        },
                        {
                            titulo: '4. Transferencia bancaria, seguimiento y Saldo a Favor',
                            detalle: 'Confirma el pedido, transfiere al alias mostrado e informa su pago. Puede seguir en vivo la preparación, el Radar el día de reparto y la notificación cuando marcás Entregado. Si modifica o cancela antes del cierre, su dinero queda resguardado como Saldo a Favor.'
                        }
                    ],
                    avisos: [],
                    capturas: [
                        { archivo: '12_tienda_portada.png', pie: '1. Vidriera pública de Paraíso con productos y precios' },
                        { archivo: '13_tienda_login_otp.png', pie: '2. Validación rápida por WhatsApp o Email' },
                        { archivo: '14_tienda_producto_carrito.png', pie: '3. Botón "¿Qué contiene?" mostrando ingredientes reales' }
                    ]
                }
            ]
        },
        {
            id: 'cap-11',
            numero: '11',
            titulo: 'Preguntas Frecuentes Rápidas',
            subtitulo: 'Respuestas directas a las dudas más comunes del día a día.',
            articulos: [
                {
                    id: '11-1',
                    codigo: '11.1',
                    titulo: 'Dudas frecuentes sobre cambios, cobertura, códigos y entregas',
                    tag_filtro: 'Arranque',
                    secciones_panel: ['inicio'],
                    palabras_clave: 'faq preguntas frecuentes dudas pedidos viejos fuera de cobertura numero codigo papel recibo',
                    resumen: 'Respuestas rápidas para resolver consultas al instante.',
                    pasos: [
                        {
                            titulo: '¿Si cambio un precio o activo empaque afecta pedidos viejos?',
                            detalle: 'No. Todo cambio de precio o de empaque aplica únicamente a pedidos nuevos armados a partir de ese momento.'
                        },
                        {
                            titulo: '¿Un cliente fuera del mapa puede pedir por error?',
                            detalle: 'Una vez que ajustás y guardás el mapa de influencia, el sistema valida la dirección antes de cerrar el pedido y avisa si está fuera de cobertura.'
                        },
                        {
                            titulo: '¿Qué pasa si un cliente pregunta por qué el código le llegó desde otro número?',
                            detalle: 'Le contás tranquilo que en los primeros 1–2 días sale desde el teléfono verificado de administración mientras Meta termina de habilitar el número neutro exclusivo.'
                        },
                        {
                            titulo: '¿Tengo que entregar algún papel o recibo en la puerta?',
                            detalle: 'No. Al trabajar solo con transferencias, entregás la bolsa y marcás Entregado en el panel; eso registra y notifica la entrega al cliente.'
                        },
                        {
                            titulo: '¿Cómo me paga LAMDA mis ganancias?',
                            detalle: 'Al cerrar cada lote, LAMDA te liquida tu ganancia neta por transferencia bancaria o directamente en efectivo cuando retirás los paquetes en el depósito.'
                        }
                    ],
                    avisos: [],
                    capturas: []
                }
            ]
        }
    ];

    return {
        version: '1.0.0',
        slug: SLUG,
        nombre_pdf: NOMBRE_PDF,
        titulo: `Manual de Usuario · Tienda ${nombreMarca}`,
        subtitulo: 'Guía interactiva paso a paso para gestionar tu tienda, ajustar precios y entregas, cobrar tus liquidaciones y acompañar a tus vecinos.',
        gestor_nombre: gestorNombre,
        barrio_zona: barrioZona,
        direccion_retiro: direccionRetiro,
        ventana_corte_resumen: ventanaResumen,
        empaque_modalidad_actual: empaqueActual,
        bienvenida,
        filtros_rapidos,
        capitulos
    };
}

module.exports = {
    SLUG,
    NOMBRE_PDF,
    construirGuiaParaiso
};
