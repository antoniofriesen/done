// UI layer. Security rule: user text is only ever inserted with textContent / text nodes,
// never with innerHTML, so a task title like "<img onerror=...>" stays plain text (no XSS).

import * as S from './store.js';
import { todayISO, addDays, dueLabel, longDate, daysAgoLabel } from './dates.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const MAX_IMPORT_BYTES = 5 * 1024 * 1024;
const BACKUP_REMINDER_DAYS = 14;
const COMPLETE_ANIMATION_MS = 320;

const VIEWS = {
  today: { title: 'Hoje', icon: 'sun' },
  upcoming: { title: 'Próximos', icon: 'upcoming' },
  all: { title: 'Todas', icon: 'all' },
  done: { title: 'Concluídas', icon: 'done' },
};
const REPEAT_LABELS = { daily: 'Todo dia', weekdays: 'Dias úteis', weekly: 'Toda semana', monthly: 'Todo mês', yearly: 'Todo ano' };
const PRIORITY_LABELS = { 1: 'Prioridade baixa', 2: 'Prioridade média', 3: 'Prioridade alta' };
const THEME_LABELS = { system: 'Sistema', light: 'Claro', dark: 'Escuro' };
const THEME_ICONS = { system: 'monitor', light: 'sun', dark: 'moon' };
const COLOR_LABELS = { slate: 'Cinza', blue: 'Azul', teal: 'Turquesa', green: 'Verde', amber: 'Amarelo', orange: 'Laranja', rose: 'Rosa', violet: 'Roxo' };
const EMPTY = {
  today: ['sun', 'Tudo em dia', 'Nenhuma tarefa para hoje. Aproveite ou adicione algo acima.'],
  upcoming: ['upcoming', 'Nada agendado', 'Tarefas com data futura aparecem aqui.'],
  all: ['all', 'Nenhuma tarefa', 'Adicione sua primeira tarefa acima.'],
  done: ['done', 'Nada concluído ainda', 'O que você concluir aparece aqui.'],
  list: ['list', 'Lista vazia', 'Adicione uma tarefa a esta lista.'],
  search: ['search', 'Nada encontrado', 'Tente outra palavra.'],
};

// ---------- DOM helpers ----------

const byId = (id) => document.getElementById(id);

