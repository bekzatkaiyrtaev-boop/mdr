const sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  auth: { persistSession: true, autoRefreshToken: true, storage: window.localStorage }
});

let session = null;
let profile = null;
let project = null;
let positions = [];
let disciplines = [];
let disciplineAssignees = [];
let employees = [];
let positionDisciplines = [];
let sheets = [];
let volumes = [];
let allProfiles = [];
let assignments = [];
let assignmentAssignees = [];
let currentLang = 'ru';
let activeTab = null;
// заголовки-группы в "Разделы и исполнители" (Проект), которые сейчас свёрнуты —
// сбрасывается при обновлении страницы, как и остальные ▼/▶ переключатели в приложении
let collapsedDisciplineGroups = new Set();

const STATUS_LABELS = {
  not_started:     { ru:'Не начат',                                        en:'Not started' },
  received_hbec:   { ru:'Получен от HBEC',                                 en:'Received from HBEC' },
  returned_hbec:   { ru:'Возвращен на доработку HBEC',                     en:'Returned by HBEC for rework' },
  adaptation:      { ru:'На адаптации',                                    en:'Under adaptation' },
  sent_electronic: { ru:'Электронная версия отправлена на площадку',       en:'Electronic version sent to site' },
  sent_paper:      { ru:'Бумажная версия направлена на площадку',          en:'Hard copy sent to site' },
};
const sheetStatusLabel = (st) => { const l = STATUS_LABELS[st]; return l ? t(l.ru, l.en) : ''; };
const ASSIGNMENT_STATUS_LABELS = {
  not_started: { ru:'Не начато',  en:'Not started' },
  in_progress: { ru:'В работе',   en:'In progress' },
  done:        { ru:'Выполнено',  en:'Done' },
  cancelled:   { ru:'Отменено',   en:'Cancelled' },
};
const ROLE_LABELS = { gip:'ГИП', gip_assistant:'Помощник ГИПа', engineer:'Инженер', viewer:'Наблюдатель' };
// закреплённый администратор — всегда полные права, роль нельзя сменить никому (см. также
// current_user_role()/protect_profile_privileges в схеме БД — там та же проверка на бэкенде)
const ADMIN_EMAIL = 'bekzat.kaiyrtaev@gmail.com';
function isAdminEmail(email){ return (email||'').trim().toLowerCase() === ADMIN_EMAIL; }
// ГИП и помощник ГИПа — полный доступ (наравне с ГИП, кроме явных ограничений в RLS)
// «Наблюдатель» — гость: видит только вкладку MDR, только чтение (запись запрещена и в БД: ни одна политика записи не пускает эту роль)
function isViewer(){ return profile.role === 'viewer' && !isAdminEmail(profile.email); }
function isFullAccess(){ return profile.role === 'gip' || profile.role === 'gip_assistant' || isAdminEmail(profile.email); }
const DEFAULT_VOLUMES = [
  { number:'1', name_ru:'ПАСПОРТ ПРОЕКТА', name_en:'DETAIL DESIGN PASSPORT', is_positions_root:false },
  { number:'2', name_ru:'ЭНЕРГЕТИЧЕСКИЙ ПАСПОРТ ОБЪЕКТА', name_en:'ENERGY PASSPORT OF THE FACILITY', is_positions_root:false },
  { number:'3', name_ru:'ОБЩАЯ ПОЯСНИТЕЛЬНАЯ ЗАПИСКА', name_en:'GENERAL EXPLANATORY NOTE', is_positions_root:false },
  { number:'4', name_ru:'ИНЖЕНЕРНЫЕ ИЗЫСКАНИЯ', name_en:'ENGINEERING SURVEYS', is_positions_root:false },
  { number:'5', name_ru:'ОСНОВНЫЕ КОМПЛЕКТЫ РАБОЧИХ ЧЕРТЕЖЕЙ', name_en:'DRAWINGS AND SPECIFICATIONS', is_positions_root:true },
];

function updateLangButtons(){
  document.querySelectorAll('#langSwitch button').forEach(b => {
    b.classList.toggle('secondary', b.dataset.lang !== currentLang);
  });
  document.body.classList.toggle('hide-lang-en', currentLang === 'ru');
  document.body.classList.toggle('hide-lang-ru', currentLang === 'en');
}
function t(ru, en){
  if (currentLang === 'both'){
    if (ru && en && ru !== en) return `${ru} / ${en}`;
    return ru || en || '';
  }
  return currentLang === 'ru' ? (ru || en || '') : (en || ru || '');
}
async function dbWrite(promise){
  const { error } = await promise;
  if (error){ alert('Ошибка базы данных: ' + error.message); throw error; }
}
// постраничная загрузка всех строк таблицы — обычный select('*') у Supabase по умолчанию
// молча обрезается на "Max Rows" (обычно 1000) в настройках API проекта; для таблиц,
// которые могут вырасти за этот лимит (напр. sheets — сотни листов на альбом), обычный
// select тихо "терял" часть строк в конце. orderCols — колонки для ORDER BY, важно указывать
// колонку с уникальными значениями последней, иначе разбиение на страницы может задвоить
// или пропустить строки при совпадающих значениях сортировки
async function fetchAllRows(table, orderCols){
  const pageSize = 1000;
  let rows = [];
  let from = 0;
  while (true){
    let q = sb.from(table).select('*');
    orderCols.forEach(col => { q = q.order(col); });
    const { data, error } = await q.range(from, from + pageSize - 1);
    if (error){ alert('Ошибка базы данных: ' + error.message); throw error; }
    rows = rows.concat(data || []);
    if (!data || data.length < pageSize) break;
    from += pageSize;
  }
  return rows;
}
function esc(s){ return (s ?? '').toString().replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c])); }
// черновой автоперевод (бесплатный эндпоинт Google Translate, без ключа) — результат можно поправить вручную
async function translateRuToEn(text){
  if (!text || !text.trim()) return '';
  try {
    const url = 'https://translate.googleapis.com/translate_a/single?client=gtx&sl=ru&tl=en&dt=t&q=' + encodeURIComponent(text);
    const res = await fetch(url);
    const data = await res.json();
    return (data[0] || []).map(chunk => chunk[0]).join('');
  } catch (e) {
    return '';
  }
}

// ---------------- контекстное меню (правая кнопка мыши на строке таблицы) ----------------
function showContextMenu(x, y, items){
  hideContextMenu();
  const menu = document.createElement('div');
  menu.className = 'context-menu';
  menu.id = 'ctxMenu';
  menu.innerHTML = items.map((it, i) => `<button type="button" class="context-menu-item" data-i="${i}">${esc(it.label)}</button>`).join('');
  document.body.appendChild(menu);
  const rect = menu.getBoundingClientRect();
  menu.style.left = Math.max(4, Math.min(x, window.innerWidth - rect.width - 8)) + 'px';
  // высота не больше окна — длинный список прокручивается колесом внутри меню
  menu.style.top = Math.max(4, Math.min(y, window.innerHeight - rect.height - 8)) + 'px';
  menu.querySelectorAll('.context-menu-item').forEach(btn => btn.addEventListener('click', () => {
    hideContextMenu();
    items[+btn.dataset.i].onClick();
  }));
}
// меню с галочками: можно отметить несколько значений, меню не закрывается после клика и применяет выбор сразу
function showCheckMenu(x, y, options, selected, onChange){
  hideContextMenu();
  const menu = document.createElement('div');
  menu.className = 'context-menu';
  menu.id = 'ctxMenu';
  menu.innerHTML = '<button type="button" class="context-menu-item" data-act="clear">✕ Все (сбросить этот фильтр)</button>'
    + options.map((o, i) => '<label class="context-menu-item context-menu-check"><input type="checkbox" data-i="' + i + '"' + (selected.has(o.value) ? ' checked' : '') + '> <span>' + esc(o.label) + '</span></label>').join('');
  document.body.appendChild(menu);
  const rect = menu.getBoundingClientRect();
  menu.style.left = Math.max(4, Math.min(x, window.innerWidth - rect.width - 8)) + 'px';
  menu.style.top = Math.max(4, Math.min(y, window.innerHeight - rect.height - 8)) + 'px';
  menu.addEventListener('click', ev => ev.stopPropagation()); // клики внутри списка не закрывают его
  menu.querySelector('[data-act="clear"]').addEventListener('click', () => {
    selected.clear();
    menu.querySelectorAll('input[type="checkbox"]').forEach(cb => { cb.checked = false; });
    onChange();
  });
  menu.querySelectorAll('input[type="checkbox"]').forEach(cb => cb.addEventListener('change', () => {
    const value = options[+cb.dataset.i].value;
    if (cb.checked) selected.add(value); else selected.delete(value);
    onChange();
  }));
}
function hideContextMenu(){
  const existing = document.getElementById('ctxMenu');
  if (existing) existing.remove();
}
document.addEventListener('click', hideContextMenu);
document.addEventListener('contextmenu', (e) => { if (!e.defaultPrevented) hideContextMenu(); });
// прокрутка страницы закрывает меню, а прокрутка самого меню (длинный список) — нет
document.addEventListener('scroll', (e) => {
  const menu = document.getElementById('ctxMenu');
  if (menu && e.target instanceof Node && menu.contains(e.target)) return;
  hideContextMenu();
}, true);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hideContextMenu(); });

// ---------------- init / auth ----------------
async function init(){
  const { data } = await sb.auth.getSession();
  session = data.session;
  if (!session){ window.location.href = 'index.html'; return; }

  const { data: prof } = await sb.from('profiles').select('*').eq('id', session.user.id).single();
  profile = prof;
  document.getElementById('whoAmI').textContent = `${profile.full_name || profile.email} · ${ROLE_LABELS[profile.role]}`;

  document.getElementById('btnLogout').addEventListener('click', async () => {
    stopPresence();
    await sb.auth.signOut();
    window.location.href = 'index.html';
  });
  document.querySelectorAll('#langSwitch button').forEach(b => b.addEventListener('click', () => {
    currentLang = b.dataset.lang;
    updateLangButtons();
    renderTab(activeTab);
  }));
  updateLangButtons();

  await loadAll();
  await fetchChatData();
  subscribeChatRealtime();
  await fetchDmData();
  subscribeDmRealtime();
  await fetchTicker();
  renderTickerBar();
  subscribeTickerRealtime();
  startPresence(); // кто онлайн (вкладка «Офис», точки в чате)
  buildTabs();
}

async function loadAll(){
  // все запросы независимы друг от друга — запускаем параллельно одним Promise.all,
  // а не по очереди (раньше каждый следующий ждал ответа предыдущего, из-за чего
  // первая загрузка страницы складывалась из суммы всех round-trip'ов подряд)
  const [
    { data: proj }, { data: pos }, { data: discs }, { data: das }, { data: emps },
    { data: posDiscs }, sheetsData, { data: vols }, { data: profs }, { data: asgs }, { data: asgAssignees },
  ] = await Promise.all([
    sb.from('projects').select('*').order('updated_at', { ascending:false }).limit(1),
    sb.from('positions').select('*').order('sort_order'),
    sb.from('disciplines').select('*').order('created_at'),
    sb.from('discipline_assignees').select('*').order('created_at'),
    sb.from('employees').select('*').order('full_name'),
    sb.from('position_disciplines').select('*'),
    fetchAllRows('sheets', ['sort_order', 'id']),
    sb.from('volumes').select('*').order('created_at'),
    sb.from('profiles').select('*').order('email'), // нужны всем ролям — колонка "Разработал" в MDR
    sb.from('assignments').select('*').order('sort_order'),
    sb.from('assignment_assignees').select('*').order('created_at'),
  ]);

  project = (proj && proj[0]) || null;
  document.getElementById('projName').textContent = project ? (t(project.name_ru, project.name_en) || '—') : 'проект не создан';
  positions = pos || [];
  disciplines = discs || [];
  disciplineAssignees = das || [];
  employees = emps || [];
  positionDisciplines = posDiscs || [];
  sheets = sheetsData;
  volumes = vols || [];
  allProfiles = profs || [];
  assignments = asgs || [];
  assignmentAssignees = asgAssignees || [];

  // при первом заходе (томов ещё нет) — заводим 5 стандартных томов; их можно переименовать/удалить
  if (!volumes.length && project && isFullAccess()){
    await sb.from('volumes').insert(DEFAULT_VOLUMES.map(v => ({ ...v, project_id: project.id, created_by: profile.id })));
    const { data: vols2 } = await sb.from('volumes').select('*').order('created_at');
    volumes = vols2 || [];
  }
}

// ---------------- tabs ----------------
function buildTabs(){
  const tabs = [];
  if (isViewer()){
    tabs.push(['mdr', 'MDR']);
  } else {
  if (isFullAccess()) tabs.push(['project', 'Проект']);
  tabs.push(['posgp', 'Позиции по ГП']);
  tabs.push(['sections', 'Создание разделов']);
  tabs.push(['sheetcomp', 'Состав разделов']);
  tabs.push(['mdr', 'MDR']);
  tabs.push(['chat', 'Чат']);
  tabs.push(['office', 'EMSS']);
  tabs.push(['assignments', 'Поручения']);
  if (isFullAccess()) tabs.push(['users', 'Пользователи']);
  if (isFullAccess()) tabs.push(['stats', 'Статистика']);
  tabs.push(['materials', 'Материалы']);
  }

  const tabsEl = document.getElementById('tabs');
  tabsEl.innerHTML = tabs.map(([id,label]) => {
    const badge = id === 'assignments' ? myPendingAssignmentsCount() : id === 'chat' ? totalDmUnread() : 0;
    return `<div class="tab" data-tab="${id}">${label}${badge > 0 ? `<span class="tab-badge">${badge}</span>` : ''}</div>`;
  }).join('');
  tabsEl.querySelectorAll('.tab').forEach(el => el.addEventListener('click', () => switchTab(el.dataset.tab)));
  switchTab(tabs[0][0]);
}

function switchTab(id){
  activeTab = id;
  document.querySelectorAll('.tab').forEach(el => el.classList.toggle('active', el.dataset.tab === id));
  renderTab(id);
}

function renderTab(id){
  if (isViewer()) id = 'mdr'; // наблюдателю доступна только вкладка MDR
  const c = document.getElementById('tabContent');
  if (id === 'project') c.innerHTML = renderProjectTab();
  else if (id === 'posgp') c.innerHTML = renderPositionsTab();
  else if (id === 'sections') c.innerHTML = renderSectionsTab();
  else if (id === 'sheetcomp') c.innerHTML = renderSheetCompTab();
  else if (id === 'mdr') c.innerHTML = renderMdrTab();
  else if (id === 'chat') c.innerHTML = renderChatTab();
  else if (id === 'assignments') c.innerHTML = renderAssignmentsTab();
  else if (id === 'users') c.innerHTML = renderUsersTab();
  else if (id === 'stats' && isFullAccess()) c.innerHTML = renderStatsTab();
  else if (id === 'materials') c.innerHTML = renderMaterialsTab();
  else if (id === 'office') c.innerHTML = renderOfficeTab();
  bindTabEvents(id);
  if (isViewer()) applyViewerReadOnly();
}
// режим «только чтение» для наблюдателя: поля не редактируются, кнопки изменения скрыты
function applyViewerReadOnly(){
  document.querySelectorAll('#tabContent input, #tabContent textarea').forEach(el => { el.readOnly = true; el.tabIndex = -1; });
  document.querySelectorAll('#tabContent select').forEach(el => { el.disabled = true; });
  document.querySelectorAll('#btnAddMdrRow, #btnTranslateMdr, .btn-del-volume').forEach(el => el.remove());
}

// ---------------- вкладка "Проект" (ГИП) ----------------
const DISCIPLINE_NAME_SUGGESTIONS = [
  'Архитектурные решения',
  'Конструкции железобетонные',
  'Конструкции металлические',
  'Конструкции деревянные',
  'Генеральный план',
  'Организация рельефа',
  'Наружные сети водоснабжения',
  'Наружные сети канализации',
  'Внутренний водопровод и канализация',
  'Отопление, вентиляция и кондиционирование воздуха',
  'Электроснабжение',
  'Электрооборудование',
  'Слаботочные системы (связь, сигнализация)',
  'Автоматизация и диспетчеризация инженерных систем',
  'Пожарная сигнализация и оповещение',
  'Автоматическое пожаротушение',
  'Технология производства',
  'Инженерные изыскания',
  'Охрана окружающей среды',
  'Организация строительства (ПОС)',
  'Организация работ по сносу (демонтажу)',
  'Сметная документация',
  'Мероприятия по обеспечению доступа инвалидов',
  'Мероприятия по энергоэффективности',
  'Пояснительная записка',
];
// список подсказок для поля названия раздела — сначала уже существующие в проекте разделы
// (чтобы их переиспользовать, а не плодить дубли), затем типовые заготовки, которых ещё нет
function disciplineNameOptionsHtml(){
  const existing = [...new Set(disciplines.filter(d => !d.is_header).map(d => (d.name_ru||'').trim()).filter(Boolean))];
  const existingLower = new Set(existing.map(n => n.toLowerCase()));
  const extras = DISCIPLINE_NAME_SUGGESTIONS.filter(n => !existingLower.has(n.toLowerCase()));
  return [...existing, ...extras].map(n => `<option value="${esc(n)}">`).join('');
}

// сортировка строк "Разделы и исполнители" по № п.п.
// (напр. "1" < "1.1" < "1.2" < "2" < "3" — сравнение по числовым сегментам, не по алфавиту;
// при равенстве номеров — по первой букве наименования раздела)
function compareVolumes(a, b){
  const pa = (a.volume_number || '').toString().trim();
  const pb = (b.volume_number || '').toString().trim();
  if (!pa && !pb) return compareDisciplineNames(a, b);
  if (!pa) return 1;
  if (!pb) return -1;
  const sa = pa.split('.').map(n => parseFloat(n) || 0);
  const sb = pb.split('.').map(n => parseFloat(n) || 0);
  const len = Math.max(sa.length, sb.length);
  for (let i = 0; i < len; i++){
    const x = sa[i] ?? 0, y = sb[i] ?? 0;
    if (x !== y) return x - y;
  }
  return compareDisciplineNames(a, b);
}
function compareDisciplineNames(a, b){
  return (a.name_ru || '').localeCompare(b.name_ru || '', 'ru');
}
function sortedDisciplines(){
  return [...disciplines].sort(compareVolumes);
}
function assigneesFor(disciplineId){
  return disciplineAssignees.filter(a => a.discipline_id === disciplineId);
}
function assigneesForAssignment(assignmentId){
  return assignmentAssignees.filter(a => a.assignment_id === assignmentId);
}
function employeeName(employeeId){
  const e = employees.find(x => x.id === employeeId);
  return e ? e.full_name : '';
}
function sortedEmployees(){
  return [...employees].sort((a,b) => (a.full_name||'').localeCompare(b.full_name||'', 'ru'));
}
// порядок во вкладке «Пользователи»: администратор → ГИП → помощники ГИПа → инженеры → наблюдатели,
// внутри группы — по алфавиту
function sortedEmployeesByRole(){
  const rank = (e) => isAdminEmail(e.email) ? 0 : ({ gip: 1, gip_assistant: 2, engineer: 3, viewer: 4 }[e.role] ?? 3);
  return [...employees].sort((a, b) => rank(a) - rank(b) || (a.full_name||'').localeCompare(b.full_name||'', 'ru'));
}
// то же самое значение, что показывает/редактирует responsibleCellHtml, но просто строкой —
// для мест, где нужно только прочитать текущего ответственного (напр. колонка в MDR)
function resolvedResponsibleName(pd, d){
  const assignees = d ? assigneesFor(d.id) : [];
  const names = assignees.map(a => employeeName(a.employee_id).trim()).filter(Boolean);
  return pd.responsible || names[0] || '';
}
// "Ответственный" за конкретный альбом в позиции: по умолчанию — исполнитель №1 из
// "Разделы и исполнители"; если исполнителей 2+ — выпадающий список для выбора среди них
function responsibleCellHtml(pd, d, canEdit = true){
  const assignees = d ? assigneesFor(d.id) : [];
  const names = assignees.map(a => employeeName(a.employee_id).trim()).filter(Boolean);
  const current = resolvedResponsibleName(pd, d);
  if (!canEdit) return esc(current);
  if (names.length >= 2){
    const matched = names.includes(current);
    const optionsHtml = names.map(n => `<option value="${esc(n)}" ${n===current?'selected':''}>${esc(n)}</option>`).join('')
      + ((!matched && current) ? `<option value="${esc(current)}" selected>${esc(current)} (не из списка)</option>` : '');
    return `<select class="text-like mAlbumResponsible" data-pdid="${pd.id}" style="width:100%;">${optionsHtml}</select>`;
  }
  return `<input type="text" class="text-like mAlbumResponsible" data-pdid="${pd.id}" value="${esc(current)}" placeholder="ФИО не назначен" style="width:100%;">`;
}

// заголовок группы (напр. "Электрическая часть") — обычная строка в disciplines
// (is_header=true), без кода/исполнителей; клик по треугольнику сворачивает/разворачивает
// разделы, у которых group_id указывает на эту строку
function disciplineHeaderRowHtml(d, members){
  const collapsed = collapsedDisciplineGroups.has(d.id);
  return `
  <tr class="disc-header-row" style="background:rgba(37,99,235,.12);">
    <td>
      <button class="icon-btn btn-toggle-disc-group" data-id="${d.id}" title="${collapsed?'Развернуть':'Свернуть'} группу">${collapsed?'▶':'▼'}</button>
    </td>
    <td colspan="2">
      <input type="text" class="text-like hNameRu lang-ru" data-id="${d.id}" value="${esc(d.name_ru||'')}" placeholder="название заголовка" style="display:block;width:100%;font-weight:700;">
      <input type="text" class="text-like hNameEn lang-en" data-id="${d.id}" value="${esc(d.name_en||'')}" placeholder="name (en)" style="display:block;width:100%;margin-top:2px;font-size:12px;color:var(--muted);">
    </td>
    <td class="muted" style="font-size:11px;">${members.length} раздел(ов)</td>
    <td><button class="icon-btn btn-del-discipline" data-id="${d.id}" title="Удалить заголовок (разделы внутри останутся, просто окажутся без группы)">✕</button></td>
  </tr>`;
}
// обычный раздел; nested=true — раздел вложен в заголовок группы (см. выше), просто отступ
function disciplineRowHtml(d, headers, nested){
  const incomplete = !d.code || !d.name_ru;
  const assignees = assigneesFor(d.id);
  return `
  <tr ${incomplete ? 'style="background:rgba(239,68,68,.08);"' : ''}>
    <td><input type="text" class="text-like dVolume" data-id="${d.id}" value="${esc(d.volume_number||'')}" placeholder="№" style="width:100%;"></td>
    <td><input type="text" class="text-like dCode" data-id="${d.id}" value="${esc(d.code||'')}" placeholder="напр. АС" style="font-weight:700;width:100%;${!d.code ? 'color:var(--red);' : ''}"></td>
    <td style="${nested ? 'padding-left:20px;' : ''}">
      <input type="text" class="text-like dNameRu lang-ru" data-id="${d.id}" list="disciplineNameSuggestions" value="${esc(d.name_ru||'')}" placeholder="наименование не заполнено" style="display:block;width:100%;${!d.name_ru ? 'color:var(--red);' : ''}">
      <input type="text" class="text-like dNameEn lang-en" data-id="${d.id}" value="${esc(d.name_en||'')}" placeholder="name (en)" style="display:block;width:100%;margin-top:2px;font-size:12px;color:var(--muted);">
      ${headers.length ? `
      <select class="text-like dGroup" data-id="${d.id}" style="display:block;width:100%;margin-top:4px;font-size:11px;">
        <option value="">— без группы —</option>
        ${headers.map(h => `<option value="${h.id}" ${d.group_id===h.id?'selected':''}>${esc(h.name_ru||'(без названия)')}</option>`).join('')}
      </select>` : ''}
    </td>
    <td>
      ${assignees.map(a => `
        <div class="assignee-row" data-aid="${a.id}">
          <select class="text-like aEmployee" data-id="${a.id}" style="flex:1;min-width:0;">
            <option value="">— выбрать сотрудника —</option>
            ${sortedEmployees().map(e => `<option value="${e.id}" ${a.employee_id===e.id?'selected':''}>${esc(e.full_name)}</option>`).join('')}
          </select>
          <button class="icon-btn btn-del-assignee" data-id="${a.id}" title="Убрать исполнителя">✕</button>
        </div>`).join('') || `<span class="muted" style="font-size:11px;">не назначены</span>`}
      <button class="btn secondary small btn-add-assignee" data-id="${d.id}" style="margin-top:4px;">+ исполнитель</button>
      ${!employees.length ? `<div class="muted" style="font-size:11px;margin-top:4px;">Сотрудники ещё не заведены — добавьте их во вкладке «Пользователи»</div>` : ''}
    </td>
    <td><button class="icon-btn btn-del-discipline" data-id="${d.id}" title="Удалить раздел">✕</button></td>
  </tr>`;
}
// верхний уровень — сначала заголовки групп (в алфавитном порядке по названию),
// затем разделы без группы (в обычном порядке по № п.п.); у каждого заголовка сразу
// следом (если не свёрнут) идут разделы этой группы
function renderDisciplinesRows(){
  const all = sortedDisciplines();
  const headers = all.filter(d => d.is_header);
  const sortedHeaders = [...headers].sort((a,b) => (a.name_ru||'').localeCompare(b.name_ru||'', 'ru'));
  const ungrouped = all.filter(d => !d.is_header && !d.group_id);
  const topLevel = [...sortedHeaders, ...ungrouped];
  return topLevel.map(d => {
    if (!d.is_header) return disciplineRowHtml(d, headers, false);
    const members = all.filter(x => !x.is_header && x.group_id === d.id);
    const collapsed = collapsedDisciplineGroups.has(d.id);
    return disciplineHeaderRowHtml(d, members) + (collapsed ? '' : members.map(m => disciplineRowHtml(m, headers, true)).join(''));
  }).join('');
}

function renderProjectTab(){
  return `
  <div class="card">
    <div class="card-header"><span class="title">Шапка проекта</span></div>
    <div class="card-body">
      <div class="field-grid">
        <div class="field"><label>Номер договора</label><input type="text" id="pContract" value="${esc(project?.contract_number)}"></div>
        <div class="field lang-ru"><label>Наименование (RU)</label><input type="text" id="pNameRu" value="${esc(project?.name_ru)}"></div>
        <div class="field lang-en"><label>Наименование (EN)</label><input type="text" id="pNameEn" value="${esc(project?.name_en)}"></div>
      </div>
      <div style="margin-top:14px;"><button class="btn" id="btnSaveProject">Сохранить</button></div>
    </div>
  </div>
  <div class="card">
    <div class="card-header"><span class="title">Реквизиты для титульного листа</span></div>
    <div class="card-body">
      <div class="field-grid">
        <div class="field lang-ru"><label>Организация (RU)</label><input type="text" id="pCompanyRu" value="${esc(project?.company_name_ru)}" placeholder="ТОО «...»"></div>
        <div class="field lang-en"><label>Организация (EN)</label><input type="text" id="pCompanyEn" value="${esc(project?.company_name_en)}" placeholder="\"...\" LLP"></div>
        <div class="field"><label>№ ГСЛ</label><input type="text" id="pLicense" value="${esc(project?.license_number)}" placeholder="напр. №2402977"></div>
        <div class="field lang-ru"><label>Директор — ФИО (RU)</label><input type="text" id="pDirectorRu" value="${esc(project?.director_name_ru)}"></div>
        <div class="field lang-en"><label>Директор — ФИО (EN)</label><input type="text" id="pDirectorEn" value="${esc(project?.director_name_en)}"></div>
        <div class="field lang-ru"><label>ГИП — ФИО (RU)</label><input type="text" id="pGipRu" value="${esc(project?.gip_name_ru)}" placeholder="если пусто — подставится автоматически"></div>
        <div class="field lang-en"><label>ГИП — ФИО (EN)</label><input type="text" id="pGipEn" value="${esc(project?.gip_name_en)}"></div>
        <div class="field lang-ru"><label>Город (RU)</label><input type="text" id="pCityRu" value="${esc(project?.city_ru)}" placeholder="напр. Астана"></div>
        <div class="field lang-en"><label>Город (EN)</label><input type="text" id="pCityEn" value="${esc(project?.city_en)}" placeholder="напр. Astana"></div>
        <div class="field lang-ru"><label>Стадия (RU)</label><input type="text" id="pStageRu" value="${esc(project?.stage_ru)}" placeholder="напр. Рабочая документация"></div>
        <div class="field lang-en"><label>Стадия (EN)</label><input type="text" id="pStageEn" value="${esc(project?.stage_en)}" placeholder="напр. Detailed design documentation"></div>
        <div class="field"><label>Год договора</label><input type="text" id="pContractYear" value="${esc(project?.contract_year)}" placeholder="напр. 2026" title="Год на титуле — год заключения договора, не текущий год печати"></div>
      </div>
      <div style="margin-top:14px;"><button class="btn" id="btnSaveProjectTitul">Сохранить</button></div>
    </div>
  </div>
  <div class="card">
    <div class="card-header" id="discCardHeader" style="cursor:pointer;user-select:none;" title="Клик — свернуть все группы разделов, повторный клик — развернуть">
      <span class="title">Разделы и исполнители</span>
      <div style="display:flex;gap:8px;">
        <button class="btn secondary small" id="btnAddDisciplineHeader" title="Заголовок группы (напр. «Электрическая часть»), под которым можно свернуть/развернуть входящие в неё разделы">+ Заголовок</button>
        <button class="btn small" id="btnAddDiscipline">+ Добавить раздел</button>
      </div>
    </div>
    <div class="card-body" style="padding:0;">
      <table style="table-layout:fixed;">
        <colgroup>
          <col style="width:70px;"><col style="width:90px;"><col><col style="width:260px;"><col style="width:44px;">
        </colgroup>
        <tr><th>№ п.п.</th><th>Код</th><th>Раздел</th><th>Исполнители</th><th></th></tr>
        ${renderDisciplinesRows() || `<tr><td colspan="5" class="muted">Разделы пока не добавлены</td></tr>`}
      </table>
      <datalist id="disciplineNameSuggestions">
        ${disciplineNameOptionsHtml()}
      </datalist>
    </div>
  </div>`;
}

// ---------------- позиции (генплан/ГИП) — управляются во вкладках "Позиции по ГП" и MDR ----------------
function positionLabel(p){
  const name = t(p.name_ru, p.name_en);
  return `${p.position_code ? p.position_code+' ' : ''}${name || '(без названия)'}`;
}
// позиции всегда упорядочены по "№ по ГП" (естественная сортировка: 2 < 10, 14.1 после 14);
// позиции без номера — в конце, при равенстве номеров — по sort_order
function sortedPositions(){
  return [...positions].sort((a,b) => {
    const ca = (a.position_code || '').trim(), cb = (b.position_code || '').trim();
    if (!ca !== !cb) return ca ? -1 : 1;
    return ca.localeCompare(cb, 'ru', { numeric: true }) || a.sort_order - b.sort_order;
  });
}

