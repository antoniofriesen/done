// Data layer: state shape, validation, persistence and pure operations. No DOM access here,
// so everything in this file can be tested on its own (see tests/).

import { isValidISO, nextDue, toISO, todayISO, dayHeading } from './dates.js';

export const STORAGE_KEY = 'done:v1';
// The app was first called "Feito". Its data is migrated once from this key (see load()).
export const LEGACY_STORAGE_KEY = 'feito:v1';
const LEGACY_INBOX_NAMES = ['Entrada', 'Inbox'];
// v1 -> v2: priority became required (low..urgent). v1 data is migrated on load (see sanitizeState).
export const SCHEMA_VERSION = 2;
const SUPPORTED_VERSIONS = [1, 2];
export const COLORS = ['slate', 'blue', 'teal', 'green', 'amber', 'orange', 'rose', 'violet'];
export const REPEATS = ['daily', 'weekdays', 'weekly', 'monthly', 'yearly'];
export const THEMES = ['system', 'light', 'dark'];
export const PRIORITIES = [1, 2, 3, 4]; // low, medium, high, urgent
export const DEFAULT_PRIORITY = 1;
const validPriority = (p) => (PRIORITIES.includes(p) ? p : DEFAULT_PRIORITY);
export const INBOX_ID = 'inbox';
// "Today's focus": at most this many tasks are picked per day (done ones count too).
export const FOCUS_LIMIT = 3;
export const LIMITS = { lists: 200, tasks: 10000, steps: 100, id: 64, title: 500, listName: 60, notes: 5000, stepTitle: 200 };

const SMART_VIEWS = ['today', 'upcoming', 'all', 'done'];

export function uid() {
  if (globalThis.crypto?.randomUUID) return crypto.randomUUID();
  return Date.now().toString(36) + Math.random().toString(36).slice(2);
}

export function createDefaultState() {
  return {
    version: SCHEMA_VERSION,
    lists: [{ id: INBOX_ID, name: 'Tasks', color: 'slate' }],
    tasks: [],
    settings: { theme: 'system', lastExport: null, showDone: false, view: 'today' },
  };
}

// ---------- Validation (used for localStorage and for imported files: both are untrusted) ----------

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const cleanText = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const timestamp = (v) => (Number.isFinite(v) && v >= 0 ? v : null);

function sanitizeSteps(raw) {
  if (!Array.isArray(raw)) return [];
  const ids = new Set();
  const steps = [];
  for (const s of raw.slice(0, LIMITS.steps)) {
    if (!isObject(s)) continue;
    const id = cleanText(s.id, LIMITS.id);
    const title = cleanText(s.title, LIMITS.stepTitle);
    if (!id || !title || ids.has(id)) continue;
    ids.add(id);
    steps.push({ id, title, done: s.done === true });
  }
  return steps;
}

// Returns a clean copy that contains only known fields with valid values. Throws on unusable input.
export function sanitizeState(input) {
  if (!isObject(input) || !Array.isArray(input.lists) || !Array.isArray(input.tasks)) {
    throw new Error('Invalid data format.');
  }
  if (!SUPPORTED_VERSIONS.includes(input.version)) throw new Error('Unsupported data version.');
  if (input.lists.length > LIMITS.lists || input.tasks.length > LIMITS.tasks) throw new Error('Data too large.');

  const lists = [];
  const listIds = new Set();
  for (const raw of input.lists) {
    if (!isObject(raw)) continue;
    const id = cleanText(raw.id, LIMITS.id);
    const name = cleanText(raw.name, LIMITS.listName);
    if (!id || !name || listIds.has(id)) continue;
    listIds.add(id);
    lists.push({ id, name, color: COLORS.includes(raw.color) ? raw.color : 'slate' });
  }
  if (!listIds.has(INBOX_ID)) {
    lists.unshift(createDefaultState().lists[0]);
    listIds.add(INBOX_ID);
  }

  const tasks = [];
  const taskIds = new Set();
  for (const raw of input.tasks) {
    if (!isObject(raw)) continue;
    const id = cleanText(raw.id, LIMITS.id);
    const title = cleanText(raw.title, LIMITS.title);
    if (!id || !title || taskIds.has(id)) continue;
    taskIds.add(id);
    const done = raw.done === true;
    tasks.push({
      id,
      title,
      notes: typeof raw.notes === 'string' ? raw.notes.slice(0, LIMITS.notes) : '',
      done,
      // v1 used 0 for "no priority": it becomes low. Low, medium and high keep their values.
      priority: validPriority(raw.priority),
      due: isValidISO(raw.due) ? raw.due : null,
      repeat: REPEATS.includes(raw.repeat) ? raw.repeat : null,
      // The day the task was picked for "Today's focus". Optional field: older app versions drop it.
      focus: isValidISO(raw.focus) ? raw.focus : null,
      listId: listIds.has(raw.listId) ? raw.listId : INBOX_ID,
      steps: sanitizeSteps(raw.steps),
      createdAt: timestamp(raw.createdAt) ?? Date.now(),
      completedAt: done ? (timestamp(raw.completedAt) ?? Date.now()) : null,
    });
  }

  const s = isObject(input.settings) ? input.settings : {};
  return {
    version: SCHEMA_VERSION,
    lists,
    tasks,
    settings: {
      theme: THEMES.includes(s.theme) ? s.theme : 'system',
      lastExport: timestamp(s.lastExport),
      showDone: s.showDone === true,
      view: typeof s.view === 'string' ? s.view.slice(0, LIMITS.id + 5) : 'today',
    },
  };
}