function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value == null || value === false) continue;
    if (key === 'class') el.className = value;
    else if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else el.setAttribute(key, value === true ? '' : value);
  }
  for (const child of children.flat()) {
    if (child == null || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return el;
}

function icon(name, className = 'icon') {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', className);
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(SVG_NS, 'use');
  use.setAttribute('href', `#i-${name}`);
  svg.append(use);
  return svg;
}

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

const els = Object.fromEntries(
  [
    'app', 'sidebar', 'scrim', 'menuBtn', 'smartNav', 'listNav', 'addListBtn', 'themeBtn', 'exportBtn',
    'importBtn', 'importFile', 'backupInfo', 'viewTitle', 'viewSubtitle', 'viewActions', 'search', 'composer',
    'newTitle', 'newDue', 'newPriority', 'newList', 'content', 'toast', 'taskDialog', 'dlgCheck', 'dlgTitle',
    'dlgDue', 'dlgRepeat', 'dlgList', 'dlgPriority', 'dlgSteps', 'dlgStepNew', 'dlgNotes', 'dlgMeta', 'dlgDelete',
    'listDialog', 'listDialogTitle', 'listName', 'listColors', 'listDelete', 'listSave',
  ].map((id) => [id, byId(id)]),
);

// ---------- State ----------

const loaded = S.load();
let state = loaded.state;
const ui = { view: S.isValidView(state, state.settings.view) ? state.settings.view : 'today', query: '', newId: null };
let editingTaskId = null;
let editingListId = null;

function commit() {
  if (!S.save(state)) toast('Não foi possível salvar. O armazenamento do navegador está cheio ou bloqueado.');
  render();
}

// Runs a change and offers to revert it. The snapshot is a full copy, so undo works for any change.
function withUndo(message, mutate) {
  const snapshot = structuredClone(state);
  mutate();
  commit();
  toast(message, { label: 'Desfazer', run: () => restore(snapshot) });
}

function restore(snapshot) {
  state = snapshot;
  commit();
  syncTaskDialog();
}

// ---------- Rendering ----------

function render() {
  const today = todayISO();
  if (!S.isValidView(state, ui.view)) ui.view = 'all';
  const counts = S.getCounts(state, today);
  renderNav(counts);
  const count = renderContent(today);
  renderHeader(today, count);
  renderSidebarFooter();
  fillListSelect(els.newList, els.newList.value || defaultListId());
  els.composer.hidden = ui.view === 'done' && !ui.query;
}

function navItem(view, leading, label, count, extraClass = '') {
  const current = !ui.query && ui.view === view;
  return h(
    'li',
    {},
    h(
      'button',
      { class: 'nav-item', type: 'button', 'aria-current': current ? 'page' : null, onclick: () => setView(view) },
      leading,
      h('span', { class: 'nav-label' }, label),
      count ? h('span', { class: `nav-count ${extraClass}` }, String(count)) : null,
    ),
  );
}

function renderNav(counts) {
  els.smartNav.replaceChildren(
    ...Object.entries(VIEWS).map(([key, v]) =>
      navItem(key, icon(v.icon), v.title, key === 'done' ? 0 : counts[key], key === 'today' && counts.overdue ? 'is-danger' : ''),
    ),
  );
  els.listNav.replaceChildren(
    ...state.lists.map((l) => navItem(`list:${l.id}`, h('span', { class: 'dot', 'data-color': l.color }), l.name, counts.lists[l.id])),
  );
}

const currentList = () => (ui.view.startsWith('list:') ? state.lists.find((l) => l.id === ui.view.slice(5)) : null);

function renderHeader(today, count) {
  const list = currentList();
  const title = ui.query ? 'Busca' : (VIEWS[ui.view]?.title ?? list?.name ?? '');
  let subtitle;
  if (ui.query) subtitle = plural(count, 'resultado', 'resultados');
  else if (ui.view === 'today') subtitle = longDate(today);
  else if (ui.view === 'done') subtitle = plural(count, 'tarefa concluída', 'tarefas concluídas');
  else subtitle = count ? plural(count, 'tarefa pendente', 'tarefas pendentes') : 'Nenhuma tarefa pendente';

  els.viewTitle.textContent = title;
  els.viewSubtitle.textContent = subtitle;
  document.title = `${title} · Feito`;

  const actions = [];
  if (!ui.query && list) {
    actions.push(
      h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Editar lista', title: 'Editar lista', onclick: () => openListDialog(list.id) }, icon('edit')),
    );
  }
  if (!ui.query && ui.view === 'done' && count) {
    actions.push(h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: clearCompleted }, icon('trash'), 'Limpar'));
  }
  els.viewActions.replaceChildren(...actions);
}

function renderContent(today) {
  const groups = S.getGroups(state, ui.view, { today, query: ui.query });
  const inList = ui.view === 'all' || ui.view.startsWith('list:');
  const ctx = { today, showList: state.lists.length > 1 && (Boolean(ui.query) || !inList) };
  const count = groups.filter((g) => !g.collapsible).reduce((n, g) => n + g.tasks.length, 0);

  const nodes = [];
  if (count === 0) nodes.push(emptyState());
  for (const g of groups) if (g.tasks.length) nodes.push(renderGroup(g, ctx));
  els.content.replaceChildren(...nodes);
  return count;
}

function emptyState() {
  const key = ui.query ? 'search' : ui.view.startsWith('list:') ? 'list' : ui.view;
  const [iconName, title, text] = EMPTY[key];
  return h('div', { class: 'empty' }, h('div', { class: 'empty-icon' }, icon(iconName)), h('h2', {}, title), h('p', {}, text));
}

function renderGroup(g, ctx) {
  const list = h('ul', { class: 'task-list' }, g.tasks.map((t) => taskItem(t, ctx)));
  if (g.collapsible) {
    const open = state.settings.showDone;
    const toggle = h(
      'button',
      {
        class: 'group-toggle',
        type: 'button',
        'aria-expanded': String(open),
        onclick: () => {
          state.settings.showDone = !open;
          commit();
        },
      },
      icon('chevron'),
      g.label,
      h('span', { class: 'group-count' }, String(g.tasks.length)),
    );
    return h('section', { class: 'group' }, h('h2', { class: 'group-title' }, toggle), open && list);
  }
  return h(
    'section',
    { class: `group${g.tone ? ` tone-${g.tone}` : ''}` },
    g.label && h('h2', { class: 'group-title' }, g.label, h('span', { class: 'group-count' }, String(g.tasks.length))),
    list,
  );
}