// ---------------- вкладка "Позиции по ГП" ----------------
function renderPositionsTab(){
  const list = sortedPositions();
  return `
  <div class="card">
    <div class="card-header">
      <span class="title">Позиции по ГП</span>
      <button class="btn small" id="btnAddPosition">+ Добавить позицию</button>
    </div>
    <div class="card-body" style="padding:0;">
      <table style="table-layout:fixed;">
        <colgroup><col style="width:110px;"><col><col style="width:44px;"></colgroup>
        <tr><th>№ по ГП</th><th>Наименование позиции</th><th></th></tr>
        ${list.map((p) => `
          <tr class="pos-gp-row" data-id="${p.id}">
            <td><input type="text" class="text-like mPosCode" data-id="${p.id}" value="${esc(p.position_code||'')}" placeholder="№" style="width:100%;font-weight:700;"></td>
            <td>
              <input type="text" class="text-like mPosNameRu lang-ru" data-id="${p.id}" value="${esc(p.name_ru||'')}" placeholder="наименование не заполнено" style="display:block;width:100%;">
              <input type="text" class="text-like mPosNameEn lang-en" data-id="${p.id}" value="${esc(p.name_en||'')}" placeholder="name (en)" style="display:block;width:100%;font-size:12px;color:var(--muted);">
            </td>
            <td><button class="icon-btn btn-del-position" data-id="${p.id}" title="Удалить позицию">✕</button></td>
          </tr>`).join('') || `<tr><td colspan="3" class="muted">Позиции пока не добавлены — нажмите «+ Добавить позицию»</td></tr>`}
      </table>
    </div>
  </div>`;
}
// выбор тома для управления его разделами напрямую (без позиции) — см. "Создание разделов".
// Сами тома создаются/переименовываются во вкладке "MDR" — здесь только выбор из уже существующих
// (те, что не являются "хозяином" позиций — is_positions_root=false, напр. "Инженерные изыскания")
function renderSectionsVolumePicker(){
  const list = standaloneVolumes();
  if (standaloneVolumeId && !list.some(v => v.id === standaloneVolumeId)) standaloneVolumeId = '';
  return `
  <div class="card">
    <div class="card-body">
      <div class="field-grid" style="grid-template-columns:1fr;max-width:420px;">
        <div class="field"><label>Том</label>
          <select id="secVolume">
            <option value="">— выбрать том —</option>
            ${list.map(v => `<option value="${v.id}" ${standaloneVolumeId===v.id?'selected':''}>${esc(v.number?v.number+' ':'')}${esc(t(v.name_ru,v.name_en)||'(без названия)')}</option>`).join('')}
          </select>
          ${!list.length ? `<span class="muted" style="font-size:11px;">Отдельных томов пока нет — создайте том во вкладке «MDR» («+ Добавить том»)</span>` : ''}
        </div>
      </div>
    </div>
  </div>
  <div id="standaloneVolumeDetail">${renderStandaloneVolumeDetail()}</div>`;
}
function renderStandaloneVolumeDetail(){
  if (!standaloneVolumeId) return '';
  const v = volumes.find(x => x.id === standaloneVolumeId);
  if (!v) return '';
  const discs = disciplinesForVolumeAll(v.id);
  const orderNumbers = sectionOrderNumbersForVolume(v.id);
  const editableAll = isFullAccess();
  return `
  <div class="card">
    <div class="card-header">
      <span class="title">${esc(v.number?v.number+' ':'')}${esc(t(v.name_ru,v.name_en)||'(без названия)')} — разделы</span>
      <div style="display:flex;gap:8px;">
        ${editableAll ? `<button class="btn secondary small" id="btnAddAllStandaloneSections" title="Добавить сразу все разделы из «Разделы и исполнители», которых ещё нет в этом томе — лишние потом можно удалить">+ Добавить все разделы</button>` : ''}
        <button class="btn small" id="btnAddStandaloneSection">+ Добавить раздел</button>
      </div>
    </div>
    <div class="card-body" style="padding:0;">
      <table style="table-layout:fixed;">
        <colgroup><col style="width:90px;"><col><col style="width:140px;"><col style="width:160px;"><col style="width:120px;"><col style="width:44px;"></colgroup>
        <tr><th>№ п.п.</th><th>Раздел</th><th>Шифр альбома</th><th>Ответственный</th><th></th><th></th></tr>
        ${discs.map(({ pd, d }, idx) => {
          const pinned = !!pd.pinned;
          const sibUpPinned = idx > 0 && discs[idx-1].pd.pinned;
          const sibDownPinned = idx < discs.length-1 && discs[idx+1].pd.pinned;
          const canEditRow = editableAll || canEditDiscipline(pd.discipline_code);
          // сосед может принадлежать чужому разделу — тогда обмен sort_order с ним инженеру
          // запрещён на уровне RLS, поэтому стрелку в его сторону тоже блокируем в UI
          const sibUpForeign = !editableAll && idx > 0 && !canEditDiscipline(discs[idx-1].pd.discipline_code);
          const sibDownForeign = !editableAll && idx < discs.length-1 && !canEditDiscipline(discs[idx+1].pd.discipline_code);
          return `
          <tr class="sec-disc-row-vol" data-pdid="${pd.id}" data-vol="${v.id}">
            <td style="font-family:var(--mono);font-weight:600;color:#fff;" title="Считается автоматически: номер тома.порядковый номер раздела">${esc(orderNumbers[pd.id] || '')}</td>
            <td>
              ${editableAll ? `
              <input type="text" class="text-like mAlbumNameRu lang-ru" data-pdid="${pd.id}" list="disciplineNameSuggestions" value="${esc(d ? (d.name_ru||'') : '')}" placeholder="раздел не выбран — введите или выберите" title="Введите точное название раздела из списка, чтобы привязать к нему, или совсем новое — чтобы создать новый" style="display:block;width:100%;">
              <input type="text" class="text-like mAlbumNameEn lang-en" data-pdid="${pd.id}" value="${esc(d ? (d.name_en||'') : '')}" placeholder="name (en)" style="display:block;width:100%;font-size:12px;color:var(--muted);">
              ` : `${(d && (d.name_ru || d.name_en)) ? esc(t(d.name_ru, d.name_en)) : `<span style="opacity:.6;">раздел не выбран</span>`}`}
            </td>
            <td><input type="text" class="text-like mAlbumMarker" data-pdid="${pd.id}" value="${esc(pd.marker || defaultMarkerForVolumeAlbum(v.id, pd.id))}" placeholder="шифр" ${canEditRow?'':'disabled'}${markerDupAttrs(pd)} style="width:100%;font-weight:600;"></td>
            <td>${responsibleCellHtml(pd, d, canEditRow)}</td>
            <td style="white-space:nowrap;">
              ${canEditRow ? `
              <button class="icon-btn btn-move-disc-vol" data-pdid="${pd.id}" data-vol="${v.id}" data-dir="up" ${(idx<=0||pinned||sibUpPinned||sibUpForeign)?'disabled':''}>↑</button>
              <button class="icon-btn btn-move-disc-vol" data-pdid="${pd.id}" data-vol="${v.id}" data-dir="down" ${(idx>=discs.length-1||pinned||sibDownPinned||sibDownForeign)?'disabled':''}>↓</button>
              <button class="icon-btn btn-pin-disc ${pinned?'pinned':''}" data-pdid="${pd.id}" title="${pinned?'Открепить строку':'Закрепить строку (запретить сдвиг)'}">⚓</button>
              ` : ''}
            </td>
            <td>${canEditRow ? `<button class="icon-btn btn-del-mdr-disc" data-pdid="${pd.id}" title="${pinned?'Открепите якорем, чтобы удалить':'Удалить раздел'}" ${pinned?'disabled':''}>✕</button>` : ''}</td>
          </tr>`;
        }).join('') || `<tr><td colspan="6" class="muted">Разделы пока не добавлены — нажмите «+ Добавить раздел»</td></tr>`}
      </table>
      <datalist id="disciplineNameSuggestions">${disciplineNameOptionsHtml()}</datalist>
    </div>
  </div>`;
}
// правка позиций (код/наименование/удаление) — общая логика для вкладок "Позиции по ГП" и "MDR",
// т.к. обе рисуют строки с одинаковыми классами .mPosCode/.mPosNameRu/.mPosNameEn/.btn-del-position
function bindPositionEditEvents(){
  document.querySelectorAll('.mPosCode, .mPosNameRu, .mPosNameEn').forEach(el => el.addEventListener('change', async () => {
    const id2 = el.dataset.id;
    const position_code = document.querySelector(`.mPosCode[data-id="${id2}"]`).value.trim();
    const name_ru = document.querySelector(`.mPosNameRu[data-id="${id2}"]`).value.trim();
    const name_en = document.querySelector(`.mPosNameEn[data-id="${id2}"]`).value.trim();
    await dbWrite(sb.from('positions').update({ position_code: position_code || null, name_ru: name_ru || null, name_en: name_en || null }).eq('id', id2));
    const p = positions.find(x => x.id === id2);
    if (p){ p.position_code = position_code || null; p.name_ru = name_ru || null; p.name_en = name_en || null; }
    if (p && p.name_ru && !p.name_en){
      const translated = await translateRuToEn(p.name_ru);
      if (translated){ await dbWrite(sb.from('positions').update({ name_en: translated }).eq('id', id2)); p.name_en = translated; }
    }
    // номер позиции/имя влияют на нумерацию и порядок отображения — перерисовываем целиком
    renderTab(activeTab);
  }));

  document.querySelectorAll('.btn-del-position').forEach(b => b.addEventListener('click', async () => {
    if (!confirm('Удалить позицию? Вместе с ней безвозвратно удалятся все объявленные для неё разделы и все добавленные листы. Отменить это будет нельзя.')) return;
    await dbWrite(sb.from('positions').delete().eq('id', b.dataset.id));
    positions = positions.filter(x => x.id !== b.dataset.id);
    renderTab(activeTab);
  }));
}
// правка томов (номер/наименование/удаление) — общая логика для вкладок "MDR" и
// "Позиции по ГП" (вид "Отдельные тома"), т.к. обе рисуют строки с одинаковыми классами
// .volNumber/.volNameRu/.volNameEn/.btn-del-volume. rerender — как перерисовать после изменения
// (у каждой вкладки свой способ обновить DOM)
function bindVolumeEditEvents(rerender){
  document.querySelectorAll('.volNumber, .volNameRu, .volNameEn').forEach(el => el.addEventListener('change', async () => {
    const id2 = el.dataset.id;
    const number = document.querySelector(`.volNumber[data-id="${id2}"]`).value.trim();
    const name_ru = document.querySelector(`.volNameRu[data-id="${id2}"]`).value.trim();
    const name_en = document.querySelector(`.volNameEn[data-id="${id2}"]`).value.trim();
    await dbWrite(sb.from('volumes').update({ number: number || null, name_ru: name_ru || null, name_en: name_en || null }).eq('id', id2));
    const v = volumes.find(x => x.id === id2);
    if (v){ v.number = number || null; v.name_ru = name_ru || null; v.name_en = name_en || null; }
    // если EN пустой — сразу подставляем черновой автоперевод; поправить вручную можно в любой момент
    if (v && v.name_ru && !v.name_en){
      const translated = await translateRuToEn(v.name_ru);
      if (translated){ await dbWrite(sb.from('volumes').update({ name_en: translated }).eq('id', id2)); v.name_en = translated; }
    }
    // номер тома влияет на порядок строк — перерисовываем целиком
    rerender();
  }));

  document.querySelectorAll('.btn-del-volume').forEach(b => b.addEventListener('click', async () => {
    if (!confirm('Удалить том? Вместе с ним удалятся все его разделы (для отдельных томов) и добавленные в них листы.')) return;
    await dbWrite(sb.from('volumes').delete().eq('id', b.dataset.id));
    volumes = volumes.filter(x => x.id !== b.dataset.id);
    positionDisciplines = positionDisciplines.filter(x => x.volume_id !== b.dataset.id);
    rerender();
  }));
}

// ---------------- вкладка "Создание разделов" (разделы — в позиции ИЛИ прямо в отдельном томе) ----------------
let sectionsPositionId = '';
let standaloneVolumeId = '';
let sectionsMode = 'position'; // 'position' | 'volume'
function renderSectionsTab(){
  return `
  <div class="subtabs">
    <div class="subtab ${sectionsMode==='position'?'active':''}" data-mode="position">В позиции</div>
    <div class="subtab ${sectionsMode==='volume'?'active':''}" data-mode="volume">В отдельном томе</div>
  </div>
  ${isFullAccess() ? renderFixMarkersBar() : ''}
  ${sectionsMode === 'volume' ? renderSectionsVolumePicker() : renderSectionsPositionPicker()}`;
}
// панель «Закрепить шифры»: у альбомов без закреплённого шифра он считается автоматически и может сдвигаться
function renderFixMarkersBar(){
  const n = albumsWithoutFixedMarker().length;
  return n
    ? `<div style="display:flex;align-items:center;gap:12px;margin-bottom:12px;"><button class="btn secondary small" id="btnFixMarkers" title="Записать текущие автоматические шифры в базу, чтобы они не менялись при удалении, добавлении и перестановке альбомов">🔒 Закрепить шифры (${n})</button><span class="muted" style="font-size:12px;">У ${n} альбомов шифр считается автоматически и может сдвигаться при удалении или перестановке альбомов.</span></div>`
    : `<div class="muted" style="font-size:12px;margin-bottom:12px;">🔒 Все шифры альбомов закреплены — при удалении и перестановке альбомов они не меняются.</div>`;
}
function renderSectionsPositionPicker(){
  const list = sortedPositions();
  return `
  <div class="card">
    <div class="card-body">
      <div class="field-grid" style="grid-template-columns:1fr;max-width:420px;">
        <div class="field"><label>Позиция</label>
          <select id="secPosition">
            <option value="">— выбрать позицию —</option>
            ${list.map(p => `<option value="${p.id}" ${sectionsPositionId===p.id?'selected':''}>${esc(positionLabel(p))}</option>`).join('')}
          </select>
        </div>
      </div>
    </div>
  </div>
  <div id="sectionsDetail">${renderSectionsDetail()}</div>`;
}
function renderSectionsDetail(){
  if (!sectionsPositionId) return '';
  const p = positions.find(x => x.id === sectionsPositionId);
  if (!p) return '';
  const discs = disciplinesForPositionAll(p.id);
  const orderNumbers = sectionOrderNumbers(p.id);
  const editableAll = isFullAccess();
  return `
  <div class="card">
    <div class="card-header">
      <span class="title">${esc(positionLabel(p))} — разделы</span>
      <div style="display:flex;gap:8px;">
        ${editableAll ? `<button class="btn secondary small" id="btnAddAllSections" title="Добавить сразу все разделы из «Разделы и исполнители», которых ещё нет в этой позиции — лишние потом можно удалить">+ Добавить все разделы</button>` : ''}
        <button class="btn small" id="btnAddSection">+ Добавить раздел</button>
      </div>
    </div>
    <div class="card-body" style="padding:0;">
      <table style="table-layout:fixed;">
        <colgroup><col style="width:90px;"><col><col style="width:140px;"><col style="width:160px;"><col style="width:120px;"><col style="width:44px;"></colgroup>
        <tr><th>№ п.п.</th><th>Раздел</th><th>Шифр альбома</th><th>Ответственный</th><th></th><th></th></tr>
        ${discs.map(({ pd, d }, idx) => {
          const pinned = !!pd.pinned;
          const sibUpPinned = idx > 0 && discs[idx-1].pd.pinned;
          const sibDownPinned = idx < discs.length-1 && discs[idx+1].pd.pinned;
          const canEditRow = editableAll || canEditDiscipline(pd.discipline_code);
          // сосед может принадлежать чужому разделу — тогда обмен sort_order с ним инженеру
          // запрещён на уровне RLS, поэтому стрелку в его сторону тоже блокируем в UI
          const sibUpForeign = !editableAll && idx > 0 && !canEditDiscipline(discs[idx-1].pd.discipline_code);
          const sibDownForeign = !editableAll && idx < discs.length-1 && !canEditDiscipline(discs[idx+1].pd.discipline_code);
          return `
          <tr class="sec-disc-row" data-pdid="${pd.id}" data-pos="${p.id}">
            <td style="font-family:var(--mono);font-weight:600;color:#fff;" title="Считается автоматически: номер позиции.порядковый номер раздела">${esc(orderNumbers[pd.id] || '')}</td>
            <td>
              ${editableAll ? `
              <input type="text" class="text-like mAlbumNameRu lang-ru" data-pdid="${pd.id}" list="disciplineNameSuggestions" value="${esc(d ? (d.name_ru||'') : '')}" placeholder="раздел не выбран — введите или выберите" title="Введите точное название раздела из списка, чтобы привязать к нему, или совсем новое — чтобы создать новый" style="display:block;width:100%;">
              <input type="text" class="text-like mAlbumNameEn lang-en" data-pdid="${pd.id}" value="${esc(d ? (d.name_en||'') : '')}" placeholder="name (en)" style="display:block;width:100%;font-size:12px;color:var(--muted);">
              ` : `${(d && (d.name_ru || d.name_en)) ? esc(t(d.name_ru, d.name_en)) : `<span style="opacity:.6;">раздел не выбран</span>`}`}
            </td>
            <td><input type="text" class="text-like mAlbumMarker" data-pdid="${pd.id}" value="${esc(pd.marker || defaultMarkerForAlbum(p.id, pd.id))}" placeholder="шифр" ${canEditRow?'':'disabled'}${markerDupAttrs(pd)} style="width:100%;font-weight:600;"></td>
            <td>${responsibleCellHtml(pd, d, canEditRow)}</td>
            <td style="white-space:nowrap;">
              ${canEditRow ? `
              <button class="icon-btn btn-move-disc" data-pdid="${pd.id}" data-pos="${p.id}" data-dir="up" ${(idx<=0||pinned||sibUpPinned||sibUpForeign)?'disabled':''}>↑</button>
              <button class="icon-btn btn-move-disc" data-pdid="${pd.id}" data-pos="${p.id}" data-dir="down" ${(idx>=discs.length-1||pinned||sibDownPinned||sibDownForeign)?'disabled':''}>↓</button>
              <button class="icon-btn btn-pin-disc ${pinned?'pinned':''}" data-pdid="${pd.id}" title="${pinned?'Открепить строку':'Закрепить строку (запретить сдвиг)'}">⚓</button>
              ` : ''}
            </td>
            <td>${canEditRow ? `<button class="icon-btn btn-del-mdr-disc" data-pdid="${pd.id}" title="${pinned?'Открепите якорем, чтобы удалить':'Удалить раздел'}" ${pinned?'disabled':''}>✕</button>` : ''}</td>
          </tr>`;
        }).join('') || `<tr><td colspan="6" class="muted">Разделы пока не добавлены — нажмите «+ Добавить раздел»</td></tr>`}
      </table>
      <datalist id="disciplineNameSuggestions">${disciplineNameOptionsHtml()}</datalist>
    </div>
  </div>`;
}
// правка разделов/альбомов (название/шифр/примечание/перемещение/удаление) — общая логика для вкладок
// "Создание разделов" и MDR, т.к. обе рисуют строки с одинаковыми классами .mAlbumNameRu/.mAlbumNameEn/
// .mAlbumMarker/.mAlbumNote/.btn-move-disc/.btn-del-mdr-disc
function bindAlbumEditEvents(){
  document.querySelectorAll('.mAlbumNameRu, .mAlbumNameEn').forEach(el => el.addEventListener('change', async () => {
    const pdid = el.dataset.pdid;
    const pdLink = positionDisciplines.find(x => x.id === pdid);
    if (!pdLink) return;
    const name_ru = document.querySelector(`.mAlbumNameRu[data-pdid="${pdid}"]`).value.trim();
    const name_en = document.querySelector(`.mAlbumNameEn[data-pdid="${pdid}"]`).value.trim();
    if (!name_ru) return; // пустое название — ничего не создаём и не отвязываем

    const currentD = disciplines.find(x => x.code === pdLink.discipline_code) || null;
    const unchanged = currentD && (currentD.name_ru||'').trim().toLowerCase() === name_ru.toLowerCase();

    if (unchanged){
      // название не поменялось (просто донабрали EN или потеряли/вернули фокус) — раздел тот же
      if (name_en && !currentD.name_en){
        await dbWrite(sb.from('disciplines').update({ name_en }).eq('id', currentD.id));
        currentD.name_en = name_en;
      }
    } else {
      // название стёрли и вписали другое — переключаемся на раздел с таким названием (ищем
      // среди ВСЕХ разделов, не только непривязанных); если такого нет — создаём новый и
      // переключаемся на него. Переименовать раздел "на месте" тут больше нельзя — для этого
      // есть вкладка "Проект", где это однозначно и не путается со сменой раздела
      let match = disciplines.find(x => (x.name_ru||'').trim().toLowerCase() === name_ru.toLowerCase());
      if (!match){
        let code = abbreviateName(name_ru) || 'РЗ';
        let n = 0;
        while (disciplines.some(x => x.code === code)) { n++; code = abbreviateName(name_ru) + '_' + n; }
        const { data: inserted } = await sb.from('disciplines').insert({
          project_id: project.id, code, name_ru, name_en: name_en || null, created_by: profile.id,
        }).select().single();
        if (inserted){ disciplines.push(inserted); match = inserted; }
      }
      if (match && match.code !== pdLink.discipline_code){
        // шифр привязан к коду раздела — при смене раздела выдаём новый фиксированный шифр под новый код
        const scope = albumsSharingMarkers(pdLink).filter(x => x.id !== pdid);
        const marker = nextFixedMarker(scope, match.code);
        await dbWrite(sb.from('position_disciplines').update({ discipline_code: match.code, marker }).eq('id', pdid));
        pdLink.discipline_code = match.code; pdLink.marker = marker;
      }
    }
    // если EN пустой — сразу подставляем черновой автоперевод
    const finalD = disciplines.find(x => x.code === pdLink.discipline_code);
    if (finalD && finalD.name_ru && !finalD.name_en){
      const translated = await translateRuToEn(finalD.name_ru);
      if (translated){ await dbWrite(sb.from('disciplines').update({ name_en: translated }).eq('id', finalD.id)); finalD.name_en = translated; }
    }
    renderTab(activeTab);
  }));

  document.querySelectorAll('.mAlbumMarker').forEach(el => el.addEventListener('change', async () => {
    const pdid = el.dataset.pdid;
    const marker = el.value.trim() || null;
    const pdLink = positionDisciplines.find(x => x.id === pdid);
    if (!marker && pdLink){ el.value = albumMarker(pdLink); return; } // шифр фиксированный: пустое значение ничего не меняет
    const other = pdLink && marker ? duplicateMarkerOwner(pdLink, marker) : null;
    if (other){
      const od = disciplines.find(x => x.code === other.discipline_code);
      alert('Шифр альбома «' + marker + '» уже используется' + (od ? ' в разделе «' + t(od.name_ru, od.name_en) + '»' : '')
        + '. В пределах одной позиции (или отдельного тома) шифры альбомов не должны повторяться — введите другой шифр.');
      el.value = albumMarker(pdLink);
      return;
    }
    const othersMarkers = () => pdLink ? albumsSharingMarkers(pdLink).filter(x => x.id !== pdid).map(x => albumMarker(x)).join('|') : '';
    const before = othersMarkers();
    await dbWrite(sb.from('position_disciplines').update({ marker }).eq('id', pdid));
    if (pdLink) pdLink.marker = marker;
    if (othersMarkers() !== before) renderTab(activeTab); // у других альбомов поменялся шифр по умолчанию
  }));

  document.querySelectorAll('.mAlbumResponsible').forEach(el => el.addEventListener('change', async () => {
    const pdid = el.dataset.pdid;
    const responsible = el.value.trim() || null;
    await dbWrite(sb.from('position_disciplines').update({ responsible }).eq('id', pdid));
    const pdLink = positionDisciplines.find(x => x.id === pdid);
    if (pdLink) pdLink.responsible = responsible;
  }));

  document.querySelectorAll('.mAlbumNote').forEach(el => el.addEventListener('change', async () => {
    const pdid = el.dataset.pdid;
    const note = el.value.trim() || null;
    await dbWrite(sb.from('position_disciplines').update({ note }).eq('id', pdid));
    const pdLink = positionDisciplines.find(x => x.id === pdid);
    if (pdLink) pdLink.note = note;
  }));

  document.querySelectorAll('.btn-move-disc').forEach(b => b.addEventListener('click', async () => {
    const sibs = disciplinesForPositionAll(b.dataset.pos).map(x => x.pd);
    const idx = sibs.findIndex(x => x.id === b.dataset.pdid);
    const swapIdx = b.dataset.dir === 'up' ? idx - 1 : idx + 1;
    if (idx < 0 || swapIdx < 0 || swapIdx >= sibs.length) return;
    if (sibs[idx].pinned || sibs[swapIdx].pinned) return; // закреплённая строка не двигается — ни сама, ни через соседей
    const reordered = [...sibs];
    [reordered[idx], reordered[swapIdx]] = [reordered[swapIdx], reordered[idx]];
    await Promise.all(reordered.map((row, i) => dbWrite(sb.from('position_disciplines').update({ sort_order: i }).eq('id', row.id))));
    const { data } = await sb.from('position_disciplines').select('*');
    positionDisciplines = data || [];
    renderTab(activeTab);
  }));

  document.querySelectorAll('.btn-pin-disc').forEach(b => b.addEventListener('click', async () => {
    const pdid = b.dataset.pdid;
    const pdLink = positionDisciplines.find(x => x.id === pdid);
    if (!pdLink) return;
    const pinned = !pdLink.pinned;
    await dbWrite(sb.from('position_disciplines').update({ pinned }).eq('id', pdid));
    pdLink.pinned = pinned;
    renderTab(activeTab);
  }));

  document.querySelectorAll('.btn-del-mdr-disc').forEach(b => b.addEventListener('click', async () => {
    const pdLink = positionDisciplines.find(x => x.id === b.dataset.pdid);
    if (pdLink && pdLink.pinned) return alert('Раздел закреплён якорем — сначала открепите, потом можно будет удалить.');
    if (!confirm('Удалить этот раздел? Уже добавленные в нём листы удалятся вместе с ним. Сам раздел (с исполнителями) останется — он мог использоваться и другими альбомами.')) return;
    await dbWrite(sb.from('position_disciplines').delete().eq('id', b.dataset.pdid));
    positionDisciplines = positionDisciplines.filter(x => x.id !== b.dataset.pdid);
    sheets = sheets.filter(s => s.position_discipline_id !== b.dataset.pdid);
    renderTab(activeTab);
  }));
}
function bindSectionsDetailEvents(){
  const btnAdd = document.getElementById('btnAddSection');
  if (btnAdd) btnAdd.addEventListener('click', async (e) => {
    e.stopPropagation(); // иначе этот же клик долетает до document и document→hideContextMenu
    // тут же закрывает список, который мы открываем ниже (см. showContextMenu для инженера)
    const pos = positions.find(x => x.id === sectionsPositionId);
    if (!pos) return;
    const existing = positionDisciplines.filter(pd => pd.position_id === pos.id);
    const nextOrder = existing.length ? Math.max(...existing.map(pd => pd.sort_order)) + 1 : 0;
    if (isFullAccess()){
      const tempCode = '_new' + Date.now().toString(36) + Math.floor(Math.random()*1000);
      await dbWrite(sb.from('position_disciplines').insert({ position_id: pos.id, discipline_code: tempCode, sort_order: nextOrder, created_by: profile.id }));
      const { data } = await sb.from('position_disciplines').select('*');
      positionDisciplines = data || [];
      document.getElementById('sectionsDetail').innerHTML = renderSectionsDetail();
      bindSectionsDetailEvents();
      return;
    }
    // инженер — раздел выбирается из своих (где он исполнитель в "Проект"), а не вводится текстом
    const list = myDisciplines().filter(d => d.code && d.name_ru);
    if (!list.length) return alert('Вам не назначены разделы — их назначает ГИП во вкладке «Проект» → «Разделы и исполнители».');
    showContextMenu(e.clientX, e.clientY, list.map(d => ({
      label: `${d.code} — ${d.name_ru}`,
      onClick: async () => {
        await dbWrite(sb.from('position_disciplines').insert({ position_id: pos.id, discipline_code: d.code, sort_order: nextOrder, created_by: profile.id, marker: nextFixedMarker(existing, d.code) }));
        const { data } = await sb.from('position_disciplines').select('*');
        positionDisciplines = data || [];
        document.getElementById('sectionsDetail').innerHTML = renderSectionsDetail();
        bindSectionsDetailEvents();
      },
    })));
  });

  const btnAddAll = document.getElementById('btnAddAllSections');
  if (btnAddAll) btnAddAll.addEventListener('click', async () => {
    const pos = positions.find(x => x.id === sectionsPositionId);
    if (!pos) return;
    const existing = positionDisciplines.filter(pd => pd.position_id === pos.id);
    const existingCodes = new Set(existing.map(pd => pd.discipline_code));
    const toAdd = sortedDisciplines().filter(d => d.code && d.name_ru && !existingCodes.has(d.code));
    if (!toAdd.length) return alert('Все разделы из «Разделы и исполнители» уже добавлены в эту позицию.');
    let nextOrder = existing.length ? Math.max(...existing.map(pd => pd.sort_order)) + 1 : 0;
    const issued = [];
    const rows = toAdd.map(d => { const marker = nextFixedMarker(existing, d.code, issued); issued.push(marker); return { position_id: pos.id, discipline_code: d.code, sort_order: nextOrder++, created_by: profile.id, marker }; });
    await dbWrite(sb.from('position_disciplines').insert(rows));
    const { data } = await sb.from('position_disciplines').select('*');
    positionDisciplines = data || [];
    document.getElementById('sectionsDetail').innerHTML = renderSectionsDetail();
    bindSectionsDetailEvents();
  });

  bindAlbumEditEvents();

  // правая кнопка мыши — как в Excel: "Добавить строку выше/ниже" (доступно только ГИП/помощнику
  // ГИПа — у инженера раздел выбирается из своих через кнопку "+ Добавить раздел" выше)
  if (isFullAccess()) document.querySelectorAll('tr.sec-disc-row').forEach(tr => tr.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    const posId = tr.dataset.pos;
    const pdId = tr.dataset.pdid;
    showContextMenu(e.clientX, e.clientY, [
      { label: '⬆ Добавить раздел выше', onClick: () => insertAlbumAdjacent(posId, pdId, 'above') },
      { label: '⬇ Добавить раздел ниже', onClick: () => insertAlbumAdjacent(posId, pdId, 'below') },
    ]);
  }));
}
// события для "Отдельные тома" (см. "Позиции по ГП") — зеркало bindSectionsDetailEvents,
// только владелец альбома — том (volume_id), а не позиция
function bindStandaloneVolumeDetailEvents(){
  const btnAdd = document.getElementById('btnAddStandaloneSection');
  if (btnAdd) btnAdd.addEventListener('click', async (e) => {
    e.stopPropagation(); // иначе этот же клик долетает до document и document→hideContextMenu
    // тут же закрывает список, который мы открываем ниже (см. showContextMenu для инженера)
    const vol = volumes.find(x => x.id === standaloneVolumeId);
    if (!vol) return;
    const existing = positionDisciplines.filter(pd => pd.volume_id === vol.id);
    const nextOrder = existing.length ? Math.max(...existing.map(pd => pd.sort_order)) + 1 : 0;
    if (isFullAccess()){
      const tempCode = '_new' + Date.now().toString(36) + Math.floor(Math.random()*1000);
      await dbWrite(sb.from('position_disciplines').insert({ volume_id: vol.id, discipline_code: tempCode, sort_order: nextOrder, created_by: profile.id }));
      const { data } = await sb.from('position_disciplines').select('*');
      positionDisciplines = data || [];
      document.getElementById('standaloneVolumeDetail').innerHTML = renderStandaloneVolumeDetail();
      bindStandaloneVolumeDetailEvents();
      return;
    }
    // инженер — раздел выбирается из своих (где он исполнитель в "Проект"), а не вводится текстом
    const list = myDisciplines().filter(d => d.code && d.name_ru);
    if (!list.length) return alert('Вам не назначены разделы — их назначает ГИП во вкладке «Проект» → «Разделы и исполнители».');
    showContextMenu(e.clientX, e.clientY, list.map(d => ({
      label: `${d.code} — ${d.name_ru}`,
      onClick: async () => {
        await dbWrite(sb.from('position_disciplines').insert({ volume_id: vol.id, discipline_code: d.code, sort_order: nextOrder, created_by: profile.id, marker: nextFixedMarker(existing, d.code) }));
        const { data } = await sb.from('position_disciplines').select('*');
        positionDisciplines = data || [];
        document.getElementById('standaloneVolumeDetail').innerHTML = renderStandaloneVolumeDetail();
        bindStandaloneVolumeDetailEvents();
      },
    })));
  });

  const btnAddAll = document.getElementById('btnAddAllStandaloneSections');
  if (btnAddAll) btnAddAll.addEventListener('click', async () => {
    const vol = volumes.find(x => x.id === standaloneVolumeId);
    if (!vol) return;
    const existing = positionDisciplines.filter(pd => pd.volume_id === vol.id);
    const existingCodes = new Set(existing.map(pd => pd.discipline_code));
    const toAdd = sortedDisciplines().filter(d => d.code && d.name_ru && !existingCodes.has(d.code));
    if (!toAdd.length) return alert('Все разделы из «Разделы и исполнители» уже добавлены в этот том.');
    let nextOrder = existing.length ? Math.max(...existing.map(pd => pd.sort_order)) + 1 : 0;
    const rows = toAdd.map(d => ({ volume_id: vol.id, discipline_code: d.code, sort_order: nextOrder++, created_by: profile.id }));
    await dbWrite(sb.from('position_disciplines').insert(rows));
    const { data } = await sb.from('position_disciplines').select('*');
    positionDisciplines = data || [];
    document.getElementById('standaloneVolumeDetail').innerHTML = renderStandaloneVolumeDetail();
    bindStandaloneVolumeDetailEvents();
  });

  bindAlbumEditEvents();

  document.querySelectorAll('.btn-move-disc-vol').forEach(b => b.addEventListener('click', async () => {
    const sibs = disciplinesForVolumeAll(b.dataset.vol).map(x => x.pd);
    const idx = sibs.findIndex(x => x.id === b.dataset.pdid);
    const swapIdx = b.dataset.dir === 'up' ? idx - 1 : idx + 1;
    if (idx < 0 || swapIdx < 0 || swapIdx >= sibs.length) return;
    if (sibs[idx].pinned || sibs[swapIdx].pinned) return;
    const reordered = [...sibs];
    [reordered[idx], reordered[swapIdx]] = [reordered[swapIdx], reordered[idx]];
    await Promise.all(reordered.map((row, i) => dbWrite(sb.from('position_disciplines').update({ sort_order: i }).eq('id', row.id))));
    const { data } = await sb.from('position_disciplines').select('*');
    positionDisciplines = data || [];
    document.getElementById('standaloneVolumeDetail').innerHTML = renderStandaloneVolumeDetail();
    bindStandaloneVolumeDetailEvents();
  }));

  // правая кнопка мыши — как в Excel: "Добавить строку выше/ниже" (доступно только ГИП/помощнику
  // ГИПа — у инженера раздел выбирается из своих через кнопку "+ Добавить раздел" выше)
  if (isFullAccess()) document.querySelectorAll('tr.sec-disc-row-vol').forEach(tr => tr.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    const volId = tr.dataset.vol;
    const pdId = tr.dataset.pdid;
    showContextMenu(e.clientX, e.clientY, [
      { label: '⬆ Добавить раздел выше', onClick: () => insertAlbumAdjacentVolume(volId, pdId, 'above') },
      { label: '⬇ Добавить раздел ниже', onClick: () => insertAlbumAdjacentVolume(volId, pdId, 'below') },
    ]);
  }));
}

// ---------------- вкладка "Состав разделов" (листы внутри альбома позиции или тома) ----------------
const SHEET_FORMAT_SUGGESTIONS = [
  'А4','А3','А2','А1','А0',
  'А4х3','А4х4','А4х5','А4х6','А4х7','А4х8','А4х9',
  'А3х3','А3х4','А3х5','А3х6','А3х7',
  'А2х3','А2х4','А2х5',
  'А1х3','А1х4',
];
let sheetCompContainer = ''; // 'pos:<id>' (позиция) | 'vol:<id>' (отдельный том) | ''
let sheetCompAlbumId = '';
function parseSheetCompContainer(){
  if (!sheetCompContainer) return { kind:'', id:'' };
  const i = sheetCompContainer.indexOf(':');
  return { kind: sheetCompContainer.slice(0,i), id: sheetCompContainer.slice(i+1) };
}
// сортировка листов по возрастанию номера, вписанного в начало названия (напр. "2. План котлована" -> 2);
// листы без номера в начале — в конец списка, по порядку добавления
function sortSheetsByNumber(list){
  return [...list].sort((a, b) => {
    // прилагаемые документы всегда идут в конце, после листов основного альбома
    if (!!a.is_attachment !== !!b.is_attachment) return a.is_attachment ? 1 : -1;
    if (a.is_attachment && b.is_attachment) return a.sort_order - b.sort_order;
    const na = parseFloat((a.name_ru||'').trim().match(/^(\d+(?:[.,]\d+)?)/)?.[1]?.replace(',', '.'));
    const nb = parseFloat((b.name_ru||'').trim().match(/^(\d+(?:[.,]\d+)?)/)?.[1]?.replace(',', '.'));
    if (isNaN(na) && isNaN(nb)) return a.sort_order - b.sort_order;
    if (isNaN(na)) return 1;
    if (isNaN(nb)) return -1;
    return na - nb || a.sort_order - b.sort_order;
  });
}

