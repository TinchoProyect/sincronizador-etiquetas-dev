const express = require('express');
const router = express.Router();
const pool = require('./pool');
const { sqlExcluirSubcuentasNodosUnificadas } = require('../shared/nodosCuentaUnificadaHelper');

const { login } = require('./login');
const { usuarioActual } = require('./usuarioActual');
const { autenticarToken } = require('./middleware');

// --- LOGIN Y USUARIO ACTUAL ---
router.post('/login', login);
router.get('/usuarios/me', autenticarToken, usuarioActual);

// --- OBTENER TARIFAS VIGENTES DE COLABORADORES ---
router.get('/usuarios/tarifas', async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT u.id as usuario_id, u.nombre_completo, u.usuario, u.activo as usuario_activo,
             t.valor_hora, t.fecha_desde
      FROM public.usuarios u
      LEFT JOIN public.colaboradores_tarifas t ON u.id = t.usuario_id AND t.activo = true
      WHERE u.activo = true
      ORDER BY u.nombre_completo ASC
    `);
    res.json(result.rows);
  } catch (error) {
    console.error('Error al obtener tarifas de colaboradores:', error);
    res.status(500).json({ error: 'Error interno al obtener tarifas' });
  }
});

// --- OBTENER HISTORIAL DE TARIFAS DE UN COLABORADOR ---
router.get('/usuarios/:id/tarifas/historial', async (req, res) => {
  const userId = req.params.id;
  try {
    const result = await pool.query(`
      SELECT id, valor_hora, fecha_desde, fecha_hasta, activo, creado_en
      FROM public.colaboradores_tarifas
      WHERE usuario_id = $1
      ORDER BY fecha_desde DESC, id DESC
    `, [userId]);
    res.json(result.rows);
  } catch (error) {
    console.error('Error al obtener historial de tarifas:', error);
    res.status(500).json({ error: 'Error interno al obtener historial de tarifas' });
  }
});

// --- ACTUALIZAR TARIFA DE UN COLABORADOR (CREANDO HISTORIAL) ---
router.post('/usuarios/:id/tarifas', async (req, res) => {
  const userId = req.params.id;
  const { valor_hora } = req.body;

  if (valor_hora === undefined || isNaN(parseFloat(valor_hora)) || parseFloat(valor_hora) < 0) {
    return res.status(400).json({ error: 'El valor de la hora debe ser un número mayor o igual a cero' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // 1. Obtener la tarifa activa actual
    const currentActiveRes = await client.query(`
      SELECT id, valor_hora 
      FROM public.colaboradores_tarifas 
      WHERE usuario_id = $1 AND activo = true
    `, [userId]);

    if (currentActiveRes.rowCount > 0) {
      const activeTarifa = currentActiveRes.rows[0];
      
      // Si el valor es idéntico, no hacemos nada
      if (parseFloat(activeTarifa.valor_hora) === parseFloat(valor_hora)) {
        await client.query('COMMIT');
        return res.json({ success: true, message: 'La tarifa ya tiene este valor.', unchanged: true });
      }

      // 2. Desactivar la tarifa actual
      await client.query(`
        UPDATE public.colaboradores_tarifas 
        SET activo = false, fecha_hasta = CURRENT_TIMESTAMP 
        WHERE id = $1
      `, [activeTarifa.id]);
    }

    // 3. Insertar la nueva tarifa
    await client.query(`
      INSERT INTO public.colaboradores_tarifas (usuario_id, valor_hora, fecha_desde, activo)
      VALUES ($1, $2, CURRENT_TIMESTAMP, true)
    `, [userId, valor_hora]);

    await client.query('COMMIT');

    // Hook post-commit no bloqueante exclusivo para Canal Nodos (Regla N° 0: cero impacto B2B)
    try {
      const { dispararCascadaNodosPostCommitAsync } = require('../produccion/services/nodosCostosCanonicoService');
      dispararCascadaNodosPostCommitAsync(
        {
          tipo: 'TARIFA_MANO_OBRA',
          usuario_id: parseInt(userId, 10),
          nuevo_valor_hora: parseFloat(valor_hora)
        },
        {
          origen: 'TARIFA_COLABORADOR',
          usuario: req.user ? (req.user.username || req.user.nombre || String(req.user.id || '')) : 'ADMIN_TARIFAS'
        }
      );
    } catch (nodoHookErr) {
      console.warn('⚠️ [TARIFAS] Aviso no bloqueante en hook Nodos:', nodoHookErr.message);
    }

    res.json({ success: true, message: 'Tarifa actualizada correctamente y registrada en el historial' });
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('Error al actualizar tarifa de colaborador:', error);
    res.status(500).json({ error: 'Error interno al actualizar tarifa' });
  } finally {
    client.release();
  }
});

// --- OBTENER TARIFAS DE RENDIMIENTO ACTIVAS ---
router.get('/usuarios/tarifas/rendimiento', async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT tr.id, tr.usuario_id, tr.articulo_numero, tr.valor_por_unidad, tr.unidad_medida, 
             tr.fecha_desde, tr.activo, u.nombre_completo as colaborador_nombre,
             a.nombre as articulo_nombre
      FROM public.colaboradores_tarifas_rendimiento tr
      JOIN public.usuarios u ON tr.usuario_id = u.id
      LEFT JOIN public.articulos a ON tr.articulo_numero = a.numero
      WHERE tr.activo = true
      ORDER BY u.nombre_completo ASC, a.nombre ASC
    `);
    res.json(result.rows);
  } catch (error) {
    console.error('Error al obtener tarifas de rendimiento:', error);
    res.status(500).json({ error: 'Error interno al obtener tarifas de rendimiento' });
  }
});