function taskItem(task, { today, showList }) {
  const classes = ['task'];
  if (task.done) classes.push('is-done');
  if (task.id === ui.newId) classes.push('is-new');
  const li = h('li', { class: classes.join(' '), 'data-id': task.id, 'data-priority': String(task.priority) });

  const check = h(
    'button',
    {
      class: 'check',
      type: 'button',
      role: 'checkbox',
      'aria-checked': String(task.done),
      'aria-label': `${task.done ? 'Reabrir' : 'Concluir'}: ${task.title}`,
      onclick: () => onToggle(task, li),
    },
    icon('check'),
  );

  const meta = [];
  if (task.due) {
    const tone = task.done ? '' : task.due < today ? ' is-overdue' : task.due === today ? ' is-today' : '';
    meta.push(h('span', { class: `meta-item${tone}` }, icon('calendar'), dueLabel(task.due, today)));
  }
  if (task.repeat) meta.push(h('span', { class: 'meta-item', title: REPEAT_LABELS[task.repeat] }, icon('repeat'), REPEAT_LABELS[task.repeat]));
  if (task.steps.length) {
    const doneSteps = task.steps.filter((s) => s.done).length;
    meta.push(h('span', { class: 'meta-item', title: 'Etapas' }, icon('steps'), `${doneSteps}/${task.steps.length}`));
  }
  if (task.notes.trim()) meta.push(h('span', { class: 'meta-item', title: 'Tem notas' }, icon('note')));
  if (task.priority) meta.push(h('span', { class: 'meta-item meta-priority', title: PRIORITY_LABELS[task.priority] }, icon('flag')));
  if (showList) {
    const list = state.lists.find((l) => l.id === task.listId);
    if (list) meta.push(h('span', { class: 'meta-item meta-list' }, h('span', { class: 'dot dot-sm', 'data-color': list.color }), list.name));
  }

  const body = h(
    'button',
    { class: 'task-body', type: 'button', onclick: () => openTask(task.id) },
    h('span', { class: 'task-title' }, task.title),
    meta.length ? h('span', { class: 'task-meta' }, meta) : null,
  );

  li.append(check, body);
  return li;
}

function onToggle(task, li) {
  if (li.classList.contains('is-completing')) return; // ignore double clicks during the animation
  if (task.done) {
    S.toggleTask(state, task.id);
    commit();
    return;
  }
  li.classList.add('is-completing');
  navigator.vibrate?.(8);
  setTimeout(() => {
    const snapshot = structuredClone(state);
    const result = S.toggleTask(state, task.id);
    if (!result) return render();
    commit();
    const message = result.next ? `Concluída. Próxima: ${dueLabel(result.next.due)}` : 'Tarefa concluída';
    toast(message, { label: 'Desfazer', run: () => restore(snapshot) });
  }, COMPLETE_ANIMATION_MS);
}

function renderSidebarFooter() {
  const theme = state.settings.theme;
  els.themeBtn.replaceChildren(icon(THEME_ICONS[theme]), h('span', { class: 'nav-label' }, `Tema: ${THEME_LABELS[theme]}`));
  const last = state.settings.lastExport;
  const stale = state.tasks.length > 0 && (!last || Date.now() - last > BACKUP_REMINDER_DAYS * 86400000);
  els.backupInfo.textContent = last ? `Último backup: ${daysAgoLabel(last)}` : 'Nenhum backup ainda';
  els.backupInfo.classList.toggle('is-warn', stale);
}

function fillListSelect(select, selectedId) {
  select.replaceChildren(...state.lists.map((l) => h('option', { value: l.id }, l.name)));
  select.value = state.lists.some((l) => l.id === selectedId) ? selectedId : S.INBOX_ID;
}

// ---------- Navigation ----------

function setView(view) {
  ui.view = view;
  ui.query = '';
  els.search.value = '';
  state.settings.view = view;
  closeNav();
  commit();
  resetComposer();
  window.scrollTo({ top: 0 });
}

const openNav = () => {
  els.app.classList.add('nav-open');
  els.menuBtn.setAttribute('aria-expanded', 'true');
};
const closeNav = () => {
  els.app.classList.remove('nav-open');
  els.menuBtn.setAttribute('aria-expanded', 'false');
};

els.menuBtn.addEventListener('click', openNav);
els.scrim.addEventListener('click', closeNav);

els.search.addEventListener('input', () => {
  ui.query = els.search.value;
  render();
});
els.search.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  els.search.value = '';
  ui.query = '';
  els.search.blur();
  render();
});

// ---------- Composer (new task) ----------

const defaultListId = () => (ui.view.startsWith('list:') ? ui.view.slice(5) : S.INBOX_ID);