function sheetCompAlbumOptionsHtml(containerValue){
  if (!containerValue) return `<option value="">— сначала выберите позицию или том —</option>`;
  const i = containerValue.indexOf(':');
  const kind = containerValue.slice(0,i), id = containerValue.slice(i+1);
  const albums = (kind === 'vol' ? disciplinesForVolumeAll(id) : disciplinesForPositionAll(id)).filter(x => x.d);
  if (!albums.length) return `<option value="">нет альбомов — добавьте в «Создание разделов»</option>`;
  return `<option value="">— выбрать альбом —</option>` +
    albums.map(({ pd, d }) => {
      const marker = pd.marker || (kind === 'vol' ? defaultMarkerForVolumeAlbum(id, pd.id) : defaultMarkerForAlbum(id, pd.id));
      return `<option value="${pd.id}" ${sheetCompAlbumId===pd.id?'selected':''}>${esc(marker)} — ${esc(t(d.name_ru,d.name_en))}</option>`;
    }).join('');
}

function renderSheetCompTab(){
  const posList = sortedPositions();
  const volList = standaloneVolumes();
  return `
  <div class="card">
    <div class="card-body">
      <div class="field-grid">
        <div class="field"><label>Позиция / том</label>
          <select id="scPosition">
            <option value="">— выбрать —</option>
            ${posList.length ? `<optgroup label="Позиции по ГП">${posList.map(p => `<option value="pos:${p.id}" ${sheetCompContainer==='pos:'+p.id?'selected':''}>${esc(positionLabel(p))}</option>`).join('')}</optgroup>` : ''}
            ${volList.length ? `<optgroup label="Отдельные тома">${volList.map(v => `<option value="vol:${v.id}" ${sheetCompContainer==='vol:'+v.id?'selected':''}>${esc(v.number?v.number+' ':'')}${esc(t(v.name_ru,v.name_en)||'(без названия)')}</option>`).join('')}</optgroup>` : ''}
          </select>
        </div>
        <div class="field"><label>Альбом</label>
          <select id="scAlbum">${sheetCompAlbumOptionsHtml(sheetCompContainer)}</select>
        </div>
      </div>
    </div>
  </div>
  <div id="sheetCompDetail">${renderSheetCompDetail()}</div>`;
}

// ---------------- титульный лист альбома (2 страницы, печать через window.print()) ----------------
// ФИО ГИПа для титула — в первую очередь берём то, что явно вписано в реквизиты проекта
// ("Проект" -> "Реквизиты для титульного листа"); если там пусто — подставляем автоматически
// из зарегистрированных profiles (роль gip или закреплённый администратор), а если ГИП ещё
// не зарегистрировался — пробуем справочник employees (см. "Пользователи")
function projectGipNames(){
  const ru = (project?.gip_name_ru || '').trim();
  const en = (project?.gip_name_en || '').trim();
  if (ru || en) return { ru, en };
  const fromProfiles = allProfiles.find(p => p.role === 'gip' || isAdminEmail(p.email));
  const auto = fromProfiles
    ? (fromProfiles.full_name || fromProfiles.email || '').trim()
    : (employees.find(e => e.role === 'gip')?.full_name || '').trim();
  return { ru: auto, en: '' };
}
// один "лист" титула — рамка А4 с повёрнутым на 90° содержимым (как в переплетённом альбоме);
// withSignatures=false — первая страница (пустое место под подпись), true — вторая (со ФИО)
function titulFrameHtml(v, withSignatures){
  const p = project || {};
  const year = (p.contract_year || '').trim() || new Date().getFullYear();
  const gipNames = projectGipNames();
  const gip = [gipNames.ru, gipNames.en].filter(Boolean).join(' / ');
  const hasObject = !!(v.objectRu || v.objectEn);
  return `
  <div class="titul-page">
    <div class="titul-frame">
      <div class="titul-content">
        <div class="t-header">
          <div class="t-org">
            <div>Проектная организация / Project Organization</div>
            <div class="t-org-name">${esc(p.company_name_ru||'')} / ${esc(p.company_name_en||'')}</div>
            <div>ГСЛ №${esc(p.license_number||'')} / SL №${esc(p.license_number||'')}</div>
          </div>
          <div class="t-rule"></div>
        </div>

        <div class="t-project">
          <div>${esc(p.name_ru||'')}</div>
          <div>${esc(p.name_en||'')}</div>
        </div>
        <div class="t-spacer"></div>

        ${hasObject ? `
        <div class="t-object">
          <div>${esc(v.objectRu)}</div>
          <div>${esc(v.objectEn)}</div>
        </div>
        <div class="t-spacer"></div>` : ''}

        <div class="t-designation">${esc(v.designation)}</div>
        <div class="t-discipline">${esc(v.disciplineRu)} / ${esc(v.disciplineEn)}</div>
        <div class="t-spacer"></div>

        <div class="t-stage">${esc(p.stage_ru||'')} / ${esc(p.stage_en||'')}</div>
        ${v.volumeAlbum ? `<div class="t-vol-album">${esc(v.volumeAlbum)}</div>` : ''}
        <div class="t-spacer"></div>

        ${withSignatures ? `
        <div class="t-sign-block">
          <div class="t-sign-row"><span>Директор ${esc(p.company_name_ru||'')} / Director of ${esc(p.company_name_en||'')}</span><span class="t-sign-name">${esc(p.director_name_ru||'')} / ${esc(p.director_name_en||'')}</span></div>
          <div class="t-sign-row"><span>Главный инженер проекта / Chief project engineer</span><span class="t-sign-name">${esc(gip)}</span></div>
        </div>` : `<div class="t-sign-block t-sign-empty"></div>`}

        <div class="t-city">г.${esc(p.city_ru||'')} ${esc(year)} г. / ${esc(p.city_en||'')} ${esc(year)}</div>
      </div>
    </div>
  </div>`;
}
function openTitulWindow(v){
  const win = window.open('', '_blank');
  if (!win){ alert('Браузер заблокировал всплывающее окно — разрешите всплывающие окна для этого сайта и повторите.'); return; }
  const html = `<!DOCTYPE html><html lang="ru"><head><meta charset="UTF-8"><title>Титульный лист — ${esc(v.designation)}</title>
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=PT+Sans+Narrow:wght@400;700&display=swap" rel="stylesheet">
  <style>
    * { box-sizing: border-box; }
    @page { size: A4 portrait; margin: 0; }
    body {
      margin: 0; color:#000; background:#ccc;
      /* ISOCPEUR/ISOCP/GOST type A — настоящие чертёжные шрифты AutoCAD, есть не у всех;
         PT Sans Narrow — свободный веб-шрифт, разработанный под кириллицу и ГОСТ-документы,
         ближе всего по рисунку к чертёжному шрифту среди гарантированно доступных в браузере */
      font-family: 'ISOCPEUR', 'ISOCP', 'GOST type A', 'PT Sans Narrow', Arial, sans-serif;
      font-style: italic;
    }
    .titul-page { width: 210mm; height: 297mm; padding: 8mm; background:#fff; margin: 0 auto 8mm auto; page-break-after: always; }
    .titul-page:last-of-type { page-break-after: auto; }
    /* центрируем повёрнутый блок через flex вместо position:absolute+translate(-50%,-50%) —
       та комбинация ненадёжно вела себя именно при печати/экспорте в PDF (часть строк могла
       съехать в угол или наехать друг на друга), хотя на экране выглядела нормально */
    .titul-frame {
      width: 100%; height: 100%; border: 1.5pt solid #000;
      display: flex; align-items: center; justify-content: center;
      overflow: hidden;
    }
    .titul-content {
      width: 277mm;
      /* задаёт итоговую "длину" повёрнутого блока — без явной высоты содержимое (уже
         center'ится через .titul-frame) занимало только свой intrinsic-размер и оставляло
         большие пустые поля по краям листа вместо того, чтобы раздвигать шапку/город к краям */
      height: 174mm;
      transform: rotate(-90deg);
      display: flex; flex-direction: column; align-items: center; text-align: center;
      padding: 0 2mm;
      flex-shrink: 0;
    }
    .titul-content > div { margin: 1mm 0; }
    /* шапка (организация + линия) — прижата к одному краю листа; город/год — к другому,
       margin-top:auto прижимает его к концу (теперь явно заданной) высоты .titul-content,
       весь остальной контент остаётся по месту между ними */
    .t-header { width:100%; }
    .titul-content > .t-city { width:100%; margin-top:auto; }
    .t-sign-block { width:100%; font-size: 10pt; }
    .t-sign-empty { height: 12mm; }
    .t-sign-row { display:flex; justify-content:space-between; gap:12mm; margin:1mm 0; }
    .t-sign-name { font-weight:600; white-space:nowrap; }
    .t-rule { width:100%; border-top: 0.75pt solid #000; margin: 1mm 0 2mm; }
    .t-org { font-size: 11pt; line-height:1.35; }
    .t-org-name { font-weight:600; }
    .t-spacer { height: 8mm; }
    .t-project { font-size: 18pt; font-weight:700; line-height:1.25; max-width: 260mm; }
    .t-object { font-size: 14pt; line-height:1.25; }
    .t-designation { font-size: 30pt; font-weight:700; letter-spacing:0.5pt; }
    .t-discipline { font-size: 13pt; font-weight:700; }
    .t-stage { font-size: 12pt; }
    .t-vol-album { font-size: 11pt; }
    .t-city { font-size: 11pt; }
    .no-print { position:fixed; top:10px; right:10px; z-index:10; padding:8px 16px; font-family:Arial,sans-serif; font-style:normal; font-size:14px; cursor:pointer; background:#2563eb; color:#fff; border:none; border-radius:6px; }
    @media print { body { background:#fff; } .titul-page { margin:0; } .no-print { display:none; } }
  </style>
  </head><body>
  <button class="no-print" onclick="window.print()">🖨 Печать</button>
  ${titulFrameHtml(v, false)}
  ${titulFrameHtml(v, true)}
  </body></html>`;
  win.document.open();
  win.document.write(html);
  win.document.close();
}

function renderSheetCompDetail(){
  const { kind, id } = parseSheetCompContainer();
  if (!id || !sheetCompAlbumId) return '';
  const pd = positionDisciplines.find(x => x.id === sheetCompAlbumId);
  const d = pd ? disciplines.find(x => x.code === pd.discipline_code) : null;
  if (!pd || !d) return '';
  let ownerLabel, marker, designation;
  if (kind === 'vol'){
    const v = volumes.find(x => x.id === id);
    if (!v) return '';
    marker = pd.marker || defaultMarkerForVolumeAlbum(v.id, pd.id);
    ownerLabel = `${v.number?v.number+' ':''}${t(v.name_ru,v.name_en)||'(без названия)'}`;
    designation = computeDesignationVolume(marker);
  } else {
    const p = positions.find(x => x.id === id);
    if (!p) return '';
    marker = pd.marker || defaultMarkerForAlbum(p.id, pd.id);
    ownerLabel = positionLabel(p);
    designation = computeDesignation(p.id, marker);
  }
  const canEdit = canEditDiscipline(pd.discipline_code);
  const rows = sortSheetsByNumber(sheets.filter(s => s.position_discipline_id === pd.id));

  return `
  <div class="card">
    <div class="card-header" style="background:var(--accent);">
      <span class="title" style="color:#fff;">${esc(ownerLabel)} — ${esc(marker)} ${esc(t(d.name_ru,d.name_en)||'')}</span>
      <div style="display:flex;gap:8px;">
        <button class="btn small secondary" id="btnTitulSheet" title="Открыть титульный лист альбома (2 страницы) в новой вкладке для печати">🖨 Титульный лист</button>
        ${canEdit ? `<button class="btn small secondary" id="btnAddAttachment" title="Документ, прилагаемый к основному альбому (вне нумерации листов): обозначение и наименование">+ добавить прилагаемый документ</button>` : ''}
        ${canEdit ? `<button class="btn small" id="btnAddSheet">+ добавить лист</button>` : ''}
      </div>
    </div>
    <div class="card-body" style="padding:0;overflow-x:auto;">
      <table style="table-layout:fixed;min-width:1504px;">
        <colgroup>
          <col style="width:240px;"><col style="width:90px;"><col style="width:80px;"><col style="width:160px;"><col style="width:320px;"><col style="width:290px;"><col style="width:170px;"><col style="width:110px;"><col style="width:44px;">
        </colgroup>
        <tr><th>Наименование листа</th><th id="scHeaderFormat" style="cursor:pointer;" title="Клик — заполнить весь столбец значением из первой строки">Формат</th><th id="scHeaderRevision" style="cursor:pointer;" title="Клик — заполнить весь столбец значением из первой строки">Ревизия</th><th>Обозначение</th><th id="scHeaderComment" style="cursor:pointer;" title="Клик — заполнить весь столбец значением из первой строки">Примечания</th><th id="scHeaderStatus" style="cursor:pointer;" title="Клик — заполнить весь столбец значением из первой строки">Статус</th><th class="cust-col" id="scHeaderCustomerDesignation" style="cursor:pointer;" title="Клик — заполнить весь столбец по образцу первой строки: последние цифры после тире = номер листа из наименования (01, 02, … 10, 11)">Обозначение Hebei</th><th class="cust-col" id="scHeaderCustomerRevision" style="cursor:pointer;" title="Клик — заполнить весь столбец значением из первой строки">Ревизия Hebei</th><th></th></tr>
        ${rows.length ? rows.map(s => `
          <tr data-id="${s.id}" ${s.is_attachment ? 'class="att-row"' : ''}>
            <td>
              ${s.is_attachment ? '<div class="att-badge">📎 Прилагаемый документ</div>' : ''}
              <input type="text" class="text-like sName lang-ru" data-id="${s.id}" value="${esc(s.name_ru||'')}" placeholder="RU" ${canEdit?'':'disabled'} style="display:block;width:100%;">
              <div class="lang-en" style="display:flex;align-items:center;gap:4px;">
                <input type="text" class="text-like sNameEn" data-id="${s.id}" value="${esc(s.name_en||'')}" placeholder="EN" ${canEdit?'':'disabled'} style="flex:1;min-width:0;font-size:12px;color:var(--muted);">
                ${canEdit ? `<button class="icon-btn btn-translate-sheet" data-id="${s.id}" title="Перевести на EN">🌐</button>` : ''}
              </div>
            </td>
            <td><input type="text" class="text-like sFormat" data-id="${s.id}" value="${esc(s.format||'')}" list="sheetFormatSuggestions" ${canEdit?'':'disabled'} style="width:100%;"></td>
            <td><input type="text" class="text-like sRevision" data-id="${s.id}" value="${esc(s.revision||'')}" ${canEdit?'':'disabled'} style="width:100%;"></td>
            ${s.is_attachment
              ? `<td><input type="text" class="text-like sAttDesignation" data-id="${s.id}" value="${esc(s.attachment_designation||'')}" placeholder="обозначение" ${canEdit?'':'disabled'} style="width:100%;font-family:var(--mono);font-size:12px;"></td>`
              : `<td class="muted" style="font-family:var(--mono);font-size:12px;" title="Считается автоматически: Номер договора-Номер по ГП-Шифр альбома">${esc(designation)}</td>`}
            <td><input type="text" class="text-like sComment" data-id="${s.id}" value="${esc(s.comment||'')}" ${canEdit?'':'disabled'} style="width:100%;"></td>
            <td>
              <select class="sStatus" data-id="${s.id}" ${canEdit?'':'disabled'}>
                ${Object.entries(STATUS_LABELS).map(([k,v])=>`<option value="${k}" ${s.status===k?'selected':''}>${v.ru}</option>`).join('')}
              </select>
            </td>
            <td class="cust-col"><input type="text" class="text-like sCustomerDesignation" data-id="${s.id}" value="${esc(s.customer_designation||'')}" ${canEdit?'':'disabled'} style="width:100%;"></td>
            <td class="cust-col"><input type="text" class="text-like sCustomerRevision" data-id="${s.id}" value="${esc(s.customer_revision||'')}" ${canEdit?'':'disabled'} style="width:100%;"></td>
            <td>${canEdit ? `<button class="icon-btn btn-del-sheet" data-id="${s.id}" title="Удалить лист">✕</button>` : ''}</td>
          </tr>`).join('') : `<tr><td colspan="9" class="muted">Листы ещё не добавлены</td></tr>`}
      </table>
      <datalist id="sheetFormatSuggestions">
        ${SHEET_FORMAT_SUGGESTIONS.map(f => `<option value="${f}">`).join('')}
      </datalist>
    </div>
  </div>`;
}

// вставка нового (пустого) листа сразу над/под указанным в пределах текущего альбома
async function insertSheetAdjacent(targetSheetId, dir){
  const pd = positionDisciplines.find(x => x.id === sheetCompAlbumId);
  if (!pd) return;
  const rows = sortSheetsByNumber(sheets.filter(s => s.position_discipline_id === sheetCompAlbumId));
  const idx = rows.findIndex(x => x.id === targetSheetId);
  if (idx < 0) return;
  const insertIdx = dir === 'above' ? idx : idx + 1;
  const shifted = rows
    .map((row, i) => ({ row, newOrder: i >= insertIdx ? i + 1 : i }))
    .filter(({ row, newOrder }) => newOrder !== row.sort_order);
  await Promise.all(shifted.map(({ row, newOrder }) => dbWrite(sb.from('sheets').update({ sort_order: newOrder }).eq('id', row.id))));
  shifted.forEach(({ row, newOrder }) => { row.sort_order = newOrder; });
  const { kind, id } = parseSheetCompContainer();
  // .select() возвращает созданную строку сразу — не нужно перезагружать всю таблицу sheets
  // (при тысячах листов в проекте это было самой медленной частью любого добавления)
  const { data: inserted, error } = await sb.from('sheets').insert({
    position_id: kind === 'pos' ? id : null, discipline_code: pd.discipline_code, position_discipline_id: sheetCompAlbumId,
    sort_order: insertIdx, created_by: profile.id,
  }).select().single();
  if (error){ alert('Ошибка базы данных: ' + error.message); throw error; }
  sheets.push(inserted);
  document.getElementById('sheetCompDetail').innerHTML = renderSheetCompDetail();
  bindSheetCompDetailEvents();
}
// клик по заголовку столбца в "Состав разделов" — заполнить весь столбец значением
// из первой строки (по аналогии с "протянуть вниз" в Excel), одним пакетным запросом
function bindFillDownHeader(headerId, cellSelector, dbColumn, getValue){
  const header = document.getElementById(headerId);
  if (!header) return;
  header.addEventListener('click', async () => {
    const cells = [...document.querySelectorAll(`#sheetCompDetail ${cellSelector}`)];
    if (cells.length < 2 || cells[0].disabled) return;
    const value = getValue(cells[0]);
    const ids = cells.map(el => el.dataset.id);
    if (!confirm(`Заполнить все ${ids.length} строк(и) в столбце «${header.textContent.trim()}» значением из первой строки?`)) return;
    const updated_at = new Date().toISOString();
    await dbWrite(sb.from('sheets').update({ [dbColumn]: value, updated_at }).in('id', ids));
    const idSet = new Set(ids);
    sheets.forEach(s => { if (idSet.has(s.id)){ s[dbColumn] = value; s.updated_at = updated_at; } });
    document.getElementById('sheetCompDetail').innerHTML = renderSheetCompDetail();
    bindSheetCompDetailEvents();
  });
}
// «Обозначение Hebei»: клик по заголовку берёт образец из первой строки (напр. F13821S-T0201-01) и ставит во все строки
// то же обозначение, заменяя последние цифры после тире номером листа из наименования («5. План…» → …-05, «12. …» → …-12)
function designationForSheet(sample, name){
  const base = /^(.*-)\d+$/.exec((sample || '').trim());
  const num = /^\s*(\d+)\s*\./.exec(name || '');
  if (!base || !num) return null;
  return base[1] + String(parseInt(num[1], 10)).padStart(2, '0');
}
function bindCustomerDesignationHeader(){
  const header = document.getElementById('scHeaderCustomerDesignation');
  if (!header) return;
  header.addEventListener('click', async () => {
    const cells = [...document.querySelectorAll('#sheetCompDetail .sCustomerDesignation')];
    if (!cells.length || cells[0].disabled) return;
    const sample = cells[0].value.trim();
    if (!/-\d+$/.test(sample)){
      alert('Заполните обозначение в первой строке — оно должно оканчиваться тире и цифрами, например F13821S-T0201-01. Остальные строки заполнятся по этому образцу.');
      return;
    }
    const updates = [];
    cells.forEach(el => {
      const nameEl = document.querySelector('#sheetCompDetail .sName[data-id="' + el.dataset.id + '"]');
      const sheet = sheets.find(x => x.id === el.dataset.id);
      const value = designationForSheet(sample, nameEl ? nameEl.value : sheet && sheet.name_ru);
      if (value) updates.push({ id: el.dataset.id, value });
    });
    if (!updates.length){ alert('Ни у одного листа в наименовании нет номера до точки (например «1. Общие данные»).'); return; }
    const skipped = cells.length - updates.length;
    if (!confirm('Заполнить обозначение у ' + updates.length + ' лист(ов) по образцу первой строки: ' + updates[0].value + ' … ' + updates[updates.length - 1].value
        + '?\nПоследние цифры — номер листа из наименования (до точки), до 10 с нулём спереди.'
        + (skipped ? '\nБез номера в наименовании, будут пропущены: ' + skipped + '.' : ''))) return;
    const updated_at = new Date().toISOString();
    const results = await Promise.all(updates.map(u => sb.from('sheets').update({ customer_designation: u.value, updated_at }).eq('id', u.id)));
    results.forEach((r, i) => {
      if (r.error) return;
      const sheet = sheets.find(x => x.id === updates[i].id);
      if (sheet){ sheet.customer_designation = updates[i].value; sheet.updated_at = updated_at; }
    });
    const failed = results.find(r => r.error);
    if (failed) alert('Ошибка базы данных: ' + failed.error.message + '\nЧасть строк могла не сохраниться — проверьте столбец.');
    document.getElementById('sheetCompDetail').innerHTML = renderSheetCompDetail();
    bindSheetCompDetailEvents();
  });
}
// окошко «Добавить прилагаемый документ»: обозначение + наименование
function openAttachmentDialog(onSave){
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay open';
  overlay.innerHTML = `
    <div class="modal" style="max-width:520px;">
      <div class="modal-header"><span class="title">Добавить прилагаемый документ</span></div>
      <div class="modal-body">
        <div class="field-grid" style="grid-template-columns:1fr;gap:12px;">
          <div class="field"><label>Обозначение</label><input type="text" id="attDesignation" placeholder="напр. EMSS25-AEC-200-44-KM1-ПД"></div>
          <div class="field"><label>Наименование документа</label><input type="text" id="attName" placeholder="наименование"></div>
          <div class="error-msg hidden" id="attErr"></div>
          <div style="display:flex;gap:8px;justify-content:flex-end;">
            <button class="btn secondary" id="attCancel">Отмена</button>
            <button class="btn" id="attSave">Добавить</button>
          </div>
        </div>
      </div>
    </div>`;
  document.body.appendChild(overlay);
  const close = () => overlay.remove();
  const nameEl = overlay.querySelector('#attName'), desEl = overlay.querySelector('#attDesignation'), errEl = overlay.querySelector('#attErr');
  desEl.focus();
  overlay.querySelector('#attCancel').addEventListener('click', close);
  overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) close(); });
  overlay.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); if (e.key === 'Enter') overlay.querySelector('#attSave').click(); });
  overlay.querySelector('#attSave').addEventListener('click', async () => {
    const name = nameEl.value.trim(), designation = desEl.value.trim();
    if (!name){ errEl.textContent = 'Укажите наименование документа.'; errEl.classList.remove('hidden'); nameEl.focus(); return; }
    close();
    await onSave({ designation, name });
  });
}
function bindSheetCompDetailEvents(){
  const btnTitul = document.getElementById('btnTitulSheet');
  if (btnTitul) btnTitul.addEventListener('click', () => {
    if (!project) return alert('Сначала заполните вкладку «Проект» (шапку и реквизиты для титульного листа).');
    const pd = positionDisciplines.find(x => x.id === sheetCompAlbumId);
    const d = pd ? disciplines.find(x => x.code === pd.discipline_code) : null;
    if (!pd || !d) return;
    const { kind, id } = parseSheetCompContainer();
    let ownerRu = '', ownerEn = '', marker, designation, volumeAlbum = '';
    if (kind === 'vol'){
      const v = volumes.find(x => x.id === id);
      if (!v) return;
      ownerRu = v.name_ru || ''; ownerEn = v.name_en || '';
      marker = pd.marker || defaultMarkerForVolumeAlbum(v.id, pd.id);
      designation = computeDesignationVolume(marker);
      // альбом прямо в томе (без позиции) — "Том N. Альбом M", M — порядковый номер
      // раздела в этом томе из вкладки "Создание разделов"
      const orderNum = sectionOrderNumbersForVolume(v.id)[pd.id] || '';
      if (v.number) volumeAlbum = `Том ${v.number}. Альбом ${orderNum} / Volume ${v.number}. Album ${orderNum}`;
    } else {
      const p = positions.find(x => x.id === id);
      if (!p) return;
      ownerRu = p.name_ru || ''; ownerEn = p.name_en || '';
      marker = pd.marker || defaultMarkerForAlbum(p.id, pd.id);
      designation = computeDesignation(p.id, marker);
      // альбом внутри позиции — "Том N. Альбом P.M": N — номер тома с is_positions_root
      // (куда вложены позиции по генплану), P — номер позиции по генплану (position_code),
      // M — порядковый номер раздела в этой позиции из вкладки "Создание разделов"
      const rootVol = volumes.find(x => x.is_positions_root);
      const volNum = rootVol ? (rootVol.number || '') : '';
      const orderNum = sectionOrderNumbers(p.id)[pd.id] || '';
      if (volNum) volumeAlbum = `Том ${volNum}. Альбом ${p.position_code||''}.${orderNum} / Volume ${volNum}. Album ${p.position_code||''}.${orderNum}`;
    }
    openTitulWindow({
      designation,
      disciplineRu: d.name_ru || '', disciplineEn: d.name_en || '',
      objectRu: ownerRu, objectEn: ownerEn,
      volumeAlbum,
    });
  });

  const btnAddAtt = document.getElementById('btnAddAttachment');
  if (btnAddAtt) btnAddAtt.addEventListener('click', () => openAttachmentDialog(async ({ designation, name }) => {
    const pd = positionDisciplines.find(x => x.id === sheetCompAlbumId);
    if (!pd) return;
    const { kind, id } = parseSheetCompContainer();
    const rows = sheets.filter(s => s.position_discipline_id === sheetCompAlbumId);
    const nextOrder = rows.length ? Math.max(...rows.map(s => s.sort_order)) + 1 : 0;
    const { data: inserted, error } = await sb.from('sheets').insert({
      position_id: kind === 'pos' ? id : null,
      discipline_code: pd.discipline_code,
      position_discipline_id: sheetCompAlbumId,
      sort_order: nextOrder,
      created_by: profile.id,
      is_attachment: true,
      attachment_designation: designation || null,
      name_ru: name,
    }).select().single();
    if (error){ alert('Ошибка базы данных: ' + error.message); throw error; }
    sheets.push(inserted);
    document.getElementById('sheetCompDetail').innerHTML = renderSheetCompDetail();
    bindSheetCompDetailEvents();
    // черновой автоперевод наименования на EN, как у обычных листов
    const translated = await translateRuToEn(name);
    if (translated){
      await dbWrite(sb.from('sheets').update({ name_en: translated }).eq('id', inserted.id));
      inserted.name_en = translated;
      document.getElementById('sheetCompDetail').innerHTML = renderSheetCompDetail();
      bindSheetCompDetailEvents();
    }
  }));

  const btnAdd = document.getElementById('btnAddSheet');
  if (btnAdd) btnAdd.addEventListener('click', async () => {
    const pd = positionDisciplines.find(x => x.id === sheetCompAlbumId);
    if (!pd) return;
    const { kind, id } = parseSheetCompContainer();
    const rows = sheets.filter(s => s.position_discipline_id === sheetCompAlbumId);
    const nextOrder = rows.length ? Math.max(...rows.map(s => s.sort_order)) + 1 : 0;
    const { data: inserted, error } = await sb.from('sheets').insert({
      position_id: kind === 'pos' ? id : null,
      discipline_code: pd.discipline_code,
      position_discipline_id: sheetCompAlbumId,
      sort_order: nextOrder,
      created_by: profile.id,
    }).select().single();
    if (error){ alert('Ошибка базы данных: ' + error.message); throw error; }
    sheets.push(inserted);
    document.getElementById('sheetCompDetail').innerHTML = renderSheetCompDetail();
    bindSheetCompDetailEvents();
  });

  document.querySelectorAll('.sName, .sNameEn, .sFormat, .sRevision, .sComment, .sAttDesignation, .sCustomerDesignation, .sCustomerRevision').forEach(el => el.addEventListener('change', async () => {
    const id = el.dataset.id;
    const payload = {
      name_ru: document.querySelector(`.sName[data-id="${id}"]`).value.trim() || null,
      name_en: document.querySelector(`.sNameEn[data-id="${id}"]`).value.trim() || null,
      format: document.querySelector(`.sFormat[data-id="${id}"]`).value.trim() || null,
      revision: document.querySelector(`.sRevision[data-id="${id}"]`).value.trim() || null,
      comment: document.querySelector(`.sComment[data-id="${id}"]`).value.trim() || null,
      customer_designation: document.querySelector(`.sCustomerDesignation[data-id="${id}"]`).value.trim() || null,
      customer_revision: document.querySelector(`.sCustomerRevision[data-id="${id}"]`).value.trim() || null,
      updated_at: new Date().toISOString(),
    };
    const attEl = document.querySelector(`.sAttDesignation[data-id="${id}"]`);
    if (attEl) payload.attachment_designation = attEl.value.trim() || null;
    await dbWrite(sb.from('sheets').update(payload).eq('id', id));
    const s = sheets.find(x => x.id === id);
    if (s) Object.assign(s, payload);
    // если EN пустой — сразу подставляем черновой автоперевод
    if (s && s.name_ru && !s.name_en){
      const translated = await translateRuToEn(s.name_ru);
      // перевод приходит с задержкой — за это время пользователь мог уже набирать текст в
      // других полях/строках. Поэтому НЕ перерисовываем таблицу целиком (это стирало всё
      // набранное), а подставляем перевод точечно в поле EN, и только если оно всё ещё пустое
      const enInput = document.querySelector(`.sNameEn[data-id="${id}"]`);
      if (translated && !s.name_en && (!enInput || !enInput.value.trim())){
        await dbWrite(sb.from('sheets').update({ name_en: translated }).eq('id', id));
        s.name_en = translated;
        if (enInput) enInput.value = translated;
      }
    }
  }));

  // вставка из Excel: если в буфере несколько строк — первая идёт в текущую ячейку,
  // остальные построчно вниз (в уже существующие листы альбома, а когда они кончаются —
  // достраивают новые), как в Excel при вставке диапазона поверх одной ячейки
  document.querySelectorAll('.sName').forEach(el => el.addEventListener('paste', async (e) => {
    const text = (e.clipboardData || window.clipboardData).getData('text');
    if (!text || !text.includes('\n')) return; // одна строка — обычная вставка в поле, ничего не перехватываем
    const lines = text.split(/\r\n|\r|\n/).map(l => l.split('\t')[0].trim());
    while (lines.length && lines[lines.length-1] === '') lines.pop(); // хвостовой перенос строки из Excel
    if (lines.length <= 1){
      // Excel/Word кладут в буфер и одну ячейку с переносом строки в конце — это НЕ вставка
      // диапазона. Раньше такой текст подменял всё значение ячейки (набранное "5." пропадало),
      // теперь вставляем его как обычный текст в позицию курсора
      e.preventDefault();
      if (lines.length && !document.execCommand('insertText', false, lines[0])){
        el.setRangeText(lines[0], el.selectionStart, el.selectionEnd, 'end');
        el.dispatchEvent(new Event('change', { bubbles: true }));
      }
      return;
    }
    e.preventDefault();

    const pd = positionDisciplines.find(x => x.id === sheetCompAlbumId);
    if (!pd) return;
    const { kind, id } = parseSheetCompContainer();
    const rows = sortSheetsByNumber(sheets.filter(s => s.position_discipline_id === sheetCompAlbumId));
    const startIdx = rows.findIndex(s => s.id === el.dataset.id);
    if (startIdx < 0) return;

    // при большой вставке (сотни-тысячи строк) один запрос на строку слишком медленный —
    // собираем обновления/вставки и отправляем каждую группу одним пакетным запросом
    let nextOrder = sheets.filter(s => s.position_discipline_id === sheetCompAlbumId).reduce((max, s) => Math.max(max, s.sort_order), -1) + 1;
    const now = new Date().toISOString();
    const updates = [];
    const inserts = [];
    for (let i = 0; i < lines.length; i++){
      const target = rows[startIdx + i];
      if (target){
        // discipline_code и position_discipline_id — upsert формирует гипотетическую строку
        // INSERT ещё до разрешения конфликта, и её проверяют: not-null constraint на
        // discipline_code, и RLS-политика sheets_insert — она ищет position_discipline_id
        // среди position_disciplines, а без этого поля в объекте он был бы NULL и политика
        // отклоняла бы вставку ("new row violates row-level security policy for table sheets"),
        // хотя по факту это обновление уже существующей строки, а не создание новой
        updates.push({ id: target.id, discipline_code: target.discipline_code, position_discipline_id: sheetCompAlbumId, name_ru: lines[i] || null, updated_at: now });
      } else {
        inserts.push({
          position_id: kind === 'pos' ? id : null,
          discipline_code: pd.discipline_code,
          position_discipline_id: sheetCompAlbumId,
          sort_order: nextOrder++,
          name_ru: lines[i] || null,
          created_by: profile.id,
        });
      }
    }
    // точечно обновляем локальный sheets вместо перезагрузки всей таблицы (при больших
    // проектах — тысячи листов — это было самой медленной частью вставки)
    if (updates.length){
      await dbWrite(sb.from('sheets').upsert(updates));
      const byId = new Map(updates.map(u => [u.id, u]));
      sheets.forEach(s => { const u = byId.get(s.id); if (u){ s.name_ru = u.name_ru; s.updated_at = u.updated_at; } });
    }
    if (inserts.length){
      const { data: insertedRows, error } = await sb.from('sheets').insert(inserts).select();
      if (error){ alert('Ошибка базы данных: ' + error.message); throw error; }
      sheets.push(...insertedRows);
    }
    document.getElementById('sheetCompDetail').innerHTML = renderSheetCompDetail();
    bindSheetCompDetailEvents();
  }));

  document.querySelectorAll('.sStatus').forEach(el => el.addEventListener('change', async () => {
    const id = el.dataset.id;
    await dbWrite(sb.from('sheets').update({ status: el.value, updated_at: new Date().toISOString() }).eq('id', id));
    const s = sheets.find(x => x.id === id);
    if (s) s.status = el.value;
  }));

  // двойной клик по заголовку "Формат"/"Ревизия"/"Статус" — заполнить весь столбец
  // значением из первой строки (Excel-привычка "протянуть" значение вниз)
  bindFillDownHeader('scHeaderFormat', '.sFormat', 'format', el => el.value.trim() || null);
  bindFillDownHeader('scHeaderComment', '.sComment', 'comment', el => el.value.trim() || null);
  bindFillDownHeader('scHeaderRevision', '.sRevision', 'revision', el => el.value.trim() || null);
  bindCustomerDesignationHeader();
  bindFillDownHeader('scHeaderCustomerRevision', '.sCustomerRevision', 'customer_revision', el => el.value.trim() || null);
  bindFillDownHeader('scHeaderStatus', '.sStatus', 'status', el => el.value);

  document.querySelectorAll('.btn-translate-sheet').forEach(b => b.addEventListener('click', async () => {
    const s = sheets.find(x => x.id === b.dataset.id);
    if (!s || !s.name_ru) return;
    b.disabled = true; b.textContent = '…';
    const translated = await translateRuToEn(s.name_ru);
    if (translated){
      await dbWrite(sb.from('sheets').update({ name_en: translated }).eq('id', s.id));
      s.name_en = translated;
    }
    document.getElementById('sheetCompDetail').innerHTML = renderSheetCompDetail();
    bindSheetCompDetailEvents();
  }));

  document.querySelectorAll('.btn-del-sheet').forEach(b => b.addEventListener('click', async () => {
    if (!confirm('Удалить лист из состава раздела?')) return;
    await dbWrite(sb.from('sheets').delete().eq('id', b.dataset.id));
    sheets = sheets.filter(x => x.id !== b.dataset.id);
    document.getElementById('sheetCompDetail').innerHTML = renderSheetCompDetail();
    bindSheetCompDetailEvents();
  }));

  // правая кнопка мыши — как в Excel: "Добавить строку выше/ниже" (только там, где раздел редактируемый)
  document.querySelectorAll('#sheetCompDetail tr[data-id]').forEach(tr => {
    if (!tr.querySelector('.btn-del-sheet')) return;
    tr.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      const sheetId = tr.dataset.id;
      showContextMenu(e.clientX, e.clientY, [
        { label: '⬆ Добавить лист выше', onClick: () => insertSheetAdjacent(sheetId, 'above') },
        { label: '⬇ Добавить лист ниже', onClick: () => insertSheetAdjacent(sheetId, 'below') },
      ]);
    });
  });
}

