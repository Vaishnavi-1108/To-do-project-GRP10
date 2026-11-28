import test from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';

process.env.JWT_SECRET = 'test-secret-key-for-taskfolio-tests';

const { pool } = await import('../src/db.js');
const { createApp } = await import('../src/app.js');
const { buildSmartPrioritizerPrompt, normalizeAiPrioritization } = await import('../src/routes/ai.js');

function createInMemoryDb() {
  const adminHash = bcrypt.hashSync('Admin@123', 4);
  const userHash = bcrypt.hashSync('User@123', 4);

  const state = {
    users: [
      {
        id: 1, name: 'Admin', email: 'admin@todo.test', group_name: null,
        permissions: [], password_hash: adminHash, role: 'admin', is_active: true,
        created_at: '2026-11-01T10:00:00Z'
      },
      {
        id: 2, name: 'Legacy User', email: 'legacy@todo.test', group_name: null,
        permissions: [], password_hash: userHash, role: 'user', is_active: true,
        created_at: '2026-11-02T10:00:00Z'
      },
      {
        id: 3, name: 'Riya Sharma', email: 'riya@todo.test', group_name: 'GRP 10',
        permissions: [], password_hash: userHash, role: 'user', is_active: true,
        created_at: '2026-11-03T10:00:00Z'
      },
      {
        id: 4, name: 'Other Group', email: 'other@todo.test', group_name: 'GRP 11',
        permissions: [], password_hash: userHash, role: 'user', is_active: true,
        created_at: '2026-11-04T10:00:00Z'
      }
    ],
    tasks: [
      {
        id: 101, user_id: 3, title: 'Submit Task 3', description: 'Final deliverable',
        status: 'pending', priority: 'medium', due_date: '2026-11-27',
        completed_at: null, created_at: '2026-11-25T10:00:00Z', updated_at: '2026-11-25T10:00:00Z'
      },
      {
        id: 102, user_id: 3, title: 'Organize notes', description: '',
        status: 'pending', priority: 'low', due_date: null,
        completed_at: null, created_at: '2026-11-24T10:00:00Z', updated_at: '2026-11-24T10:00:00Z'
      },
      {
        id: 103, user_id: 3, title: 'Completed setup', description: 'Already done',
        status: 'completed', priority: 'high', due_date: '2026-11-20',
        completed_at: '2026-11-20T12:00:00Z', created_at: '2026-11-19T10:00:00Z', updated_at: '2026-11-20T12:00:00Z'
      },
      {
        id: 201, user_id: 4, title: 'Other user task', description: 'Private',
        status: 'pending', priority: 'high', due_date: '2026-11-28',
        completed_at: null, created_at: '2026-11-25T10:00:00Z', updated_at: '2026-11-25T10:00:00Z'
      }
    ],
    notifications: [],
    notificationReads: [],
    nextUserId: 5,
    nextNotificationId: 1
  };

  function isVisible(n, userId, groupName) {
    if (n.target_type === 'all') return true;
    if (n.target_type === 'user') return n.target_user_id === userId;
    if (n.target_type === 'group') {
      return Boolean(groupName && n.target_group && groupName.trim().toLowerCase() === n.target_group.trim().toLowerCase());
    }
    return false;
  }

  async function query(sql, params = []) {
    const text = sql.replace(/\s+/g, ' ').trim();

    if (text.startsWith('SELECT role, permissions, is_active FROM users WHERE id = $1')) {
      const user = state.users.find(u => u.id === params[0]);
      return { rows: user ? [{ role: user.role, permissions: user.permissions, is_active: user.is_active }] : [] };
    }

    if (text.startsWith('INSERT INTO users (name, email, password_hash, group_name)')) {
      const [name, email, password_hash, group_name] = params;
      if (state.users.some(u => u.email.toLowerCase() === email.toLowerCase())) {
        const err = new Error('duplicate key');
        err.code = '23505';
        throw err;
      }
      const user = {
        id: state.nextUserId++,
        name, email, group_name, permissions: [], password_hash,
        role: 'user', is_active: true, created_at: new Date().toISOString()
      };
      state.users.push(user);
      return { rows: [{ id: user.id, name: user.name, email: user.email, role: user.role, group_name: user.group_name }] };
    }

    if (text.startsWith('SELECT id, name, email, role, group_name, permissions, is_active, password_hash FROM users WHERE LOWER(email)')) {
      const user = state.users.find(u => u.email.toLowerCase() === String(params[0]).toLowerCase());
      return { rows: user ? [user] : [] };
    }

    if (text.startsWith('SELECT id, name, email, role, group_name, permissions, is_active, created_at FROM users ORDER BY id')) {
      return {
        rows: [...state.users]
          .sort((a, b) => a.id - b.id)
          .map(({ password_hash, ...rest }) => rest)
      };
    }

    if (text.startsWith('SELECT MIN(TRIM(group_name)) AS group_name FROM users')) {
      const seen = new Map();
      for (const u of state.users) {
        if (u.group_name && u.group_name.trim()) {
          const key = u.group_name.trim().toLowerCase();
          if (!seen.has(key)) seen.set(key, u.group_name.trim());
        }
      }
      return { rows: [...seen.values()].sort().map(group_name => ({ group_name })) };
    }

    if (text.startsWith('SELECT id FROM users WHERE id = $1')) {
      const u = state.users.find(x => x.id === params[0]);
      return { rows: u ? [{ id: u.id }] : [] };
    }

    if (text.startsWith('SELECT group_name FROM users WHERE id = $1')) {
      const u = state.users.find(x => x.id === params[0]);
      return { rows: u ? [{ group_name: u.group_name }] : [] };
    }

    if (text.startsWith('INSERT INTO notifications')) {
      const [title, message, target_type, target_group, target_user_id, created_by] = params;
      const row = {
        id: state.nextNotificationId++,
        title, message, target_type, target_group, target_user_id, created_by,
        created_at: new Date().toISOString()
      };
      state.notifications.push(row);
      return { rows: [row] };
    }

    if (text.includes('FROM notifications n JOIN users creator ON creator.id = n.created_by LEFT JOIN users target')) {
      const rows = [...state.notifications]
        .sort((a, b) => b.id - a.id)
        .map(n => {
          const creator = state.users.find(u => u.id === n.created_by);
          const target = n.target_user_id ? state.users.find(u => u.id === n.target_user_id) : null;
          return {
            ...n,
            sender_name: creator?.name ?? 'Admin',
            target_user_name: target?.name ?? null,
            target_user_email: target?.email ?? null
          };
        });
      return { rows };
    }

    if (text.includes('FROM notifications n JOIN users creator ON creator.id = n.created_by LEFT JOIN notification_reads nr')) {
      const [userId, groupName] = params;
      const rows = [...state.notifications]
        .filter(n => isVisible(n, userId, groupName))
        .sort((a, b) => b.id - a.id)
        .map(n => {
          const creator = state.users.find(u => u.id === n.created_by);
          const read = state.notificationReads.find(r => r.notification_id === n.id && r.user_id === userId);
          return {
            id: n.id,
            title: n.title,
            message: n.message,
            target_type: n.target_type,
            target_group: n.target_group,
            target_user_id: n.target_user_id,
            created_at: n.created_at,
            sender_name: creator?.name ?? 'Admin',
            is_read: Boolean(read),
            read_at: read?.read_at ?? null
          };
        });
      return { rows };
    }

    if (text.startsWith('SELECT n.id FROM notifications n WHERE n.id = $3')) {
      const [userId, groupName, notificationId] = params;
      const n = state.notifications.find(x => x.id === notificationId && isVisible(x, userId, groupName));
      return { rows: n ? [{ id: n.id }] : [] };
    }

    if (text.startsWith('INSERT INTO notification_reads (notification_id, user_id) VALUES')) {
      const [notificationId, userId] = params;
      let existing = state.notificationReads.find(r => r.notification_id === notificationId && r.user_id === userId);
      if (!existing) {
        existing = { notification_id: notificationId, user_id: userId, read_at: new Date().toISOString() };
        state.notificationReads.push(existing);
      }
      return { rows: [{ id: notificationId, read_at: existing.read_at }] };
    }

    if (text.startsWith('INSERT INTO notification_reads (notification_id, user_id) SELECT n.id')) {
      const [userId, groupName] = params;
      for (const n of state.notifications) {
        if (isVisible(n, userId, groupName)) {
          if (!state.notificationReads.some(r => r.notification_id === n.id && r.user_id === userId)) {
            state.notificationReads.push({ notification_id: n.id, user_id: userId, read_at: new Date().toISOString() });
          }
        }
      }
      return { rows: [] };
    }

    if (text.includes("FROM tasks WHERE user_id = $1 AND status = 'pending'")) {
      const rows = state.tasks.filter(t => t.user_id === params[0] && t.status === 'pending');
      return { rows };
    }

    throw new Error(`Unhandled SQL in test mock: ${text}`);
  }

  return { query, state };
}