// ---------- Persistence ----------

export function load(storage = globalThis.localStorage) {
  let raw;
  try {
    raw = storage.getItem(STORAGE_KEY);
  } catch {
    return { state: createDefaultState(), error: 'unavailable' };
  }
  if (raw == null) return loadLegacy(storage);
  try {
    const parsed = JSON.parse(raw);
    // An older schema version is upgraded in memory; migrated tells the app to save it right away.
    return { state: sanitizeState(parsed), error: null, migrated: parsed?.version !== SCHEMA_VERSION };
  } catch {
    // Keep the unreadable data instead of overwriting it, so it can still be recovered by hand.
    try {
      storage.setItem(`${STORAGE_KEY}:corrupt:${Date.now()}`, raw);
    } catch {
      /* storage full: nothing more we can do */
    }
    return { state: createDefaultState(), error: 'corrupt' };
  }
}

// One-time migration from the old "Feito" key. The old key is left untouched as a safety copy;
// the next save writes the data under the new key. The default list gets its new name, unless
// the user had renamed it.
function loadLegacy(storage) {
  try {
    const raw = storage.getItem(LEGACY_STORAGE_KEY);
    if (raw == null) return { state: createDefaultState(), error: null };
    const state = sanitizeState(JSON.parse(raw));
    const inbox = state.lists.find((l) => l.id === INBOX_ID);
    if (LEGACY_INBOX_NAMES.includes(inbox.name)) inbox.name = 'Tasks';
    return { state, error: null, migrated: true };
  } catch {
    return { state: createDefaultState(), error: null };
  }
}

export function save(state, storage = globalThis.localStorage) {
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(state));
    return true;
  } catch {
    return false;
  }
}

// ---------- Tasks ----------

export const findTask = (state, id) => state.tasks.find((t) => t.id === id) ?? null;
const listExists = (state, id) => state.lists.some((l) => l.id === id);

export function addTask(state, { title, listId = INBOX_ID, due = null, priority = DEFAULT_PRIORITY }, now = Date.now()) {
  const clean = cleanText(title, LIMITS.title);
  if (!clean || state.tasks.length >= LIMITS.tasks) return null;
  const task = {
    id: uid(),
    title: clean,
    notes: '',
    done: false,
    priority: validPriority(priority),
    due: isValidISO(due) ? due : null,
    repeat: null,
    focus: null,
    listId: listExists(state, listId) ? listId : INBOX_ID,
    steps: [],
    createdAt: now,
    completedAt: null,
  };
  state.tasks.push(task);
  return task;
}

// Applies only valid fields. An empty title is ignored, so the task always keeps a title.
export function updateTask(state, id, patch) {
  const task = findTask(state, id);
  if (!task) return null;
  if ('title' in patch) {
    const title = cleanText(patch.title, LIMITS.title);
    if (title) task.title = title;
  }
  if ('notes' in patch && typeof patch.notes === 'string') task.notes = patch.notes.slice(0, LIMITS.notes);
  if ('priority' in patch && PRIORITIES.includes(patch.priority)) task.priority = patch.priority;
  if ('due' in patch) task.due = isValidISO(patch.due) ? patch.due : null;
  if ('repeat' in patch) task.repeat = REPEATS.includes(patch.repeat) ? patch.repeat : null;
  if ('listId' in patch && listExists(state, patch.listId)) task.listId = patch.listId;
  return task;
}