function myDisciplineCodes(){
  const email = (profile.email || '').toLowerCase();
  const myEmployeeIds = new Set(employees.filter(e => (e.email||'').toLowerCase() === email).map(e => e.id));
  const myDisciplineIds = new Set(disciplineAssignees.filter(a => myEmployeeIds.has(a.employee_id)).map(a => a.discipline_id));
  return disciplines.filter(d => myDisciplineIds.has(d.id)).map(d => d.code);
}
// строки employees, привязанные к текущему пользователю по email (обычно одна, но на всякий
// случай считаем множеством — вдруг заведено несколько карточек сотрудника с одной почтой)
function myEmployeeIds(){
  const email = (profile.email || '').toLowerCase();
  return new Set(employees.filter(e => (e.email||'').toLowerCase() === email).map(e => e.id));
}
// id поручений, где среди (возможно нескольких) исполнителей есть я
function myAssignmentIds(){
  const ids = myEmployeeIds();
  return new Set(assignmentAssignees.filter(a => ids.has(a.employee_id)).map(a => a.assignment_id));
}
// количество невыполненных поручений (не "Выполнено" и не "Отменено"), где я — один из исполнителей;
// используется для красного кружка-бейджа на вкладке "Поручения"
function myPendingAssignmentsCount(){
  const mine = myAssignmentIds();
  return assignments.filter(a => mine.has(a.id) && a.status !== 'done' && a.status !== 'cancelled').length;
}
// обновляет только сам бейдж на вкладке "Поручения", не трогая остальные вкладки/навигацию
// (в отличие от buildTabs(), который переключил бы на первую вкладку)
function updateAssignmentsBadge(){
  const tabEl = document.querySelector('.tab[data-tab="assignments"]');
  if (!tabEl) return;
  const count = myPendingAssignmentsCount();
  let badge = tabEl.querySelector('.tab-badge');
  if (count > 0){
    if (!badge){ badge = document.createElement('span'); badge.className = 'tab-badge'; tabEl.appendChild(badge); }
    badge.textContent = count;
  } else if (badge){
    badge.remove();
  }
}
// разделы (из "Проект" → "Разделы и исполнители"), где текущий пользователь — исполнитель;
// используется, чтобы инженеру в "Создание разделов" предлагались только его разделы
function myDisciplines(){
  const codes = new Set(myDisciplineCodes());
  return sortedDisciplines().filter(d => codes.has(d.code));
}
function canEditDiscipline(code){
  if (isFullAccess()) return true;
  return myDisciplineCodes().includes(code);
}