function resetComposer() {
  const today = todayISO();
  els.newDue.value = ui.view === 'today' ? today : ui.view === 'upcoming' ? addDays(today, 1) : '';
  els.newPriority.value = '0';
  fillListSelect(els.newList, defaultListId());
  els.composer.classList.toggle('has-text', els.newTitle.value.trim() !== '');
}

els.newTitle.addEventListener('input', () => {
  els.composer.classList.toggle('has-text', els.newTitle.value.trim() !== '');
});

els.composer.addEventListener('submit', (e) => {
  e.preventDefault();
  const task = S.addTask(state, {
    title: els.newTitle.value,
    due: els.newDue.value || null,
    priority: Number(els.newPriority.value),
    listId: els.newList.value,
  });
  if (!task) return;
  els.newTitle.value = '';
  ui.newId = task.id;
  if (ui.query) {
    ui.query = '';
    els.search.value = '';
  }
  commit();
  ui.newId = null;
  resetComposer();

  // Tell the user where the task went if the current view does not show it.
  if (!els.content.querySelector(`[data-id="${CSS.escape(task.id)}"]`)) {
    const today = todayISO();
    const where = task.due && task.due > today ? 'Próximos' : task.due ? 'Hoje' : state.lists.find((l) => l.id === task.listId).name;
    toast(`Tarefa adicionada em “${where}”`);
  }
});

// ---------- Task dialog ----------

function setCheck(button, done) {
  button.setAttribute('aria-checked', String(done));
}

function autosize(textarea) {
  textarea.style.height = 'auto';
  textarea.style.height = `${textarea.scrollHeight}px`;
}

function openTask(id) {
  const task = S.findTask(state, id);
  if (!task) return;
  editingTaskId = id;
  fillTaskDialog(task);
  els.taskDialog.showModal();
  autosize(els.dlgTitle);
}

function fillTaskDialog(task) {
  els.dlgTitle.value = task.title;
  els.dlgNotes.value = task.notes;
  els.dlgDue.value = task.due ?? '';
  els.dlgRepeat.value = task.repeat ?? '';
  fillListSelect(els.dlgList, task.listId);
  for (const radio of els.dlgPriority.querySelectorAll('input')) radio.checked = Number(radio.value) === task.priority;
  els.taskDialog.dataset.priority = String(task.priority);
  setCheck(els.dlgCheck, task.done);
  renderSteps(task);
  const created = `Criada ${daysAgoLabel(task.createdAt)}`;
  els.dlgMeta.textContent = task.done ? `${created} · Concluída ${daysAgoLabel(task.completedAt)}` : created;
  autosize(els.dlgTitle);
}

// Re-reads the open task after undo or a change in another tab; closes the dialog if it is gone.
function syncTaskDialog() {
  if (!editingTaskId) return;
  const task = S.findTask(state, editingTaskId);
  if (task) fillTaskDialog(task);
  else els.taskDialog.close();
}

function renderSteps(task) {
  els.dlgSteps.replaceChildren(
    ...task.steps.map((step) =>
      h(
        'li',
        { class: `step${step.done ? ' is-done' : ''}` },
        h(
          'button',
          {
            class: 'check check-sm',
            type: 'button',
            role: 'checkbox',
            'aria-checked': String(step.done),
            'aria-label': `Etapa concluída: ${step.title}`,
            onclick: () => {
              S.updateStep(state, task.id, step.id, { done: !step.done });
              commit();
              renderSteps(task);
            },
          },
          icon('check'),
        ),
        h('input', {
          class: 'step-input',
          type: 'text',
          value: step.title,
          maxlength: String(S.LIMITS.stepTitle),
          'aria-label': 'Etapa',
          onchange: (e) => {
            const kept = S.updateStep(state, task.id, step.id, { title: e.target.value });
            commit();
            if (!kept) renderSteps(task);
          },
          onkeydown: (e) => {
            if (e.key === 'Enter') e.target.blur();
          },
        }),
        h(
          'button',
          {
            class: 'icon-btn icon-btn-sm',
            type: 'button',
            'aria-label': `Remover etapa: ${step.title}`,
            onclick: () => {
              S.removeStep(state, task.id, step.id);
              commit();
              renderSteps(task);
            },
          },
          icon('x'),
        ),
      ),
    ),
  );
}

function editTask(patch) {
  if (!editingTaskId) return;
  S.updateTask(state, editingTaskId, patch);
  commit();
}