// --- OBTENER HISTORIAL DE TARIFAS DE RENDIMIENTO DE UN COLABORADOR ---
router.get('/usuarios/:id/tarifas/rendimiento/historial', async (req, res) => {
  const userId = req.params.id;
  try {
    const result = await pool.query(`
      SELECT tr.id, tr.articulo_numero, tr.valor_por_unidad, tr.unidad_medida, 
             tr.fecha_desde, tr.fecha_hasta, tr.activo, tr.creado_en,
             a.nombre as articulo_nombre
      FROM public.colaboradores_tarifas_rendimiento tr
      LEFT JOIN public.articulos a ON tr.articulo_numero = a.numero
      WHERE tr.usuario_id = $1
      ORDER BY tr.activo DESC, tr.fecha_desde DESC, tr.id DESC
    `, [userId]);
    res.json(result.rows);
  } catch (error) {
    console.error('Error al obtener historial de tarifas de rendimiento:', error);
    res.status(500).json({ error: 'Error interno al obtener historial de tarifas de rendimiento' });
  }
});

// --- GUARDAR O ACTUALIZAR TARIFA DE RENDIMIENTO DE UN COLABORADOR (HISTORIAL CRONOLÓGICO) ---
router.post('/usuarios/:id/tarifas/rendimiento', async (req, res) => {
  const userId = req.params.id;
  const { articulo_numero, valor_por_unidad, unidad_medida } = req.body;

  if (!articulo_numero || valor_por_unidad === undefined || isNaN(parseFloat(valor_por_unidad)) || parseFloat(valor_por_unidad) < 0) {
    return res.status(400).json({ error: 'Datos de entrada inválidos para la tarifa de rendimiento' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // 1. Obtener la tarifa activa actual para este operario y SKU
    const currentActiveRes = await client.query(`
      SELECT id, valor_por_unidad, unidad_medida 
      FROM public.colaboradores_tarifas_rendimiento 
      WHERE usuario_id = $1 AND articulo_numero = $2 AND activo = true
    `, [userId, articulo_numero]);

    if (currentActiveRes.rowCount > 0) {
      const activeTarifa = currentActiveRes.rows[0];
      
      // Si es exactamente idéntica, commit y retorno
      if (parseFloat(activeTarifa.valor_por_unidad) === parseFloat(valor_por_unidad) && activeTarifa.unidad_medida === unidad_medida) {
        await client.query('COMMIT');
        return res.json({ success: true, message: 'La tarifa ya tiene este valor.', unchanged: true });
      }

      // 2. Inactivar la tarifa activa actual
      await client.query(`
        UPDATE public.colaboradores_tarifas_rendimiento 
        SET activo = false, fecha_hasta = CURRENT_TIMESTAMP 
        WHERE id = $1
      `, [activeTarifa.id]);
    }

    // 3. Crear el nuevo registro activo
    await client.query(`
      INSERT INTO public.colaboradores_tarifas_rendimiento 
        (usuario_id, articulo_numero, valor_por_unidad, unidad_medida, fecha_desde, activo)
      VALUES ($1, $2, $3, $4, CURRENT_TIMESTAMP, true)
    `, [userId, articulo_numero, valor_por_unidad, unidad_medida || 'kg']);

    await client.query('COMMIT');
    res.json({ success: true, message: 'Tarifa de rendimiento guardada e integrada al historial.' });
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('Error al actualizar tarifa de rendimiento:', error);
    res.status(500).json({ error: 'Error interno al guardar tarifa de rendimiento' });
  } finally {
    client.release();
  }
});

// --- DESACTIVAR TARIFA DE RENDIMIENTO DE UN COLABORADOR ---
router.post('/usuarios/:id/tarifas/rendimiento/desactivar', async (req, res) => {
  const userId = req.params.id;
  const { articulo_numero } = req.body;

  if (!articulo_numero) {
    return res.status(400).json({ error: 'Falta especificar el artículo para desactivar' });
  }

  try {
    await pool.query(`
      UPDATE public.colaboradores_tarifas_rendimiento 
      SET activo = false, fecha_hasta = CURRENT_TIMESTAMP 
      WHERE usuario_id = $1 AND articulo_numero = $2 AND activo = true
    `, [userId, articulo_numero]);
    res.json({ success: true, message: 'Tarifa desactivada correctamente.' });
  } catch (error) {
    console.error('Error al desactivar tarifa de rendimiento:', error);
    res.status(500).json({ error: 'Error interno al desactivar tarifa de rendimiento' });
  }
});

// --- HELPER OBTENER ARTÍCULOS DE PRODUCCIÓN ---
router.get('/usuarios/articulos/produccion', async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT numero, nombre 
      FROM public.articulos 
      ORDER BY nombre ASC
    `);
    res.json(result.rows);
  } catch (error) {
    console.error('Error al obtener artículos para producción:', error);
    res.status(500).json({ error: 'Error al obtener artículos' });
  }
});

// --- OBTENER USUARIO POR ID ---
router.get('/usuarios/:id', async (req, res) => {
  const userId = req.params.id;
  
  try {
    const result = await pool.query(`
      SELECT u.id, u.nombre_completo, u.usuario, u.rol_id, u.activo, u.comentario,
             r.nombre AS rol_nombre, bc.id AS cliente_bunker_id
      FROM usuarios u
      LEFT JOIN roles r ON u.rol_id = r.id
      LEFT JOIN public.bunker_clientes bc ON u.id = bc.usuario_id
      WHERE u.id = $1
    `, [userId]);

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Usuario no encontrado' });
    }

    res.json(result.rows[0]);
  } catch (error) {
    console.error('Error al obtener usuario:', error);
    res.status(500).json({ error: 'Error interno al obtener usuario' });
  }
});

// --- OBTENER USUARIOS CON PERMISO ESPECÍFICO ---
router.get('/usuarios/con-permiso/:permiso', async (req, res) => {
  const nombrePermiso = req.params.permiso;
  
  try {
    const result = await pool.query(`
      SELECT DISTINCT u.id, u.nombre_completo, u.usuario, u.activo, u.rol_id
      FROM usuarios u
      INNER JOIN roles r ON u.rol_id = r.id
      INNER JOIN roles_permisos rp ON r.id = rp.rol_id
      INNER JOIN permisos p ON rp.permiso_id = p.id
      WHERE p.nombre = $1 AND u.activo = true
      ORDER BY u.nombre_completo
    `, [nombrePermiso]);
    
    res.json(result.rows);
  } catch (error) {
    console.error('Error al obtener usuarios con permiso:', error);
    res.status(500).json({ error: 'Error interno al obtener usuarios con permiso' });
  }
});

// --- LISTAR USUARIOS ---
router.get('/usuarios', async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT u.id, u.nombre_completo, u.usuario, u.activo, r.nombre AS rol_nombre,
             bc.cliente_nombre AS cliente_bunker_nombre
      FROM usuarios u
      LEFT JOIN roles r ON u.rol_id = r.id
      LEFT JOIN public.bunker_clientes bc ON u.id = bc.usuario_id
      ORDER BY u.id
    `);
    res.json(result.rows);
  } catch (error) {
    console.error('Error al obtener usuarios:', error);
    res.status(500).json({ error: 'Error interno al obtener usuarios' });
  }
});