test('Group registration, backward compatibility, and admin directory', async () => {
  const db = createInMemoryDb();
  pool.query = db.query; // auth.js uses pool directly
  const app = await createApp({ db, logger: false });

  // Missing group_name fails validation
  const badReg = await app.inject({
    method: 'POST',
    url: '/api/auth/register',
    payload: { name: 'Vaishnavi', email: 'vaishnavi@todo.test', password: 'Password123' }
  });
  assert.equal(badReg.statusCode, 400);

  // Register with GRP 10
  const goodReg = await app.inject({
    method: 'POST',
    url: '/api/auth/register',
    payload: { name: 'Vaishnavi', email: 'vaishnavi@todo.test', password: 'Password123', group_name: 'GRP 10' }
  });
  assert.equal(goodReg.statusCode, 201);
  assert.equal(goodReg.json().group_name, 'GRP 10');

  // Legacy user with null group_name can still log in
  const legacyLogin = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { email: 'legacy@todo.test', password: 'User@123', portal: 'user' }
  });
  assert.equal(legacyLogin.statusCode, 200);
  assert.equal(legacyLogin.json().user.group_name, null);

  // Admin logs in and sees group_name in user directory
  const adminLogin = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { email: 'admin@todo.test', password: 'Admin@123', portal: 'admin' }
  });
  assert.equal(adminLogin.statusCode, 200);
  const adminToken = adminLogin.json().token;

  const usersRes = await app.inject({
    method: 'GET',
    url: '/api/admin/users',
    headers: { authorization: `Bearer ${adminToken}` }
  });
  assert.equal(usersRes.statusCode, 200);
  const vaishnavi = usersRes.json().find(u => u.email === 'vaishnavi@todo.test');
  assert.equal(vaishnavi.group_name, 'GRP 10');

  const groupsRes = await app.inject({
    method: 'GET',
    url: '/api/admin/groups',
    headers: { authorization: `Bearer ${adminToken}` }
  });
  assert.equal(groupsRes.statusCode, 200);
  assert.deepEqual(groupsRes.json(), ['GRP 10', 'GRP 11']);

  await app.close();
});

