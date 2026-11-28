import { pool as defaultPool } from '../db.js';

const AI_TIMEOUT_MS = 120000;
const VALID_PRIORITIES = new Map([
  ['high', 'High'],
  ['medium', 'Medium'],
  ['low', 'Low']
]);

function getTodayIso() {
  return new Date().toISOString().slice(0, 10);
}

function describeDueStatus(dueDate, todayIso) {
  if (!dueDate) return 'No due date';
  const due = String(dueDate).slice(0, 10);
  const diffDays = Math.round(
    (Date.parse(`${due}T00:00:00Z`) - Date.parse(`${todayIso}T00:00:00Z`)) / 86400000
  );
  if (diffDays < 0) {
    const abs = Math.abs(diffDays);
    return `Overdue by ${abs} day${abs === 1 ? '' : 's'}`;
  }
  if (diffDays === 0) return 'Due today';
  if (diffDays === 1) return 'Due tomorrow';
  return `Due in ${diffDays} days`;
}

/**
 * Shared prompt builder used identically by both Google Gemini and xAI Grok
 * so both providers receive the exact same task data and ranking instructions.
 */
export function buildSmartPrioritizerPrompt(pendingTasks, todayIso = getTodayIso()) {
  const formattedTasks = pendingTasks.map((task) => ({
    taskId: task.id,
    title: task.title,
    description: task.description?.trim() || '',
    currentPriority: task.priority,
    dueDate: task.due_date ? String(task.due_date).slice(0, 10) : null,
    dueStatus: describeDueStatus(task.due_date, todayIso),
    status: task.status
  }));

  return [
    `You are an AI Smart Prioritizer for a personal to-do list. Today's date is ${todayIso}.`,
    'Analyze ALL of the following pending tasks and rank every single one from most important (rank 1) to least important.',
    'Consider overdue status, approaching due dates, current priority, and task descriptions.',
    'Assign each task a suggestedPriority of "High", "Medium", or "Low", and provide one short, clear sentence explaining the ranking.',
    'Respond with ONLY valid JSON (no markdown fences, no extra text) using this exact structure:',
    '{"rankedTasks":[{"taskId":1,"taskTitle":"Exact title","rank":1,"suggestedPriority":"High","reason":"One short clear sentence."}]}',
    '',
    'Pending tasks:',
    JSON.stringify(formattedTasks)
  ].join('\n');
}

function stripJsonFences(rawText) {
  const trimmed = String(rawText ?? '').trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return fenced ? fenced[1].trim() : trimmed;
}

/**
 * Validates and normalizes AI JSON output against the user's actual pending tasks.
 */
export function normalizeAiPrioritization(rawText, pendingTasks) {
  const cleaned = stripJsonFences(rawText);
  let parsed;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    const firstBrace = cleaned.indexOf('{');
    const lastBrace = cleaned.lastIndexOf('}');
    if (firstBrace === -1 || lastBrace <= firstBrace) {
      throw new Error('INVALID_AI_OUTPUT');
    }
    try {
      parsed = JSON.parse(cleaned.slice(firstBrace, lastBrace + 1));
    } catch {
      throw new Error('INVALID_AI_OUTPUT');
    }
  }

  const items = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed?.rankedTasks)
      ? parsed.rankedTasks
      : Array.isArray(parsed?.result)
        ? parsed.result
        : null;

  if (!items || items.length === 0) {
    throw new Error('INVALID_AI_OUTPUT');
  }

  const byId = new Map(pendingTasks.map((task) => [task.id, task]));
  const byTitle = new Map(pendingTasks.map((task) => [task.title.trim().toLowerCase(), task]));
  const seenIds = new Set();
  const normalized = [];

  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const matchedTask =
      (Number.isInteger(item.taskId) && byId.get(item.taskId)) ||
      (typeof item.taskTitle === 'string' && byTitle.get(item.taskTitle.trim().toLowerCase())) ||
      (typeof item.title === 'string' && byTitle.get(item.title.trim().toLowerCase()));

    if (!matchedTask || seenIds.has(matchedTask.id)) continue;

    const priorityKey = typeof item.suggestedPriority === 'string' ? item.suggestedPriority.trim().toLowerCase() : '';
    const suggestedPriority = VALID_PRIORITIES.get(priorityKey);
    const reason = typeof item.reason === 'string' ? item.reason.trim() : '';

    if (!suggestedPriority || !reason) continue;

    seenIds.add(matchedTask.id);
    normalized.push({
      taskId: matchedTask.id,
      taskTitle: matchedTask.title,
      currentPriority: matchedTask.priority,
      dueDate: matchedTask.due_date ? String(matchedTask.due_date).slice(0, 10) : null,
      rank: normalized.length + 1,
      suggestedPriority,
      reason
    });
  }

  if (normalized.length === 0) {
    throw new Error('INVALID_AI_OUTPUT');
  }

  // Keep any pending task omitted by the model at the end so no task is lost.
  for (const task of pendingTasks) {
    if (!seenIds.has(task.id)) {
      const capPriority = VALID_PRIORITIES.get(task.priority) || 'Medium';
      normalized.push({
        taskId: task.id,
        taskTitle: task.title,
        currentPriority: task.priority,
        dueDate: task.due_date ? String(task.due_date).slice(0, 10) : null,
        rank: normalized.length + 1,
        suggestedPriority: capPriority,
        reason: 'Retained from your pending tasks list.'
      });
    }
  }

  return normalized;
}

