// Minimal test runner without dependencies. Unit tests for the data layer, then an end-to-end
// test that drives the real app in an iframe (same origin, so it shares localStorage).

import * as S from '../js/store.js';
import { addMonths, isValidISO, nextDue, dueLabel } from '../js/dates.js';

const results = [];
const tests = [];
const test = (name, fn) => tests.push([name, fn]);

function eq(actual, expected, label = '') {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${label} expected ${e}, got ${a}`);
}
function ok(value, label = 'expected truthy') {
  if (!value) throw new Error(label);
}

const fakeStorage = (data = {}) => ({
  data: new Map(Object.entries(data)),
  getItem(k) {
    return this.data.has(k) ? this.data.get(k) : null;
  },
  setItem(k, v) {
    this.data.set(k, String(v));
  },
});

// ---------- Dates ----------

test('isValidISO accepts real dates and rejects impossible ones', () => {
  eq([isValidISO('2026-02-28'), isValidISO('2026-02-30'), isValidISO('2026-2-1'), isValidISO(null)], [true, false, false, false]);
});

test('addMonths clamps to the end of the month', () => {
  eq(addMonths('2026-01-31', 1), '2026-02-28');
  eq(addMonths('2028-01-31', 1), '2028-02-29');
  eq(addMonths('2026-12-15', 1), '2027-01-15');
});

test('nextDue for weekdays skips the weekend', () => {
  eq(nextDue('2026-11-27', 'weekdays'), '2026-11-30'); // Friday -> Monday
});

test('dueLabel uses relative words', () => {
  eq([dueLabel('2026-11-26', '2026-11-26'), dueLabel('2026-11-27', '2026-11-26'), dueLabel('2026-11-25', '2026-11-26')], ['Today', 'Tomorrow', 'Yesterday']);
});

// ---------- Validation ----------

test('sanitizeState rejects wrong shapes and versions', () => {
  for (const bad of [null, [], 'x', { version: 1 }, { version: 3, lists: [], tasks: [] }]) {
    let threw = false;
    try {
      S.sanitizeState(bad);
    } catch {
      threw = true;
    }
    ok(threw, `should reject ${JSON.stringify(bad)}`);
  }
});

test('sanitizeState drops unknown fields, fixes invalid values and restores the inbox', () => {
  const clean = S.sanitizeState({
    version: 2,
    lists: [{ id: 'w', name: '  Work  ', color: 'neon', evil: '<script>' }],
    tasks: [
      { id: 't1', title: ' Hi ', priority: 9, due: '2026-13-01', listId: 'missing', done: true, steps: 'no', extra: 1 },
      { id: 't1', title: 'duplicate id' },
      { id: 't2', title: '   ' },
    ],
    settings: { theme: 'hacker' },
  });
  eq(clean.lists.map((l) => [l.id, l.name, l.color]), [['inbox', 'Tasks', 'slate'], ['w', 'Work', 'slate']]);
  eq(clean.tasks.length, 1);
  const t = clean.tasks[0];
  eq([t.title, t.priority, t.due, t.listId, t.steps, 'extra' in t, typeof t.completedAt], ['Hi', 1, null, 'inbox', [], false, 'number']);
  eq(clean.settings.theme, 'system');
});

test('sanitizeState enforces size limits', () => {
  let threw = false;
  try {
    S.sanitizeState({ version: 1, lists: [], tasks: new Array(S.LIMITS.tasks + 1).fill({}) });
  } catch {
    threw = true;
  }
  ok(threw);
});

// ---------- Persistence ----------

test('load keeps a copy of corrupt data instead of losing it', () => {
  const storage = fakeStorage({ [S.STORAGE_KEY]: '{broken' });
  const { state, error } = S.load(storage);
  eq(error, 'corrupt');
  eq(state.tasks, []);
  ok([...storage.data.keys()].some((k) => k.startsWith(`${S.STORAGE_KEY}:corrupt:`)), 'backup key missing');
});

test('load migrates data from the old Feito key once and renames the default list', () => {
  const old = S.createDefaultState();
  old.lists[0].name = 'Entrada';
  S.addList(old, { name: 'Work' });
  S.addTask(old, { title: 'Kept' });
  const storage = fakeStorage({ [S.LEGACY_STORAGE_KEY]: JSON.stringify(old) });
  const { state, migrated } = S.load(storage);
  eq([migrated, state.lists.map((l) => l.name), state.tasks.map((t) => t.title)], [true, ['Tasks', 'Work'], ['Kept']]);
  ok(storage.getItem(S.LEGACY_STORAGE_KEY), 'old key kept as a safety copy');
});

test('migration keeps a default list name the user chose', () => {
  const old = S.createDefaultState();
  old.lists[0].name = 'Personal';
  const { state } = S.load(fakeStorage({ [S.LEGACY_STORAGE_KEY]: JSON.stringify(old) }));
  eq(state.lists[0].name, 'Personal');
});

test('new key wins over the old key', () => {
  const current = S.createDefaultState();
  S.addTask(current, { title: 'New' });
  const storage = fakeStorage({ [S.STORAGE_KEY]: JSON.stringify(current), [S.LEGACY_STORAGE_KEY]: JSON.stringify(S.createDefaultState()) });
  eq(S.load(storage).state.tasks.map((t) => t.title), ['New']);
});

test('v1 data migrates to v2: no priority becomes low, others are kept', () => {
  const v1 = {
    version: 1,
    lists: [{ id: 'inbox', name: 'Tasks', color: 'slate' }],
    tasks: [0, 1, 2, 3].map((p) => ({ id: `t${p}`, title: `p${p}`, priority: p, createdAt: 1 })),
    settings: {},
  };
  const storage = fakeStorage({ [S.STORAGE_KEY]: JSON.stringify(v1) });
  const { state, migrated } = S.load(storage);
  eq([migrated, state.version, state.tasks.map((t) => t.priority)], [true, 2, [1, 1, 2, 3]]);
  // A backup file from v1 goes through the same function on import.
  eq(S.sanitizeState(v1).tasks.map((t) => t.priority), [1, 1, 2, 3]);
  // Current data is not flagged as migrated.
  S.save(state, storage);
  eq(S.load(storage).migrated, false);
});

test('save and load round-trip', () => {
  const storage = fakeStorage();
  const state = S.createDefaultState();
  S.addTask(state, { title: 'Milk', due: '2026-11-26', priority: 2 });
  ok(S.save(state, storage));
  eq(S.load(storage).state, state);
});

test('save reports failure when storage throws', () => {
  const state = S.createDefaultState();
  eq(S.save(state, { setItem() { throw new Error('quota'); } }), false);
});

// ---------- Operations ----------

test('updateTask ignores an empty title and invalid values', () => {
  const state = S.createDefaultState();
  const t = S.addTask(state, { title: 'A' });
  S.updateTask(state, t.id, { title: '  ', priority: 7, listId: 'nope', due: 'tomorrow' });
  eq([t.title, t.priority, t.listId, t.due], ['A', 1, 'inbox', null]);
});

test('new tasks get low priority by default; invalid priorities fall back to low', () => {
  const state = S.createDefaultState();
  eq([S.addTask(state, { title: 'A' }).priority, S.addTask(state, { title: 'B', priority: 0 }).priority], [1, 1]);
  const t = S.addTask(state, { title: 'C', priority: 4 });
  S.updateTask(state, t.id, { priority: 0 });
  eq(t.priority, 4, 'priority cannot be removed');
});

test('completing a recurring task creates the next occurrence in the future', () => {
  const state = S.createDefaultState();
  const t = S.addTask(state, { title: 'Gym', due: '2026-11-20' });
  S.updateTask(state, t.id, { repeat: 'daily' });
  S.addStep(state, t.id, 'Warm up');
  t.steps[0].done = true;
  const { next } = S.toggleTask(state, t.id, { today: '2026-11-26' });
  eq([t.done, t.repeat, next.due, next.repeat, next.done, next.steps[0].done], [true, null, '2026-11-27', 'daily', false, false]);
  eq(state.tasks.length, 2);
});

test('reopening a completed task clears completedAt', () => {
  const state = S.createDefaultState();
  const t = S.addTask(state, { title: 'A' });
  S.toggleTask(state, t.id);
  S.toggleTask(state, t.id);
  eq([t.done, t.completedAt], [false, null]);
});

test('updateStep with an empty title removes the step', () => {
  const state = S.createDefaultState();
  const t = S.addTask(state, { title: 'A' });
  const s = S.addStep(state, t.id, 'one');
  S.updateStep(state, t.id, s.id, { title: '' });
  eq(t.steps, []);
});

test('deleteList removes its tasks and never deletes the inbox', () => {
  const state = S.createDefaultState();
  const list = S.addList(state, { name: 'Work', color: 'blue' });
  S.addTask(state, { title: 'A', listId: list.id });
  S.addTask(state, { title: 'B' });
  eq(S.deleteList(state, S.INBOX_ID), false);
  eq(S.deleteList(state, list.id), true);
  eq(state.tasks.map((t) => t.title), ['B']);
});

// ---------- Today's focus ----------

test('focus: at most 3 per day, done tasks count, completed tasks cannot be added', () => {
  const state = S.createDefaultState();
  const today = '2026-12-30';
  const [a, b, c, d] = ['a', 'b', 'c', 'd'].map((title) => S.addTask(state, { title }));
  ok([a, b, c].every((t) => S.setFocus(state, t.id, true, today)), 'first three added');
  eq(S.setFocus(state, d.id, true, today), false, 'fourth refused');
  S.toggleTask(state, a.id, { today });
  eq(S.setFocus(state, d.id, true, today), false, 'a done task still takes its place');
  eq(S.getFocus(state, today).map((t) => t.title), ['b', 'c', 'a'], 'open first, done last');
  ok(S.setFocus(state, a.id, false, today) && S.setFocus(state, d.id, true, today), 'removing frees a place');
  const e = S.addTask(state, { title: 'e' });
  S.toggleTask(state, e.id, { today });
  S.setFocus(state, b.id, false, today);
  eq(S.setFocus(state, e.id, true, today), false, 'completed task cannot be picked');
});

test('focus empties at midnight; leftovers of the last focus day can be added back', () => {
  const state = S.createDefaultState();
  const [old, a, b, done] = ['old', 'a', 'b', 'done'].map((title) => S.addTask(state, { title }));
  S.setFocus(state, old.id, true, '2026-12-20');
  for (const t of [a, b, done]) S.setFocus(state, t.id, true, '2026-12-29');
  S.toggleTask(state, done.id, { today: '2026-12-29' });
  eq(S.getFocus(state, '2026-12-30'), [], 'new day starts empty');
  const left = S.getLeftovers(state, '2026-12-30');
  eq([left.day, left.tasks.map((t) => t.title)], ['2026-12-29', ['a', 'b']]);
  eq(S.carryOver(state, '2026-12-30'), 2);
  eq(S.getFocus(state, '2026-12-30').map((t) => t.title), ['a', 'b']);
  eq(S.getLeftovers(state, '2026-12-31').tasks.map((t) => t.title), ['a', 'b'], 'latest day wins over older ones');
});

test('focus: a completed recurring task stays in the card, its next occurrence does not', () => {
  const state = S.createDefaultState();
  const t = S.addTask(state, { title: 'Gym', due: '2026-12-30' });
  S.updateTask(state, t.id, { repeat: 'daily' });
  S.setFocus(state, t.id, true, '2026-12-30');
  const { next } = S.toggleTask(state, t.id, { today: '2026-12-30' });
  eq([next.focus, S.getFocus(state, '2026-12-30').map((x) => [x.id, x.done])], [null, [[t.id, true]]]);
});

test('sanitizeState keeps a valid focus date and drops an invalid one', () => {
  const clean = S.sanitizeState({
    version: 2,
    lists: [],
    tasks: [{ id: 'a', title: 'A', focus: '2026-12-30' }, { id: 'b', title: 'B', focus: 'today' }, { id: 'c', title: 'C' }],
  });
  eq(clean.tasks.map((t) => t.focus), ['2026-12-30', null, null]);
});

// ---------- Views ----------

test('today view separates overdue, sorts by priority and counts correctly', () => {
  const state = S.createDefaultState();
  S.addTask(state, { title: 'late', due: '2026-11-20' });
  S.addTask(state, { title: 'low', due: '2026-11-26', priority: 1 });
  S.addTask(state, { title: 'high', due: '2026-11-26', priority: 3 });
  S.addTask(state, { title: 'later', due: '2026-12-01' });
  S.addTask(state, { title: 'someday' });
  const groups = S.getGroups(state, 'today', { today: '2026-11-26' });
  eq(groups.map((g) => [g.key, g.tasks.map((t) => t.title)]), [['overdue', ['late']], ['today', ['high', 'low']], ['done', []]]);
  const c = S.getCounts(state, '2026-11-26');
  eq([c.today, c.overdue, c.upcoming, c.all], [3, 1, 1, 5]);
});

test('priority view shows open tasks of that priority from all lists, counts per priority', () => {
  const state = S.createDefaultState();
  const work = S.addList(state, { name: 'Work' });
  S.addTask(state, { title: 'home urgent later', priority: 4, due: '2026-12-20' });
  S.addTask(state, { title: 'work urgent soon', priority: 4, due: '2026-12-19', listId: work.id });
  S.addTask(state, { title: 'work urgent no date', priority: 4, listId: work.id });
  const done = S.addTask(state, { title: 'urgent done', priority: 4 });
  S.toggleTask(state, done.id);
  S.addTask(state, { title: 'high', priority: 3 });
  S.addTask(state, { title: 'low' });
  ok(S.isValidView(state, 'priority:4') && !S.isValidView(state, 'priority:0') && !S.isValidView(state, 'priority:x'));
  const groups = S.getGroups(state, 'priority:4', { today: '2026-12-18' });
  eq(groups.map((g) => g.tasks.map((t) => t.title)), [['work urgent soon', 'home urgent later', 'work urgent no date']]);
  eq(S.getCounts(state, '2026-12-18').priorities, { 1: 1, 2: 0, 3: 1, 4: 3 });
});

test('search matches title, notes and steps, case-insensitive', () => {
  const state = S.createDefaultState();
  const a = S.addTask(state, { title: 'Comprar PÃO' });
  const b = S.addTask(state, { title: 'Other' });
  S.updateTask(state, b.id, { notes: 'pão francês' });
  const c = S.addTask(state, { title: 'Third' });
  S.addStep(state, c.id, 'pão de queijo');
  S.addTask(state, { title: 'Unrelated' });
  const [g] = S.getGroups(state, 'all', { query: 'pão' });
  eq(g.tasks.map((t) => t.id).sort(), [a.id, b.id, c.id].sort());
});

// ---------- End to end ----------

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function until(fn, label, timeout = 3000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const value = fn();
    if (value) return value;
    await wait(25);
  }
  throw new Error(`timeout: ${label}`);
}

test('e2e: add, XSS-safe render, complete, undo, steps, persistence', async () => {
  localStorage.removeItem(S.STORAGE_KEY);
  localStorage.removeItem(S.LEGACY_STORAGE_KEY);
  const frame = document.getElementById('app');
  frame.src = '../index.html';
  const doc = await until(() => frame.contentDocument?.querySelector('#smartNav li') && frame.contentDocument, 'app loaded');
  const $ = (sel) => doc.querySelector(sel);

  // Add a task whose title is an XSS payload.
  const payload = '<img src=x onerror="window.top.__xss=1">';
  $('#newTitle').value = payload;
  $('#composer').requestSubmit();
  const item = await until(() => $('.task'), 'task rendered');
  eq(item.querySelector('.task-title').textContent, payload, 'title shown as text');
  eq(doc.querySelectorAll('#content img').length, 0, 'no img element created');
  ok(!window.__xss, 'payload must not execute');
  ok(localStorage.getItem(S.STORAGE_KEY).includes('onerror'), 'saved to storage');

  // Complete it, then undo via the toast.
  item.querySelector('.check').click();
  await until(() => !doc.querySelector('#content .task:not(.is-done)'), 'task completed');
  await until(() => $('.toast-action'), 'undo toast');
  $('.toast-action').click();
  await until(() => doc.querySelector('#content .task:not(.is-done)'), 'undo restored');

  // Open details and add a step with Enter.
  $('.task-body').click();
  ok($('#taskDialog').open, 'dialog open');
  $('#dlgStepNew').value = 'step one';
  $('#dlgStepNew').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  eq($('#dlgSteps').children.length, 1, 'step added');
  $('#taskDialog [data-close]').click();
  ok(!$('#taskDialog').open, 'dialog closed');
  ok($('.task .task-meta').textContent.includes('0/1'), 'step counter shown');

  // Priority bar: always there; a chip shows the open tasks of that priority.
  eq([...doc.querySelectorAll('#priorityBar .pchip')].map((b) => b.textContent), ['Urgent0', 'High0', 'Medium0', 'Low1']);
  $('#priorityBar .pchip[data-p="4"]').click();
  eq([$('#viewTitle').textContent, doc.querySelectorAll('#content .task').length], ['Urgent', 0]);
  eq($('#priorityBar .pchip[data-p="4"]').getAttribute('aria-current'), 'page');
  $('#newTitle').value = 'urgent one';
  $('#composer').requestSubmit();
  await until(() => doc.querySelectorAll('#content .task').length === 1, 'urgent task in urgent view');
  eq($('#priorityBar .pchip[data-p="4"] .pchip-count').textContent, '1');
  $('#priorityBar .pchip[data-p="1"]').click();
  eq($('#content .task-title').textContent, payload, 'low view shows the first task');
  doc.querySelector('#smartNav button').click(); // back to Today

  // Today's focus: pick tasks with the target button, the fourth is refused, completing stays in the card.
  doc.querySelector('#smartNav li:nth-child(3) button').click(); // All
  const card = $('#focusCard');
  ok(card.textContent.includes('Pick 3 tasks'), 'empty card');
  for (const title of ['two', 'three']) {
    $('#newTitle').value = title;
    $('#composer').requestSubmit();
  }
  const rowBtn = (title) =>
    [...doc.querySelectorAll('#content .task')].find((li) => li.querySelector('.task-title').textContent === title).querySelector('.focus-btn');
  for (const title of [payload, 'urgent one', 'two']) rowBtn(title).click();
  eq(card.querySelectorAll('.task').length, 3, 'three in the card');
  eq(rowBtn('three').getAttribute('aria-disabled'), 'true', 'fourth button disabled');
  rowBtn('three').click();
  ok($('#toast').textContent.includes('Finish or remove one first'), 'full message');
  eq(card.querySelectorAll('.task').length, 3, 'still three');
  [...card.querySelectorAll('.task')].find((li) => li.textContent.includes('two')).querySelector('.check').click();
  await until(() => card.querySelector('.task.is-done'), 'completed task stays in the card');
  ok(card.textContent.includes('1 of 3 done'), 'progress shown');
  card.querySelector('.task:not(.is-done) .focus-btn').click();
  eq(card.querySelectorAll('.task').length, 2, 'removed from the card');
  await until(() => $('.toast-action'), 'undo toast');
  $('.toast-action').click();
  eq(card.querySelectorAll('.task').length, 3, 'undo puts it back');
  doc.querySelector('#smartNav button').click(); // back to Today

  // Reload: data is still there.
  frame.contentWindow.location.reload();
  await wait(50);
  const doc2 = await until(() => frame.contentDocument?.querySelector('#content .task') && frame.contentDocument, 'reloaded');
  eq(doc2.querySelector('#content .task-title').textContent, payload, 'persisted after reload');
  localStorage.removeItem(S.STORAGE_KEY);
});

// ---------- Run ----------

for (const [name, fn] of tests) {
  try {
    await fn();
    results.push(`PASS  ${name}`);
  } catch (err) {
    results.push(`FAIL  ${name}\n      ${err.message}`);
  }
}
const failed = results.filter((r) => r.startsWith('FAIL')).length;
document.getElementById('out').textContent = `${results.join('\n')}\n\n${tests.length - failed}/${tests.length} passed`;
document.title = failed ? 'FAIL' : 'PASS';