// Completing a recurring task creates the next occurrence (always in the future) and
// turns the completed one into a normal task, so reopening it does not duplicate the series.
export function toggleTask(state, id, { now = Date.now(), today = todayISO() } = {}) {
  const task = findTask(state, id);
  if (!task) return null;
  if (task.done) {
    task.done = false;
    task.completedAt = null;
    return { task, next: null };
  }
  task.done = true;
  task.completedAt = now;
  let next = null;
  if (task.repeat) {
    let due = nextDue(task.due ?? today, task.repeat);
    while (due <= today) due = nextDue(due, task.repeat);
    next = {
      ...task,
      id: uid(),
      done: false,
      completedAt: null,
      createdAt: now,
      due,
      focus: null, // the next occurrence is a new task: it has to be picked again
      steps: task.steps.map((s) => ({ ...s, id: uid(), done: false })),
    };
    task.repeat = null;
    state.tasks.push(next);
  }
  return { task, next };
}

export function deleteTask(state, id) {
  const before = state.tasks.length;
  state.tasks = state.tasks.filter((t) => t.id !== id);
  return state.tasks.length < before;
}

export function clearCompleted(state) {
  const before = state.tasks.length;
  state.tasks = state.tasks.filter((t) => !t.done);
  return before - state.tasks.length;
}

// ---------- Today's focus ----------
// A task belongs to the focus of the day stored in task.focus. It is in the card only while
// that day is today, so unfinished tasks leave the card at midnight without any cleanup.

const byFocusOrder = (a, b) => (a.done !== b.done ? (a.done ? 1 : -1) : a.done ? a.completedAt - b.completedAt : byActive(a, b));

export function getFocus(state, today = todayISO()) {
  return state.tasks.filter((t) => t.focus === today).sort(byFocusOrder);
}

// Adds an open task to today's focus or removes it. Returns false when nothing changed
// (unknown task, a completed task to add, or the focus is already full).
export function setFocus(state, id, on, today = todayISO()) {
  const task = findTask(state, id);
  if (!task) return false;
  if (!on) {
    if (task.focus !== today) return false;
    task.focus = null;
    return true;
  }
  if (task.done || task.focus === today || getFocus(state, today).length >= FOCUS_LIMIT) return false;
  task.focus = today;
  return true;
}

// Open tasks from the most recent earlier focus day, offered to be added back.
export function getLeftovers(state, today = todayISO()) {
  const open = state.tasks.filter((t) => !t.done && t.focus && t.focus < today);
  if (!open.length) return { day: null, tasks: [] };
  const day = open.reduce((max, t) => (t.focus > max ? t.focus : max), open[0].focus);
  return { day, tasks: open.filter((t) => t.focus === day).sort(byActive) };
}

// Puts the leftovers back into today's focus, as many as there is room for. Returns the count.
export function carryOver(state, today = todayISO()) {
  let added = 0;
  for (const t of getLeftovers(state, today).tasks) if (setFocus(state, t.id, true, today)) added++;
  return added;
}

// ---------- Steps (checklist inside a task) ----------

export function addStep(state, taskId, title) {
  const task = findTask(state, taskId);
  const clean = cleanText(title, LIMITS.stepTitle);
  if (!task || !clean || task.steps.length >= LIMITS.steps) return null;
  const step = { id: uid(), title: clean, done: false };
  task.steps.push(step);
  return step;
}

// An empty title removes the step.
export function updateStep(state, taskId, stepId, patch) {
  const task = findTask(state, taskId);
  const step = task?.steps.find((s) => s.id === stepId);
  if (!step) return null;
  if ('title' in patch) {
    const title = cleanText(patch.title, LIMITS.stepTitle);
    if (!title) return removeStep(state, taskId, stepId) && null;
    step.title = title;
  }
  if ('done' in patch) step.done = patch.done === true;
  return step;
}

export function removeStep(state, taskId, stepId) {
  const task = findTask(state, taskId);
  if (!task) return false;
  const before = task.steps.length;
  task.steps = task.steps.filter((s) => s.id !== stepId);
  return task.steps.length < before;
}

// ---------- Lists ----------

export function addList(state, { name, color }) {
  const clean = cleanText(name, LIMITS.listName);
  if (!clean || state.lists.length >= LIMITS.lists) return null;
  const list = { id: uid(), name: clean, color: COLORS.includes(color) ? color : 'slate' };
  state.lists.push(list);
  return list;
}