async function callProvider({ provider, prompt, fetchImpl }) {
  const isGemini = provider === 'gemini';
  const label = isGemini ? 'Google Gemini' : 'Groq';

  const apiKey = isGemini
    ? process.env.GEMINI_API_KEY?.trim()
    : process.env.GROQ_API_KEY?.trim();

  const model = isGemini
    ? (process.env.GEMINI_MODEL?.trim() || 'gemini-2.5-flash')
    : (process.env.GROQ_MODEL?.trim() || 'openai/gpt-oss-20b');

  if (!apiKey) {
    const err = new Error(`${label} API key is not configured on the server.`);
    err.statusCode = 503;
    throw err;
  }

  const url = isGemini
    ? `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`
    : 'https://api.groq.com/openai/v1/chat/completions';

  const headers = isGemini
    ? { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey }
    : { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` };

  const body = isGemini
    ? JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: { responseMimeType: 'application/json', temperature: 0.2 }
      })
    : JSON.stringify({
        model,
        messages: [{ role: 'user', content: prompt }],
        temperature: 0.2
      });

  const start = performance.now();
let response;

for (let attempt = 1; attempt <= 3; attempt++) {
  try {
    response = await fetchImpl(url, {
      method: 'POST',
      headers,
      body,
      signal: AbortSignal.timeout(AI_TIMEOUT_MS)
    });
  } catch (cause) {
    if (cause?.name === 'TimeoutError' || cause?.name === 'AbortError') {
      const err = new Error(
        `${label} request timed out after ${AI_TIMEOUT_MS / 1000} seconds. Please try again.`
      );
      err.statusCode = 504;
      throw err;
    }

    const err = new Error(`Unable to reach ${label}. Please check the connection and try again.`);
    err.statusCode = 502;
    throw err;
  }

  const retryableStatuses = [429, 500, 502, 503, 504];

  if (response.ok || !retryableStatuses.includes(response.status) || attempt === 3) {
    break;
  }

  await new Promise((resolve) => setTimeout(resolve, attempt * 1500));
}

  const elapsedMs = Math.max(1, Math.round(performance.now() - start));

  let payload;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }

  if (!response.ok) {
    const err = new Error(
      response.status === 401 || response.status === 403
        ? `${label} rejected the configured API key.`
        : response.status === 429
          ? `${label} rate limit reached. Please wait a moment and try again.`
          : `${label} returned an error (HTTP ${response.status}).`
    );
    err.statusCode = 502;
    throw err;
  }

  const rawText = isGemini
    ? payload?.candidates?.[0]?.content?.parts?.[0]?.text
    : payload?.choices?.[0]?.message?.content;

  if (typeof rawText !== 'string' || !rawText.trim()) {
    const err = new Error(`${label} returned an empty response.`);
    err.statusCode = 502;
    throw err;
  }

  return { model, elapsedMs, rawText, label };
}
export default async function 
aiRoutes(app, opts = {}) { 
  const db = opts.db ?? defaultPool;
  const fetchImpl = opts.fetchImpl ?? fetch;

  app.addHook('onRequest', app.authenticate);

  // POST /api/ai/smart-prioritizer { provider: 'gemini' | 'grok', tasks?: [] }
  app.post('/smart-prioritizer', {
    schema: {
      body: {
        type: 'object',
        required: ['provider'],
        properties: {
          provider: { type: 'string', enum: ['gemini', 'grok'] },
          tasks: { type: 'array' }
        }
      }
    }
  }, async (request, reply) => {
    const { provider } = request.body;

    // Always load pending tasks securely for the authenticated user only.
    const { rows: pendingTasks } = await db.query(
      `SELECT id, title, description, status, priority, due_date
       FROM tasks
       WHERE user_id = $1 AND status = 'pending'
       ORDER BY created_at DESC`,
      [request.user.id]
    );

    if (pendingTasks.length === 0) {
      return reply.code(400).send({ message: 'You have no pending tasks to prioritize.' });
    }

    const prompt = buildSmartPrioritizerPrompt(pendingTasks);
    const { model, elapsedMs, rawText, label } = await callProvider({ provider, prompt, fetchImpl });

    try {
      const result = normalizeAiPrioritization(rawText, pendingTasks);
      return { provider, model, elapsedMs, result };
    } catch {
      return reply.code(502).send({
        message: `${label} returned an invalid response format. Please try again.`
      });
    }
  });
}