els.dlgTitle.addEventListener('input', () => {
  autosize(els.dlgTitle);
  editTask({ title: els.dlgTitle.value });
});
els.dlgTitle.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    els.dlgTitle.blur();
  }
});
els.dlgNotes.addEventListener('input', () => editTask({ notes: els.dlgNotes.value }));
els.dlgDue.addEventListener('change', () => editTask({ due: els.dlgDue.value || null }));
els.dlgRepeat.addEventListener('change', () => editTask({ repeat: els.dlgRepeat.value || null }));
els.dlgList.addEventListener('change', () => editTask({ listId: els.dlgList.value }));
els.dlgPriority.addEventListener('change', (e) => {
  const priority = Number(e.target.value);
  els.taskDialog.dataset.priority = String(priority);
  editTask({ priority });
});

els.dlgCheck.addEventListener('click', () => {
  const task = S.findTask(state, editingTaskId);
  if (!task) return;
  const snapshot = structuredClone(state);
  const result = S.toggleTask(state, task.id);
  commit();
  fillTaskDialog(task);
  if (result?.next) toast(`Próxima: ${dueLabel(result.next.due)}`, { label: 'Desfazer', run: () => restore(snapshot) });
});

els.dlgStepNew.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' || e.isComposing) return;
  e.preventDefault();
  const task = S.findTask(state, editingTaskId);
  if (!task || !S.addStep(state, task.id, els.dlgStepNew.value)) return;
  els.dlgStepNew.value = '';
  commit();
  renderSteps(task);
});

els.dlgDelete.addEventListener('click', () => {
  const id = editingTaskId;
  els.taskDialog.close();
  withUndo('Tarefa excluída', () => S.deleteTask(state, id));
});

els.taskDialog.addEventListener('close', () => {
  editingTaskId = null;
  els.dlgStepNew.value = '';
  render();
});

// ---------- List dialog ----------

function openListDialog(id = null) {
  const list = id ? state.lists.find((l) => l.id === id) : null;
  editingListId = list?.id ?? null;
  els.listDialogTitle.textContent = list ? 'Editar lista' : 'Nova lista';
  els.listName.value = list?.name ?? '';
  els.listName.removeAttribute('aria-invalid');
  const selected = list?.color ?? S.COLORS[(state.lists.length + 1) % S.COLORS.length];
  els.listColors.replaceChildren(
    ...S.COLORS.map((c) =>
      h(
        'label',
        { class: 'swatch', 'data-color': c, title: COLOR_LABELS[c] },
        h('input', { type: 'radio', name: 'listColor', value: c, checked: c === selected, 'aria-label': COLOR_LABELS[c] }),
        h('span'),
      ),
    ),
  );
  els.listDelete.hidden = !list || list.id === S.INBOX_ID;
  els.listDialog.showModal();
  els.listName.focus();
}

function saveList() {
  const name = els.listName.value.trim();
  if (!name) {
    els.listName.setAttribute('aria-invalid', 'true');
    els.listName.focus();
    return;
  }
  const color = els.listColors.querySelector('input:checked')?.value;
  els.listDialog.close();
  if (editingListId) {
    S.updateList(state, editingListId, { name, color });
    commit();
  } else {
    const list = S.addList(state, { name, color });
    if (list) setView(`list:${list.id}`);
    else toast('Limite de listas atingido.');
  }
}

function deleteList() {
  const list = state.lists.find((l) => l.id === editingListId);
  if (!list) return;
  const count = state.tasks.filter((t) => t.listId === list.id).length;
  const question = count
    ? `Excluir a lista “${list.name}” e ${plural(count, 'tarefa', 'tarefas')}?`
    : `Excluir a lista “${list.name}”?`;
  if (!confirm(question)) return;
  els.listDialog.close();
  withUndo('Lista excluída', () => S.deleteList(state, list.id));
}

els.addListBtn.addEventListener('click', () => openListDialog());
els.listSave.addEventListener('click', saveList);
els.listDelete.addEventListener('click', deleteList);
els.listName.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.isComposing) saveList();
});

// Close dialogs with their close buttons or a click on the backdrop. A drag that starts inside
// the dialog and ends outside must not close it, so the press has to start on the backdrop too.
for (const dialog of [els.taskDialog, els.listDialog]) {
  let pressedBackdrop = false;
  dialog.addEventListener('pointerdown', (e) => {
    pressedBackdrop = e.target === dialog;
  });
  dialog.addEventListener('click', (e) => {
    if (pressedBackdrop && e.target === dialog) dialog.close();
  });
  for (const btn of dialog.querySelectorAll('[data-close]')) btn.addEventListener('click', () => dialog.close());
}