// ---------------- вкладка "MDR" (дерево: позиция → раздел → листы) ----------------
const MDR_STOPWORDS = new Set(['и','в','на','по','с','со','из','для','от','до','при','к','о','об','а','но','или','не']);
function abbreviateName(name){
  if (!name) return '';
  return name.trim().split(/\s+/)
    .filter(w => w.length > 2 && !MDR_STOPWORDS.has(w.toLowerCase()))
    .map(w => w[0].toUpperCase())
    .join('');
}
// альбомы позиции: каждая строка position_disciplines — отдельный альбом (напр. КЖ1, КЖ2),
// но раздел (справочник с исполнителями, public.disciplines) у одноимённых альбомов ОДИН и тот же.
// Порядок — как расставил пользователь стрелками (просто по sort_order, без принудительной
// перегруппировки одинаковых кодов — та мешала свободно двигать строки мимо других групп)
function disciplinesForPositionAll(positionId){
  return positionDisciplines
    .filter(pd => pd.position_id === positionId)
    .sort((a,b) => a.sort_order - b.sort_order)
    .map(pd => ({ pd, d: disciplines.find(x => x.code === pd.discipline_code) || null }));
}
// порядковый номер раздела в позиции — простая сквозная нумерация 1, 2, 3... в том
// порядке, в каком строки расставлены стрелками (без группировки/подноменров по коду)
function sectionOrderNumbers(positionId){
  const list = positionDisciplines
    .filter(pd => pd.position_id === positionId)
    .sort((a,b) => a.sort_order - b.sort_order);
  const result = {};
  list.forEach((pd, i) => { result[pd.id] = String(i + 1); });
  return result;
}
// шифр альбома по умолчанию = аббревиатура названия раздела + порядковый номер среди
// альбомов того же раздела в этой же позиции (напр. КЖ1, второй такой же альбом -> КЖ2).
// Пользователь может переписать это вручную (сохраняется в position_disciplines.marker).
function defaultMarkerForAlbum(positionId, albumId){
  const pdSelf = positionDisciplines.find(x => x.id === albumId);
  if (!pdSelf) return '';
  const d = disciplines.find(x => x.code === pdSelf.discipline_code);
  if (!d) return '';
  const sameCode = positionDisciplines
    .filter(pd => pd.position_id === positionId && pd.discipline_code === pdSelf.discipline_code)
    .sort((a,b) => a.sort_order - b.sort_order);
  // шифр строится от кода раздела (задаётся в "Проекте"), а не от аббревиатуры названия —
  // иначе шифр мог не совпадать с кодом, если аббревиатура названия отличается от кода
  return uniqueDefaultMarker(d, sameCode, albumId, positionDisciplines.filter(pd => pd.position_id === positionId));
}
// шифры альбомов не должны повторяться в пределах позиции (или отдельного тома): номера по умолчанию
// пропускают шифры, которые пользователь уже задал вручную (без таких повторов результат тот же — КЖ1, КЖ2…)
function markerKey(m){ return (m || '').trim().toLowerCase(); }
function uniqueDefaultMarker(d, sameCode, albumId, scope){
  const base = d.code || abbreviateName(d.name_ru);
  const taken = new Set(scope.filter(x => x.marker).map(x => markerKey(x.marker)));
  let result = '';
  sameCode.forEach((pd, i) => {
    if (pd.marker && pd.id !== albumId) return; // у этого альбома ручной шифр — он уже в taken
    let n = i + 1;
    while (taken.has(markerKey(base + n))) n++;
    taken.add(markerKey(base + n));
    if (pd.id === albumId) result = base + n;
  });
  return result || (base + 1);
}
// альбомы, у которых шифры должны быть разными: все альбомы той же позиции или того же отдельного тома
function albumsSharingMarkers(pd){
  return positionDisciplines.filter(x => pd.position_id ? x.position_id === pd.position_id : (pd.volume_id && x.volume_id === pd.volume_id));
}
function albumMarker(pd){
  return pd.marker || (pd.position_id ? defaultMarkerForAlbum(pd.position_id, pd.id) : defaultMarkerForVolumeAlbum(pd.volume_id, pd.id));
}
// ФИКСИРОВАННЫЕ ШИФРЫ: шифр новому альбому присваивается сразу при выборе раздела и записывается в базу (position_disciplines.marker),
// поэтому не пересчитывается при удалении, добавлении и перестановке альбомов. Номер = наибольший номер среди шифров вида «КОД<число>»
// в этой позиции (или отдельном томе) + 1; пропущенные номера (например, у переименованного ТМ17 → ТМ16.1) заново не занимаются.
// scope — альбомы позиции/тома, pendingMarkers — шифры, уже выданные в этой же пачке (при добавлении сразу нескольких альбомов)
function nextFixedMarker(scope, code, pendingMarkers = []){
  const d = disciplines.find(x => x.code === code);
  const base = ((d && d.code) || code || '').trim();
  const baseKey = base.toLowerCase();
  let max = 0;
  scope.map(albumMarker).concat(pendingMarkers).forEach(m => {
    const key = (m || '').trim().toLowerCase();
    if (!key.startsWith(baseKey)) return;
    const rest = key.slice(baseKey.length);
    if (/^[0-9]+$/.test(rest)) max = Math.max(max, parseInt(rest, 10));
  });
  return base + (max + 1);
}
// альбомы, у которых шифр ещё не закреплён (считается автоматически по порядку); временные «_new…» ещё без раздела — не в счёт
function albumsWithoutFixedMarker(){
  return positionDisciplines.filter(pd => !pd.marker && pd.discipline_code && !String(pd.discipline_code).startsWith('_new'));
}
// записывает в базу текущие автоматические шифры — после этого они больше не пересчитываются
async function fixAllAlbumMarkers(){
  const todo = albumsWithoutFixedMarker();
  if (!todo.length) return;
  // шифры считаем ВСЕ заранее (по состоянию до записи), затем пишем — так нумерация не меняется по ходу
  const updates = todo.map(pd => ({ pd, marker: albumMarker(pd) })).filter(u => u.marker);
  if (!confirm('Закрепить шифры у ' + updates.length + ' альбомов (' + updates.slice(0, 4).map(u => u.marker).join(', ') + '…)?\n\nОни будут записаны в базу и перестанут пересчитываться при удалении, добавлении и перестановке альбомов. Видимые сейчас шифры не изменятся.')) return;
  for (let i = 0; i < updates.length; i += 25){
    await Promise.all(updates.slice(i, i + 25).map(u => dbWrite(sb.from('position_disciplines').update({ marker: u.marker }).eq('id', u.pd.id))));
  }
  updates.forEach(u => { u.pd.marker = u.marker; });
  renderTab(activeTab);
}
// другой альбом с тем же шифром (без учёта регистра и пробелов по краям) или null
function duplicateMarkerOwner(pd, marker){
  const key = markerKey(marker);
  if (!key) return null;
  return albumsSharingMarkers(pd).find(x => x.id !== pd.id && markerKey(albumMarker(x)) === key) || null;
}
// подсветка шифра, который уже повторяется (например, остался от прошлых правок)
function markerDupAttrs(pd){
  return duplicateMarkerOwner(pd, albumMarker(pd)) ? ' data-dup="1" title="Этот шифр повторяется у другого альбома этой позиции — измените его"' : '';
}
// обозначение листа = Номер договора-Номер по ГП(или 00, если без позиции)-Шифр альбома
function computeDesignation(positionId, marker){
  const contract = project ? (project.contract_number || '') : '';
  const pos = positions.find(x => x.id === positionId);
  const posPart = (pos && pos.position_code) ? pos.position_code : '00';
  return [contract, posPart, marker].filter(Boolean).join('-');
}
// то же самое, но для листов альбома "Отдельного тома" — у такого альбома нет позиции,
// поэтому вместо номера по ГП подставляется "00" (напр. EMSS-25-AES-200-00-ГП1)
function computeDesignationVolume(marker){
  const contract = project ? (project.contract_number || '') : '';
  return [contract, '00', marker].filter(Boolean).join('-');
}
// альбомы, стоящие прямо в томе (без позиции) — см. "Позиции по ГП" → "Отдельные тома".
// Порядок — просто по sort_order, как расставил пользователь (см. комментарий у
// disciplinesForPositionAll про отказ от принудительной перегруппировки одинаковых кодов)
function disciplinesForVolumeAll(volumeId){
  return positionDisciplines
    .filter(pd => pd.volume_id === volumeId)
    .sort((a,b) => a.sort_order - b.sort_order)
    .map(pd => ({ pd, d: disciplines.find(x => x.code === pd.discipline_code) || null }));
}
// № п.п. раздела в отдельном томе — та же простая сквозная нумерация, что sectionOrderNumbers
function sectionOrderNumbersForVolume(volumeId){
  const list = positionDisciplines
    .filter(pd => pd.volume_id === volumeId)
    .sort((a,b) => a.sort_order - b.sort_order);
  const result = {};
  list.forEach((pd, i) => { result[pd.id] = String(i + 1); });
  return result;
}
// шифр альбома по умолчанию для альбома в отдельном томе — аналог defaultMarkerForAlbum
function defaultMarkerForVolumeAlbum(volumeId, albumId){
  const pdSelf = positionDisciplines.find(x => x.id === albumId);
  if (!pdSelf) return '';
  const d = disciplines.find(x => x.code === pdSelf.discipline_code);
  if (!d) return '';
  const sameCode = positionDisciplines
    .filter(pd => pd.volume_id === volumeId && pd.discipline_code === pdSelf.discipline_code)
    .sort((a,b) => a.sort_order - b.sort_order);
  // шифр строится от кода раздела (задаётся в "Проекте"), а не от аббревиатуры названия
  return uniqueDefaultMarker(d, sameCode, albumId, positionDisciplines.filter(pd => pd.volume_id === volumeId));
}
// тома, в которые НЕ вкладываются позиции по ГП — кандидаты для "Отдельных томов"
// (см. "Позиции по ГП"); обычно это 4 из 5 стандартных томов, кроме "Основные комплекты..."
function standaloneVolumes(){
  return sortedVolumes().filter(v => !v.is_positions_root);
}
function sortedVolumes(){
  return [...volumes].sort((a,b) => {
    const na = parseFloat(a.number), nb = parseFloat(b.number);
    if (isNaN(na) && isNaN(nb)) return 0;
    if (isNaN(na)) return 1;
    if (isNaN(nb)) return -1;
    return na - nb;
  });
}
// вставка новой (пустой) позиции сразу над/под указанной — как "добавить строку" в Excel
async function insertPositionAdjacent(targetId, dir){
  if (!project) return alert('Сначала ГИП должен создать проект');
  const list = sortedPositions();
  const idx = list.findIndex(x => x.id === targetId);
  if (idx < 0) return;
  const insertIdx = dir === 'above' ? idx : idx + 1;
  await Promise.all(list
    .map((row, i) => ({ row, newOrder: i >= insertIdx ? i + 1 : i }))
    .filter(({ row, newOrder }) => newOrder !== row.sort_order)
    .map(({ row, newOrder }) => dbWrite(sb.from('positions').update({ sort_order: newOrder }).eq('id', row.id))));
  await dbWrite(sb.from('positions').insert({
    project_id: project.id, parent_id: null, position_code: null, name_ru: null, name_en: null,
    sort_order: insertIdx, created_by: profile.id,
  }));
  const { data } = await sb.from('positions').select('*').order('sort_order');
  positions = data || [];
  renderTab(activeTab);
}
// вставка нового (пустого, без привязки к разделу) альбома сразу над/под указанным в пределах той же позиции
async function insertAlbumAdjacent(positionId, targetPdId, dir){
  if (!project) return alert('Сначала ГИП должен создать проект');
  const sibs = disciplinesForPositionAll(positionId).map(x => x.pd);
  const idx = sibs.findIndex(x => x.id === targetPdId);
  if (idx < 0) return;
  const insertIdx = dir === 'above' ? idx : idx + 1;
  await Promise.all(sibs
    .map((row, i) => ({ row, newOrder: i >= insertIdx ? i + 1 : i }))
    .filter(({ row, newOrder }) => newOrder !== row.sort_order)
    .map(({ row, newOrder }) => dbWrite(sb.from('position_disciplines').update({ sort_order: newOrder }).eq('id', row.id))));
  const tempCode = '_new' + Date.now().toString(36) + Math.floor(Math.random()*1000);
  await dbWrite(sb.from('position_disciplines').insert({ position_id: positionId, discipline_code: tempCode, sort_order: insertIdx, created_by: profile.id }));
  const { data } = await sb.from('position_disciplines').select('*');
  positionDisciplines = data || [];
  renderTab(activeTab);
}
// вставка нового альбома выше/ниже указанного в пределах отдельного тома (без позиции) — аналог insertAlbumAdjacent
async function insertAlbumAdjacentVolume(volumeId, targetPdId, dir){
  const sibs = disciplinesForVolumeAll(volumeId).map(x => x.pd);
  const idx = sibs.findIndex(x => x.id === targetPdId);
  if (idx < 0) return;
  const insertIdx = dir === 'above' ? idx : idx + 1;
  await Promise.all(sibs
    .map((row, i) => ({ row, newOrder: i >= insertIdx ? i + 1 : i }))
    .filter(({ row, newOrder }) => newOrder !== row.sort_order)
    .map(({ row, newOrder }) => dbWrite(sb.from('position_disciplines').update({ sort_order: newOrder }).eq('id', row.id))));
  const tempCode = '_new' + Date.now().toString(36) + Math.floor(Math.random()*1000);
  await dbWrite(sb.from('position_disciplines').insert({ volume_id: volumeId, discipline_code: tempCode, sort_order: insertIdx, created_by: profile.id }));
  const { data } = await sb.from('position_disciplines').select('*');
  positionDisciplines = data || [];
  renderTab(activeTab);
}
// фильтры строк MDR по клику на заголовки — ВЗАИМОСВЯЗАНЫ: "№ по ГП", "Обозначение" (раздел),
// "Ответственный исполнитель" и "Ревизия" работают одновременно (логическое "И"), поэтому можно,
// например, выбрать позицию и потом ревизию — останутся разделы этой позиции с листами этой ревизии.
// "Номер тома" — режим вида (только тома / без листов), накладывается поверх фильтров.
// Ручные ▼/▶ на отдельных строках работают независимо
let mdrVolumesOnly = false;         // "Номер тома" (1-й клик) — показывать только строки томов
let mdrNoSheets = false;            // "Номер тома" (2-й клик) — весь список, кроме строк листов
let mdrHideSheets = false;          // "Наименование документа" → "Скрыть наименования листов": все строки МДР, кроме строк листов
let mdrFilterPositionId = '';       // "№ по ГП" — только эта позиция
let mdrFilterDisciplineCode = '';   // "Обозначение" — только этот раздел, в любых позициях/томах
let mdrFilterResponsible = '';      // "Ответственный исполнитель" — только разделы (альбомы) и листы этого исполнителя
let mdrFilterStatus = '';           // "Статус" — только листы с этим статусом (ключ из STATUS_LABELS)
let mdrFilterRevision = null;       // "Ревизия" — null: фильтра нет; строка (в т.ч. '' = без ревизии): только листы этой ревизии
let mdrFilterNotes = new Set();     // "Примечание" — только листы с одним из выбранных примечаний ('' = без примечания); пусто — фильтра нет
function resetMdrRowToggles(){
  document.querySelectorAll('.mdr-toggle').forEach(b => b.textContent = '▼');
}
// примечание листа для сравнения в фильтре: без лишних пробелов, пустое — ''
function mdrNoteKey(comment){ return (comment || '').replace(/\s+/g, ' ').trim(); }
function mdrNotePasses(tr){ return !mdrFilterNotes.size || mdrFilterNotes.has(tr.dataset.note || ''); }
function mdrAnyDataFilter(){
  return !!(mdrFilterPositionId || mdrFilterDisciplineCode || mdrFilterResponsible) || mdrFilterRevision !== null || !!mdrFilterStatus || mdrFilterNotes.size > 0;
}
// проходит ли строка альбома/листа фильтры "позиция + раздел + исполнитель" (ревизия — отдельно, только у листов)
function mdrAlbumPasses(tr, skip = ''){
  return (skip === 'pos' || !mdrFilterPositionId || tr.dataset.pos === mdrFilterPositionId)
    && (skip === 'code' || !mdrFilterDisciplineCode || tr.dataset.code === mdrFilterDisciplineCode)
    && (skip === 'resp' || !mdrFilterResponsible || tr.dataset.resp === mdrFilterResponsible);
}
function updateMdrFilterBadges(){
  const setBadge = (id, text) => { const el = document.getElementById(id); if (el) el.textContent = text ? ': ' + text : ''; };
  const pos = mdrFilterPositionId ? positions.find(x => x.id === mdrFilterPositionId) : null;
  setBadge('mdrVolBadge', mdrVolumesOnly ? 'только тома' : mdrNoSheets ? 'без листов' : '');
  setBadge('mdrPosBadge', pos ? (pos.position_code || '—') : '');
  setBadge('mdrDesigBadge', [mdrFilterDisciplineCode, mdrHideSheets ? 'листы скрыты' : ''].filter(Boolean).join(' · '));
  setBadge('mdrRespBadge', mdrFilterResponsible);
  setBadge('mdrStatusBadge', mdrFilterStatus ? sheetStatusLabel(mdrFilterStatus) : '');
  setBadge('mdrRevBadge', mdrFilterRevision === null ? '' : (mdrFilterRevision || '—'));
  setBadge('mdrNoteBadge', !mdrFilterNotes.size ? '' : mdrFilterNotes.size === 1 ? ([...mdrFilterNotes][0] || '—') : mdrFilterNotes.size + ' выбрано');
  const btn = document.getElementById('btnResetMdrFilters');
  if (btn) btn.classList.toggle('hidden', !(mdrAnyDataFilter() || mdrVolumesOnly || mdrNoSheets || mdrHideSheets));
}
function resetAllMdrFilters(){
  mdrVolumesOnly = false; mdrNoSheets = false; mdrHideSheets = false;
  mdrFilterPositionId = ''; mdrFilterDisciplineCode = ''; mdrFilterResponsible = ''; mdrFilterRevision = null; mdrFilterStatus = ''; mdrFilterNotes = new Set();
}
// результат фильтров шапки по данным строк таблицы (dataset) — общий для экрана и печати «с учётом фильтров»
function computeMdrFilterResult(){
  const any = mdrAnyDataFilter();
  const docs = [...document.querySelectorAll('tr.mdr-doc-row')];
  const okDoc = docs.map(tr => mdrAlbumPasses(tr) && (mdrFilterRevision === null || tr.dataset.rev === mdrFilterRevision) && (!mdrFilterStatus || tr.dataset.status === mdrFilterStatus) && mdrNotePasses(tr));
  const okPdids = new Set();
  docs.forEach((tr, i) => { if (okDoc[i]) okPdids.add(tr.dataset.pdid); });
  // альбом (раздел) виден, если проходит фильтры и (при фильтре ревизии/статуса/примечания) в нём есть подходящие листы
  const discs = [...document.querySelectorAll('tr.mdr-disc-row')];
  const discOk = discs.map(tr => mdrAlbumPasses(tr) && ((mdrFilterRevision === null && !mdrFilterStatus && !mdrFilterNotes.size) || okPdids.has(tr.dataset.pdid)));
  const posIds = new Set(), volIds = new Set();
  let anyPos = false;
  discs.forEach((tr, i) => {
    if (!discOk[i]) return;
    if (tr.dataset.pos){ posIds.add(tr.dataset.pos); anyPos = true; }
    if (tr.dataset.vol) volIds.add(tr.dataset.vol);
  });
  return { any, anyPos, docs, okDoc, discs, discOk, posIds, volIds };
}
function applyMdrRowFilters(){
  updateMdrFilterBadges();
  const f = computeMdrFilterResult();
  f.discs.forEach((tr, i) => { tr.style.display = f.discOk[i] && !mdrVolumesOnly ? '' : 'none'; });
  f.docs.forEach((tr, i) => { tr.style.display = f.okDoc[i] && !mdrVolumesOnly && !mdrNoSheets && !mdrHideSheets ? '' : 'none'; });
  // позиции и тома — как контекст для отобранных разделов
  document.querySelectorAll('tr.mdr-pos-row').forEach(tr => {
    tr.style.display = !mdrVolumesOnly && (!f.any || f.posIds.has(tr.dataset.pos)) ? '' : 'none';
  });
  document.querySelectorAll('tr.mdr-vol-row').forEach(tr => {
    tr.style.display = (!f.any || f.volIds.has(tr.dataset.volid) || (f.anyPos && tr.dataset.root)) ? '' : 'none';
  });
}
// включён ли какой-нибудь фильтр или режим вида шапки MDR
function mdrAnyViewFilter(){
  return mdrAnyDataFilter() || mdrVolumesOnly || mdrNoSheets || mdrHideSheets;
}
// описание применённых фильтров — для строки в шапке печатной версии
function mdrFilterSummary(){
  const parts = [];
  const pos = mdrFilterPositionId ? positions.find(x => x.id === mdrFilterPositionId) : null;
  if (pos) parts.push('позиция ' + (pos.position_code || '—'));
  if (mdrFilterDisciplineCode) parts.push('раздел ' + mdrFilterDisciplineCode);
  if (mdrFilterResponsible) parts.push('ответственный ' + mdrFilterResponsible);
  if (mdrFilterRevision !== null) parts.push('ревизия ' + (mdrFilterRevision || '—'));
  if (mdrFilterStatus) parts.push('статус ' + sheetStatusLabel(mdrFilterStatus));
  if (mdrFilterNotes.size) parts.push('примечание ' + [...mdrFilterNotes].map(n => n || '(без примечания)').join(', '));
  if (mdrVolumesOnly) parts.push('только тома');
  if (mdrNoSheets) parts.push('без листов');
  if (mdrHideSheets) parts.push('листы скрыты');
  return parts.join('; ');
}
// что попадает в печать «с учётом фильтров»: те же строки, что видны на экране по фильтрам (без учёта ручного сворачивания ▼/▶)
function mdrPrintView(){
  const f = computeMdrFilterResult();
  const hideSheets = mdrVolumesOnly || mdrNoSheets || mdrHideSheets;
  return {
    albums: new Set(mdrVolumesOnly ? [] : f.discs.filter((tr, i) => f.discOk[i]).map(tr => tr.dataset.pdid)),
    sheets: new Set(hideSheets ? [] : f.docs.filter((tr, i) => f.okDoc[i]).map(tr => tr.dataset.sid)),
    posShown: pos => !mdrVolumesOnly && (!f.any || f.posIds.has(pos.id)),
    volShown: v => !f.any || f.volIds.has(v.id) || (f.anyPos && !!v.is_positions_root),
    summary: mdrFilterSummary(),
  };
}
// примечание у строки альбома в MDR — самое частое непустое примечание листов этого альбома (пустые не считаются;
// при равенстве берётся то, что встречается раньше по порядку листов). Если ни у одного листа примечания нет —
// собственное примечание альбома (задаётся во вкладке «Создание разделов»)
function albumMdrNote(pd, albumSheets){
  const counts = new Map();
  albumSheets.forEach(s => {
    const c = (s.comment || '').replace(/\s+/g, ' ').trim();
    if (c) counts.set(c, (counts.get(c) || 0) + 1);
  });
  let best = '', bestCount = 0;
  counts.forEach((n, c) => { if (n > bestCount){ best = c; bestCount = n; } });
  return best || pd.note || '';
}
// строки альбомов + их листов для MDR — общая логика для альбомов внутри позиции
// (owner = {pos:id}) и альбомов, стоящих прямо в "Отдельном томе" (owner = {vol:id})
function discSheetRowsHtml(discs, owner){
  const rows = [];
  const ownerAttr = owner.pos ? `data-pos="${owner.pos}"` : `data-vol="${owner.vol}"`;
  discs.forEach(({ pd, d }) => {
    const marker = pd.marker || (owner.pos ? defaultMarkerForAlbum(owner.pos, pd.id) : defaultMarkerForVolumeAlbum(owner.vol, pd.id));
    // обозначение и ответственный одинаковы для всех листов альбома — считаем один раз
    // на раздел, а не на каждый лист
    const designation = owner.pos ? computeDesignation(owner.pos, marker) : computeDesignationVolume(marker);
    const responsibleName = resolvedResponsibleName(pd, d);
    const sheetRows = sortSheetsByNumber(sheets.filter(s => s.position_discipline_id === pd.id));
    rows.push(`
      <tr class="mdr-disc-row" ${ownerAttr} data-pdid="${pd.id}" data-code="${esc(pd.discipline_code)}" data-resp="${esc(responsibleName)}">
        <td><input type="text" class="text-like mAlbumManualNum" data-pdid="${pd.id}" value="${esc(pd.manual_number||'')}" placeholder="—" style="width:100%;"></td>
        <td>
          <button class="mdr-toggle btn-toggle-disc" data-pdid="${pd.id}">▼</button>
        </td>
        <td style="padding-left:40px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;" title="Раздел и его шифр задаются во вкладке «Создание разделов»">
          ${(d && (d.name_ru || d.name_en)) ? esc(t(d.name_ru, d.name_en)) : `<span style="opacity:.6;">раздел не выбран</span>`}${designation ? ` <span style="font-family:var(--mono);font-size:11px;font-weight:400;">(${esc(designation)})</span>` : ''}
        </td>
        <td>${esc(albumMdrNote(pd, sheetRows))}</td>
        <td title="Ответственный задаётся во вкладке «Создание разделов»">${esc(responsibleName)}</td>
        <td></td>
        <td></td>
        <td></td>
        <td></td>
      </tr>`);
    sheetRows.forEach((s) => {
      rows.push(`
      <tr class="mdr-doc-row${s.is_attachment ? ' mdr-attach' : ''}" ${ownerAttr} data-pdid="${pd.id}" data-sid="${s.id}" data-code="${esc(pd.discipline_code)}" data-resp="${esc(responsibleName)}" data-rev="${esc((s.revision||'').trim())}" data-status="${esc(s.status||'')}" data-note="${esc(mdrNoteKey(s.comment))}">
        <td><input type="text" class="text-like sManualNum" data-id="${s.id}" value="${esc(s.manual_number||'')}" placeholder="—" style="width:100%;"></td>
        <td></td>
        <td style="padding-left:80px;">${s.is_attachment ? '<span class="att-tag">📎 ' + esc(t('Прилагаемый документ', 'Attached document')) + '</span> ' : ''}${esc(t(s.name_ru, s.name_en) || '—')}${s.is_attachment && s.attachment_designation ? ` <span style="font-family:var(--mono);font-size:11px;font-weight:400;">(${esc(s.attachment_designation)})</span>` : ''}</td>
        <td>${esc(s.comment||'')}</td>
        <td></td>
        <td class="muted" title="Задаётся во вкладке «Состав разделов»">${esc(s.revision||'')}</td>
        <td class="muted" title="Задаётся во вкладке «Состав разделов»">${esc(sheetStatusLabel(s.status))}</td>
        <td class="muted cust-col" title="Задаётся во вкладке «Состав разделов»">${esc(s.customer_designation||'')}</td>
        <td class="muted cust-col" title="Задаётся во вкладке «Состав разделов»">${esc(s.customer_revision||'')}</td>
      </tr>`);
    });
  });
  return rows;
}
// экспорт в Excel — HTML-таблица с инлайн-стилями, сохранённая с расширением .xls
// (Excel открывает такой файл как обычную книгу и применяет инлайновое форматирование);
// специально повторяет вид печатной версии (те же цвета строк/границы/шапка), т.к. обычный
// CSV раньше открывался в Excel неотформатированной "кашей" без цветов и границ
const XL_TD = 'border:1px solid #000;padding:3px 6px;font-size:11px;color:#000;';
function mdrExcelDiscSheetRows(discs, owner, view = null){
  const rows = [];
  discs.filter(({ pd }) => !view || view.albums.has(pd.id)).forEach(({ pd, d }) => {
    const marker = pd.marker || (owner.pos ? defaultMarkerForAlbum(owner.pos, pd.id) : defaultMarkerForVolumeAlbum(owner.vol, pd.id));
    const designation = owner.pos ? computeDesignation(owner.pos, marker) : computeDesignationVolume(marker);
    const responsibleName = resolvedResponsibleName(pd, d);
    const discName = (d && (d.name_ru || d.name_en)) ? t(d.name_ru, d.name_en) : '';
    const nameCell = esc(discName) + (designation ? ` (${esc(designation)})` : '');
    const albumSheets = sortSheetsByNumber(sheets.filter(s => s.position_discipline_id === pd.id));
    rows.push(`
      <tr>
        <td style="${XL_TD}background:#ead1dc;font-weight:600;"></td>
        <td style="${XL_TD}background:#ead1dc;font-weight:600;"></td>
        <td style="${XL_TD}background:#ead1dc;font-weight:600;">${nameCell}</td>
        <td style="${XL_TD}background:#ead1dc;">${esc(albumMdrNote(pd, albumSheets))}</td>
        <td style="${XL_TD}background:#ead1dc;">${esc(responsibleName)}</td>
        <td style="${XL_TD}background:#ead1dc;"></td>
        <td style="${XL_TD}background:#ead1dc;"></td>
        <td style="${XL_TD}background:#ead1dc;"></td>
        <td style="${XL_TD}background:#ead1dc;"></td>
      </tr>`);
    albumSheets.filter(s => !view || view.sheets.has(s.id)).forEach(s => {
      rows.push(`
      <tr>
        <td style="${XL_TD}${s.is_attachment ? 'background:#e6f0ff;' : ''}"></td>
        <td style="${XL_TD}${s.is_attachment ? 'background:#e6f0ff;' : ''}"></td>
        <td style="${XL_TD}${s.is_attachment ? 'background:#e6f0ff;' : ''}">${s.is_attachment ? '📎 ' + esc(t('Прилагаемый документ', 'Attached document')) + ': ' : ''}${esc(t(s.name_ru, s.name_en) || '—')}${s.is_attachment && s.attachment_designation ? ' (' + esc(s.attachment_designation) + ')' : ''}</td>
        <td style="${XL_TD}${s.is_attachment ? 'background:#e6f0ff;' : ''}">${esc(s.comment||'')}</td>
        <td style="${XL_TD}${s.is_attachment ? 'background:#e6f0ff;' : ''}"></td>
        <td style="${XL_TD}${s.is_attachment ? 'background:#e6f0ff;' : ''}">${esc(s.revision||'')}</td>
        <td style="${XL_TD}${s.is_attachment ? 'background:#e6f0ff;' : ''}">${esc(sheetStatusLabel(s.status))}</td>
        <td style="${XL_TD}background:#fff2cc;">${esc(s.customer_designation||'')}</td>
        <td style="${XL_TD}background:#fff2cc;">${esc(s.customer_revision||'')}</td>
      </tr>`);
    });
  });
  return rows;
}
function buildMdrExcelHtml(forPrint = false, view = null){
  const p = project || {};
  const posList = sortedPositions();
  const groups = posList.map(pos => ({ pos, discs: disciplinesForPositionAll(pos.id) }));
  const positionRows = [];
  groups.forEach(({ pos, discs }) => {
    if (view && !view.posShown(pos)) return;
    positionRows.push(`
      <tr>
        <td style="${XL_TD}background:#d9d2e9;font-weight:700;"></td>
        <td style="${XL_TD}background:#d9d2e9;font-weight:700;">${esc(pos.position_code||'—')}</td>
        <td colspan="7" style="${XL_TD}background:#d9d2e9;font-weight:700;">${esc((pos.name_ru||pos.name_en) ? t(pos.name_ru,pos.name_en) : '')}</td>
      </tr>`);
    positionRows.push(...mdrExcelDiscSheetRows(discs, { pos: pos.id }, view));
  });

  const bodyRows = [];
  let positionRowsPlaced = false;
  sortedVolumes().forEach(v => {
    const volDiscs = v.is_positions_root ? [] : disciplinesForVolumeAll(v.id);
    if (view && !view.volShown(v)){
      // строка тома скрыта, но позиции (если они есть) всё равно нужно выставить на своё место
      if (v.is_positions_root){ bodyRows.push(...positionRows); positionRowsPlaced = true; }
      return;
    }
    bodyRows.push(`
      <tr>
        <td style="${XL_TD}background:#b4a7d6;font-weight:700;">${esc(v.number||'')}</td>
        <td style="${XL_TD}background:#b4a7d6;font-weight:700;"></td>
        <td colspan="7" style="${XL_TD}background:#b4a7d6;font-weight:700;">${esc(t(v.name_ru,v.name_en)||'')}</td>
      </tr>`);
    if (v.is_positions_root){
      bodyRows.push(...positionRows);
      positionRowsPlaced = true;
    } else if (volDiscs.length){
      bodyRows.push(...mdrExcelDiscSheetRows(volDiscs, { vol: v.id }, view));
    }
  });
  if (!positionRowsPlaced) bodyRows.push(...positionRows);

  const infoRows = `
      <tr><td colspan="9" style="font-weight:700;font-size:14px;padding:4px 6px;">${esc(t('СВОДНЫЙ РЕЕСТР ПРОЕКТНОЙ ДОКУМЕНТАЦИИ (СРПД)','MASTER DOCUMENT REGISTER (MDR)'))}</td></tr>
      <tr><td colspan="9"></td></tr>
      <tr><td style="font-weight:700;padding:2px 6px;">${esc(t('Номер договора','Contract No.'))}</td><td colspan="8" style="padding:2px 6px;">${esc(p.contract_number||'')}</td></tr>
      <tr><td style="font-weight:700;padding:2px 6px;">${esc(t('Наименование','Project Name'))}</td><td colspan="8" style="padding:2px 6px;">${esc(t(p.name_ru,p.name_en)||'')}</td></tr>
      <tr><td style="font-weight:700;padding:2px 6px;">${esc(t('Организация','Organization'))}</td><td colspan="8" style="padding:2px 6px;">${esc(t(p.company_name_ru,p.company_name_en)||'')}</td></tr>
      <tr><td style="font-weight:700;padding:2px 6px;">${esc(t('Стадия','Stage'))}</td><td colspan="8" style="padding:2px 6px;">${esc(t(p.stage_ru,p.stage_en)||'')}</td></tr>
${view ? '      <tr><td colspan="9" style="padding:2px 6px;font-style:italic;">' + esc(t('Выборка по фильтрам: ', 'Filtered view: ') + view.summary) + '</td></tr>\n' : ''}      <tr><td colspan="9"></td></tr>
`;
  const headRow = `
      <tr>
        <th style="${XL_TD}background:#f3f3f3;">${esc(t('Номер тома','Volume No.'))}</th>
        <th style="${XL_TD}background:#f3f3f3;">${esc(t('№ по ГП','Position No.'))}</th>
        <th style="${XL_TD}background:#f3f3f3;">${esc(t('Наименование документа (Обозначение)','Document Name (Notation)'))}</th>
        <th style="${XL_TD}background:#f3f3f3;">${esc(t('Примечание','Remarks'))}</th>
        <th style="${XL_TD}background:#f3f3f3;">${esc(t('Ответственный исполнитель','Responsible Person'))}</th>
        <th style="${XL_TD}background:#f3f3f3;">${esc(t('Ревизия','Revision'))}</th>
        <th style="${XL_TD}background:#f3f3f3;">${esc(t('Статус','Status'))}</th>
        <th style="${XL_TD}background:#ffe599;">${esc(t('Обозначение Hebei','Hebei Document No.'))}</th>
        <th style="${XL_TD}background:#ffe599;">${esc(t('Ревизия Hebei','Hebei Revision'))}</th>
      </tr>
`;
  if (forPrint){
    // лёгкая статичная версия для печати: без полей ввода и обработчиков, шапка столбцов
    // повторяется на каждой странице; печать из самой страницы MDR (тысячи строк с input)
    // падала с "Out of Memory"
    const colgroup = '<colgroup><col style="width:5%;"><col style="width:5%;"><col style="width:30%;"><col style="width:10%;"><col style="width:12%;"><col style="width:6%;"><col style="width:12%;"><col style="width:12%;"><col style="width:8%;"></colgroup>';
    return `<!DOCTYPE html><html><head><meta charset="UTF-8"><title>MDR</title>
    <style>
      @page{size:A3 landscape;margin:10mm;}
      body{margin:0;font-family:Arial,sans-serif;}
      table{border-collapse:collapse;width:100%;}
      table.mdr{table-layout:fixed;}
      table.mdr td,table.mdr th{word-break:break-word;overflow-wrap:anywhere;}
      thead{display:table-header-group;}
      /* шапка столбцов выше обычной строки (inline-стиль ячеек перебиваем через !important) */
      thead th{height:16mm;padding:8px 6px !important;font-size:12px !important;vertical-align:middle;}
      tr{break-inside:avoid;}
    </style></head><body>
    <table>${infoRows}</table>
    <table class="mdr">${colgroup}<thead>${headRow}</thead><tbody>${bodyRows.join('')}</tbody></table>
    <script>window.addEventListener('load', function(){ setTimeout(function(){ window.print(); }, 300); });<\/script>
  </body></html>`;
  }
  return `<!DOCTYPE html><html><head><meta charset="UTF-8"></head><body>
    <table style="border-collapse:collapse;font-family:Arial,sans-serif;">
${infoRows}${headRow}      ${bodyRows.join('')}
    </table>
  </body></html>`;
}
function printMdr(useFilters = false){
  const w = window.open('', '_blank');
  if (!w) return alert('Браузер заблокировал новое окно. Разрешите всплывающие окна для этого сайта и повторите.');
  w.document.open();
  w.document.write(buildMdrExcelHtml(true, useFilters ? mdrPrintView() : null));
  w.document.close();
}
function downloadMdrExcel(useFilters = false){
  const html = buildMdrExcelHtml(false, useFilters ? mdrPrintView() : null);
  const blob = new Blob(['﻿' + html], { type: 'application/vnd.ms-excel;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `MDR_${new Date().toISOString().slice(0,10)}${useFilters ? '_фильтр' : ''}.xls`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
function renderMdrTab(){
  const posList = sortedPositions();
  const groups = posList.map(p => ({ p, discs: disciplinesForPositionAll(p.id) }));

  const positionRows = [];
  groups.forEach(({ p, discs }) => {
    positionRows.push(`
      <tr class="mdr-pos-row" data-pos="${p.id}">
        <td><input type="text" class="text-like mPosManualNum" data-id="${p.id}" value="${esc(p.manual_number||'')}" placeholder="—" style="width:100%;"></td>
        <td>
          <button class="mdr-toggle btn-toggle-pos" data-pos="${p.id}">▼</button>
          ${esc(p.position_code || '—')}
        </td>
        <td colspan="7" style="font-weight:600;" title="Код и наименование позиции задаются во вкладке «Позиции по ГП»">
          ${(p.name_ru || p.name_en) ? esc(t(p.name_ru, p.name_en)) : '<span style="opacity:.6;">не заполнено — см. «Позиции по ГП»</span>'}
        </td>
      </tr>`);
    positionRows.push(...discSheetRowsHtml(discs, { pos: p.id }));
  });

  const bodyRows = [];
  let positionRowsPlaced = false;
  sortedVolumes().forEach(v => {
    const volDiscs = v.is_positions_root ? [] : disciplinesForVolumeAll(v.id);
    bodyRows.push(`
      <tr class="mdr-vol-row" data-volid="${v.id}" ${v.is_positions_root ? 'data-root="1"' : ''}>
        <td><input type="text" class="text-like volNumber" data-id="${v.id}" value="${esc(v.number||'')}" placeholder="№" style="width:100%;font-weight:700;"></td>
        <td>${volDiscs.length ? `<button class="mdr-toggle btn-toggle-vol" data-vol="${v.id}">▼</button>` : ''}</td>
        <td colspan="6">
          <input type="text" class="text-like volNameRu lang-ru" data-id="${v.id}" value="${esc(v.name_ru||'')}" placeholder="наименование не заполнено" style="display:block;width:100%;font-weight:700;">
          <input type="text" class="text-like volNameEn lang-en" data-id="${v.id}" value="${esc(v.name_en||'')}" placeholder="name (en)" style="display:block;width:100%;font-size:12px;">
        </td>
        <td><button class="icon-btn btn-del-volume" data-id="${v.id}" title="Удалить том">✕</button></td>
      </tr>`);
    if (v.is_positions_root){
      bodyRows.push(...positionRows);
      positionRowsPlaced = true;
    } else if (volDiscs.length){
      bodyRows.push(...discSheetRowsHtml(volDiscs, { vol: v.id }));
    }
  });
  if (!positionRowsPlaced) bodyRows.push(...positionRows); // нет тома-хозяина позиций — показываем их отдельно, ничего не теряем

  return `
  <div class="card">
    <div class="card-header">
      <span class="title"><span class="lang-ru">СВОДНЫЙ РЕЕСТР ПРОЕКТНОЙ ДОКУМЕНТАЦИИ (СРПД)</span><span class="lang-ru lang-en"> / </span><span class="lang-en">MASTER DOCUMENT REGISTER (MDR)</span></span>
      <div style="display:flex;gap:8px;">
        <button class="btn secondary small hidden" id="btnResetMdrFilters" title="Сбросить все фильтры шапки">✕ Сбросить фильтры</button>
        <button class="btn secondary small" id="btnAddMdrRow">+ Добавить том</button>
        <button class="btn secondary small" id="btnTranslateMdr">🌐 Перевести на EN</button>
        <button class="btn secondary small" id="btnExportMdr">📥 Скачать (Excel)</button>
        <button class="btn small" id="btnPrintMdr">🖨 Печать</button>
      </div>
    </div>
  </div>
  <div class="mdr-print-header">
    <table>
      <tr><td class="mph-label">${t('Номер договора','Contract No.')}</td><td>${esc(project?.contract_number||'')}</td></tr>
      <tr><td class="mph-label">${t('Наименование','Project Name')}</td><td>${esc(t(project?.name_ru, project?.name_en)||'')}</td></tr>
      <tr><td class="mph-label">${t('Организация','Organization')}</td><td>${esc(t(project?.company_name_ru, project?.company_name_en)||'')}</td></tr>
      <tr><td class="mph-label">${t('Стадия','Stage')}</td><td>${esc(t(project?.stage_ru, project?.stage_en)||'')}</td></tr>
    </table>
  </div>
  <div class="card" id="mdrPrintable" style="padding:0;">
    <table style="table-layout:fixed;">
      <colgroup>
        <col style="width:90px;"><col style="width:70px;"><col><col style="width:200px;"><col style="width:190px;"><col style="width:100px;"><col style="width:200px;"><col style="width:170px;"><col style="width:110px;">
      </colgroup>
      <thead>
        <tr>
          <th id="mdrVolHeader" style="cursor:pointer;user-select:none;" title="Клик — только тома; второй клик — всё, кроме наименований листов; третий — вернуть все строки. Работает вместе с остальными фильтрами"><span class="lang-ru">Номер тома</span><span class="lang-ru lang-en"> / </span><span class="lang-en">Volume No.</span><span id="mdrVolBadge" style="color:var(--accent);font-weight:700;"></span></th>
          <th id="mdrPosHeader" style="cursor:pointer;user-select:none;" title="Клик — выбрать позицию (фильтр работает вместе с остальными)"><span class="lang-ru">№ по ГП</span><span class="lang-ru lang-en"> / </span><span class="lang-en">Position No.</span><span id="mdrPosBadge" style="color:var(--accent);font-weight:700;"></span></th>
          <th id="mdrDesigHeader" style="cursor:pointer;user-select:none;" title="Клик — выбрать раздел или скрыть наименования листов (работает вместе с остальными фильтрами)"><span class="lang-ru">Наименование документа (Обозначение)</span><span class="lang-ru lang-en"> / </span><span class="lang-en">Document Name (Notation)</span><span id="mdrDesigBadge" style="color:var(--accent);font-weight:700;"></span></th>
          <th id="mdrNoteHeader" style="cursor:pointer;user-select:none;" title="Клик — выбрать одно или несколько примечаний (фильтр работает вместе с остальными)"><span class="lang-ru">Примечание</span><span class="lang-ru lang-en"> / </span><span class="lang-en">Remarks</span><span id="mdrNoteBadge" style="color:var(--accent);font-weight:700;"></span></th>
          <th id="mdrRespHeader" style="cursor:pointer;user-select:none;" title="Клик — выбрать исполнителя (фильтр работает вместе с остальными)"><span class="lang-ru">Ответственный исполнитель</span><span class="lang-ru lang-en"> / </span><span class="lang-en">Responsible Person</span><span id="mdrRespBadge" style="color:var(--accent);font-weight:700;"></span></th>
          <th id="mdrRevHeader" style="cursor:pointer;user-select:none;" title="Клик — ревизия по кругу: каждый клик — следующая ревизия, после последней — все (фильтр работает вместе с остальными)"><span class="lang-ru">Ревизия</span><span class="lang-ru lang-en"> / </span><span class="lang-en">Revision</span><span id="mdrRevBadge" style="color:var(--accent);font-weight:700;"></span></th>
          <th id="mdrStatusHeader" style="cursor:pointer;user-select:none;" title="Клик — выбрать статус (фильтр работает вместе с остальными)"><span class="lang-ru">Статус</span><span class="lang-ru lang-en"> / </span><span class="lang-en">Status</span><span id="mdrStatusBadge" style="color:var(--accent);font-weight:700;"></span></th>
          <th class="cust-col" title="Задаётся во вкладке «Состав разделов»"><span class="lang-ru">Обозначение Hebei</span><span class="lang-ru lang-en"> / </span><span class="lang-en">Hebei Document No.</span></th>
          <th class="cust-col" title="Задаётся во вкладке «Состав разделов»"><span class="lang-ru">Ревизия Hebei</span><span class="lang-ru lang-en"> / </span><span class="lang-en">Hebei Revision</span></th>
        </tr>
      </thead>
      <tbody>
        ${bodyRows.join('') || `<tr><td colspan="9" class="muted">Пока пусто — нажмите «+ Добавить строку»</td></tr>`}
      </tbody>
    </table>
    <datalist id="disciplineNameSuggestions">
      ${disciplineNameOptionsHtml()}
    </datalist>
  </div>`;
}

// ---------------- вкладка "Поручения" ----------------
function sortedAssignments(){
  return [...assignments].sort((a,b) => a.sort_order - b.sort_order);
}
// фильтры по столбцам (см. filter-row в renderAssignmentsTab) — состояние переживает
// перерисовку строк, сбрасывается только явно кнопкой "Сбросить фильтры"
let assignmentFilters = { text:'', basis:'', author:'', assignee:'', issuedFrom:'', deadlineTo:'', status:'', note:'' };
function filteredAssignments(){
  const f = assignmentFilters;
  return sortedAssignments().filter(a => {
    if (f.text && !(a.text||'').toLowerCase().includes(f.text.toLowerCase())) return false;
    if (f.basis && !(a.basis||'').toLowerCase().includes(f.basis.toLowerCase())) return false;
    if (f.author && a.author_id !== f.author) return false;
    if (f.assignee && !assigneesForAssignment(a.id).some(x => x.employee_id === f.assignee)) return false;
    if (f.status && a.status !== f.status) return false;
    if (f.note && !(a.note||'').toLowerCase().includes(f.note.toLowerCase())) return false;
    if (f.issuedFrom && (!a.issued_date || a.issued_date < f.issuedFrom)) return false;
    if (f.deadlineTo && (!a.deadline || a.deadline > f.deadlineTo)) return false;
    return true;
  });
}
// Автор/Исполнитель — выпадающий список из справочника сотрудников; для тех, кому
// нельзя редактировать (не ГИП/помощник ГИПа) — просто имя текстом
function employeeSelectHtml(cls, rowId, selectedId, canEdit, blankLabel){
  if (!canEdit) return esc(employeeName(selectedId));
  return `<select class="text-like ${cls}" data-id="${rowId}" style="width:100%;">
    <option value="">${esc(blankLabel)}</option>
    ${sortedEmployees().map(e => `<option value="${e.id}" ${selectedId===e.id?'selected':''}>${esc(e.full_name)}</option>`).join('')}
  </select>`;
}
// исполнители поручения — их может быть несколько (assignment_assignees), по аналогии с
// "Разделы и исполнители" (assigneesFor/discipline_assignees)
function assignmentAssigneesCellHtml(assignmentId, canEdit){
  const rows = assigneesForAssignment(assignmentId);
  if (!canEdit){
    const names = rows.map(a => employeeName(a.employee_id)).filter(Boolean);
    return names.length ? esc(names.join(', ')) : '';
  }
  return `
    ${rows.map(a => `
      <div class="assignee-row" data-aid="${a.id}" style="margin-bottom:2px;">
        <select class="text-like aAssignmentEmployee" data-id="${a.id}" style="flex:1;min-width:0;">
          <option value="">— сотрудник —</option>
          ${sortedEmployees().map(e => `<option value="${e.id}" ${a.employee_id===e.id?'selected':''}>${esc(e.full_name)}</option>`).join('')}
        </select>
        <button class="icon-btn btn-del-assignment-assignee" data-id="${a.id}" title="Убрать исполнителя">✕</button>
      </div>`).join('')}
    <button class="btn secondary small btn-add-assignment-assignee" data-id="${assignmentId}" style="margin-top:2px;">+ исполнитель</button>
  `;
}
// одна ячейка с двумя подписанными полями друг под другом (Автор/Исполнитель, Дата выдачи/Дедлайн)
function stackedFieldHtml(label, fieldHtml){
  return `<div style="margin-bottom:6px;">
    <div class="muted" style="font-size:10px;font-weight:600;text-transform:uppercase;letter-spacing:.5px;margin-bottom:2px;">${esc(label)}</div>
    ${fieldHtml}
  </div>`;
}
// большая ячейка на всю высоту строки (Поручение/Основание/Примечание) — td padding:0
// + height:1px нужны, чтобы textarea с height:100% реально дотягивался до верха и низа
// строки (иначе % высота у ячейки таблицы не считается от реальной высоты строки)
function bigTextareaCellHtml(cls, rowId, value, placeholder, canEdit){
  return `<td style="padding:0;height:1px;"><textarea class="text-like ${cls}" data-id="${rowId}" placeholder="${esc(placeholder)}" ${canEdit?'':'disabled'} rows="6" style="display:block;width:100%;height:100%;min-height:110px;box-sizing:border-box;">${esc(value||'')}</textarea></td>`;
}
function assignmentsColgroupHtml(canEdit){
  return `<colgroup>
    <col style="width:40px;"><col><col><col style="width:175px;"><col style="width:145px;">
    <col style="width:100px;"><col>
    ${canEdit ? '<col style="width:60px;">' : ''}
  </colgroup>`;
}
function renderAssignmentsFilterRow(canEdit){
  const f = assignmentFilters;
  return `
  <tr class="filter-row">
    <td></td>
    <td><input type="text" class="filter-input fText" value="${esc(f.text)}" placeholder="поиск..." style="width:100%;"></td>
    <td><input type="text" class="filter-input fBasis" value="${esc(f.basis)}" placeholder="поиск..." style="width:100%;"></td>
    <td>
      <select class="filter-input fAuthor" title="Автор — все" style="width:100%;margin-bottom:4px;">
        <option value="">— автор: все —</option>
        ${sortedEmployees().map(e => `<option value="${e.id}" ${f.author===e.id?'selected':''}>${esc(e.full_name)}</option>`).join('')}
      </select>
      <select class="filter-input fAssignee" title="Исполнитель — все" style="width:100%;">
        <option value="">— исполн.: все —</option>
        ${sortedEmployees().map(e => `<option value="${e.id}" ${f.assignee===e.id?'selected':''}>${esc(e.full_name)}</option>`).join('')}
      </select>
    </td>
    <td>
      <input type="date" class="filter-input fIssuedFrom" value="${esc(f.issuedFrom)}" title="Выдано не раньше" style="width:100%;margin-bottom:4px;">
      <input type="date" class="filter-input fDeadlineTo" value="${esc(f.deadlineTo)}" title="Дедлайн не позже" style="width:100%;">
    </td>
    <td>
      <select class="filter-input fStatus" title="Статус — все" style="width:100%;">
        <option value="">— все —</option>
        ${Object.entries(ASSIGNMENT_STATUS_LABELS).map(([k,v]) => `<option value="${k}" ${f.status===k?'selected':''}>${v.ru}</option>`).join('')}
      </select>
    </td>
    <td><input type="text" class="filter-input fNote" value="${esc(f.note)}" placeholder="поиск..." style="width:100%;"></td>
    ${canEdit ? '<td></td>' : ''}
  </tr>`;
}
function renderAssignmentsRows(){
  const fullList = sortedAssignments();
  const numberById = {};
  fullList.forEach((a, i) => { numberById[a.id] = i+1; });
  const list = filteredAssignments();
  const canEdit = isFullAccess();
  if (!list.length){
    const msg = fullList.length ? 'Ничего не найдено по заданным фильтрам' : `Поручения пока не добавлены${canEdit?' — нажмите «+ Добавить поручение»':''}`;
    return `<tr><td colspan="${canEdit?8:7}" class="muted">${msg}</td></tr>`;
  }
  const myIds = myEmployeeIds();
  return list.map(a => {
    const fullIdx = numberById[a.id] - 1;
    // моё поручение "в работе" — подсвечиваем номер строки, чтобы сразу бросалось в глаза
    const isMineInProgress = a.status === 'in_progress' && assigneesForAssignment(a.id).some(x => myIds.has(x.employee_id));
    return `
    <tr data-id="${a.id}">
      <td class="${isMineInProgress ? '' : 'muted'}" style="font-family:var(--mono);${isMineInProgress ? 'color:var(--red);font-weight:700;' : ''}">${numberById[a.id]}</td>
      ${bigTextareaCellHtml('asgText', a.id, a.text, 'текст поручения', canEdit)}
      ${bigTextareaCellHtml('asgBasis', a.id, a.basis, 'основание', canEdit)}
      <td>
        ${stackedFieldHtml('Автор', employeeSelectHtml('asgAuthor', a.id, a.author_id, canEdit, '— автор —'))}
        ${stackedFieldHtml('Исполнители', assignmentAssigneesCellHtml(a.id, canEdit))}
      </td>
      <td>
        ${stackedFieldHtml('Дата выдачи', `<input type="date" class="text-like asgIssued" data-id="${a.id}" value="${esc(a.issued_date||'')}" ${canEdit?'':'disabled'} style="width:100%;">`)}
        ${stackedFieldHtml('Дедлайн', `<input type="date" class="text-like asgDeadline" data-id="${a.id}" value="${esc(a.deadline||'')}" ${canEdit?'':'disabled'} style="width:100%;">`)}
      </td>
      <td>
        ${canEdit ? `
        <select class="text-like asgStatus" data-id="${a.id}" style="width:100%;">
          ${Object.entries(ASSIGNMENT_STATUS_LABELS).map(([k,v])=>`<option value="${k}" ${a.status===k?'selected':''}>${v.ru}</option>`).join('')}
        </select>` : `<span class="badge ${a.status}">${t(ASSIGNMENT_STATUS_LABELS[a.status].ru, ASSIGNMENT_STATUS_LABELS[a.status].en)}</span>`}
      </td>
      ${bigTextareaCellHtml('asgNote', a.id, a.note, 'примечание', canEdit)}
      ${canEdit ? `
      <td style="white-space:nowrap;">
        <button class="icon-btn btn-move-assignment" data-id="${a.id}" data-dir="up" ${fullIdx<=0?'disabled':''}>↑</button>
        <button class="icon-btn btn-move-assignment" data-id="${a.id}" data-dir="down" ${fullIdx>=fullList.length-1?'disabled':''}>↓</button>
        <button class="icon-btn btn-del-assignment" data-id="${a.id}" title="Удалить поручение">✕</button>
      </td>` : ''}
    </tr>`;
  }).join('');
}
function renderAssignmentsTab(){
  const canEdit = isFullAccess();
  return `
  <div class="card">
    <div class="card-header">
      <span class="title">Поручения</span>
      <div style="display:flex;gap:8px;">
        <button class="btn secondary small" id="btnResetAssignmentFilters">✕ Сбросить фильтры</button>
        ${canEdit ? `<button class="btn small" id="btnAddAssignment">+ Добавить поручение</button>` : ''}
      </div>
    </div>
    <div class="card-body" style="padding:0;">
      <table class="assignments-table" style="table-layout:fixed;">
        ${assignmentsColgroupHtml(canEdit)}
        <thead>
          <tr>
            <th>№</th><th>Поручение</th><th>Основание</th><th>Автор / Исполнители</th><th>Дата выдачи / Дедлайн</th>
            <th>Статус</th><th>Примечание</th>${canEdit ? '<th></th>' : ''}
          </tr>
          ${renderAssignmentsFilterRow(canEdit)}
        </thead>
        <tbody id="assignmentsBody">${renderAssignmentsRows()}</tbody>
      </table>
    </div>
  </div>`;
}
// перерисовать только строки таблицы (после смены фильтра) — не трогая сами поля фильтров,
// иначе при вводе в текстовый фильтр поле теряло бы фокус на каждый символ
function refreshAssignmentsBody(){
  document.getElementById('assignmentsBody').innerHTML = renderAssignmentsRows();
  bindAssignmentRowEvents();
  updateAssignmentsBadge();
}
// события самих строк (текст/выбор сотрудника/даты/статус/порядок/удаление) — вызывается
// и при первой отрисовке вкладки, и при каждом обновлении списка после смены фильтра
function bindAssignmentRowEvents(){
  if (!isFullAccess()) return; // у остальных все поля не редактируются — событий вешать не на что

  document.querySelectorAll('.asgText, .asgBasis, .asgNote').forEach(el => el.addEventListener('change', async () => {
    const id2 = el.dataset.id;
    const field = el.classList.contains('asgText') ? 'text' : el.classList.contains('asgBasis') ? 'basis' : 'note';
    const value = el.value.trim() || null;
    await dbWrite(sb.from('assignments').update({ [field]: value }).eq('id', id2));
    const a = assignments.find(x => x.id === id2);
    if (a) a[field] = value;
  }));

  document.querySelectorAll('.asgAuthor').forEach(el => el.addEventListener('change', async () => {
    const id2 = el.dataset.id;
    const value = el.value || null;
    await dbWrite(sb.from('assignments').update({ author_id: value }).eq('id', id2));
    const a = assignments.find(x => x.id === id2);
    if (a) a.author_id = value;
  }));

  document.querySelectorAll('.btn-add-assignment-assignee').forEach(b => b.addEventListener('click', async () => {
    await dbWrite(sb.from('assignment_assignees').insert({ assignment_id: b.dataset.id, created_by: profile.id }));
    const { data } = await sb.from('assignment_assignees').select('*').order('created_at');
    assignmentAssignees = data || [];
    refreshAssignmentsBody();
  }));

  document.querySelectorAll('.aAssignmentEmployee').forEach(el => el.addEventListener('change', async () => {
    const id2 = el.dataset.id;
    const employee_id = el.value || null;
    await dbWrite(sb.from('assignment_assignees').update({ employee_id }).eq('id', id2));
    const a = assignmentAssignees.find(x => x.id === id2);
    if (a) a.employee_id = employee_id;
    updateAssignmentsBadge();
  }));

  document.querySelectorAll('.btn-del-assignment-assignee').forEach(b => b.addEventListener('click', async () => {
    await dbWrite(sb.from('assignment_assignees').delete().eq('id', b.dataset.id));
    assignmentAssignees = assignmentAssignees.filter(x => x.id !== b.dataset.id);
    refreshAssignmentsBody();
  }));

  document.querySelectorAll('.asgIssued, .asgDeadline').forEach(el => el.addEventListener('change', async () => {
    const id2 = el.dataset.id;
    const field = el.classList.contains('asgIssued') ? 'issued_date' : 'deadline';
    const value = el.value || null;
    await dbWrite(sb.from('assignments').update({ [field]: value }).eq('id', id2));
    const a = assignments.find(x => x.id === id2);
    if (a) a[field] = value;
  }));

  document.querySelectorAll('.asgStatus').forEach(el => el.addEventListener('change', async () => {
    const id2 = el.dataset.id;
    const status = el.value;
    await dbWrite(sb.from('assignments').update({ status }).eq('id', id2));
    const a = assignments.find(x => x.id === id2);
    if (a) a.status = status;
    updateAssignmentsBadge();
  }));

  document.querySelectorAll('.btn-move-assignment').forEach(b => b.addEventListener('click', async () => {
    const list = sortedAssignments();
    const idx = list.findIndex(x => x.id === b.dataset.id);
    const swapIdx = b.dataset.dir === 'up' ? idx - 1 : idx + 1;
    if (idx < 0 || swapIdx < 0 || swapIdx >= list.length) return;
    const reordered = [...list];
    [reordered[idx], reordered[swapIdx]] = [reordered[swapIdx], reordered[idx]];
    await Promise.all(reordered.map((row, i) => dbWrite(sb.from('assignments').update({ sort_order: i }).eq('id', row.id))));
    const { data } = await sb.from('assignments').select('*').order('sort_order');
    assignments = data || [];
    refreshAssignmentsBody();
  }));

  document.querySelectorAll('.btn-del-assignment').forEach(b => b.addEventListener('click', async () => {
    if (!confirm('Удалить поручение?')) return;
    await dbWrite(sb.from('assignments').delete().eq('id', b.dataset.id));
    assignments = assignments.filter(x => x.id !== b.dataset.id);
    assignmentAssignees = assignmentAssignees.filter(x => x.assignment_id !== b.dataset.id);
    refreshAssignmentsBody();
  }));
}

// ---------------- вкладка "Пользователи" (ГИП) ----------------
// справочник всех сотрудников (Имя/Email/Роль) — задаётся здесь, независимо от того,
// зарегистрировался ли человек уже в системе. Исполнители на разделы (вкладка "Проект" →
// "Разделы и исполнители") выбираются по имени из этого же списка. Роль, выбранная здесь —
// та, что сотрудник получит при первой регистрации по этому email (см. handle_new_user в
// схеме БД); если он уже зарегистрирован — роль применяется сразу же (обновляется profiles)
function codesByEmployee(){
  const map = {};
  disciplineAssignees.forEach(a => {
    if (!a.employee_id) return;
    const d = disciplines.find(x => x.id === a.discipline_id);
    const code = d ? (d.code || t(d.name_ru, d.name_en) || '—') : '—';
    if (!map[a.employee_id]) map[a.employee_id] = new Set();
    map[a.employee_id].add(code);
  });
  return map;
}
// сколько разделов (альбомов) и листов заполнено у каждого сотрудника: считаем альбомы, где он
// ответственный (колонка "Ответственный исполнитель" в MDR), и листы в них; альбомы без листов не учитываются
function filledStatsByEmployeeName(){
  const sheetsByPd = new Map();
  sheets.forEach(s => sheetsByPd.set(s.position_discipline_id, (sheetsByPd.get(s.position_discipline_id) || 0) + 1));
  const stats = new Map(); // имя (lowercase) → { albums, sheets }
  positionDisciplines.forEach(pd => {
    const n = sheetsByPd.get(pd.id) || 0;
    if (!n) return;
    const d = disciplines.find(x => x.code === pd.discipline_code);
    const name = resolvedResponsibleName(pd, d).trim().toLowerCase();
    if (!name) return;
    const st = stats.get(name) || { albums: 0, sheets: 0 };
    st.albums += 1; st.sheets += n;
    stats.set(name, st);
  });
  return stats;
}
// Раскрыты ли сворачиваемые разделы «Инженеры» / «Наблюдатели». Хранится вне разметки: вкладка
// перерисовывается целиком после каждой правки (имя, роль, добавление), и без этого раздел
// сам бы захлопывался прямо под руками
let usersSectionOpen = { engineer: true, viewer: false };

// в какой блок вкладки попадает сотрудник: руководство (админ/ГИП/помощник) — основной список,
// инженеры и наблюдатели — свои сворачиваемые разделы (неизвестную роль считаем инженером,
// как и раньше в sortedEmployeesByRole)
function usersGroupOf(e){
  if (isAdminEmail(e.email)) return 'staff';
  if (e.role === 'gip' || e.role === 'gip_assistant') return 'staff';
  return e.role === 'viewer' ? 'viewer' : 'engineer';
}
function userRowHtml(e, codes, filled){
  const registered = allProfiles.some(p => (p.email||'').toLowerCase() === (e.email||'').toLowerCase());
  const empCodes = [...(codes[e.id] || [])];
  const isAdmin = isAdminEmail(e.email);
  const st = filled.get((e.full_name || '').trim().toLowerCase());
  return `
  <tr data-id="${e.id}">
    <td>
      <input type="text" class="text-like eName" data-id="${e.id}" value="${esc(e.full_name||'')}" placeholder="ФИО" style="width:100%;">
      <select class="eGender" data-id="${e.id}" title="Пол — только чтобы раскрасить иконку в списке чата" style="width:auto;font-size:11px;margin-top:2px;">
        <option value="" ${!e.gender ? 'selected' : ''}>Пол: —</option>
        <option value="m" ${e.gender === 'm' ? 'selected' : ''}>Пол: М</option>
        <option value="f" ${e.gender === 'f' ? 'selected' : ''}>Пол: Ж</option>
      </select>
    </td>
    <td><input type="email" class="text-like eEmail" data-id="${e.id}" value="${esc(e.email||'')}" placeholder="email" style="width:100%;"></td>
    <td class="muted" style="font-size:12px;">${empCodes.length ? esc(empCodes.join(', ')) : ''}</td>
    <td>
      ${isAdmin
        ? `<span style="color:var(--accent);font-weight:700;" title="Закреплённый администратор — роль нельзя изменить">Администратор</span>`
        : `<select class="eRole" data-id="${e.id}">
            ${Object.entries(ROLE_LABELS).map(([k,v]) => `<option value="${k}" ${e.role===k?'selected':''}>${v}</option>`).join('')}
          </select>`}
      ${!registered ? `<div class="muted" style="font-size:11px;margin-top:2px;">ещё не зарегистрирован</div>` : ''}
    </td>
    <td style="font-size:12px;">${st ? `<b>${st.albums}</b> / <b>${st.sheets}</b>` : '<span class="muted">—</span>'}</td>
    <td>${isAdmin ? '' : `<button class="icon-btn btn-del-employee" data-id="${e.id}" title="Удалить сотрудника">✕</button>`}</td>
  </tr>`;
}
function usersTableHtml(list, codes, filled, emptyText){
  return `
  <table style="table-layout:fixed;">
    <colgroup><col><col style="width:240px;"><col style="width:160px;"><col style="width:180px;"><col style="width:150px;"><col style="width:44px;"></colgroup>
    <tr><th>Имя</th><th>Email</th><th>Разделы</th><th>Роль</th><th title="Сколько разделов (альбомов) и листов заполнено в «Составе разделов» там, где сотрудник ответственный. Разделы без листов не учитываются">Заполнено (разд. / листов)</th><th></th></tr>
    ${list.map(e => userRowHtml(e, codes, filled)).join('') || `<tr><td colspan="6" class="muted">${emptyText}</td></tr>`}
  </table>`;
}
// сворачиваемая карточка-раздел (инженеры / наблюдатели): в заголовке — число людей в разделе
function usersCollapsibleCardHtml(key, title, list, codes, filled, emptyText){
  return `
  <div class="card">
    <details class="users-section" data-key="${key}" ${usersSectionOpen[key] ? 'open' : ''}>
      <summary class="card-header">
        <span class="title"><span class="details-arrow">▶</span>${esc(title)} <span class="muted" style="font-weight:400;">(${list.length})</span></span>
      </summary>
      <div class="card-body" style="padding:0;">${usersTableHtml(list, codes, filled, emptyText)}</div>
    </details>
  </div>`;
}
function renderUsersTab(){
  const list = sortedEmployeesByRole();
  const codes = codesByEmployee();
  const filled = filledStatsByEmployeeName();
  const staff = list.filter(e => usersGroupOf(e) === 'staff');
  const engineers = list.filter(e => usersGroupOf(e) === 'engineer');
  const viewers = list.filter(e => usersGroupOf(e) === 'viewer');
  return `
  <div class="card">
    <div class="card-header">
      <span class="title">Пользователи</span>
      <button class="btn small" id="btnAddEmployee" title="Нажмите и выберите роль нового сотрудника">+ Добавить сотрудника ▾</button>
    </div>
    <div class="card-body" style="padding:0;">
      ${usersTableHtml(staff, codes, filled, 'Руководства в списке нет — нажмите «+ Добавить сотрудника»')}
      <p class="muted" style="padding:12px 16px;font-size:12px;">
        Здесь — администратор, ГИП и помощники ГИПа. Инженеры и наблюдатели — в сворачиваемых
        разделах ниже. Исполнителей на конкретные разделы назначают во вкладке «Проект» —
        «Разделы и исполнители», выбирая имя из этого списка.
      </p>
    </div>
  </div>
  ${usersCollapsibleCardHtml('engineer', 'Инженеры', engineers, codes, filled, 'Инженеров пока нет — нажмите «+ Добавить сотрудника» и выберите роль «Инженер»')}
  ${usersCollapsibleCardHtml('viewer', 'Наблюдатели', viewers, codes, filled, 'Наблюдателей пока нет — нажмите «+ Добавить сотрудника» и выберите роль «Наблюдатель»')}`;
}
// новый сотрудник с выбранной ролью; раздел, куда он попадает, раскрываем — иначе его не видно
async function addEmployeeWithRole(role){
  const tempEmail = `new-${Date.now().toString(36)}${Math.floor(Math.random()*1000)}@example.invalid`;
  await dbWrite(sb.from('employees').insert({ full_name: 'Новый сотрудник', email: tempEmail, role, created_by: profile.id }));
  const { data } = await sb.from('employees').select('*').order('full_name');
  employees = data || [];
  if (role in usersSectionOpen) usersSectionOpen[role] = true;
  renderTab(activeTab);
}

// ---------------- вкладка "Статистика" (ГИП, помощник ГИПа, администратор) ----------------
// Считает всё по данным, загруженным в память при открытии страницы, — поэтому есть кнопка
// "Обновить" (перечитывает базу): пока вкладка открыта, другие пользователи могли что-то поменять
function computeStats(){
  const realDisciplines = disciplines.filter(d => !d.is_header); // заголовки групп — не разделы
  const albumsInPositions = positionDisciplines.filter(pd => pd.position_id).length;
  const albumsInVolumes = positionDisciplines.filter(pd => pd.volume_id).length;

  // листы по статусам; статус вне известного набора (напр. БД ещё без последней миграции) — в "Прочие"
  const statusKeys = Object.keys(STATUS_LABELS);
  const sheetsByStatus = Object.fromEntries(statusKeys.map(k => [k, 0]));
  let sheetsOtherStatus = 0;
  const statusesByAlbum = new Map(); // pd.id → Set статусов его листов
  // «прилагаемые документы» альбома хранятся в той же таблице sheets (is_attachment) — но это не
  // листы: в счётчик листов и в статусы не входят, считаются отдельно
  const regularSheets = sheets.filter(s => !s.is_attachment);
  const attachmentsCount = sheets.length - regularSheets.length;
  regularSheets.forEach(s => {
    if (s.status in sheetsByStatus) sheetsByStatus[s.status] += 1; else sheetsOtherStatus += 1;
    if (!statusesByAlbum.has(s.position_discipline_id)) statusesByAlbum.set(s.position_discipline_id, new Set());
    statusesByAlbum.get(s.position_discipline_id).add(s.status);
  });

  // статус альбома = общий статус всех его листов; у альбома своего статуса в базе нет
  const albumsByStatus = Object.fromEntries(statusKeys.map(k => [k, 0]));
  let albumsNoSheets = 0, albumsMixed = 0, albumsOtherStatus = 0;
  positionDisciplines.forEach(pd => {
    const set = statusesByAlbum.get(pd.id);
    if (!set || !set.size) albumsNoSheets += 1;
    else if (set.size > 1) albumsMixed += 1;
    else { const st = [...set][0]; if (st in albumsByStatus) albumsByStatus[st] += 1; else albumsOtherStatus += 1; }
  });

  // пользователи: справочник сотрудников + зарегистрированные, которых в справочнике нет
  const emailKey = (e) => (e || '').trim().toLowerCase();
  const profileEmails = new Set(allProfiles.map(p => emailKey(p.email)));
  const rosterEmails = new Set(employees.map(e => emailKey(e.email)));
  const people = [
    ...employees.map(e => ({ role: isAdminEmail(e.email) ? 'admin' : e.role, registered: profileEmails.has(emailKey(e.email)) })),
    ...allProfiles.filter(p => !rosterEmails.has(emailKey(p.email)))
      .map(p => ({ role: isAdminEmail(p.email) ? 'admin' : p.role, registered: true, outsideRoster: true })),
  ];
  const usersByRole = { admin: 0, gip: 0, gip_assistant: 0, engineer: 0, viewer: 0 };
  people.forEach(u => { if (u.role in usersByRole) usersByRole[u.role] += 1; else usersByRole.engineer += 1; });

  return {
    volumes: volumes.length, positions: positions.length, disciplines: realDisciplines.length,
    albums: positionDisciplines.length, albumsInPositions, albumsInVolumes, sheets: regularSheets.length, attachments: attachmentsCount,
    sheetsByStatus, sheetsOtherStatus, albumsByStatus, albumsNoSheets, albumsMixed, albumsOtherStatus,
    usersTotal: people.length, usersByRole,
    usersRegistered: people.filter(u => u.registered).length,
    usersNotRegistered: people.filter(u => !u.registered).length,
    usersOutsideRoster: people.filter(u => u.outsideRoster).length,
  };
}
function renderStatsTab(){
  const s = computeStats();
  const card = (num, label, sub) => `
    <div class="stat-card" ${num === 0 ? 'style="opacity:.55;"' : ''}>
      <div class="num">${num}</div>
      <div class="label">${esc(label)}</div>
      ${sub ? `<div class="muted" style="font-size:11px;margin-top:2px;">${esc(sub)}</div>` : ''}
    </div>`;
  const pct = (n, total) => total ? Math.round(n / total * 100) + '%' : '';
  const statusLabel = (k) => { const l = STATUS_LABELS[k]; return t(l.ru, l.en); };
  const statusKeys = Object.keys(STATUS_LABELS);

  return `
  <div style="display:flex;justify-content:flex-end;margin-bottom:12px;">
    <button class="btn secondary small" id="btnRefreshStats" title="Перечитать данные из базы — другие пользователи могли внести изменения с момента открытия страницы">↻ Обновить данные</button>
  </div>

  <div class="card">
    <div class="card-header"><span class="title">Структура проекта</span></div>
    <div class="card-body"><div class="stat-grid">
      ${card(s.volumes, 'Томов')}
      ${card(s.positions, 'Позиций по ГП')}
      ${card(s.disciplines, 'Разделов', 'справочник «Разделы и исполнители»')}
      ${card(s.albums, 'Альбомов', 'всего')}
      ${card(s.albumsInPositions, 'Альбомов в позициях')}
      ${card(s.albumsInVolumes, 'Альбомов в отдельных томах')}
      ${card(s.sheets, 'Листов', 'во всех альбомах')}
      ${card(s.attachments, 'Прилагаемых документов', 'не входят в листы и статусы')}
    </div></div>
  </div>

  <div class="card">
    <div class="card-header"><span class="title">Листы по статусам</span></div>
    <div class="card-body"><div class="stat-grid">
      ${statusKeys.map(k => card(s.sheetsByStatus[k], statusLabel(k), pct(s.sheetsByStatus[k], s.sheets))).join('')}
      ${s.sheetsOtherStatus ? card(s.sheetsOtherStatus, 'Прочие статусы', pct(s.sheetsOtherStatus, s.sheets)) : ''}
    </div></div>
  </div>

  <div class="card">
    <div class="card-header"><span class="title">Альбомы по статусам</span></div>
    <div class="card-body">
      <div class="stat-grid">
        ${card(s.albumsNoSheets, 'Без листов', pct(s.albumsNoSheets, s.albums))}
        ${statusKeys.map(k => card(s.albumsByStatus[k], statusLabel(k), pct(s.albumsByStatus[k], s.albums))).join('')}
        ${card(s.albumsMixed, 'Разные статусы', pct(s.albumsMixed, s.albums))}
        ${s.albumsOtherStatus ? card(s.albumsOtherStatus, 'Прочие статусы', pct(s.albumsOtherStatus, s.albums)) : ''}
      </div>
      <p class="muted" style="font-size:12px;margin:12px 0 0;">
        У альбома нет собственного статуса — статусы ставятся листам. Статус альбома здесь — общий статус
        всех его листов; «Разные статусы» — если у листов альбома статусы отличаются.
      </p>
    </div>
  </div>

  <div class="card">
    <div class="card-header"><span class="title">Пользователи</span></div>
    <div class="card-body">
      <div class="stat-grid">
        ${card(s.usersTotal, 'Всего пользователей')}
        ${card(s.usersByRole.admin, 'Администратор')}
        ${card(s.usersByRole.gip, ROLE_LABELS.gip)}
        ${card(s.usersByRole.gip_assistant, ROLE_LABELS.gip_assistant)}
        ${card(s.usersByRole.engineer, ROLE_LABELS.engineer)}
        ${card(s.usersByRole.viewer, ROLE_LABELS.viewer)}
        ${card(s.usersRegistered, 'Зарегистрированы', pct(s.usersRegistered, s.usersTotal))}
        ${card(s.usersNotRegistered, 'Ещё не зарегистрированы', pct(s.usersNotRegistered, s.usersTotal))}
      </div>
      ${s.usersOutsideRoster ? `<p class="muted" style="font-size:12px;margin:12px 0 0;">Из них ${s.usersOutsideRoster} зарегистрированы, но не внесены в список во вкладке «Пользователи».</p>` : ''}
    </div>
  </div>`;
}

// ---------------- вкладка «Материалы» ----------------
// Раздача программ сотрудникам из списка «Пользователи» (см. migration_040_materials.sql).
// Файл лежит в ПРИВАТНОМ бакете Storage и скачивается по короткой подписанной ссылке — доступ
// проверяет база (can_use_materials), а не эта страница. Ключ активации выдаёт Edge Function
// issue-activation (supabase/functions/issue-activation): она проверяет, что человек есть в списке.
const MATERIALS_BUCKET = 'materials';
const MACHINE_ID_RE = /^[0-9A-F]{4}(-[0-9A-F]{4}){3}$/;
let materialsState = { loaded:false, loading:false, error:null, items:[], acts:[], editing:null, busy:null, issued:null, message:null };

function materialsFmtDate(iso){
  const d = new Date(iso);
  return isNaN(d) ? '' : d.toLocaleString('ru-RU', { day:'2-digit', month:'2-digit', year:'numeric', hour:'2-digit', minute:'2-digit' });
}
function materialsCopy(text){
  const fallback = () => {
    const ta = document.createElement('textarea');
    ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); } finally { ta.remove(); }
  };
  if (navigator.clipboard?.writeText) return navigator.clipboard.writeText(text).catch(fallback);
  fallback();
  return Promise.resolve();
}
// ответ Edge Function с кодом ≠ 2xx приходит как FunctionsHttpError — текст причины лежит в теле ответа
async function materialsInvokeError(error){
  try {
    const j = await error.context.json();
    if (j?.error) return j.error;
  } catch (e) {}
  if (error.context?.status === 404) return 'Сервис активации ещё не подключён (Edge Function issue-activation не развёрнута). Сообщите администратору.';
  return error.message || 'Не удалось получить ключ';
}

async function loadMaterials(){
  materialsState.loading = true;
  const [m, a] = await Promise.all([
    sb.from('materials').select('*').order('title'),
    sb.from('app_activations').select('*').order('created_at', { ascending: false }),
  ]);
  const err = m.error || a.error;
  materialsState.loading = false;
  if (err){
    const notMigrated = err.code === 'PGRST205' || err.code === '42P01' || /schema cache|does not exist/i.test(err.message || '');
    materialsState.error = notMigrated
      ? 'Раздел «Материалы» ещё не подключён к базе (не выполнена миграция 040). Сообщите администратору.'
      : 'Не удалось загрузить: ' + err.message;
    materialsState.items = []; materialsState.acts = [];
  } else {
    materialsState.error = null;
    materialsState.items = m.data || [];
    materialsState.acts = a.data || [];
    materialsState.loaded = true;
  }
}

function renderMaterialsTab(){
  return `<div id="materialsRoot">${materialsHtml()}</div>`;
}

function materialsHtml(){
  const st = materialsState;
  if (st.error) return `<div class="card"><div class="card-body"><p style="margin:0;color:var(--red);">${esc(st.error)}</p></div></div>`;
  if (!st.loaded) return `<div class="card"><div class="card-body"><p class="muted" style="margin:0;">Загрузка…</p></div></div>`;
  if (!st.items.length){
    return `<div class="card"><div class="card-body"><p class="muted" style="margin:0;">Материалов пока нет. Если вы ожидали их увидеть — вашего email нет в списке во вкладке «Пользователи» (доступ только для сотрудников из этого списка).</p></div></div>`;
  }
  const editor = isFullAccess();
  const myEmail = (profile.email || '').trim().toLowerCase();
  return (st.message ? `<div class="card"><div class="card-body"><p style="margin:0;">${esc(st.message)}</p></div></div>` : '')
    + st.items.map(it => {
    const k = esc(it.key);
    const acts = st.acts.filter(x => x.material_key === it.key);
    const mine = acts.filter(x => (x.user_email || '').toLowerCase() === myEmail);
    const editing = st.editing === it.key;
    const issued = st.issued && st.issued.material_key === it.key ? st.issued : null;
    const busy = st.busy === it.key;
    return `
    <div class="card" data-material="${k}">
      <div class="card-header"><span class="title">${esc(it.title)}</span>${it.version ? `<span class="muted" style="font-size:12px;">версия ${esc(it.version)}</span>` : ''}</div>
      <div class="card-body">
        ${editing
          ? `<textarea class="mat-desc" rows="10" style="width:100%;box-sizing:border-box;">${esc(it.description)}</textarea>
             <div style="margin-top:8px;display:flex;gap:8px;"><button class="btn small" data-act="save-desc">Сохранить описание</button><button class="btn secondary small" data-act="cancel-desc">Отмена</button></div>`
          : `<div style="white-space:pre-wrap;line-height:1.5;">${esc(it.description) || '<span class="muted">Описание не заполнено</span>'}</div>
             ${editor ? `<div style="margin-top:8px;"><button class="btn secondary small" data-act="edit-desc">Изменить описание</button></div>` : ''}`}
        <div style="margin-top:16px;">
          <button class="btn" data-act="download" ${it.file_path && !busy ? '' : 'disabled'}>⬇ Скачать приложение</button>
          ${it.file_path ? '' : `<span class="muted" style="font-size:12px;margin-left:8px;">файл ещё не загружен${editor ? ' — загрузите ниже' : ''}</span>`}
        </div>
        ${editor ? `
        <div style="margin-top:14px;padding-top:12px;border-top:1px solid var(--border);">
          <div class="muted" style="font-size:12px;margin-bottom:6px;">Загрузить новую версию (ZIP с программой, уже со встроенной проверкой активации)</div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
            <input type="text" class="mat-version" placeholder="Версия, напр. 1.4" value="${esc(it.version)}" style="width:130px;">
            <input type="file" class="mat-file" accept=".zip">
            <button class="btn secondary small" data-act="upload" ${busy ? 'disabled' : ''}>${busy ? 'Загружаю…' : 'Загрузить'}</button>
          </div>
        </div>` : ''}
      </div>
    </div>

    <div class="card" data-material="${k}">
      <div class="card-header"><span class="title">Активация</span></div>
      <div class="card-body">
        <ol style="margin:0 0 12px;padding-left:20px;line-height:1.6;">
          <li>Скачайте программу и установите её.</li>
          <li>При первом запуске она покажет «Код компьютера» (вид <b>XXXX-XXXX-XXXX-XXXX</b>) — скопируйте его.</li>
          <li>Вставьте код ниже и нажмите «Получить ключ». Сайт проверит, что вы есть в списке пользователей, и выдаст ключ.</li>
          <li>Вставьте ключ в окно активации программы. Ключ привязан к этому компьютеру и действует бессрочно.</li>
        </ol>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <input type="text" class="mat-machine" placeholder="Код компьютера: XXXX-XXXX-XXXX-XXXX" maxlength="19" style="width:280px;font-family:monospace;" autocomplete="off">
          <button class="btn" data-act="issue" ${busy ? 'disabled' : ''}>Получить ключ</button>
        </div>
        ${issued ? `
        <div style="margin-top:12px;">
          <div class="muted" style="font-size:12px;margin-bottom:4px;">Ключ для компьютера ${esc(issued.machine_id)}${issued.reused ? ' (выдан ранее)' : ''}:</div>
          <textarea class="mat-key" rows="3" readonly style="width:100%;box-sizing:border-box;font-family:monospace;font-size:12px;">${esc(issued.activation_key)}</textarea>
          <div style="margin-top:6px;"><button class="btn secondary small" data-act="copy-key">Копировать ключ</button></div>
        </div>` : ''}
        ${mine.length ? `
        <div style="margin-top:16px;">
          <div class="muted" style="font-size:12px;margin-bottom:4px;">Мои активации (${mine.length} из 3 возможных компьютеров)</div>
          <table style="width:100%;"><tbody>
            ${mine.map(x => `<tr><td style="font-family:monospace;">${esc(x.machine_id)}</td><td>${esc(materialsFmtDate(x.created_at))}</td><td style="text-align:right;"><button class="btn secondary small" data-act="show-key" data-id="${esc(x.id)}">Показать ключ</button></td></tr>`).join('')}
          </tbody></table>
        </div>` : ''}
        ${editor ? `
        <div style="margin-top:16px;padding-top:12px;border-top:1px solid var(--border);">
          <div class="muted" style="font-size:12px;margin-bottom:4px;">Все активации (${acts.length}). Удаление освобождает сотруднику место под новый компьютер, но уже выданный ключ на старом компьютере продолжит работать.</div>
          ${acts.length ? `<table style="width:100%;"><tbody>
            ${acts.map(x => `<tr><td>${esc(x.user_email)}</td><td style="font-family:monospace;">${esc(x.machine_id)}</td><td>${esc(materialsFmtDate(x.created_at))}</td><td style="text-align:right;"><button class="btn secondary small" data-act="del-act" data-id="${esc(x.id)}">Удалить</button></td></tr>`).join('')}
          </tbody></table>` : '<span class="muted">Пока никто не активировал.</span>'}
        </div>` : ''}
      </div>
    </div>`;
  }).join('');
}

function materialsPaint(){
  const root = document.getElementById('materialsRoot');
  if (!root || activeTab !== 'materials') return; // пока грузилось, пользователь ушёл на другую вкладку
  root.innerHTML = materialsHtml();
}

function bindMaterialsEvents(){
  const root = document.getElementById('materialsRoot');
  if (!root) return;
  if (!materialsState.loaded && !materialsState.loading) loadMaterials().then(materialsPaint);
  root.addEventListener('click', async (ev) => {
    const btn = ev.target.closest('[data-act]');
    if (!btn || btn.disabled) return;
    const card = btn.closest('[data-material]');
    const key = card?.dataset.material;
    const item = materialsState.items.find(x => x.key === key);
    if (!item) return;
    const act = btn.dataset.act;
    const st = materialsState;
    try {
      if (act === 'edit-desc'){ st.editing = key; materialsPaint(); }
      else if (act === 'cancel-desc'){ st.editing = null; materialsPaint(); }
      else if (act === 'save-desc'){
        const description = card.querySelector('.mat-desc').value;
        await dbWrite(sb.from('materials').update({ description, updated_by: profile.id, updated_at: new Date().toISOString() }).eq('key', key));
        item.description = description; st.editing = null; materialsPaint();
      }
      else if (act === 'download'){
        const ext = (item.file_path.match(/\.[A-Za-z0-9]+$/) || ['.zip'])[0];
        const { data, error } = await sb.storage.from(MATERIALS_BUCKET).createSignedUrl(item.file_path, 120, { download: `${item.title.replace(/[^\wА-Яа-яЁё.-]+/g, '_')}-${item.version || ''}${ext}` });
        if (error) throw new Error(error.message);
        const a = document.createElement('a');
        a.href = data.signedUrl; document.body.appendChild(a); a.click(); a.remove();
      }
      else if (act === 'upload'){
        const file = card.querySelector('.mat-file').files[0];
        const version = card.querySelector('.mat-version').value.trim();
        if (!file){ alert('Выберите файл (ZIP).'); return; }
        if (!version){ alert('Укажите версию.'); return; }
        st.busy = key; materialsPaint();
        // в ключах Storage кириллица не допускается — имя файла делаем латинским
        const path = `${key}/${key}-${version.replace(/[^\w.-]+/g, '_')}.zip`;
        const up = await sb.storage.from(MATERIALS_BUCKET).upload(path, file, { upsert: true, contentType: 'application/zip' });
        if (up.error) throw new Error(up.error.message);
        await dbWrite(sb.from('materials').update({ file_path: path, version, updated_by: profile.id, updated_at: new Date().toISOString() }).eq('key', key));
        if (item.file_path && item.file_path !== path) await sb.storage.from(MATERIALS_BUCKET).remove([item.file_path]);
        item.file_path = path; item.version = version; st.message = 'Файл загружен.';
      }
      else if (act === 'issue'){
        const machineId = card.querySelector('.mat-machine').value.trim().toUpperCase();
        if (!MACHINE_ID_RE.test(machineId)){ alert('Код компьютера должен выглядеть как XXXX-XXXX-XXXX-XXXX (цифры 0–9 и буквы A–F). Скопируйте его из программы.'); return; }
        st.busy = key; materialsPaint();
        const { data, error } = await sb.functions.invoke('issue-activation', { body: { material_key: key, machine_id: machineId } });
        if (error) throw new Error(await materialsInvokeError(error));
        st.issued = { ...data, material_key: key };
        await loadMaterials();
      }
      else if (act === 'copy-key'){
        await materialsCopy(st.issued.activation_key);
        btn.textContent = 'Скопировано ✓';
      }
      else if (act === 'show-key'){
        const row = st.acts.find(x => x.id === btn.dataset.id);
        if (row) st.issued = { material_key: key, machine_id: row.machine_id, activation_key: row.activation_key, reused: false };
        materialsPaint();
      }
      else if (act === 'del-act'){
        const row = st.acts.find(x => x.id === btn.dataset.id);
        if (!row || !confirm(`Удалить активацию ${row.user_email} (компьютер ${row.machine_id})?\nСотрудник сможет активировать новый компьютер; ключ на этом компьютере продолжит работать.`)) return;
        await dbWrite(sb.from('app_activations').delete().eq('id', row.id));
        st.acts = st.acts.filter(x => x.id !== row.id);
        materialsPaint();
      }
    } catch (e) {
      if (st.busy === key) st.busy = null;
      alert('Ошибка: ' + (e.message || e));
    } finally {
      if (st.busy === key){ st.busy = null; }
      if (act === 'upload' || act === 'issue') materialsPaint();
    }
  });
}

// ---------------- события форм ----------------
function bindTabEvents(id){
  if (id === 'project'){
    document.getElementById('btnSaveProject').addEventListener('click', async () => {
      const payload = {
        contract_number: document.getElementById('pContract').value.trim(),
        name_ru: document.getElementById('pNameRu').value.trim(),
        name_en: document.getElementById('pNameEn').value.trim(),
        updated_by: profile.id,
        updated_at: new Date().toISOString(),
      };
      if (project) await dbWrite(sb.from('projects').update(payload).eq('id', project.id));
      else await dbWrite(sb.from('projects').insert(payload));
      await loadAll(); switchTab('project');
    });

    document.getElementById('btnSaveProjectTitul').addEventListener('click', async () => {
      if (!project) return alert('Сначала сохраните шапку проекта (номер договора и наименование) — реквизиты титула привязаны к проекту.');
      const payload = {
        company_name_ru: document.getElementById('pCompanyRu').value.trim() || null,
        company_name_en: document.getElementById('pCompanyEn').value.trim() || null,
        license_number: document.getElementById('pLicense').value.trim() || null,
        director_name_ru: document.getElementById('pDirectorRu').value.trim() || null,
        director_name_en: document.getElementById('pDirectorEn').value.trim() || null,
        gip_name_ru: document.getElementById('pGipRu').value.trim() || null,
        gip_name_en: document.getElementById('pGipEn').value.trim() || null,
        city_ru: document.getElementById('pCityRu').value.trim() || null,
        city_en: document.getElementById('pCityEn').value.trim() || null,
        stage_ru: document.getElementById('pStageRu').value.trim() || null,
        stage_en: document.getElementById('pStageEn').value.trim() || null,
        contract_year: document.getElementById('pContractYear').value.trim() || null,
        updated_by: profile.id,
        updated_at: new Date().toISOString(),
      };
      await dbWrite(sb.from('projects').update(payload).eq('id', project.id));
      await loadAll(); switchTab('project');
    });

    document.getElementById('btnAddDiscipline').addEventListener('click', async () => {
      if (!project) return alert('Сначала сохраните шапку проекта');
      // по умолчанию — следующий по порядку номер (1, 2, 3...), пользователь может заменить на любое число
      const nums = disciplines.map(d => parseFloat(d.volume_number)).filter(n => !isNaN(n));
      const nextNumber = nums.length ? Math.max(...nums) + 1 : 1;
      await dbWrite(sb.from('disciplines').insert({
        project_id: project.id,
        volume_number: String(nextNumber),
        code: null,
        name_ru: null,
        name_en: null,
        created_by: profile.id,
      }));
      await loadAll(); switchTab('project');
    });

    document.getElementById('btnAddDisciplineHeader').addEventListener('click', async () => {
      if (!project) return alert('Сначала сохраните шапку проекта');
      const nums = disciplines.map(d => parseFloat(d.volume_number)).filter(n => !isNaN(n));
      const nextNumber = nums.length ? Math.max(...nums) + 1 : 1;
      await dbWrite(sb.from('disciplines').insert({
        project_id: project.id,
        volume_number: String(nextNumber),
        is_header: true,
        name_ru: 'Новый заголовок',
        created_by: profile.id,
      }));
      await loadAll(); switchTab('project');
    });

    document.querySelectorAll('.btn-toggle-disc-group').forEach(b => b.addEventListener('click', () => {
      const id = b.dataset.id;
      if (collapsedDisciplineGroups.has(id)) collapsedDisciplineGroups.delete(id);
      else collapsedDisciplineGroups.add(id);
      document.getElementById('tabContent').innerHTML = renderProjectTab();
      bindTabEvents('project');
    }));

    // клик по шапке карточки "Разделы и исполнители" — свернуть все группы, повторный — развернуть все
    const discCardHeader = document.getElementById('discCardHeader');
    if (discCardHeader) discCardHeader.addEventListener('click', (e) => {
      if (e.target.closest('button')) return; // кнопки "+ Заголовок" / "+ Добавить раздел" — своё действие
      const headerIds = disciplines.filter(d => d.is_header).map(d => d.id);
      if (!headerIds.length) return;
      const allCollapsed = headerIds.every(id => collapsedDisciplineGroups.has(id));
      if (allCollapsed) collapsedDisciplineGroups.clear();
      else headerIds.forEach(id => collapsedDisciplineGroups.add(id));
      document.getElementById('tabContent').innerHTML = renderProjectTab();
      bindTabEvents('project');
    });

    document.querySelectorAll('.hNameRu, .hNameEn').forEach(el => el.addEventListener('change', async () => {
      const id = el.dataset.id;
      const name_ru = document.querySelector(`.hNameRu[data-id="${id}"]`).value.trim();
      const name_en = document.querySelector(`.hNameEn[data-id="${id}"]`).value.trim();
      await dbWrite(sb.from('disciplines').update({ name_ru: name_ru || null, name_en: name_en || null }).eq('id', id));
      const d = disciplines.find(x => x.id === id);
      if (d){ d.name_ru = name_ru || null; d.name_en = name_en || null; }
      if (d && d.name_ru && !d.name_en){
        const translated = await translateRuToEn(d.name_ru);
        if (translated){ await dbWrite(sb.from('disciplines').update({ name_en: translated }).eq('id', id)); d.name_en = translated; }
      }
      document.getElementById('tabContent').innerHTML = renderProjectTab();
      bindTabEvents('project');
    }));

    document.querySelectorAll('.dGroup').forEach(el => el.addEventListener('change', async () => {
      const id = el.dataset.id;
      const group_id = el.value || null;
      await dbWrite(sb.from('disciplines').update({ group_id }).eq('id', id));
      const d = disciplines.find(x => x.id === id);
      if (d) d.group_id = group_id;
      document.getElementById('tabContent').innerHTML = renderProjectTab();
      bindTabEvents('project');
    }));

    document.querySelectorAll('.dVolume, .dCode, .dNameRu, .dNameEn').forEach(el => el.addEventListener('change', async () => {
      const id = el.dataset.id;
      const volume_number = document.querySelector(`.dVolume[data-id="${id}"]`).value.trim();
      const codeInput = document.querySelector(`.dCode[data-id="${id}"]`);
      const code = codeInput.value.trim() || null;
      const name_ru = document.querySelector(`.dNameRu[data-id="${id}"]`).value.trim();
      const name_en = document.querySelector(`.dNameEn[data-id="${id}"]`).value.trim();
      const d = disciplines.find(x => x.id === id);
      const oldCode = d ? d.code : null;
      // запрет на два раздела с одним кодом — иначе альбомы старого кода молча "переезжают"
      // на чужой раздел при сохранении (см. каскад ниже) и разделы визуально путаются местами
      if (code && disciplines.some(x => x.id !== id && (x.code||'').trim().toLowerCase() === code.toLowerCase())){
        alert(`Код «${code}» уже используется другим разделом — коды должны быть уникальны. Выберите другой код.`);
        codeInput.value = oldCode || '';
        return;
      }
      await dbWrite(sb.from('disciplines').update({
        volume_number: volume_number || null, code, name_ru: name_ru || null, name_en
      }).eq('id', id));
      // код раздела мог поменяться (напр. временный номер переименовали в "АС") —
      // подтягиваем привязки к позициям на новый код, иначе связь потеряется
      if (oldCode && code && oldCode !== code){
        await dbWrite(sb.from('position_disciplines').update({ discipline_code: code }).eq('discipline_code', oldCode));
        positionDisciplines.forEach(pd => { if (pd.discipline_code === oldCode) pd.discipline_code = code; });
        // закреплённые шифры вида «СТАРЫЙКОД<номер>» переименовываем вместе с кодом (КЖ3 → КЖР3)
        const renamed = positionDisciplines.filter(pd => pd.discipline_code === code && pd.marker && pd.marker.toLowerCase().startsWith(oldCode.toLowerCase()) && /^[0-9]/.test(pd.marker.slice(oldCode.length)));
        await Promise.all(renamed.map(pd => dbWrite(sb.from('position_disciplines').update({ marker: code + pd.marker.slice(oldCode.length) }).eq('id', pd.id))));
        renamed.forEach(pd => { pd.marker = code + pd.marker.slice(oldCode.length); });
      }
      if (d){ d.volume_number = volume_number || null; d.code = code; d.name_ru = name_ru || null; d.name_en = name_en; }
      // если EN пустой — сразу подставляем черновой автоперевод
      if (d && d.name_ru && !d.name_en){
        const translated = await translateRuToEn(d.name_ru);
        if (translated){ await dbWrite(sb.from('disciplines').update({ name_en: translated }).eq('id', id)); d.name_en = translated; }
      }
      // номер тома влияет на порядок строк — перерисовываем таблицу целиком
      // (безопасно: событие 'change' срабатывает уже после того, как поле потеряло фокус)
      document.getElementById('tabContent').innerHTML = renderProjectTab();
      bindTabEvents('project');
    }));

    document.querySelectorAll('.btn-add-assignee').forEach(b => b.addEventListener('click', async () => {
      await dbWrite(sb.from('discipline_assignees').insert({ discipline_id: b.dataset.id, created_by: profile.id }));
      const { data } = await sb.from('discipline_assignees').select('*').order('created_at');
      disciplineAssignees = data || [];
      document.getElementById('tabContent').innerHTML = renderProjectTab();
      bindTabEvents('project');
    }));

    document.querySelectorAll('.aEmployee').forEach(el => el.addEventListener('change', async () => {
      const id = el.dataset.id;
      const employee_id = el.value || null;
      await dbWrite(sb.from('discipline_assignees').update({ employee_id }).eq('id', id));
      const a = disciplineAssignees.find(x => x.id === id);
      if (a) a.employee_id = employee_id;
    }));

    document.querySelectorAll('.btn-del-assignee').forEach(b => b.addEventListener('click', async () => {
      await dbWrite(sb.from('discipline_assignees').delete().eq('id', b.dataset.id));
      disciplineAssignees = disciplineAssignees.filter(x => x.id !== b.dataset.id);
      document.getElementById('tabContent').innerHTML = renderProjectTab();
      bindTabEvents('project');
    }));

    document.querySelectorAll('.btn-del-discipline').forEach(b => b.addEventListener('click', async () => {
      const d = disciplines.find(x => x.id === b.dataset.id);
      const msg = d && d.is_header
        ? 'Удалить заголовок группы? Разделы внутри неё не удалятся, просто останутся без группы.'
        : 'Удалить раздел? Если он используется в каких-то альбомах в MDR, их названия перестанут отображаться (сами альбомы и листы не удаляются).';
      if (!confirm(msg)) return;
      await dbWrite(sb.from('disciplines').delete().eq('id', b.dataset.id));
      await loadAll(); switchTab('project');
    }));
  }
  else if (id === 'posgp'){
    document.getElementById('btnAddPosition').addEventListener('click', async () => {
      if (!project) return alert('Сначала ГИП должен создать проект');
      const nextOrder = positions.length ? Math.max(...positions.map(p => p.sort_order)) + 1 : 0;
      await dbWrite(sb.from('positions').insert({
        project_id: project.id, parent_id: null, position_code: null, name_ru: null, name_en: null,
        sort_order: nextOrder, created_by: profile.id,
      }));
      const { data } = await sb.from('positions').select('*').order('sort_order');
      positions = data || [];
      renderTab(activeTab);
    });

    bindPositionEditEvents();

    // правая кнопка мыши — как в Excel: "Добавить строку выше/ниже"
    document.querySelectorAll('tr.pos-gp-row').forEach(tr => tr.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      const posId = tr.dataset.id;
      showContextMenu(e.clientX, e.clientY, [
        { label: '⬆ Добавить позицию выше', onClick: () => insertPositionAdjacent(posId, 'above') },
        { label: '⬇ Добавить позицию ниже', onClick: () => insertPositionAdjacent(posId, 'below') },
      ]);
    }));
  }
  else if (id === 'sections'){
    const btnFixMarkers = document.getElementById('btnFixMarkers');
    if (btnFixMarkers) btnFixMarkers.addEventListener('click', () => fixAllAlbumMarkers());
    document.querySelectorAll('.subtab[data-mode]').forEach(el => el.addEventListener('click', () => {
      sectionsMode = el.dataset.mode;
      renderTab(activeTab);
    }));

    if (sectionsMode === 'volume'){
      const secVolume = document.getElementById('secVolume');
      if (secVolume) secVolume.addEventListener('change', (e) => {
        standaloneVolumeId = e.target.value;
        document.getElementById('standaloneVolumeDetail').innerHTML = renderStandaloneVolumeDetail();
        bindStandaloneVolumeDetailEvents();
      });
      bindStandaloneVolumeDetailEvents();
    } else {
      document.getElementById('secPosition').addEventListener('change', (e) => {
        sectionsPositionId = e.target.value;
        document.getElementById('sectionsDetail').innerHTML = renderSectionsDetail();
        bindSectionsDetailEvents();
      });
      bindSectionsDetailEvents();
    }
  }
  else if (id === 'sheetcomp'){
    document.getElementById('scPosition').addEventListener('change', (e) => {
      sheetCompContainer = e.target.value;
      sheetCompAlbumId = '';
      document.getElementById('scAlbum').innerHTML = sheetCompAlbumOptionsHtml(sheetCompContainer);
      document.getElementById('sheetCompDetail').innerHTML = renderSheetCompDetail();
      bindSheetCompDetailEvents();
    });
    document.getElementById('scAlbum').addEventListener('change', (e) => {
      sheetCompAlbumId = e.target.value;
      document.getElementById('sheetCompDetail').innerHTML = renderSheetCompDetail();
      bindSheetCompDetailEvents();
    });
    bindSheetCompDetailEvents();
  }
  else if (id === 'mdr'){
    const btnPrint = document.getElementById('btnPrintMdr');
    // без включённых фильтров печатается весь МДР сразу; с фильтрами — выбор: весь МДР или с учётом фильтров
    if (btnPrint) btnPrint.addEventListener('click', (e) => {
      if (!mdrAnyViewFilter()) return printMdr(false);
      e.stopPropagation(); // иначе клик долетает до document → hideContextMenu и закрывает открываемое меню
      const r = btnPrint.getBoundingClientRect();
      showContextMenu(r.left, r.bottom + 4, [
        { label: 'Печатать весь МДР', onClick: () => printMdr(false) },
        { label: 'Печатать МДР с учётом фильтров', onClick: () => printMdr(true) },
      ]);
    });

    // без включённых фильтров выгружается весь МДР сразу; с фильтрами — выбор: весь МДР или с учётом фильтров
    const btnExport = document.getElementById('btnExportMdr');
    btnExport.addEventListener('click', (e) => {
      if (!mdrAnyViewFilter()) return downloadMdrExcel(false);
      e.stopPropagation(); // иначе клик долетает до document → hideContextMenu и закрывает открываемое меню
      const r = btnExport.getBoundingClientRect();
      showContextMenu(r.left, r.bottom + 4, [
        { label: 'Скачать весь МДР', onClick: () => downloadMdrExcel(false) },
        { label: 'Скачать МДР с учётом фильтров', onClick: () => downloadMdrExcel(true) },
      ]);
    });

    document.getElementById('btnTranslateMdr').addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      const jobs = [
        ...volumes.filter(v => v.name_ru && !v.name_en).map(v => ({ table:'volumes', row:v })),
        ...positions.filter(p => p.name_ru && !p.name_en).map(p => ({ table:'positions', row:p })),
        ...disciplines.filter(d => d.name_ru && !d.name_en).map(d => ({ table:'disciplines', row:d })),
        ...sheets.filter(s => s.name_ru && !s.name_en).map(s => ({ table:'sheets', row:s })),
      ];
      if (!jobs.length){ alert('Нечего переводить — везде уже заполнено EN (или пусто RU).'); return; }
      if (!confirm(`Перевести ${jobs.length} пустых EN-полей автопереводом? Черновой перевод можно будет поправить вручную в любом поле EN.`)) return;
      btn.disabled = true;
      let done = 0;
      for (const { table, row } of jobs){
        const translated = await translateRuToEn(row.name_ru);
        if (translated){
          await dbWrite(sb.from(table).update({ name_en: translated }).eq('id', row.id));
          row.name_en = translated;
        }
        done++;
        btn.textContent = `🌐 Перевожу... ${done}/${jobs.length}`;
      }
      btn.disabled = false;
      document.getElementById('tabContent').innerHTML = renderMdrTab();
      bindTabEvents('mdr');
    });

    document.getElementById('btnAddMdrRow').addEventListener('click', async () => {
      // позиции и разделы теперь добавляются только во вкладках "Позиции по ГП" и "Разделы
      // в позициях" — здесь остаётся только добавление тома
      if (!project) return alert('Сначала ГИП должен создать проект');
      const num = prompt('Введите номер тома:');
      if (!num) return;
      if (volumes.some(v => v.number === num.trim())) return alert(`Том с номером "${num.trim()}" уже существует.`);
      await dbWrite(sb.from('volumes').insert({ project_id: project.id, number: num.trim(), name_ru: null, name_en: null, created_by: profile.id }));
      const { data } = await sb.from('volumes').select('*').order('created_at');
      volumes = data || [];
      document.getElementById('tabContent').innerHTML = renderMdrTab();
      bindTabEvents('mdr');
    });

    bindVolumeEditEvents(() => { document.getElementById('tabContent').innerHTML = renderMdrTab(); bindTabEvents('mdr'); });

    // код/наименование позиций и разделов больше не редактируются здесь — они подтягиваются
    // из вкладок "Позиции по ГП" и "Создание разделов" (там же добавляются/удаляются);
    // в MDR редактируется только "Номер тома / номер альбома" и сами тома
    document.querySelectorAll('.mPosManualNum').forEach(el => el.addEventListener('change', async () => {
      const id2 = el.dataset.id;
      const manual_number = el.value.trim() || null;
      await dbWrite(sb.from('positions').update({ manual_number }).eq('id', id2));
      const p = positions.find(x => x.id === id2);
      if (p) p.manual_number = manual_number;
    }));

    document.querySelectorAll('.mAlbumManualNum').forEach(el => el.addEventListener('change', async () => {
      const pdid = el.dataset.pdid;
      const manual_number = el.value.trim() || null;
      await dbWrite(sb.from('position_disciplines').update({ manual_number }).eq('id', pdid));
      const pdLink = positionDisciplines.find(x => x.id === pdid);
      if (pdLink) pdLink.manual_number = manual_number;
    }));

    document.querySelectorAll('.sManualNum').forEach(el => el.addEventListener('change', async () => {
      const id2 = el.dataset.id;
      const manual_number = el.value.trim() || null;
      await dbWrite(sb.from('sheets').update({ manual_number }).eq('id', id2));
      const s = sheets.find(x => x.id === id2);
      if (s) s.manual_number = manual_number;
    }));

    document.querySelectorAll('.btn-toggle-pos').forEach(b => b.addEventListener('click', () => {
      const collapsed = b.textContent === '▼';
      b.textContent = collapsed ? '▶' : '▼';
      document.querySelectorAll(`tr.mdr-disc-row[data-pos="${b.dataset.pos}"], tr.mdr-doc-row[data-pos="${b.dataset.pos}"]`)
        .forEach(tr => tr.style.display = (collapsed || (mdrHideSheets && tr.classList.contains('mdr-doc-row'))) ? 'none' : '');
    }));

    document.querySelectorAll('.btn-toggle-vol').forEach(b => b.addEventListener('click', () => {
      const collapsed = b.textContent === '▼';
      b.textContent = collapsed ? '▶' : '▼';
      document.querySelectorAll(`tr.mdr-disc-row[data-vol="${b.dataset.vol}"], tr.mdr-doc-row[data-vol="${b.dataset.vol}"]`)
        .forEach(tr => tr.style.display = (collapsed || (mdrHideSheets && tr.classList.contains('mdr-doc-row'))) ? 'none' : '');
    }));

    document.querySelectorAll('.btn-toggle-disc').forEach(b => b.addEventListener('click', () => {
      if (mdrHideSheets) return;
      const collapsed = b.textContent === '▼';
      b.textContent = collapsed ? '▶' : '▼';
      document.querySelectorAll(`tr.mdr-doc-row[data-pdid="${b.dataset.pdid}"]`)
        .forEach(tr => tr.style.display = collapsed ? 'none' : '');
    }));

    // меню выбора значения фильтра: первым пунктом — сброс этого фильтра, текущее значение помечено ✓
    const showMdrFilterMenu = (e, title, current, options, onPick, extraItems = []) => {
      e.stopPropagation(); // иначе клик долетает до document → hideContextMenu и закрывает открываемый список
      const items = [{ label: '✕ Все (сбросить этот фильтр)', onClick: () => onPick(null) }].concat(extraItems)
        .concat(options.map(o => ({ label: (o.value === current ? '✓ ' : '') + o.label, onClick: () => onPick(o.value) })));
      showContextMenu(e.clientX, e.clientY, items);
    };
    const refreshMdr = () => { resetMdrRowToggles(); applyMdrRowFilters(); };

    document.getElementById('mdrVolHeader').addEventListener('click', () => {
      // цикл по клику: все строки → только тома → всё, кроме листов → все строки (фильтры остаются)
      mdrHideSheets = false; // режимы вида «только тома» и «скрыть листы» несовместимы
      if (mdrNoSheets){ mdrNoSheets = false; }
      else if (mdrVolumesOnly){ mdrVolumesOnly = false; mdrNoSheets = true; }
      else { mdrVolumesOnly = true; }
      refreshMdr();
    });

    document.getElementById('mdrPosHeader').addEventListener('click', (e) => {
      const list = sortedPositions();
      if (!list.length) return alert('Позиции ещё не добавлены — см. вкладку «Позиции по ГП».');
      showMdrFilterMenu(e, 'pos', mdrFilterPositionId, list.map(p => ({ value: p.id, label: positionLabel(p) })), (v) => {
        mdrFilterPositionId = v || '';
        refreshMdr();
      });
    });

    document.getElementById('mdrDesigHeader').addEventListener('click', (e) => {
      const list = sortedDisciplines().filter(d => d.code);
      if (!list.length) return alert('Разделы ещё не добавлены — см. вкладку «Проект».');
      // режим вида: скрыть строки листов, остальные строки МДР (позиции, тома, альбомы) остаются
      const hideSheetsItem = { label: (mdrHideSheets ? '✓ ' : '') + 'Скрыть наименования листов', onClick: () => {
        mdrHideSheets = !mdrHideSheets;
        if (mdrHideSheets){ mdrVolumesOnly = false; mdrNoSheets = false; }
        refreshMdr();
      } };
      showMdrFilterMenu(e, 'code', mdrFilterDisciplineCode, list.map(d => ({ value: d.code, label: `${d.code} — ${d.name_ru || '(без названия)'}` })), (v) => {
        mdrFilterDisciplineCode = v || '';
        if (v === null) mdrHideSheets = false; // «✕ Все (сбросить этот фильтр)» выключает и режим «скрыть наименования листов»
        refreshMdr();
      }, [hideSheetsItem]);
    });

    document.getElementById('mdrRespHeader').addEventListener('click', (e) => {
      // исполнители — только те, кто есть среди разделов, прошедших остальные фильтры (позиция/раздел)
      const names = [...new Set([...document.querySelectorAll('tr.mdr-disc-row')]
        .filter(tr => mdrAlbumPasses(tr, 'resp')).map(tr => tr.dataset.resp).filter(Boolean))]
        .sort((a, b) => a.localeCompare(b, 'ru'));
      if (mdrFilterResponsible && !names.includes(mdrFilterResponsible)) names.push(mdrFilterResponsible);
      if (!names.length) return alert('Ответственные исполнители ещё не назначены — см. вкладку «Создание разделов».');
      showMdrFilterMenu(e, 'resp', mdrFilterResponsible, names.map(n => ({ value: n, label: n })), (v) => {
        mdrFilterResponsible = v || '';
        refreshMdr();
      });
    });

    document.getElementById('mdrStatusHeader').addEventListener('click', (e) => {
      // статусы — только те, что есть у листов, прошедших остальные фильтры (в порядке списка статусов)
      const present = new Set([...document.querySelectorAll('tr.mdr-doc-row')]
        .filter(tr => mdrAlbumPasses(tr) && (mdrFilterRevision === null || tr.dataset.rev === mdrFilterRevision) && mdrNotePasses(tr))
        .map(tr => tr.dataset.status));
      const keys = Object.keys(STATUS_LABELS).filter(k => present.has(k) || k === mdrFilterStatus);
      if (!keys.length) return alert('Листов, подходящих под выбранные фильтры, нет.');
      showMdrFilterMenu(e, 'status', mdrFilterStatus, keys.map(k => ({ value: k, label: sheetStatusLabel(k) })), (v) => {
        mdrFilterStatus = v || '';
        refreshMdr();
      });
    });

    document.getElementById('mdrNoteHeader').addEventListener('click', (e) => {
      e.stopPropagation(); // иначе клик долетает до document → hideContextMenu и закрывает открываемый список
      // примечания листов, прошедших остальные фильтры (с числом листов); выбранные остаются в списке, даже если под другие фильтры уже не попадают
      const counts = new Map();
      [...document.querySelectorAll('tr.mdr-doc-row')]
        .filter(tr => mdrAlbumPasses(tr) && (mdrFilterRevision === null || tr.dataset.rev === mdrFilterRevision) && (!mdrFilterStatus || tr.dataset.status === mdrFilterStatus))
        .forEach(tr => { const k = tr.dataset.note || ''; counts.set(k, (counts.get(k) || 0) + 1); });
      mdrFilterNotes.forEach(k => { if (!counts.has(k)) counts.set(k, 0); });
      if (!counts.size) return alert('Листов, подходящих под выбранные фильтры, нет.');
      const options = [...counts.entries()]
        .sort((a, b) => b[1] - a[1] || (a[0] === '' ? 1 : b[0] === '' ? -1 : a[0].localeCompare(b[0], 'ru')))
        .map(([value, count]) => ({ value, label: (value || '(без примечания)') + ' — ' + count }));
      showCheckMenu(e.clientX, e.clientY, options, mdrFilterNotes, refreshMdr);
    });

    document.getElementById('mdrRevHeader').addEventListener('click', () => {
      // цикл по клику: все → ревизия 1 → ревизия 2 → … → (без ревизии) → все;
      // ревизии берутся из листов, прошедших остальные фильтры (например, только выбранной позиции)
      const revs = [...new Set([...document.querySelectorAll('tr.mdr-doc-row')]
        .filter(tr => mdrAlbumPasses(tr) && (!mdrFilterStatus || tr.dataset.status === mdrFilterStatus) && mdrNotePasses(tr)).map(tr => tr.dataset.rev))]
        .sort((a, b) => a === '' ? 1 : b === '' ? -1 : a.localeCompare(b, 'ru', { numeric: true }));
      if (!revs.length) return alert('Листов, подходящих под выбранные фильтры, нет.');
      const idx = mdrFilterRevision === null ? -1 : revs.indexOf(mdrFilterRevision);
      const next = (mdrFilterRevision !== null && idx < 0) ? 0 : idx + 1;
      mdrFilterRevision = next >= revs.length ? null : revs[next];
      refreshMdr();
    });

    document.getElementById('btnResetMdrFilters').addEventListener('click', () => {
      resetAllMdrFilters();
      refreshMdr();
    });

    applyMdrRowFilters();
  }
  else if (id === 'assignments'){
    // фильтры по столбцам — доступны всем, не только ГИП/помощнику
    document.querySelectorAll('.fText, .fBasis, .fNote').forEach(el => el.addEventListener('input', () => {
      const key = el.classList.contains('fText') ? 'text' : el.classList.contains('fBasis') ? 'basis' : 'note';
      assignmentFilters[key] = el.value;
      refreshAssignmentsBody();
    }));
    document.querySelector('.fAuthor').addEventListener('change', (e) => { assignmentFilters.author = e.target.value; refreshAssignmentsBody(); });
    document.querySelector('.fAssignee').addEventListener('change', (e) => { assignmentFilters.assignee = e.target.value; refreshAssignmentsBody(); });
    document.querySelector('.fStatus').addEventListener('change', (e) => { assignmentFilters.status = e.target.value; refreshAssignmentsBody(); });
    document.querySelector('.fIssuedFrom').addEventListener('change', (e) => { assignmentFilters.issuedFrom = e.target.value; refreshAssignmentsBody(); });
    document.querySelector('.fDeadlineTo').addEventListener('change', (e) => { assignmentFilters.deadlineTo = e.target.value; refreshAssignmentsBody(); });

    document.getElementById('btnResetAssignmentFilters').addEventListener('click', () => {
      assignmentFilters = { text:'', basis:'', author:'', assignee:'', issuedFrom:'', deadlineTo:'', status:'', note:'' };
      renderTab(activeTab);
    });

    if (isFullAccess()){
      document.getElementById('btnAddAssignment').addEventListener('click', async () => {
        const nextOrder = assignments.length ? Math.max(...assignments.map(a => a.sort_order)) + 1 : 0;
        await dbWrite(sb.from('assignments').insert({ status: 'not_started', sort_order: nextOrder, created_by: profile.id }));
        const { data } = await sb.from('assignments').select('*').order('sort_order');
        assignments = data || [];
        refreshAssignmentsBody();
      });
    }

    bindAssignmentRowEvents();
  }
  else if (id === 'users'){
    // «+ Добавить сотрудника» — сначала выбор роли (меню под кнопкой), потом создание.
    // stopPropagation обязателен: общий document-click иначе сразу закрыл бы только что открытое меню
    document.getElementById('btnAddEmployee').addEventListener('click', (ev) => {
      ev.stopPropagation();
      const r = ev.currentTarget.getBoundingClientRect();
      const order = ['engineer', 'viewer', 'gip_assistant', 'gip']; // самые частые — сверху
      showContextMenu(r.left, r.bottom + 4, order.map(role => ({
        label: `Добавить: ${ROLE_LABELS[role]}`,
        onClick: () => addEmployeeWithRole(role),
      })));
    });

    // раскрыт/свёрнут раздел — запоминаем, чтобы он не захлопывался при перерисовке вкладки
    document.querySelectorAll('details.users-section').forEach(d => d.addEventListener('toggle', () => {
      usersSectionOpen[d.dataset.key] = d.open;
    }));

    document.querySelectorAll('.eName, .eEmail').forEach(el => el.addEventListener('change', async () => {
      const id2 = el.dataset.id;
      const full_name = document.querySelector(`.eName[data-id="${id2}"]`).value.trim();
      const email = document.querySelector(`.eEmail[data-id="${id2}"]`).value.trim().toLowerCase();
      if (!full_name || !email) return alert('Заполните и имя, и email.');
      await dbWrite(sb.from('employees').update({ full_name, email }).eq('id', id2));
      const e = employees.find(x => x.id === id2);
      if (e){ e.full_name = full_name; e.email = email; }
      renderTab(activeTab);
    }));

    document.querySelectorAll('.eGender').forEach(el => el.addEventListener('change', async () => {
      const id2 = el.dataset.id;
      const gender = el.value || null;
      await dbWrite(sb.from('employees').update({ gender }).eq('id', id2));
      const e = employees.find(x => x.id === id2);
      if (e) e.gender = gender;
    }));

    document.querySelectorAll('.eRole').forEach(el => el.addEventListener('change', async () => {
      const id2 = el.dataset.id;
      const role = el.value;
      await dbWrite(sb.from('employees').update({ role }).eq('id', id2));
      const e = employees.find(x => x.id === id2);
      if (e) e.role = role;
      // если сотрудник уже зарегистрирован — применяем роль сразу же (RLS смотрит на profiles.role)
      const p = e ? allProfiles.find(x => (x.email||'').toLowerCase() === (e.email||'').toLowerCase()) : null;
      if (p){
        await dbWrite(sb.from('profiles').update({ role }).eq('id', p.id));
        p.role = role;
      }
      // сотрудник мог перейти в другой раздел вкладки (инженеры / наблюдатели / руководство) —
      // перерисовываем и раскрываем раздел, куда он попал, чтобы он не «пропал» из виду
      if (role in usersSectionOpen) usersSectionOpen[role] = true;
      renderTab(activeTab);
    }));

    document.querySelectorAll('.btn-del-employee').forEach(b => b.addEventListener('click', async () => {
      if (!confirm('Удалить сотрудника? Он перестанет быть указан исполнителем во всех разделах (сами разделы не удаляются).')) return;
      await dbWrite(sb.from('employees').delete().eq('id', b.dataset.id));
      employees = employees.filter(x => x.id !== b.dataset.id);
      disciplineAssignees.forEach(a => { if (a.employee_id === b.dataset.id) a.employee_id = null; });
      renderTab(activeTab);
    }));
  }
  else if (id === 'stats'){
    const btn = document.getElementById('btnRefreshStats'); // нет кнопки — вкладка не показывалась (нет доступа)
    if (btn) btn.addEventListener('click', async () => {
      btn.disabled = true; btn.textContent = 'Обновляю…';
      await loadAll();
      renderTab('stats');
    });
  }
  else if (id === 'materials') bindMaterialsEvents();
  else if (id === 'office') bindOfficeEvents();
  else if (id === 'chat') bindChatEvents();
}

