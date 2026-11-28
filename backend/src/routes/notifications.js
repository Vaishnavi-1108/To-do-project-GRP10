import { pool as defaultPool } from '../db.js';

const VISIBLE_CONDITION = `(
  n.target_type = 'all'
  OR (n.target_type = 'user' AND n.target_user_id = $1)
  OR (n.target_type = 'group' AND $2::text IS NOT NULL AND LOWER(TRIM(n.target_group)) = LOWER(TRIM($2)))
)`;

export default async function notificationRoutes(app, opts = {}) {
  const db = opts.db ?? defaultPool;

  app.addHook('onRequest', app.authenticate);

  async function getUserGroup(userId) {
    const { rows } = await db.query('SELECT group_name FROM users WHERE id = $1', [userId]);
    const group = rows[0]?.group_name?.trim();
    return group || null;
  }

  // GET /api/notifications -> notifications visible to the logged-in user + unread count
  app.get('/', async (request) => {
    const userId = request.user.id;
    const groupName = await getUserGroup(userId);
    const { rows } = await db.query(
      `SELECT n.id, n.title, n.message, n.target_type, n.target_group, n.target_user_id,
              n.created_at, creator.name AS sender_name,
              (nr.read_at IS NOT NULL) AS is_read,
              nr.read_at
       FROM notifications n
       JOIN users creator ON creator.id = n.created_by
       LEFT JOIN notification_reads nr
         ON nr.notification_id = n.id AND nr.user_id = $1
       WHERE ${VISIBLE_CONDITION}
       ORDER BY n.created_at DESC, n.id DESC`,
      [userId, groupName]
    );
    const unreadCount = rows.reduce((count, row) => count + (row.is_read ? 0 : 1), 0);
    return { notifications: rows, unreadCount };
  });

  // PATCH /api/notifications/read-all -> marks all visible notifications as read for this user
  app.patch('/read-all', async (request) => {
    const userId = request.user.id;
    const groupName = await getUserGroup(userId);
    await db.query(
      `INSERT INTO notification_reads (notification_id, user_id)
       SELECT n.id, $1
       FROM notifications n
       WHERE ${VISIBLE_CONDITION}
       ON CONFLICT (notification_id, user_id) DO NOTHING`,
      [userId, groupName]
    );
    return { unreadCount: 0 };
  });

  // PATCH /api/notifications/:id/read -> marks one visible notification as read
  app.patch('/:id/read', {
    schema: { params: { type: 'object', properties: { id: { type: 'integer' } } } }
  }, async (request, reply) => {
    const userId = request.user.id;
    const notificationId = request.params.id;
    const groupName = await getUserGroup(userId);

    // Ensure the notification exists and is actually targeted to this user or their group.
    const visible = await db.query(
      `SELECT n.id FROM notifications n WHERE n.id = $3 AND ${VISIBLE_CONDITION}`,
      [userId, groupName, notificationId]
    );
    if (!visible.rows[0]) {
      return reply.code(404).send({ message: 'Notification not found.' });
    }

    const { rows } = await db.query(
      `INSERT INTO notification_reads (notification_id, user_id)
       VALUES ($1, $2)
       ON CONFLICT (notification_id, user_id) DO UPDATE SET read_at = notification_reads.read_at
       RETURNING notification_id AS id, read_at`,
      [notificationId, userId]
    );
    return { id: notificationId, is_read: true, read_at: rows[0]?.read_at ?? new Date().toISOString() };
  });
}