// ---------- Completed tasks ----------

function clearCompleted() {
  const count = state.tasks.filter((t) => t.done).length;
  if (!count || !confirm(`Excluir ${plural(count, 'tarefa concluída', 'tarefas concluídas')}?`)) return;
  withUndo(`${plural(count, 'tarefa excluída', 'tarefas excluídas')}`, () => S.clearCompleted(state));
}

// ---------- Theme ----------

function applyTheme() {
  const theme = state.settings.theme;
  if (theme === 'system') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
}

els.themeBtn.addEventListener('click', () => {
  const next = S.THEMES[(S.THEMES.indexOf(state.settings.theme) + 1) % S.THEMES.length];
  state.settings.theme = next;
  applyTheme();
  commit();
});

// ---------- Backup: export / import ----------

els.exportBtn.addEventListener('click', () => {
  state.settings.lastExport = Date.now();
  const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = h('a', { href: url, download: `feito-backup-${todayISO()}.json` });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  commit();
  toast('Backup exportado.');
});

els.importBtn.addEventListener('click', () => els.importFile.click());

els.importFile.addEventListener('change', async () => {
  const file = els.importFile.files[0];
  els.importFile.value = '';
  if (!file) return;
  if (file.size > MAX_IMPORT_BYTES) return toast('Arquivo grande demais (máx. 5 MB).');
  let next;
  try {
    next = S.sanitizeState(JSON.parse(await file.text()));
  } catch (err) {
    return toast(`Não foi possível importar: ${err instanceof SyntaxError ? 'o arquivo não é um JSON válido.' : err.message}`);
  }
  const question = `Importar ${plural(next.tasks.length, 'tarefa', 'tarefas')} e ${plural(next.lists.length, 'lista', 'listas')}? Isso substitui os dados atuais.`;
  if (!confirm(question)) return;
  next.settings.theme = state.settings.theme; // keep this device's theme
  closeNav();
  withUndo('Backup importado', () => {
    state = next;
  });
  resetComposer();
});

// ---------- Toast ----------

let toastTimer;

function toast(message, action) {
  const el = els.toast;
  el.replaceChildren(h('span', {}, message));
  if (action) {
    el.append(
      h('button', {
        class: 'toast-action',
        type: 'button',
        onclick: () => {
          action.run();
          hideToast();
        },
      }, action.label),
    );
  }
  // As a popover the toast lives in the top layer, so it also shows above an open dialog.
  // Re-showing moves it above a dialog that was opened after it.
  if (el.showPopover) {
    if (el.matches(':popover-open')) el.hidePopover();
    el.showPopover();
  } else {
    el.classList.add('is-visible');
  }
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, action ? 6000 : 3500);
}

function hideToast() {
  clearTimeout(toastTimer);
  if (els.toast.hidePopover && els.toast.matches(':popover-open')) els.toast.hidePopover();
  els.toast.classList.remove('is-visible');
}

// ---------- Keyboard shortcuts ----------

document.addEventListener('keydown', (e) => {
  if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
  if (document.querySelector('dialog[open]')) return;
  if (e.key === 'Escape') return closeNav();
  const typing = ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName) || e.target.isContentEditable;
  if (typing) return;
  if (e.key === 'n') {
    e.preventDefault();
    els.newTitle.focus();
  } else if (e.key === '/') {
    e.preventDefault();
    els.search.focus();
  }
});

// ---------- Start ----------

applyTheme();
resetComposer();
render();

if (loaded.error === 'corrupt') toast('Os dados salvos estavam ilegíveis. Uma cópia foi guardada e o app começou do zero.');
if (loaded.error === 'unavailable') toast('O armazenamento do navegador está bloqueado. Suas tarefas não serão salvas.');

// Another tab changed the data: reload it.
window.addEventListener('storage', (e) => {
  if (e.key !== S.STORAGE_KEY) return;
  state = S.load().state;
  applyTheme();
  render();
  syncTaskDialog();
});

// "Today" changes at midnight: refresh when the app comes back to the foreground.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') render();
});

// Ask the browser not to evict our data under storage pressure (best effort).
if (state.tasks.length && navigator.storage?.persist) navigator.storage.persist().catch(() => {});

if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
  window.addEventListener('load', () => navigator.serviceWorker.register('./sw.js').catch(() => {}));
}