// --- ELIMINAR USUARIO ---
router.delete('/usuarios/:id', async (req, res) => {
  const userId = req.params.id;

  try {
    // Verificar si el usuario existe
    const userExists = await pool.query('SELECT 1 FROM usuarios WHERE id = $1', [userId]);
    if (userExists.rows.length === 0) {
      return res.status(404).json({ error: 'Usuario no encontrado' });
    }

    // Eliminar el usuario
    await pool.query('DELETE FROM usuarios WHERE id = $1', [userId]);
    res.json({ message: 'Usuario eliminado correctamente' });
  } catch (error) {
    console.error('Error al eliminar usuario:', error);
    res.status(500).json({ error: 'Error interno al eliminar usuario' });
  }
});

// --- ACTUALIZAR USUARIO ---
router.put('/usuarios/:id', async (req, res) => {
  const userId = req.params.id;
  const { nombre_completo, usuario, contraseña, rol_id, comentario, activo, cliente_bunker_id } = req.body;

  if (!nombre_completo || !usuario) {
    return res.status(400).json({ error: 'Nombre completo y usuario son obligatorios' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Verificar si el usuario existe
    const userExists = await client.query('SELECT 1 FROM usuarios WHERE id = $1', [userId]);
    if (userExists.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Usuario no encontrado' });
    }

    // Verificar si el nuevo nombre de usuario ya existe (excluyendo el usuario actual)
    const usuarioExists = await client.query(
      'SELECT 1 FROM usuarios WHERE usuario = $1 AND id != $2',
      [usuario, userId]
    );
    if (usuarioExists.rows.length > 0) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Ese nombre de usuario ya existe' });
    }

    // Construir la consulta SQL dinámicamente basada en si se incluye contraseña
    let query = `
      UPDATE usuarios 
      SET nombre_completo = $1, 
          usuario = $2, 
          rol_id = $3,
          comentario = $4,
          activo = $5
    `;
    const params = [nombre_completo, usuario, rol_id, comentario, activo];

    if (contraseña) {
      query += `, contraseña = $${params.length + 1}`;
      params.push(contraseña);
    }

    query += ` WHERE id = $${params.length + 1}`;
    params.push(userId);

    await client.query(query, params);

    // Lógica transaccional de vinculación: limpiar usuario_id previo
    await client.query(
      'UPDATE public.bunker_clientes SET usuario_id = NULL WHERE usuario_id = $1',
      [userId]
    );

    // Vincular nuevo cliente si fue provisto
    if (cliente_bunker_id) {
      await client.query(
        'UPDATE public.bunker_clientes SET usuario_id = $1 WHERE id = $2',
        [userId, cliente_bunker_id]
      );
    }

    await client.query('COMMIT');
    res.json({ message: 'Usuario actualizado correctamente' });
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('Error al actualizar usuario:', error);
    res.status(500).json({ error: 'Error interno al actualizar usuario' });
  } finally {
    client.release();
  }
});

// --- CREAR USUARIO ---
router.post('/usuarios', async (req, res) => {
  const { nombre_completo, usuario, contraseña, rol_id, cliente_bunker_id } = req.body;

  if (!nombre_completo || !usuario || !contraseña) {
    return res.status(400).json({ error: 'Faltan campos obligatorios' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const existe = await client.query('SELECT 1 FROM usuarios WHERE usuario = $1', [usuario]);
    if (existe.rows.length > 0) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Ese nombre de usuario ya existe' });
    }

    const insertRes = await client.query(
      `INSERT INTO usuarios (nombre_completo, usuario, contraseña, rol_id, activo)
       VALUES ($1, $2, $3, $4, true) RETURNING id`,
      [nombre_completo, usuario, contraseña, rol_id]
    );

    const newUserId = insertRes.rows[0].id;

    if (cliente_bunker_id) {
      await client.query(
        'UPDATE public.bunker_clientes SET usuario_id = $1 WHERE id = $2',
        [newUserId, cliente_bunker_id]
      );
    }

    await client.query('COMMIT');
    res.status(201).json({ message: 'Usuario creado' });
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('Error al crear usuario:', error);
    res.status(500).json({ error: 'Error interno al crear usuario' });
  } finally {
    client.release();
  }
});

// --- OBTENER ROL POR ID ---
router.get('/roles/:id', async (req, res) => {
  const rolId = req.params.id;
  
  try {
    const result = await pool.query('SELECT id, nombre, descripcion FROM roles WHERE id = $1', [rolId]);

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Rol no encontrado' });
    }

    res.json(result.rows[0]);
  } catch (error) {
    console.error('Error al obtener rol:', error);
    res.status(500).json({ error: 'Error interno al obtener rol' });
  }
});

// --- LISTAR ROLES ---
router.get('/roles', async (req, res) => {
  try {
    const result = await pool.query('SELECT id, nombre, descripcion FROM roles ORDER BY nombre');
    res.json(result.rows);
  } catch (error) {
    console.error('Error al obtener roles:', error);
    res.status(500).json({ error: 'Error interno al obtener roles' });
  }
});

// --- ELIMINAR ROL ---
router.delete('/roles/:id', async (req, res) => {
  const rolId = req.params.id;

  try {
    // Verificar si el rol existe
    const rolExists = await pool.query('SELECT 1 FROM roles WHERE id = $1', [rolId]);
    if (rolExists.rows.length === 0) {
      return res.status(404).json({ error: 'Rol no encontrado' });
    }

    // Verificar si hay usuarios usando este rol
    const usersWithRole = await pool.query('SELECT 1 FROM usuarios WHERE rol_id = $1', [rolId]);
    if (usersWithRole.rows.length > 0) {
      return res.status(400).json({ error: 'No se puede eliminar el rol porque hay usuarios que lo tienen asignado' });
    }

    // Eliminar permisos asociados al rol
    await pool.query('DELETE FROM roles_permisos WHERE rol_id = $1', [rolId]);
    
    // Eliminar el rol
    await pool.query('DELETE FROM roles WHERE id = $1', [rolId]);
    
    res.json({ message: 'Rol eliminado correctamente' });
  } catch (error) {
    console.error('Error al eliminar rol:', error);
    res.status(500).json({ error: 'Error interno al eliminar rol' });
  }
});

// --- ACTUALIZAR ROL ---
router.put('/roles/:id', async (req, res) => {
  const rolId = req.params.id;
  const { nombre, descripcion } = req.body;

  if (!nombre) {
    return res.status(400).json({ error: 'El nombre del rol es obligatorio' });
  }

  try {
    // Verificar si el rol existe
    const rolExists = await pool.query('SELECT 1 FROM roles WHERE id = $1', [rolId]);
    if (rolExists.rows.length === 0) {
      return res.status(404).json({ error: 'Rol no encontrado' });
    }

    // Verificar si el nuevo nombre ya existe (excluyendo el rol actual)
    const nombreExists = await pool.query(
      'SELECT 1 FROM roles WHERE nombre = $1 AND id != $2',
      [nombre, rolId]
    );
    if (nombreExists.rows.length > 0) {
      return res.status(400).json({ error: 'Ya existe un rol con ese nombre' });
    }

    // Actualizar el rol
    await pool.query(
      'UPDATE roles SET nombre = $1, descripcion = $2 WHERE id = $3',
      [nombre, descripcion || null, rolId]
    );

    res.json({ message: 'Rol actualizado correctamente' });
  } catch (error) {
    console.error('Error al actualizar rol:', error);
    res.status(500).json({ error: 'Error interno al actualizar rol' });
  }
});

// --- CREAR ROL ---
router.post('/roles', async (req, res) => {
  const { nombre, descripcion } = req.body;

  if (!nombre) {
    return res.status(400).json({ error: 'El nombre del rol es obligatorio' });
  }

  try {
    const existe = await pool.query('SELECT 1 FROM roles WHERE nombre = $1', [nombre]);
    if (existe.rows.length > 0) {
      return res.status(400).json({ error: 'Ese rol ya existe' });
    }

    await pool.query(
      `INSERT INTO roles (nombre, descripcion) VALUES ($1, $2)`,
      [nombre, descripcion || null]
    );

    res.status(201).json({ message: 'Rol creado correctamente' });
  } catch (error) {
    console.error('Error al crear rol:', error);
    res.status(500).json({ error: 'Error interno al crear rol' });
  }
});

// --- LISTAR PERMISOS ---
router.get('/permisos', async (req, res) => {
  try {
    const result = await pool.query('SELECT id, nombre, descripcion FROM permisos ORDER BY nombre');
    res.json(result.rows);
  } catch (error) {
    console.error('Error al obtener permisos:', error);
    res.status(500).json({ error: 'Error interno al obtener permisos' });
  }
});

// --- CREAR PERMISO ---
router.post('/permisos', async (req, res) => {
  const { nombre, descripcion } = req.body;

  if (!nombre) {
    return res.status(400).json({ error: 'El nombre del permiso es obligatorio' });
  }

  try {
    const existe = await pool.query('SELECT 1 FROM permisos WHERE nombre = $1', [nombre]);
    if (existe.rows.length > 0) {
      return res.status(400).json({ error: 'Ese permiso ya existe' });
    }

    await pool.query(
      `INSERT INTO permisos (nombre, descripcion) VALUES ($1, $2)`,
      [nombre, descripcion || null]
    );

    res.status(201).json({ message: 'Permiso creado correctamente' });
  } catch (error) {
    console.error('Error al crear permiso:', error);
    res.status(500).json({ error: 'Error interno al crear permiso' });
  }
});

// --- LISTAR PERMISOS DE UN ROL ---
router.get('/roles/:id/permisos', async (req, res) => {
  const rolId = req.params.id;

  try {
    const result = await pool.query(`
      SELECT p.id, p.nombre, p.descripcion
      FROM permisos p
      INNER JOIN roles_permisos rp ON p.id = rp.permiso_id
      WHERE rp.rol_id = $1
    `, [rolId]);

    res.json(result.rows);
  } catch (error) {
    console.error('Error al obtener permisos del rol:', error);
    res.status(500).json({ error: 'Error interno al obtener permisos del rol' });
  }
});

// --- ACTUALIZAR PERMISO ---
router.put('/permisos/:id', async (req, res) => {
  const permisoId = req.params.id;
  const { nombre, descripcion } = req.body;

  if (!nombre) {
    return res.status(400).json({ error: 'El nombre del permiso es obligatorio' });
  }

  try {
    // Verificar si el permiso existe
    const permisoExists = await pool.query('SELECT 1 FROM permisos WHERE id = $1', [permisoId]);
    if (permisoExists.rows.length === 0) {
      return res.status(404).json({ error: 'Permiso no encontrado' });
    }

    // Verificar si el nuevo nombre ya existe (excluyendo el permiso actual)
    const nombreExists = await pool.query(
      'SELECT 1 FROM permisos WHERE nombre = $1 AND id != $2',
      [nombre, permisoId]
    );
    if (nombreExists.rows.length > 0) {
      return res.status(400).json({ error: 'Ya existe un permiso con ese nombre' });
    }

    // Actualizar el permiso
    await pool.query(
      'UPDATE permisos SET nombre = $1, descripcion = $2 WHERE id = $3',
      [nombre, descripcion || null, permisoId]
    );

    res.json({ message: 'Permiso actualizado correctamente' });
  } catch (error) {
    console.error('Error al actualizar permiso:', error);
    res.status(500).json({ error: 'Error interno al actualizar permiso' });
  }
});

// --- ELIMINAR PERMISO ---
router.delete('/permisos/:id', async (req, res) => {
  const permisoId = req.params.id;

  try {
    // Verificar si el permiso existe
    const permisoExists = await pool.query('SELECT 1 FROM permisos WHERE id = $1', [permisoId]);
    if (permisoExists.rows.length === 0) {
      return res.status(404).json({ error: 'Permiso no encontrado' });
    }

    // Eliminar las asignaciones del permiso a roles
    await pool.query('DELETE FROM roles_permisos WHERE permiso_id = $1', [permisoId]);
    
    // Eliminar el permiso
    await pool.query('DELETE FROM permisos WHERE id = $1', [permisoId]);
    
    res.json({ message: 'Permiso eliminado correctamente' });
  } catch (error) {
    console.error('Error al eliminar permiso:', error);
    res.status(500).json({ error: 'Error interno al eliminar permiso' });
  }
});

// --- ASIGNAR / QUITAR PERMISO A ROL ---
router.post('/roles/:id/permisos', async (req, res) => {
  const rolId = req.params.id;
  const { permisoId, permitir } = req.body;

  if (!permisoId || typeof permitir !== 'boolean') {
    return res.status(400).json({ error: 'Faltan datos requeridos' });
  }

  try {
    if (permitir) {
      await pool.query(`
        INSERT INTO roles_permisos (rol_id, permiso_id)
        VALUES ($1, $2)
        ON CONFLICT DO NOTHING
      `, [rolId, permisoId]);
      res.status(200).json({ message: 'Permiso asignado' });
    } else {
      await pool.query(`
        DELETE FROM roles_permisos
        WHERE rol_id = $1 AND permiso_id = $2
      `, [rolId, permisoId]);
      res.status(200).json({ message: 'Permiso quitado' });
    }
  } catch (error) {
    console.error('Error al modificar permisos del rol:', error);
    res.status(500).json({ error: 'Error interno al modificar permisos del rol' });
  }
});

// --- OBTENER CLIENTES BÚNKER PARA VINCULACIÓN ---
router.get('/bunker_clientes', async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT bc.id, bc.codigo_bunker_cliente, bc.cliente_nombre, bc.usuario_id
      FROM public.bunker_clientes bc
      WHERE ${sqlExcluirSubcuentasNodosUnificadas('bc')}
      ORDER BY bc.cliente_nombre ASC
    `);
    res.json(result.rows);
  } catch (error) {
    console.error('Error al obtener clientes búnker:', error);
    res.status(500).json({ error: 'Error interno al obtener clientes búnker' });
  }
});

module.exports = router;