test('Group-wise notifications: all, group, individual, isolation, and read tracking', async () => {
  const db = createInMemoryDb();
  pool.query = db.query;
  const app = await createApp({ db, logger: false });

  const adminToken = (await app.inject({
    method: 'POST', url: '/api/auth/login',
    payload: { email: 'admin@todo.test', password: 'Admin@123', portal: 'admin' }
  })).json().token;

  const riyaToken = (await app.inject({
    method: 'POST', url: '/api/auth/login',
    payload: { email: 'riya@todo.test', password: 'User@123', portal: 'user' }
  })).json().token;

  const otherToken = (await app.inject({
    method: 'POST', url: '/api/auth/login',
    payload: { email: 'other@todo.test', password: 'User@123', portal: 'user' }
  })).json().token;

  // Non-admin cannot send notifications
  const forbidden = await app.inject({
    method: 'POST', url: '/api/admin/notifications',
    headers: { authorization: `Bearer ${riyaToken}` },
    payload: { title: 'Hack', message: 'Nope', target_type: 'all' }
  });
  assert.equal(forbidden.statusCode, 403);

  // Admin sends to All, GRP 10, GRP 11, and User #3 (Riya)
  const nAll = await app.inject({
    method: 'POST', url: '/api/admin/notifications',
    headers: { authorization: `Bearer ${adminToken}` },
    payload: { title: 'All Notice', message: 'Welcome everyone', target_type: 'all' }
  });
  assert.equal(nAll.statusCode, 201);

  const nGrp10 = await app.inject({
    method: 'POST', url: '/api/admin/notifications',
    headers: { authorization: `Bearer ${adminToken}` },
    payload: { title: 'GRP 10 Sync', message: 'Meeting at 5pm', target_type: 'group', target_group: 'GRP 10' }
  });
  assert.equal(nGrp10.statusCode, 201);

  const nGrp11 = await app.inject({
    method: 'POST', url: '/api/admin/notifications',
    headers: { authorization: `Bearer ${adminToken}` },
    payload: { title: 'GRP 11 Only', message: 'Secret for 11', target_type: 'group', target_group: 'GRP 11' }
  });
  assert.equal(nGrp11.statusCode, 201);

  const nRiya = await app.inject({
    method: 'POST', url: '/api/admin/notifications',
    headers: { authorization: `Bearer ${adminToken}` },
    payload: { title: 'For Riya', message: 'Direct ping', target_type: 'user', target_user_id: 3 }
  });
  assert.equal(nRiya.statusCode, 201);

  // Riya sees All + GRP 10 + Direct (3 unread), NOT GRP 11
  const riyaInbox = await app.inject({
    method: 'GET', url: '/api/notifications',
    headers: { authorization: `Bearer ${riyaToken}` }
  });
  assert.equal(riyaInbox.statusCode, 200);
  const riyaBody = riyaInbox.json();
  assert.equal(riyaBody.unreadCount, 3);
  assert.equal(riyaBody.notifications.some(n => n.title === 'GRP 11 Only'), false);

  // Riya cannot mark GRP 11 notification as read
  const grp11Id = nGrp11.json().id;
  const blockedRead = await app.inject({
    method: 'PATCH', url: `/api/notifications/${grp11Id}/read`,
    headers: { authorization: `Bearer ${riyaToken}` }
  });
  assert.equal(blockedRead.statusCode, 404);

  // Riya marks GRP 10 notification as read -> unreadCount drops to 2
  const grp10Id = nGrp10.json().id;
  const markOne = await app.inject({
    method: 'PATCH', url: `/api/notifications/${grp10Id}/read`,
    headers: { authorization: `Bearer ${riyaToken}` }
  });
  assert.equal(markOne.statusCode, 200);
  assert.equal(markOne.json().is_read, true);

  const riyaAfter = (await app.inject({
    method: 'GET', url: '/api/notifications',
    headers: { authorization: `Bearer ${riyaToken}` }
  })).json();
  assert.equal(riyaAfter.unreadCount, 2);

  // Other user (GRP 11) sees All + GRP 11 (2 unread), NOT GRP 10 or Riya direct
  const otherInbox = (await app.inject({
    method: 'GET', url: '/api/notifications',
    headers: { authorization: `Bearer ${otherToken}` }
  })).json();
  assert.equal(otherInbox.unreadCount, 2);
  assert.equal(otherInbox.notifications.some(n => n.title === 'GRP 10 Sync' || n.title === 'For Riya'), false);

  await app.close();
});