// ================================================================
// ---------------- чат ----------------
// Общий чат внутри МДР: реакции, ответы (цитата). Закрепление и бегущая
// строка — ГИП и помощник ГИПа наравне с администратором (isFullAccess());
// удаление сообщения и бан из чата — строго сам администратор по почте
// (isChatAdmin()), не любой ГИП/помощник ГИПа.
// Наблюдателю вкладка не показывается (buildTabs/renderTab это уже
// обеспечивают), доступ дополнительно проверяется в БД (RLS, см.
// migration_034_chat.sql) — так же, как и весь остальной МДР.
// ================================================================
let chatMessages = [];
let chatReactions = [];
let chatBannedIds = new Set();
let chatReplyingTo = null; // { id, authorName, text } — на что сейчас отвечаем
let appTicker = null; // строка public.app_ticker — бегущая строка, видна на любой вкладке

// Тот же набор смайликов, что и везде в приложении — реакция (тап) ставит
// её заново, повторный тап тем же смайликом снимает реакцию
const CHAT_EMOJI = [
  '😀','😁','😂','🤣','😊','🙂','😉','😍','🥰','😘','😎','🤔','🙄','😴','😭',
  '😢','😡','🤬','😱','😨','😰','🥺','😅','😬','🙃','🤗','🤩','😏','🥳','😷',
  '👍','👎','👌','🤞','✌️','🤝','🙏','👏','💪','🤘','👋','✋','🤙','👊','🖐️',
  '❤️','🧡','💛','💚','💙','💜',
  '✅','❌','⚠️','❗','❓','💯','🔥','⭐','💡','📌','📎','🔔','🚀','⏰','🕐',
];