export function updateList(state, id, { name, color }) {
  const list = state.lists.find((l) => l.id === id);
  if (!list) return null;
  const clean = cleanText(name, LIMITS.listName);
  if (clean) list.name = clean;
  if (COLORS.includes(color)) list.color = color;
  return list;
}

// Deletes the list and its tasks. The inbox cannot be deleted.
export function deleteList(state, id) {
  if (id === INBOX_ID || !listExists(state, id)) return false;
  state.lists = state.lists.filter((l) => l.id !== id);
  state.tasks = state.tasks.filter((t) => t.listId !== id);
  return true;
}

// ---------- Views ----------

export function isValidView(state, view) {
  if (SMART_VIEWS.includes(view)) return true;
  if (typeof view !== 'string') return false;
  if (view.startsWith('priority:')) return PRIORITIES.includes(Number(view.slice(9)));
  return view.startsWith('list:') && listExists(state, view.slice(5));
}

// Open tasks: by due date (none last), then priority (high first), then oldest first.
export function byActive(a, b) {
  if (a.due !== b.due) {
    if (!a.due) return 1;
    if (!b.due) return -1;
    return a.due < b.due ? -1 : 1;
  }
  if (a.priority !== b.priority) return b.priority - a.priority;
  return a.createdAt - b.createdAt;
}

export const byCompleted = (a, b) => b.completedAt - a.completedAt;

const group = (key, label, tasks, extra = {}) => ({ key, label, tasks, ...extra });

// Returns the sections to show for a view: [{ key, label, tasks, collapsible?, tone? }].
export function getGroups(state, view, { today = todayISO(), query = '' } = {}) {
  const active = state.tasks.filter((t) => !t.done);
  const done = state.tasks.filter((t) => t.done);

  const q = query.trim().toLocaleLowerCase();
  if (q) {
    const match = (t) =>
      [t.title, t.notes, ...t.steps.map((s) => s.title)].some((s) => s.toLocaleLowerCase().includes(q));
    return [
      group('results', null, [...active.filter(match).sort(byActive), ...done.filter(match).sort(byCompleted)]),
    ];
  }

  switch (view) {
    case 'today': {
      const overdue = active.filter((t) => t.due && t.due < today).sort(byActive);
      const dueToday = active.filter((t) => t.due === today).sort(byActive);
      const doneToday = done.filter((t) => toISO(new Date(t.completedAt)) === today).sort(byCompleted);
      const groups = overdue.length
        ? [group('overdue', 'Overdue', overdue, { tone: 'danger' }), group('today', 'Today', dueToday)]
        : [group('today', null, dueToday)];
      return [...groups, group('done', 'Completed today', doneToday, { collapsible: true })];
    }
    case 'upcoming': {
      const byDay = new Map();
      for (const t of active.filter((t) => t.due && t.due > today).sort(byActive)) {
        if (!byDay.has(t.due)) byDay.set(t.due, []);
        byDay.get(t.due).push(t);
      }
      return [...byDay].map(([day, tasks]) => group(day, dayHeading(day, today), tasks));
    }
    case 'all': {
      const multiple = state.lists.length > 1;
      return state.lists
        .map((l) => group(l.id, multiple ? l.name : null, active.filter((t) => t.listId === l.id).sort(byActive)))
        .filter((g) => g.tasks.length);
    }
    case 'done':
      return [group('done', null, done.sort(byCompleted))];
    // Open tasks of one priority across all lists. Completed tasks stay in the "done" view.
    case 'priority:1':
    case 'priority:2':
    case 'priority:3':
    case 'priority:4': {
      const priority = Number(view.slice(9));
      return [group('active', null, active.filter((t) => t.priority === priority).sort(byActive))];
    }
    default: {
      const listId = view.slice(5);
      return [
        group('active', null, active.filter((t) => t.listId === listId).sort(byActive)),
        group('done', 'Completed', done.filter((t) => t.listId === listId).sort(byCompleted), { collapsible: true }),
      ];
    }
  }
}

export function getCounts(state, today = todayISO()) {
  const counts = { today: 0, overdue: 0, upcoming: 0, all: 0, lists: {}, priorities: { 1: 0, 2: 0, 3: 0, 4: 0 } };
  for (const t of state.tasks) {
    if (t.done) continue;
    counts.all++;
    counts.priorities[t.priority]++;
    counts.lists[t.listId] = (counts.lists[t.listId] ?? 0) + 1;
    if (!t.due) continue;
    if (t.due <= today) counts.today++;
    else counts.upcoming++;
    if (t.due < today) counts.overdue++;
  }
  return counts;
}