test('AI Smart Prioritizer: shared prompt, Gemini & Grok parity, pending-only, and error handling', async () => {
  const db = createInMemoryDb();
  pool.query = db.query;

  const capturedPrompts = [];
  process.env.GEMINI_API_KEY = 'fake-gemini-key';
  process.env.GEMINI_MODEL = 'gemini-2.5-flash';
  process.env.XAI_API_KEY = 'fake-xai-key';
  process.env.XAI_MODEL = 'grok-3-mini';

  const mockFetch = async (url, init) => {
    const parsedBody = JSON.parse(init.body);
    if (url.includes('generativelanguage.googleapis.com')) {
      capturedPrompts.push({ provider: 'gemini', prompt: parsedBody.contents[0].parts[0].text });
      return new Response(JSON.stringify({
        candidates: [{
          content: {
            parts: [{
              text: JSON.stringify({
                rankedTasks: [
                  { taskId: 101, taskTitle: 'Submit Task 3', rank: 1, suggestedPriority: 'High', reason: 'It is overdue and critical.' },
                  { taskId: 102, taskTitle: 'Organize notes', rank: 2, suggestedPriority: 'Low', reason: 'No due date is set.' }
                ]
              })
            }]
          }
        }]
      }), { status: 200 });
    }
    if (url.includes('api.x.ai')) {
      capturedPrompts.push({ provider: 'grok', prompt: parsedBody.messages[0].content });
      return new Response(JSON.stringify({
        choices: [{
          message: {
            content: '```json\n' + JSON.stringify({
              rankedTasks: [
                { taskId: 101, taskTitle: 'Submit Task 3', rank: 1, suggestedPriority: 'High', reason: 'Past due date makes this top priority.' },
                { taskId: 102, taskTitle: 'Organize notes', rank: 2, suggestedPriority: 'Low', reason: 'Flexible with no deadline.' }
              ]
            }) + '\n```'
          }
        }]
      }), { status: 200 });
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const app = await createApp({ db, fetchImpl: mockFetch, logger: false });

  const riyaToken = (await app.inject({
    method: 'POST', url: '/api/auth/login',
    payload: { email: 'riya@todo.test', password: 'User@123', portal: 'user' }
  })).json().token;

  // Unauthenticated request rejected
  const unauth = await app.inject({
    method: 'POST', url: '/api/ai/smart-prioritizer',
    payload: { provider: 'gemini', tasks: [] }
  });
  assert.equal(unauth.statusCode, 401);

  // Even if client sends another user's tasks, backend ignores them and uses Riya's DB pending tasks only
  const geminiRes = await app.inject({
    method: 'POST', url: '/api/ai/smart-prioritizer',
    headers: { authorization: `Bearer ${riyaToken}` },
    payload: { provider: 'gemini', tasks: [{ id: 201, title: 'Other user task', user_id: 4 }] }
  });
  assert.equal(geminiRes.statusCode, 200);
  const gJson = geminiRes.json();
  assert.equal(gJson.provider, 'gemini');
  assert.equal(gJson.model, 'gemini-2.5-flash');
  assert.equal(typeof gJson.elapsedMs, 'number');
  assert.equal(gJson.result.length, 2);
  assert.equal(gJson.result[0].taskTitle, 'Submit Task 3');
  assert.equal(gJson.result.some(item => item.taskTitle === 'Completed setup' || item.taskTitle === 'Other user task'), false);

  const grokRes = await app.inject({
    method: 'POST', url: '/api/ai/smart-prioritizer',
    headers: { authorization: `Bearer ${riyaToken}` },
    payload: { provider: 'grok', tasks: [] }
  });
  assert.equal(grokRes.statusCode, 200);
  const xJson = grokRes.json();
  assert.equal(xJson.provider, 'grok');
  assert.equal(xJson.model, 'grok-3-mini');
  assert.equal(xJson.result.length, 2);

  // Both providers received the exact same prompt!
  assert.equal(capturedPrompts.length, 2);
  assert.equal(capturedPrompts[0].prompt, capturedPrompts[1].prompt);
  assert.equal(capturedPrompts[0].prompt.includes('Completed setup'), false);
  assert.equal(capturedPrompts[0].prompt.includes('Other user task'), false);
  assert.equal(capturedPrompts[0].prompt.includes('Overdue'), true);

  // Missing API key returns friendly 503 without exposing secrets
  delete process.env.XAI_API_KEY;
  const missingKeyRes = await app.inject({
    method: 'POST', url: '/api/ai/smart-prioritizer',
    headers: { authorization: `Bearer ${riyaToken}` },
    payload: { provider: 'grok', tasks: [] }
  });
  assert.equal(missingKeyRes.statusCode, 503);
  assert.match(missingKeyRes.json().message, /API key/i);

  // Prompt builder & normalizer sanity
  const prompt = buildSmartPrioritizerPrompt(db.state.tasks.filter(t => t.user_id === 3 && t.status === 'pending'), '2026-11-28');
  assert.match(prompt, /Overdue by 1 day/);
  assert.throws(() => normalizeAiPrioritization('not json', db.state.tasks.slice(0, 2)), /INVALID_AI_OUTPUT/);

  await app.close();
});

test('AI Smart Prioritizer edge cases: empty pending tasks, upstream errors, timeout, invalid output', async () => {
  const db = createInMemoryDb();
  pool.query = db.query;

  // Give legacy user (id 2) zero pending tasks
  process.env.GEMINI_API_KEY = 'fake-gemini-key';
  process.env.XAI_API_KEY = 'fake-xai-key';

  let mode = 'invalid-json';
  const mockFetch = async () => {
    if (mode === 'timeout') {
      const err = new Error('timed out');
      err.name = 'TimeoutError';
      throw err;
    }
    if (mode === 'upstream-429') {
      return new Response(JSON.stringify({ error: { message: 'rate limit' } }), { status: 429 });
    }
    return new Response(JSON.stringify({
      candidates: [{ content: { parts: [{ text: 'Here is some plain text without JSON' }] } }]
    }), { status: 200 });
  };

  const app = await createApp({ db, fetchImpl: mockFetch, logger: false });

  const legacyToken = (await app.inject({
    method: 'POST', url: '/api/auth/login',
    payload: { email: 'legacy@todo.test', password: 'User@123', portal: 'user' }
  })).json().token;

  const riyaToken = (await app.inject({
    method: 'POST', url: '/api/auth/login',
    payload: { email: 'riya@todo.test', password: 'User@123', portal: 'user' }
  })).json().token;

  // User with 0 pending tasks gets 400
  const noTasks = await app.inject({
    method: 'POST', url: '/api/ai/smart-prioritizer',
    headers: { authorization: `Bearer ${legacyToken}` },
    payload: { provider: 'gemini', tasks: [] }
  });
  assert.equal(noTasks.statusCode, 400);

  // Invalid JSON output returns 502 without leaking internals
  const invalidOut = await app.inject({
    method: 'POST', url: '/api/ai/smart-prioritizer',
    headers: { authorization: `Bearer ${riyaToken}` },
    payload: { provider: 'gemini', tasks: [] }
  });
  assert.equal(invalidOut.statusCode, 502);
  assert.match(invalidOut.json().message, /invalid response format/i);

  // Rate limit returns friendly 502
  mode = 'upstream-429';
  const rateLimit = await app.inject({
    method: 'POST', url: '/api/ai/smart-prioritizer',
    headers: { authorization: `Bearer ${riyaToken}` },
    payload: { provider: 'grok', tasks: [] }
  });
  assert.equal(rateLimit.statusCode, 502);
  assert.match(rateLimit.json().message, /rate limit/i);

  // Timeout returns 504
  mode = 'timeout';
  const timedOut = await app.inject({
    method: 'POST', url: '/api/ai/smart-prioritizer',
    headers: { authorization: `Bearer ${riyaToken}` },
    payload: { provider: 'gemini', tasks: [] }
  });
  assert.equal(timedOut.statusCode, 504);
  assert.match(timedOut.json().message, /timed out/i);

  await app.close();
});