function profileName(id){
  const p = allProfiles.find(x => x.id === id);
  return (p && (p.full_name || p.email)) || t('Участник','Member');
}
// В чате/бегущей строке обычные права у всех одинаковые (ГИП, помощник ГИПа,
// инженер — наравне), полные (закреп/удаление/бан/бегущая строка) — только
// у самого администратора по почте, а не у роли ГИП/помощник ГИПа вообще
// (в отличие от isFullAccess(), который используется для остального МДР)
function isChatAdmin(){ return isAdminEmail(profile.email); }
function isChatBanned(){ return chatBannedIds.has(profile.id); }
function canPostChat(){ return !isViewer() && !isChatBanned(); }
function chatLinkify(escapedText){
  return escapedText.replace(/(https?:\/\/[^\s<]+)/g, u => `<a href="${u}" target="_blank" rel="noopener noreferrer">${u}</a>`);
}
function fmtChatDate(iso){
  try { return new Date(iso).toLocaleString('ru-RU', {day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit'}); }
  catch(e){ return ''; }
}

async function fetchChatData(){
  const [{ data: msgs }, { data: reacts }, { data: banned }] = await Promise.all([
    sb.from('chat_messages').select('*').order('created_at'),
    sb.from('chat_reactions').select('*'),
    sb.from('chat_banned').select('user_id'),
  ]);
  chatMessages = msgs || [];
  chatReactions = reacts || [];
  chatBannedIds = new Set((banned || []).map(b => b.user_id));
}

function subscribeChatRealtime(){
  if (isViewer()) return; // наблюдателю чат недоступен — и читать по реалтайму нечего
  sb.channel('chat-room')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'chat_messages' }, onChatRealtimeChange)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'chat_reactions' }, onChatRealtimeChange)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'chat_banned' }, onChatRealtimeChange)
    .subscribe();
}
async function onChatRealtimeChange(){
  await fetchChatData();
  if (activeTab === 'chat') renderChatMessages();
}

function chatMessagesInnerHtml(){
  return chatMessages.length
    ? chatMessages.map(renderChatBubble).join('')
    : `<div class="muted" style="padding:20px;text-align:center">${t('Пока нет сообщений — напишите первым.','No messages yet — write the first one.')}</div>`;
}

function renderChatBubble(m){
  const own = m.author_id === profile.id;
  const authorName = esc(profileName(m.author_id));
  const groups = {};
  chatReactions.filter(r => r.message_id === m.id).forEach(r => { (groups[r.emoji] = groups[r.emoji] || []).push(r); });
  const pills = Object.keys(groups).map(em => {
    const list = groups[em];
    const mine = list.some(r => r.user_id === profile.id);
    return `<button type="button" class="reaction-pill${mine ? ' mine' : ''}" data-reactors="${m.id}" data-emoji="${em}">${em}<span class="rp-count">${list.length}</span></button>`;
  }).join('');
  const addBtn = canPostChat() ? `<button type="button" class="react-add-btn" data-react-add="${m.id}" title="${t('Поставить реакцию','Add reaction')}">🙂</button>` : '';
  const replyBtn = canPostChat() ? ` <button type="button" class="reply-btn" data-reply="${m.id}" title="${t('Ответить','Reply')}">↩</button>` : '';
  const translateBtn = ` <button type="button" class="reply-btn" data-translate="${m.id}" data-translate-text="${esc(m.text)}" title="${t('Перевести','Translate')}">🌐</button>`;
  const translation = chatTranslationsVisible.has(m.id)
    ? `<div class="cb-translation">🌐 ${chatTranslations.has(m.id) ? esc(chatTranslations.get(m.id)) : t('Переводим…','Translating…')}</div>`
    : '';
  // Закрепление и бегущая строка — ГИП и помощник ГИПа наравне с администратором;
  // удаление и бан — только сам администратор (см. isChatAdmin()/isFullAccess())
  const pinTickerBtns = isFullAccess() ? `
    <button type="button" class="mod-btn" data-pin-chat="${m.id}" title="${m.pinned ? t('Открепить','Unpin') : t('Закрепить','Pin')}">${m.pinned ? '📌' : '📍'}</button>
    <button type="button" class="mod-btn" data-ticker-chat="${m.id}" title="${t('В бегущую строку','Send to ticker')}">📢</button>
  ` : '';
  const adminBtns = isChatAdmin() ? `
    <button type="button" class="mod-btn" data-del-chat="${m.id}" title="${t('Удалить','Delete')}">🗑</button>
    ${m.author_id !== profile.id ? `<button type="button" class="mod-btn" data-ban-chat="${m.author_id}" title="${t('Заблокировать в чате','Ban from chat')}">🚫</button>` : ''}
  ` : '';
  const orig = m.reply_to_id ? chatMessages.find(x => x.id === m.reply_to_id) : null;
  const replyQuote = orig
    ? `<div class="cb-reply-quote" data-goto="${orig.id}"><span class="cb-rq-author">${esc(profileName(orig.author_id))}</span><span class="cb-rq-text">${esc(orig.text.slice(0, 120))}</span></div>`
    : '';
  return `<div class="chat-bubble ${own ? 'own' : 'other'}" data-msgid="${m.id}">
    ${replyQuote}
    <div class="cb-text">${chatLinkify(esc(m.text))}</div>
    ${translation}
    <div class="cb-reactions">${pills}${addBtn}</div>
    <div class="cb-meta"><span class="cb-author">${authorName}</span> · ${fmtChatDate(m.created_at)}${replyBtn}${translateBtn}${pinTickerBtns}${adminBtns}</div>
  </div>`;
}

