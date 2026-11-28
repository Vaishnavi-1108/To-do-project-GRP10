import { pool as defaultPool } from '../db.js';

export default async function adminRoutes(app, opts = {}) {
  const db = opts.db ?? defaultPool;

  app.addHook('onRequest', app.authenticate); // must be logged in
  const allowRead = permission => async (request, reply) => {
    if (request.user.role !== 'admin' &&
        !(request.user.portal === 'admin' && request.user.permissions?.includes(permission))) {
      return reply.code(403).send({ message: 'This account does not have access to this section.' });
    }
  };

  // GET /api/admin/users -> all users (never send password_hash)
  app.get('/users', { preHandler: allowRead('view_users') }, async () => {
    const { rows } = await db.query(
      'SELECT id, name, email, role, group_name, permissions, is_active, created_at FROM users ORDER BY id'
    );
    return rows;
  });

  // GET /api/admin/groups -> distinct non-empty group names from registered users
  app.get('/groups', { preHandler: allowRead('view_users') }, async () => {
    const { rows } = await db.query(
      `SELECT MIN(TRIM(group_name)) AS group_name
       FROM users
       WHERE group_name IS NOT NULL AND TRIM(group_name) <> ''
       GROUP BY LOWER(TRIM(group_name))
       ORDER BY MIN(TRIM(group_name))`
    );
    return rows.map(row => row.group_name);
  });

  // GET /api/admin/tasks -> every task from every user
  app.get('/tasks', { preHandler: allowRead('view_tasks') }, async () => {
    const { rows } = await db.query(
      `SELECT id, user_id, title, description, status, priority, due_date, completed_at, created_at, updated_at
       FROM tasks ORDER BY created_at DESC`
    );
    return rows;
  });

  // GET /api/admin/stats -> task statistics (overall + per user)
  app.get('/stats', { preHandler: [allowRead('view_tasks'), allowRead('view_users')] }, async () => {
    const totals = await db.query(
      `SELECT COUNT(*)::int AS total,
              COUNT(*) FILTER (WHERE status = 'pending')::int AS pending,
              COUNT(*) FILTER (WHERE status = 'completed')::int AS completed
       FROM tasks`
    );
    const perUser = await db.query('SELECT * FROM user_task_stats ORDER BY user_id');
    return { ...totals.rows[0], users: perUser.rows };
  });

  // GET /api/admin/notifications -> recent notifications sent by admins
  app.get('/notifications', { preHandler: app.requireAdmin }, async () => {
    const { rows } = await db.query(
      `SELECT n.id, n.title, n.message, n.target_type, n.target_group, n.target_user_id,
              n.created_at, creator.name AS sender_name,
              target.name AS target_user_name, target.email AS target_user_email
       FROM notifications n
       JOIN users creator ON creator.id = n.created_by
       LEFT JOIN users target ON target.id = n.target_user_id
       ORDER BY n.created_at DESC, n.id DESC
       LIMIT 50`
    );
    return rows;
  });

  // POST /api/admin/notifications -> send a notification to all users, one group, or one user
  app.post('/notifications', {
    preHandler: app.requireAdmin,
    schema: {
      body: {
        type: 'object',
        required: ['title', 'message', 'target_type'],
        properties: {
          title: { type: 'string', minLength: 1, maxLength: 150 },
          message: { type: 'string', minLength: 1, maxLength: 2000 },
          target_type: { type: 'string', enum: ['all', 'group', 'user'] },
          target_group: { type: ['string', 'null'], maxLength: 50 },
          target_user_id: { type: ['integer', 'null'] }
        }
      }
    }
  }, async (request, reply) => {
    const title = request.body.title.trim();
    const message = request.body.message.trim();
    const { target_type } = request.body;

    if (!title) return reply.code(400).send({ message: 'Notification title is required.' });
    if (!message) return reply.code(400).send({ message: 'Notification message is required.' });

    let targetGroup = null;
    let targetUserId = null;

    if (target_type === 'group') {
      targetGroup = request.body.target_group?.trim() || '';
      if (!targetGroup) {
        return reply.code(400).send({ message: 'Please select a group for group notifications.' });
      }
    } else if (target_type === 'user') {
      targetUserId = request.body.target_user_id;
      if (!Number.isInteger(targetUserId) || targetUserId <= 0) {
        return reply.code(400).send({ message: 'Please select a user for direct notifications.' });
      }
      const userCheck = await db.query('SELECT id FROM users WHERE id = $1', [targetUserId]);
      if (!userCheck.rows[0]) {
        return reply.code(404).send({ message: 'Selected user not found.' });
      }
    }

    const { rows } = await db.query(
      `INSERT INTO notifications (title, message, target_type, target_group, target_user_id, created_by)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, title, message, target_type, target_group, target_user_id, created_by, created_at`,
      [title, message, target_type, targetGroup, targetUserId, request.user.id]
    );
    return reply.code(201).send(rows[0]);
  });

  // PATCH /api/admin/users/:id { name } or { is_active } or { role, permissions }
  app.patch('/users/:id', {
    preHandler: app.requireAdmin,
    schema: {
      params: { type: 'object', properties: { id: { type: 'integer' } } },
      body: {
        type: 'object',
        minProperties: 1,
        properties: {
          name: { type: 'string', minLength: 1, maxLength: 100 },
          is_active: { type: 'boolean' },
          role: { type: 'string', enum: ['user', 'admin'] },
          permissions: { type: 'array', uniqueItems: true, items: { type: 'string', enum: ['view_tasks', 'view_users'] } }
        }
      }
    }
  }, async (request, reply) => {
    const { name, is_active, role, permissions } = request.body;
    if ((is_active === false || role !== undefined || permissions !== undefined) && request.params.id === request.user.id) {
      return reply.code(400).send({ message: "You can't change your own access." });
    }
    if (name !== undefined && !name.trim()) return reply.code(400).send({ message: 'Name is required.' });
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      // Lock in ID order so simultaneous changes cannot remove every active admin.
      const locked = await client.query(
        'SELECT id, role, is_active FROM users WHERE id = ANY($1::int[]) ORDER BY id FOR UPDATE',
        [[request.user.id, request.params.id]]
      );
      const actor = locked.rows.find(row => row.id === request.user.id);
      if (!actor?.is_active || actor.role !== 'admin') {
        await client.query('ROLLBACK');
        return reply.code(403).send({ message: 'Full admin access is required.' });
      }
      const { rows } = await client.query(
        `UPDATE users SET name = COALESCE($2, name), is_active = COALESCE($3, is_active),
         role = COALESCE($4, role), permissions = CASE WHEN COALESCE($4, role) = 'admin'
         THEN '{}'::text[] ELSE COALESCE($5::text[], permissions) END
         WHERE id = $1 RETURNING id, name, email, role, group_name, permissions, is_active, created_at`,
        [request.params.id, name?.trim() ?? null, is_active ?? null, role ?? null, permissions?.sort() ?? null]
      );
      await client.query('COMMIT');
      if (!rows[0]) return reply.code(404).send({ message: 'User not found.' });
      return rows[0];
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
  });
}