function renderChatPinnedBar(){
  const pinned = chatMessages.find(m => m.pinned);
  if (!pinned) return '';
  return `<div class="chat-pinned-bar" id="chatPinnedBar" data-goto="${pinned.id}">
    <span class="pb-icon">📌</span>
    <div class="pb-body"><span class="pb-author">${esc(profileName(pinned.author_id))}</span><span class="pb-text">${esc(pinned.text)}</span></div>
    ${isFullAccess() ? `<button type="button" class="pb-unpin" id="chatPinnedUnpinBtn" title="${t('Открепить','Unpin')}">✕</button>` : ''}
  </div>`;
}

function renderTickerAdminPanel(){
  if (!isFullAccess()) return '';
  const active = appTicker && appTicker.active && !isTickerExpired(appTicker);
  return `<div class="card-header ticker-admin">
    <span class="title" style="font-size:12px">${t('Бегущая строка','Ticker')}</span>
    <div class="ticker-admin-row">
      ${active
        ? `<span class="muted" style="font-size:11px">${t('Активна, выключится','Active, turns off')} ${fmtChatDate(appTicker.expires_at)}</span>
           <button class="btn secondary small" id="tickerStopBtn">${t('Остановить','Stop')}</button>`
        : `<input type="text" id="tickerTextInput" maxlength="500" autocomplete="off" placeholder="${t('Текст бегущей строки...','Ticker text...')}">
           <button class="btn secondary small" id="tickerStartBtn">${t('Запустить','Start')}</button>`}
    </div>
  </div>`;
}

// Список слева: общий чат первым (как «главный»), дальше все участники
// кроме наблюдателей и самого себя — клик переключает канал (см. activeChatChannel)
// Тот же список и тот же порядок, что и во вкладке «Пользователи»
// (sortedEmployeesByRole — администратор, ГИП, помощник ГИПа, инженер),
// только без наблюдателей (это внешние, им в чате компании делать нечего).
// Сотрудник может быть ещё не зарегистрирован в МДР (нет строки в profiles —
// значит, нет id для direct_messages.recipient_id) — тогда показываем его
// в списке серым, без возможности написать, пока не войдёт в систему сам раз.
function chatSidebarEntries(){
  return sortedEmployeesByRole()
    .filter(e => e.role !== 'viewer')
    .map(e => {
      const p = allProfiles.find(x => (x.email || '').toLowerCase() === (e.email || '').toLowerCase());
      return { name: e.full_name || e.email || t('Без имени','Unnamed'), profileId: p ? p.id : null, gender: e.gender || null };
    });
}

// Иконка-аватар в списке слева: первая буква имени на цветном кружке —
// синий для мужчин, розовый для женщин (поле "Пол" во вкладке
// «Пользователи»), серый, если пол не указан
function genderAvatarHtml(name, gender){
  const initial = esc((name || '?').trim().charAt(0).toUpperCase() || '?');
  const cls = gender === 'm' ? ' male' : gender === 'f' ? ' female' : '';
  return `<span class="csi-icon${cls}">${initial}</span>`;
}

function renderChatTab(){
  const entries = chatSidebarEntries();
  return `<div class="card chat-card chat-with-sidebar">
    <div class="chat-sidebar">
      <div class="chat-sidebar-title">${t('Чаты','Chats')}</div>
      <div class="chat-sidebar-item${activeChatChannel === 'group' ? ' active' : ''}" data-channel="group">
        <span class="csi-icon group">💬</span><span class="csi-name">${t('Общий чат','Group chat')}</span>
      </div>
      ${entries.map(en => {
        if (!en.profileId){
          return `<div class="chat-sidebar-item disabled" title="${t('Ещё не зарегистрирован в МДР','Not registered in MDR yet')}">
             ${genderAvatarHtml(en.name, en.gender)}<span class="csi-name">${esc(en.name)}</span>
           </div>`;
        }
        const unread = unreadCountFrom(en.profileId);
        return `<div class="chat-sidebar-item${activeChatChannel === en.profileId ? ' active' : ''}${unread ? ' has-unread' : ''}" data-channel="${en.profileId}">
             ${genderAvatarHtml(en.name, en.gender)}<span class="csi-name">${esc(en.name)}</span>
             ${unread ? `<span class="csi-unread">${unread}</span>` : ''}
           </div>`;
      }).join('')}
    </div>
    <div class="chat-panel">${renderChatPanelHtml()}</div>
  </div>`;
}

function renderChatPanelHtml(){
  if (activeChatChannel === 'group'){
    return `
      <div class="card-header"><span class="title">${t('Общий чат','Group chat')}</span></div>
      ${renderTickerAdminPanel()}
      <div id="chatPinnedSlot">${renderChatPinnedBar()}</div>
      <div class="chat-messages" id="chatMessagesBox">${chatMessagesInnerHtml()}</div>
      ${isChatBanned()
        ? `<div class="chat-banned-note">${t('Администратор ограничил вам участие в чате.','An admin has restricted your access to chat.')}</div>`
        : `<div class="chat-reply-bar" id="chatReplyBar" hidden></div>
           <div class="chat-inputrow">
             <button type="button" class="emoji-btn" id="chatEmojiBtn" title="${t('Смайлики','Emoji')}">🙂</button>
             <input type="text" id="chatInput" maxlength="2000" placeholder="${t('Написать сообщение...','Type a message...')}">
             <button class="btn" id="chatSendBtn">${t('Отправить','Send')}</button>
           </div>`}
    `;
  }
  const other = allProfiles.find(p => p.id === activeChatChannel);
  const name = other ? esc(other.full_name || other.email) : '';
  return `
    <div class="card-header"><span class="title">${name}</span></div>
    <div class="chat-messages" id="dmMessagesBox">${dmMessagesInnerHtml()}</div>
    ${isChatBanned()
      ? `<div class="chat-banned-note">${t('Администратор ограничил вам участие в чате.','An admin has restricted your access to chat.')}</div>`
      : `<div class="chat-inputrow">
           <button type="button" class="emoji-btn" id="dmEmojiBtn" title="${t('Смайлики','Emoji')}">🙂</button>
           <input type="text" id="dmInput" maxlength="2000" placeholder="${t('Написать сообщение...','Type a message...')}">
           <button class="btn" id="dmSendBtn">${t('Отправить','Send')}</button>
         </div>`}
  `;
}

function renderChatMessages(){
  const box = document.getElementById('chatMessagesBox');
  if (!box) return;
  const firstRender = !box.dataset.ready;
  const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
  const prevTop = box.scrollTop;
  box.dataset.ready = '1';
  box.innerHTML = chatMessagesInnerHtml();
  wireChatMessageButtons();
  box.scrollTop = (firstRender || nearBottom) ? box.scrollHeight : prevTop;
  const pinSlot = document.getElementById('chatPinnedSlot');
  if (pinSlot){ pinSlot.innerHTML = renderChatPinnedBar(); wireChatPinnedBar(); }
}

function wireChatMessageButtons(){
  const box = document.getElementById('chatMessagesBox');
  if (!box) return;
  box.querySelectorAll('[data-reply]').forEach(b => b.addEventListener('click', () => startChatReply(b.dataset.reply)));
  box.querySelectorAll('[data-goto]').forEach(b => b.addEventListener('click', () => scrollToChatMessage(b.dataset.goto)));
  box.querySelectorAll('[data-react-add]').forEach(b => b.addEventListener('click', e => openChatReactionPicker(e, b.dataset.reactAdd)));
  box.querySelectorAll('[data-reactors]').forEach(b => b.addEventListener('click', e => showChatReactors(e, b.dataset.reactors, b.dataset.emoji)));
  box.querySelectorAll('[data-pin-chat]').forEach(b => b.addEventListener('click', () => toggleChatPin(b.dataset.pinChat)));
  box.querySelectorAll('[data-del-chat]').forEach(b => b.addEventListener('click', () => deleteChatMessage(b.dataset.delChat)));
  box.querySelectorAll('[data-ban-chat]').forEach(b => b.addEventListener('click', () => banChatUser(b.dataset.banChat)));
  box.querySelectorAll('[data-ticker-chat]').forEach(b => b.addEventListener('click', () => sendChatMessageToTicker(b.dataset.tickerChat)));
  box.querySelectorAll('[data-translate]').forEach(b => b.addEventListener('click', () => toggleTranslateMessage(b.dataset.translate, b.dataset.translateText)));
}

function wireChatPinnedBar(){
  const bar = document.getElementById('chatPinnedBar');
  if (bar) bar.addEventListener('click', e => { if (e.target.closest('.pb-unpin')) return; scrollToChatMessage(bar.dataset.goto); });
  const unpinBtn = document.getElementById('chatPinnedUnpinBtn');
  if (unpinBtn) unpinBtn.addEventListener('click', e => { e.stopPropagation(); toggleChatPin(bar.dataset.goto); });
}

// Слева общий чат + список участников (см. otherChatParticipants) — клик
// переключает activeChatChannel ('group' или id собеседника) и
// перерисовывает всю вкладку целиком (проще и надёжнее, чем точечно
// подменять только панель)
let activeChatChannel = 'group';

function bindChatEvents(){
  officeApplyChatDots(); // зелёные/жёлтые точки «онлайн» в списке слева
  wireChatSidebar();
  if (activeChatChannel === 'group') bindGroupChatEvents();
  else bindDmEvents();
}

function wireChatSidebar(){
  document.querySelectorAll('#tabContent [data-channel]').forEach(el => el.addEventListener('click', () => {
    if (el.dataset.channel === activeChatChannel) return;
    activeChatChannel = el.dataset.channel;
    // отмечаем прочитанным ДО перерисовки — бейдж у собеседника пропадает
    // сразу, без лишнего мигания
    if (activeChatChannel !== 'group'){ setDmLastRead(activeChatChannel); updateChatTabBadge(); }
    renderTab('chat');
  }));
}

function bindGroupChatEvents(){
  const box = document.getElementById('chatMessagesBox');
  if (box){ box.dataset.ready = '1'; box.scrollTop = box.scrollHeight; }
  wireChatMessageButtons();
  wireChatPinnedBar();
  const input = document.getElementById('chatInput');
  const sendBtn = document.getElementById('chatSendBtn');
  if (sendBtn) sendBtn.addEventListener('click', sendChatMessage);
  if (input) input.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey){ e.preventDefault(); sendChatMessage(); }
  });
  const emojiBtn = document.getElementById('chatEmojiBtn');
  if (emojiBtn) emojiBtn.addEventListener('click', toggleChatComposerEmojiPicker);
  const tickerStartBtn = document.getElementById('tickerStartBtn');
  if (tickerStartBtn) tickerStartBtn.addEventListener('click', () => {
    const v = document.getElementById('tickerTextInput').value.trim();
    if (v) startTicker(v);
  });
  const tickerStopBtn = document.getElementById('tickerStopBtn');
  if (tickerStopBtn) tickerStopBtn.addEventListener('click', stopTicker);
}

// ================================================================
// ---------------- личные сообщения (1:1) ----------------
// Только текст и реакции — без ответов-цитат и закрепления, в отличие
// от общего чата. Виден список всех участников кроме наблюдателей
// (otherChatParticipants). Администратор видит любую переписку на
// уровне базы (direct_messages_select) — отдельного UI для чтения
// чужих диалогов здесь нет, это уровень данных, не интерфейса.
// ================================================================
let dmMessages = [];
let dmReactions = [];

// Непрочитанные личные сообщения — "прочитано до" храним в localStorage
// по собеседнику (per-браузер, не синхронизируется между устройствами —
// для внутреннего чата этого достаточно, сервер тут не нужен). Открыл
// диалог — отметка сразу обновляется, бейджи у этого собеседника и на
// самой вкладке «Чат» исчезают.
function dmLastReadKey(contactId){ return 'mdr_dm_last_read_' + contactId; }
function getDmLastRead(contactId){
  try { return localStorage.getItem(dmLastReadKey(contactId)); } catch(e){ return null; }
}
function setDmLastRead(contactId){
  try { localStorage.setItem(dmLastReadKey(contactId), new Date().toISOString()); } catch(e){}
}
function unreadCountFrom(contactId){
  const lastRead = getDmLastRead(contactId);
  return dmMessages.filter(m => m.sender_id === contactId && m.recipient_id === profile.id
    && (!lastRead || new Date(m.created_at) > new Date(lastRead))).length;
}
function totalDmUnread(){
  return chatSidebarEntries().filter(en => en.profileId).reduce((sum, en) => sum + unreadCountFrom(en.profileId), 0);
}
// Бейдж на самой вкладке «Чат» — тот же приём, что и у «Поручений»
// (updateAssignmentsBadge): точечно обновляем бейдж, не перестраивая
// всю навигацию целиком (buildTabs() сбросил бы текущую открытую вкладку)
function updateChatTabBadge(){
  const tabEl = document.querySelector('.tab[data-tab="chat"]');
  if (!tabEl) return;
  const count = totalDmUnread();
  let badge = tabEl.querySelector('.tab-badge');
  if (count > 0){
    if (!badge){ badge = document.createElement('span'); badge.className = 'tab-badge'; tabEl.appendChild(badge); }
    badge.textContent = count;
  } else if (badge){
    badge.remove();
  }
}

async function fetchDmData(){
  const [{ data: msgs }, { data: reacts }] = await Promise.all([
    sb.from('direct_messages').select('*').order('created_at'),
    sb.from('direct_message_reactions').select('*'),
  ]);
  dmMessages = msgs || [];
  dmReactions = reacts || [];
}

function subscribeDmRealtime(){
  if (isViewer()) return;
  sb.channel('direct-messages')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'direct_messages' }, onDmRealtimeChange)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'direct_message_reactions' }, onDmRealtimeChange)
    .subscribe();
}
async function onDmRealtimeChange(){
  await fetchDmData();
  if (activeTab === 'chat' && activeChatChannel !== 'group') setDmLastRead(activeChatChannel); // диалог открыт прямо сейчас
  updateChatTabBadge();
  if (activeTab !== 'chat') return;
  // Перерисовываем вкладку целиком, а не только ленту сообщений — иначе
  // бейдж-счётчик у собеседника слева в списке останется устаревшим
  renderTab('chat');
}

function currentDmThread(){
  const other = activeChatChannel;
  return dmMessages
    .filter(m => (m.sender_id === profile.id && m.recipient_id === other) || (m.sender_id === other && m.recipient_id === profile.id))
    .sort((a, b) => new Date(a.created_at) - new Date(b.created_at));
}

function dmMessagesInnerHtml(){
  const thread = currentDmThread();
  return thread.length
    ? thread.map(renderDmBubble).join('')
    : `<div class="muted" style="padding:20px;text-align:center">${t('Сообщений пока нет — напишите первым.','No messages yet — write the first one.')}</div>`;
}

function renderDmBubble(m){
  const own = m.sender_id === profile.id;
  const authorName = esc(profileName(m.sender_id));
  const groups = {};
  dmReactions.filter(r => r.message_id === m.id).forEach(r => { (groups[r.emoji] = groups[r.emoji] || []).push(r); });
  const pills = Object.keys(groups).map(em => {
    const list = groups[em];
    const mine = list.some(r => r.user_id === profile.id);
    return `<button type="button" class="reaction-pill${mine ? ' mine' : ''}" data-dm-reactors="${m.id}" data-emoji="${em}">${em}<span class="rp-count">${list.length}</span></button>`;
  }).join('');
  const addBtn = `<button type="button" class="react-add-btn" data-dm-react-add="${m.id}" title="${t('Поставить реакцию','Add reaction')}">🙂</button>`;
  const translateBtn = ` <button type="button" class="reply-btn" data-dm-translate="${m.id}" data-translate-text="${esc(m.text)}" title="${t('Перевести','Translate')}">🌐</button>`;
  const translation = chatTranslationsVisible.has(m.id)
    ? `<div class="cb-translation">🌐 ${chatTranslations.has(m.id) ? esc(chatTranslations.get(m.id)) : t('Переводим…','Translating…')}</div>`
    : '';
  return `<div class="chat-bubble ${own ? 'own' : 'other'}" data-msgid="${m.id}">
    <div class="cb-text">${chatLinkify(esc(m.text))}</div>
    ${translation}
    <div class="cb-reactions">${pills}${addBtn}</div>
    <div class="cb-meta"><span class="cb-author">${authorName}</span> · ${fmtChatDate(m.created_at)}${translateBtn}</div>
  </div>`;
}

function renderDmMessages(){
  const box = document.getElementById('dmMessagesBox');
  if (!box) return;
  const firstRender = !box.dataset.ready;
  const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
  const prevTop = box.scrollTop;
  box.dataset.ready = '1';
  box.innerHTML = dmMessagesInnerHtml();
  wireDmMessageButtons();
  box.scrollTop = (firstRender || nearBottom) ? box.scrollHeight : prevTop;
}

function wireDmMessageButtons(){
  const box = document.getElementById('dmMessagesBox');
  if (!box) return;
  box.querySelectorAll('[data-dm-react-add]').forEach(b => b.addEventListener('click', e => openDmReactionPicker(e, b.dataset.dmReactAdd)));
  box.querySelectorAll('[data-dm-reactors]').forEach(b => b.addEventListener('click', e => showDmReactors(e, b.dataset.dmReactors, b.dataset.emoji)));
  box.querySelectorAll('[data-dm-translate]').forEach(b => b.addEventListener('click', () => toggleTranslateMessage(b.dataset.dmTranslate, b.dataset.translateText)));
}

function bindDmEvents(){
  const box = document.getElementById('dmMessagesBox');
  if (box){ box.dataset.ready = '1'; box.scrollTop = box.scrollHeight; }
  wireDmMessageButtons();
  setDmLastRead(activeChatChannel); // диалог сейчас открыт и виден — считаем прочитанным
  updateChatTabBadge();
  const input = document.getElementById('dmInput');
  const sendBtn = document.getElementById('dmSendBtn');
  if (sendBtn) sendBtn.addEventListener('click', sendDmMessage);
  if (input) input.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey){ e.preventDefault(); sendDmMessage(); }
  });
  const emojiBtn = document.getElementById('dmEmojiBtn');
  if (emojiBtn) emojiBtn.addEventListener('click', toggleDmComposerEmojiPicker);
}

async function sendDmMessage(){
  const input = document.getElementById('dmInput');
  if (!input) return;
  const text = input.value.trim();
  if (!text) return;
  const recipientId = activeChatChannel;
  const sendBtn = document.getElementById('dmSendBtn');
  if (sendBtn) sendBtn.disabled = true;
  await dbWrite(sb.from('direct_messages').insert({ sender_id: profile.id, recipient_id: recipientId, text }));
  input.value = '';
  await fetchDmData();
  renderDmMessages();
  if (sendBtn) sendBtn.disabled = false;
  input.focus();
}

function toggleDmComposerEmojiPicker(e){
  e.stopPropagation();
  closeChatPopups();
  const box = document.createElement('div');
  box.className = 'reaction-picker';
  box.innerHTML = CHAT_EMOJI.map(em => `<button type="button" class="emoji-item">${em}</button>`).join('');
  document.body.appendChild(box);
  const r = e.currentTarget.getBoundingClientRect();
  box.style.left = Math.max(8, r.left) + 'px';
  box.style.top = (r.top - box.offsetHeight - 6) + 'px';
  box.querySelectorAll('.emoji-item').forEach(btn => btn.addEventListener('click', () => {
    const input = document.getElementById('dmInput');
    if (input){ input.value += btn.textContent; input.focus(); }
    box.remove();
  }));
  setTimeout(() => {
    document.addEventListener('click', function closeOnce(ev){
      if (!box.contains(ev.target)){ box.remove(); document.removeEventListener('click', closeOnce); }
    });
  }, 0);
}

function openDmReactionPicker(e, msgId){
  e.stopPropagation();
  closeChatPopups();
  const box = document.createElement('div');
  box.className = 'reaction-picker';
  box.innerHTML = CHAT_EMOJI.map(em => `<button type="button" class="emoji-item">${em}</button>`).join('');
  document.body.appendChild(box);
  const r = e.currentTarget.getBoundingClientRect();
  box.style.left = Math.max(8, Math.min(r.left, window.innerWidth - box.offsetWidth - 8)) + 'px';
  box.style.top = (r.top - box.offsetHeight - 6) + 'px';
  box.querySelectorAll('.emoji-item').forEach(btn => btn.addEventListener('click', async ev => {
    ev.stopPropagation();
    await toggleDmReaction(msgId, btn.textContent);
    box.remove();
  }));
  setTimeout(() => {
    document.addEventListener('click', function closeOnce(ev){
      if (!box.contains(ev.target)){ box.remove(); document.removeEventListener('click', closeOnce); }
    });
  }, 0);
}

async function toggleDmReaction(msgId, emoji){
  const mine = dmReactions.find(r => r.message_id === msgId && r.user_id === profile.id);
  if (mine && mine.emoji === emoji){
    await dbWrite(sb.from('direct_message_reactions').delete().eq('id', mine.id));
  } else if (mine){
    await dbWrite(sb.from('direct_message_reactions').update({ emoji }).eq('id', mine.id));
  } else {
    await dbWrite(sb.from('direct_message_reactions').insert({ message_id: msgId, user_id: profile.id, emoji }));
  }
  await fetchDmData();
  renderDmMessages();
}

function showDmReactors(e, msgId, emoji){
  e.stopPropagation();
  closeChatPopups();
  const names = dmReactions.filter(r => r.message_id === msgId && r.emoji === emoji).map(r => profileName(r.user_id));
  if (!names.length) return;
  const box = document.createElement('div');
  box.className = 'reactors-popup';
  box.innerHTML = `<div class="rp-title">${emoji} — ${t('кто поставил','who reacted')}</div>` +
    names.map(n => `<div class="rp-name">${esc(n)}</div>`).join('');
  document.body.appendChild(box);
  const r = e.currentTarget.getBoundingClientRect();
  box.style.left = Math.max(8, Math.min(r.left, window.innerWidth - box.offsetWidth - 8)) + 'px';
  box.style.top = (r.bottom + 6) + 'px';
  setTimeout(() => {
    document.addEventListener('click', function closeOnce(ev){
      if (!box.contains(ev.target)){ box.remove(); document.removeEventListener('click', closeOnce); }
    });
  }, 0);
}

async function sendChatMessage(){
  const input = document.getElementById('chatInput');
  if (!input) return;
  const text = input.value.trim();
  if (!text) return;
  const payload = { author_id: profile.id, text };
  if (chatReplyingTo) payload.reply_to_id = chatReplyingTo.id;
  const sendBtn = document.getElementById('chatSendBtn');
  if (sendBtn) sendBtn.disabled = true;
  await dbWrite(sb.from('chat_messages').insert(payload));
  input.value = '';
  cancelChatReply();
  await fetchChatData();
  renderChatMessages();
  if (sendBtn) sendBtn.disabled = false;
  input.focus();
}

function startChatReply(id){
  const msg = chatMessages.find(m => m.id === id);
  if (!msg) return;
  chatReplyingTo = { id, authorName: profileName(msg.author_id), text: msg.text.slice(0, 120) };
  renderChatReplyBar();
  document.getElementById('chatInput')?.focus();
}
function cancelChatReply(){ chatReplyingTo = null; renderChatReplyBar(); }
function renderChatReplyBar(){
  const bar = document.getElementById('chatReplyBar');
  if (!bar) return;
  if (!chatReplyingTo){ bar.hidden = true; bar.innerHTML = ''; return; }
  bar.hidden = false;
  bar.innerHTML = `<div class="rb-body"><span class="rb-author">${t('Ответ для','Reply to')} ${esc(chatReplyingTo.authorName)}</span><span class="rb-text">${esc(chatReplyingTo.text)}</span></div><button type="button" class="rb-close" id="chatReplyCancelBtn">✕</button>`;
  document.getElementById('chatReplyCancelBtn').addEventListener('click', cancelChatReply);
}

function scrollToChatMessage(id){
  const box = document.getElementById('chatMessagesBox');
  if (!box) return;
  const el = box.querySelector(`[data-msgid="${CSS.escape(id)}"]`);
  if (!el) return;
  el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  el.classList.remove('flash');
  void el.offsetWidth;
  el.classList.add('flash');
}

function closeChatPopups(){
  document.querySelectorAll('.reaction-picker,.reactors-popup').forEach(e => e.remove());
}

function openChatReactionPicker(e, msgId){
  e.stopPropagation();
  closeChatPopups();
  const box = document.createElement('div');
  box.className = 'reaction-picker';
  box.innerHTML = CHAT_EMOJI.map(em => `<button type="button" class="emoji-item">${em}</button>`).join('');
  document.body.appendChild(box);
  const r = e.currentTarget.getBoundingClientRect();
  box.style.left = Math.max(8, Math.min(r.left, window.innerWidth - box.offsetWidth - 8)) + 'px';
  box.style.top = (r.top - box.offsetHeight - 6) + 'px';
  box.querySelectorAll('.emoji-item').forEach(btn => btn.addEventListener('click', async ev => {
    ev.stopPropagation();
    await toggleChatReaction(msgId, btn.textContent);
    box.remove();
  }));
  setTimeout(() => {
    document.addEventListener('click', function closeOnce(ev){
      if (!box.contains(ev.target)){ box.remove(); document.removeEventListener('click', closeOnce); }
    });
  }, 0);
}

async function toggleChatReaction(msgId, emoji){
  const mine = chatReactions.find(r => r.message_id === msgId && r.user_id === profile.id);
  if (mine && mine.emoji === emoji){
    await dbWrite(sb.from('chat_reactions').delete().eq('id', mine.id));
  } else if (mine){
    await dbWrite(sb.from('chat_reactions').update({ emoji }).eq('id', mine.id));
  } else {
    await dbWrite(sb.from('chat_reactions').insert({ message_id: msgId, user_id: profile.id, emoji }));
  }
  await fetchChatData();
  renderChatMessages();
}

function showChatReactors(e, msgId, emoji){
  e.stopPropagation();
  closeChatPopups();
  const names = chatReactions.filter(r => r.message_id === msgId && r.emoji === emoji).map(r => profileName(r.user_id));
  if (!names.length) return;
  const box = document.createElement('div');
  box.className = 'reactors-popup';
  box.innerHTML = `<div class="rp-title">${emoji} — ${t('кто поставил','who reacted')}</div>` +
    names.map(n => `<div class="rp-name">${esc(n)}</div>`).join('');
  document.body.appendChild(box);
  const r = e.currentTarget.getBoundingClientRect();
  box.style.left = Math.max(8, Math.min(r.left, window.innerWidth - box.offsetWidth - 8)) + 'px';
  box.style.top = (r.bottom + 6) + 'px';
  setTimeout(() => {
    document.addEventListener('click', function closeOnce(ev){
      if (!box.contains(ev.target)){ box.remove(); document.removeEventListener('click', closeOnce); }
    });
  }, 0);
}

// Закрепление: снимаем предыдущий закреп (если есть) перед установкой нового —
// иначе упрёмся в уникальный индекс chat_messages_pinned_unique
async function toggleChatPin(id){
  if (!isFullAccess()) return;
  const msg = chatMessages.find(m => m.id === id);
  if (!msg) return;
  if (msg.pinned){
    await dbWrite(sb.from('chat_messages').update({ pinned: false }).eq('id', id));
  } else {
    const current = chatMessages.find(m => m.pinned);
    if (current) await dbWrite(sb.from('chat_messages').update({ pinned: false }).eq('id', current.id));
    await dbWrite(sb.from('chat_messages').update({ pinned: true }).eq('id', id));
  }
  await fetchChatData();
  renderChatMessages();
}

async function deleteChatMessage(id){
  if (!isChatAdmin()) return;
  if (!confirm(t('Удалить сообщение?','Delete this message?'))) return;
  await dbWrite(sb.from('chat_messages').delete().eq('id', id));
  await fetchChatData();
  renderChatMessages();
}

async function banChatUser(userId){
  if (!isChatAdmin()) return;
  const name = profileName(userId);
  if (!confirm(`${t('Заблокировать в чате','Ban from chat')} «${name}»?`)) return;
  await dbWrite(sb.from('chat_banned').insert({ user_id: userId, banned_by: profile.id }));
  await fetchChatData();
  renderChatMessages();
}

// ---------------- смайлики в поле ввода сообщения ----------------
function toggleChatComposerEmojiPicker(e){
  e.stopPropagation();
  closeChatPopups();
  const box = document.createElement('div');
  box.className = 'reaction-picker';
  box.innerHTML = CHAT_EMOJI.map(em => `<button type="button" class="emoji-item">${em}</button>`).join('');
  document.body.appendChild(box);
  const r = e.currentTarget.getBoundingClientRect();
  box.style.left = Math.max(8, r.left) + 'px';
  box.style.top = (r.top - box.offsetHeight - 6) + 'px';
  box.querySelectorAll('.emoji-item').forEach(btn => btn.addEventListener('click', () => {
    const input = document.getElementById('chatInput');
    if (input){ input.value += btn.textContent; input.focus(); }
    box.remove();
  }));
  setTimeout(() => {
    document.addEventListener('click', function closeOnce(ev){
      if (!box.contains(ev.target)){ box.remove(); document.removeEventListener('click', closeOnce); }
    });
  }, 0);
}

// ================================================================
// ---------------- бегущая строка приложения ----------------
// Одна запись (public.app_ticker, id='main'): администратор запускает
// текст вручную (панель в «Чате») или кнопкой 📢 у сообщения — полоса
// показывается внизу экрана на ЛЮБОЙ вкладке МДР, не только в чате.
// По умолчанию выключается сама через 24 часа (expires_at), как и
// закреплённое сообщение чата на сайте PSD PRO.
// ================================================================
let tickerBarEl = null;
let tickerDismissedText = null;
try { tickerDismissedText = sessionStorage.getItem('mdr_ticker_dismissed'); } catch(e){}

function isTickerExpired(row){
  return !!(row && row.expires_at && new Date(row.expires_at).getTime() <= Date.now());
}

async function fetchTicker(){
  const { data } = await sb.from('app_ticker').select('*').eq('id', 'main').maybeSingle();
  appTicker = data || null;
}

function subscribeTickerRealtime(){
  sb.channel('app-ticker')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'app_ticker' }, async () => {
      await fetchTicker();
      renderTickerBar();
      if (activeTab === 'chat') renderTab('chat');
    })
    .subscribe();
}

function renderTickerBar(){
  const active = appTicker && appTicker.active && !isTickerExpired(appTicker) && appTicker.text;
  if (!active || appTicker.text === tickerDismissedText){
    if (tickerBarEl){ tickerBarEl.remove(); tickerBarEl = null; }
    return;
  }
  if (!tickerBarEl){
    tickerBarEl = document.createElement('div');
    tickerBarEl.className = 'app-ticker';
    document.body.appendChild(tickerBarEl);
  }
  const text = appTicker.text;
  const duration = Math.max(14, text.length * 0.26);
  tickerBarEl.innerHTML =
    `<span class="at-track" style="animation-duration:${duration}s">${esc(text)}</span>` +
    `<button type="button" class="at-close" title="${t('Скрыть','Hide')}">✕</button>`;
  tickerBarEl.querySelector('.at-close').addEventListener('click', () => {
    try { sessionStorage.setItem('mdr_ticker_dismissed', appTicker.text); } catch(e){}
    tickerDismissedText = appTicker.text;
    tickerBarEl.remove();
    tickerBarEl = null;
  });
}

async function startTicker(text, authorName){
  if (!isFullAccess()) return;
  await dbWrite(sb.from('app_ticker').update({
    text: String(text || '').slice(0, 500),
    author_name: authorName || profileName(profile.id),
    active: true,
    expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
    updated_at: new Date().toISOString(),
    updated_by: profile.id,
  }).eq('id', 'main'));
  await fetchTicker();
  renderTickerBar();
  if (activeTab === 'chat') renderTab('chat');
}
async function stopTicker(){
  if (!isFullAccess()) return;
  await dbWrite(sb.from('app_ticker').update({ active: false, updated_at: new Date().toISOString(), updated_by: profile.id }).eq('id', 'main'));
  await fetchTicker();
  renderTickerBar();
  if (activeTab === 'chat') renderTab('chat');
}
async function sendChatMessageToTicker(id){
  if (!isFullAccess()) return;
  const msg = chatMessages.find(m => m.id === id);
  if (!msg) return;
  if (!confirm(t('Отправить это сообщение в бегущую строку?','Send this message to the ticker?'))) return;
  await startTicker(msg.text, profileName(msg.author_id));
}

// ---------------- перевод сообщений прямо в чате (как в WeChat) ----------------
// Автоопределение исходного языка (sl=auto), перевод на текущий язык интерфейса —
// тот же бесплатный эндпоинт Google Translate без ключа, что уже используется для
// черновых переводов названий листов (см. translateRuToEn выше). Переводы не
// сохраняются в БД — только на экране у того, кто нажал, пока не обновит страницу.
let chatTranslations = new Map();       // id сообщения -> переведённый текст
let chatTranslationsVisible = new Set(); // id сообщений, у которых сейчас показан перевод

async function translateAuto(text, target){
  if (!text || !text.trim()) return '';
  try {
    const url = 'https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=' + target + '&dt=t&q=' + encodeURIComponent(text);
    const res = await fetch(url);
    const data = await res.json();
    return (data[0] || []).map(chunk => chunk[0]).join('');
  } catch (e){ return ''; }
}

async function toggleTranslateMessage(id, text){
  if (chatTranslationsVisible.has(id)){
    chatTranslationsVisible.delete(id);
    rerenderCurrentChatView();
    return;
  }
  chatTranslationsVisible.add(id);
  rerenderCurrentChatView(); // сразу показываем место под перевод, текст подставится чуть позже
  if (!chatTranslations.has(id)){
    const target = currentLang === 'en' ? 'en' : 'ru';
    const translated = await translateAuto(text, target);
    chatTranslations.set(id, translated || t('Не удалось перевести.','Translation failed.'));
    rerenderCurrentChatView();
  }
}
function rerenderCurrentChatView(){
  if (activeTab !== 'chat') return;
  if (activeChatChannel === 'group') renderChatMessages();
  else renderDmMessages();
}

init();
