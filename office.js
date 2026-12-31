// Присутствие («кто онлайн») и вкладка «Кабинет»: за столами сидят человечки сотрудников.
//
// Присутствие — Supabase Realtime Presence на канале 'mdr-office': в базе ничего не хранится. В канал передаётся только
// внутренний id пользователя и признак «отошёл» (без имён и почт); имена берутся из списка «Пользователи» уже на странице.
// Наблюдатели в офис не входят и вкладку не видят. «Отошёл» = нет движений мышью/клавиш 5 минут.
// Администратор и ГИП всегда сидят на своих местах; остальные — только когда они сейчас в МДР (так видно, кто на работе).
// При открытии вкладки вы входите в кабинет через дверь и идёте к своему столу, сидящие в сети машут вам рукой.
// Использует глобальные переменные и функции приложения (profile, allProfiles, employees, sortedEmployeesByRole, ...).

// ТЕСТ: пока true — в кабинете все сотрудники показаны за столами «в сети» (чтобы оценить внешний вид).
// Когда внешность будет готова, поставьте false (или попросите меня) — тогда за столами сидят только те, кто реально в сети.
let OFFICE_SHOW_ALL_ONLINE = false;

let officePresence = {};          // id профиля -> { idle: bool }
let officeChannel = null;
let officeLastActivity = Date.now();
let officeIdle = false;
let officeTimer = 0;
let officeSyncedOnce = false;     // первая синхронизация — список тех, кто уже в сети: звуков для них нет
const OFFICE_IDLE_MS = 5 * 60 * 1000;

function startPresence(){
  if (officeChannel) return; // наблюдатели тоже отмечаются в сети (их видно в кабинете 3), хотя вкладку «Кабинет» они не видят
  officeEnsureStyle(); // стили точек в чате нужны и без захода на вкладку «Офис»
  officeChannel = sb.channel('mdr-office', { config: { presence: { key: profile.id } } });
  officeChannel
    .on('presence', { event: 'sync' }, onPresenceSync)
    .subscribe((status) => { if (status === 'SUBSCRIBED') officeTrack(); });
  ['mousemove', 'keydown', 'mousedown', 'scroll', 'touchstart'].forEach(ev => window.addEventListener(ev, officeActivity, { passive: true }));
  officeTimer = setInterval(officeCheckIdle, 30000);
}
function stopPresence(){
  if (officeTimer){ clearInterval(officeTimer); officeTimer = 0; }
  ['mousemove', 'keydown', 'mousedown', 'scroll', 'touchstart'].forEach(ev => window.removeEventListener(ev, officeActivity));
  if (officeChannel){
    try { officeChannel.untrack(); sb.removeChannel(officeChannel); } catch (e) {}
    officeChannel = null;
  }
  officePresence = {};
  officeSyncedOnce = false;
}
function officeTrack(){
  if (!officeChannel) return;
  try { Promise.resolve(officeChannel.track({ id: profile.id, idle: officeIdle, at: Date.now() })).catch(() => {}); } catch (e) {}
}
function officeActivity(){
  officeLastActivity = Date.now();
  if (officeIdle){ officeIdle = false; officeTrack(); }
}
function officeCheckIdle(){
  const idle = Date.now() - officeLastActivity > OFFICE_IDLE_MS;
  if (idle !== officeIdle){ officeIdle = idle; officeTrack(); }
}
function onPresenceSync(){
  const state = officeChannel.presenceState();
  const next = {};
  Object.keys(state).forEach(key => {
    const metas = state[key] || [];
    if (metas.length) next[key] = { idle: metas.every(m => m.idle) }; // открыто несколько вкладок: «отошёл», только если отошёл везде
  });
  const prev = officePresence;
  officePresence = next;
  if (officeSyncedOnce) Object.keys(next).forEach(id => { if (!prev[id] && id !== profile.id) officeOnJoin(id); }); // кто-то вошёл в МДР
  officeSyncedOnce = true;
  officeUpdateUi();
}
// 'online' | 'away' | 'offline'
function officeStatus(profileId){
  const p = profileId ? officePresence[profileId] : null;
  return !p ? 'offline' : p.idle ? 'away' : 'online';
}
const OFFICE_STATUS_TEXT = { online: 'в сети', away: 'отошёл(ла)', offline: 'не в сети' };

// ---- звуки: скрип двери, затем шаги — цокот каблуков (девушка) или топот ботинок (мужчина); наблюдатель ещё и здоровается «Ни хао» ----
// Слышны всем, кроме наблюдателей, на любой вкладке МДР: когда кто-то заходит в МДР (и когда вы сами идёте к своему столу во вкладке «Кабинет»).
// Звук можно выключить кнопкой в заголовке вкладки «Кабинет».
let officeAudio = null;
let officeSoundBusyUntil = 0;
const officeJoinSeen = {};
function officeSoundEnabled(){ try { return localStorage.getItem('mdr_office_sound') !== 'off'; } catch (e) { return true; } }
function officeSetSound(on){
  try { localStorage.setItem('mdr_office_sound', on ? 'on' : 'off'); } catch (e) {}
  const b = document.getElementById('officeSoundBtn');
  if (b) b.textContent = on ? '🔊 Звук' : '🔇 Звук выключен';
  if (on) officePlaySound('m', false, 1.6); // проверочный скрип и пара шагов
}
function officeAudioCtx(){
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    if (!officeAudio) officeAudio = new AC();
    if (officeAudio.state === 'suspended' && officeAudio.resume) officeAudio.resume();
    return officeAudio;
  } catch (e) { return null; }
}
// раскладка по времени: скрип (с 0 с), шаги с 0,8 с до конца пути, приветствие — после последнего шага
function officeSoundPlan(kind, viewer, total){
  const gap = kind === 'f' ? 0.36 : 0.46, first = 0.8;
  const last = Math.max(first + gap * 3, (total || 3.4) - 0.25);
  const n = Math.max(4, Math.floor((last - first) / gap) + 1), steps = [];
  for (let i = 0; i < n; i++) steps.push({ t: first + i * gap, v: i % 2 ? 0.75 : 1 });
  return { creakAt: 0, steps, greetAt: viewer ? steps[n - 1].t + gap + 0.15 : null };
}
let officeNoise = null;
function officeNoiseBuf(c){
  if (!officeNoise){ officeNoise = c.createBuffer(1, Math.floor(c.sampleRate * 0.3), c.sampleRate); const d = officeNoise.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1; }
  return officeNoise;
}
function officeSndCreak(c, t0){
  const dur = 0.95, o = c.createOscillator(), g = c.createGain(), f = c.createBiquadFilter(), lfo = c.createOscillator(), lg = c.createGain();
  o.type = 'sawtooth';
  o.frequency.setValueAtTime(150, t0); o.frequency.exponentialRampToValueAtTime(330, t0 + dur * 0.45); o.frequency.exponentialRampToValueAtTime(210, t0 + dur);
  f.type = 'bandpass'; f.Q.value = 6;
  f.frequency.setValueAtTime(700, t0); f.frequency.linearRampToValueAtTime(1400, t0 + dur * 0.5); f.frequency.linearRampToValueAtTime(900, t0 + dur);
  lfo.frequency.value = 23; lg.gain.value = 60; lfo.connect(lg); lg.connect(o.frequency); // дрожание — «скрип»
  g.gain.setValueAtTime(0.0001, t0); g.gain.linearRampToValueAtTime(0.2, t0 + 0.08); g.gain.setValueAtTime(0.2, t0 + dur * 0.7); g.gain.linearRampToValueAtTime(0.0001, t0 + dur);
  o.connect(f); f.connect(g); g.connect(c.destination);
  o.start(t0); lfo.start(t0); o.stop(t0 + dur + 0.05); lfo.stop(t0 + dur + 0.05);
}
// шаг ботинка: глухой низкий удар и шорох подошвы
function officeSndBoot(c, t, v){
  const o = c.createOscillator(), g = c.createGain();
  o.type = 'sine'; o.frequency.setValueAtTime(130, t); o.frequency.exponentialRampToValueAtTime(52, t + 0.12);
  g.gain.setValueAtTime(0.55 * v, t); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.16);
  o.connect(g); g.connect(c.destination); o.start(t); o.stop(t + 0.18);
  const n = c.createBufferSource(), nf = c.createBiquadFilter(), ng = c.createGain();
  n.buffer = officeNoiseBuf(c); nf.type = 'lowpass'; nf.frequency.value = 520;
  ng.gain.setValueAtTime(0.35 * v, t); ng.gain.exponentialRampToValueAtTime(0.0001, t + 0.1);
  n.connect(nf); nf.connect(ng); ng.connect(c.destination); n.start(t); n.stop(t + 0.12);
}
// цок каблука: короткий звонкий щелчок
function officeSndHeel(c, t, v){
  const n = c.createBufferSource(), nf = c.createBiquadFilter(), ng = c.createGain();
  n.buffer = officeNoiseBuf(c); nf.type = 'bandpass'; nf.frequency.value = 3000; nf.Q.value = 3;
  ng.gain.setValueAtTime(0.6 * v, t); ng.gain.exponentialRampToValueAtTime(0.0001, t + 0.045);
  n.connect(nf); nf.connect(ng); ng.connect(c.destination); n.start(t); n.stop(t + 0.06);
  const o = c.createOscillator(), g = c.createGain();
  o.type = 'triangle'; o.frequency.setValueAtTime(1800, t); o.frequency.exponentialRampToValueAtTime(900, t + 0.05);
  g.gain.setValueAtTime(0.18 * v, t); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.06);
  o.connect(g); g.connect(c.destination); o.start(t); o.stop(t + 0.08);
}
function officeSayNihao(){
  try {
    if (!window.speechSynthesis || typeof SpeechSynthesisUtterance === 'undefined') return;
    const u = new SpeechSynthesisUtterance('你好'); u.lang = 'zh-CN';
    const v = (window.speechSynthesis.getVoices() || []).find(x => /^zh/i.test(x.lang));
    if (v) u.voice = v; else { u.text = 'Ни хао'; u.lang = 'ru-RU'; } // нет китайского голоса — говорим по-русски
    u.rate = 0.85; window.speechSynthesis.speak(u);
  } catch (e) {}
}
function officePlaySound(kind, viewer, total){
  if (isViewer() || !officeSoundEnabled()) return;
  const c = officeAudioCtx();
  if (!c) return;
  const plan = officeSoundPlan(kind, viewer, total), t0 = c.currentTime + 0.05;
  officeSndCreak(c, t0 + plan.creakAt);
  plan.steps.forEach(st => (kind === 'f' ? officeSndHeel : officeSndBoot)(c, t0 + st.t, st.v));
  if (plan.greetAt != null) setTimeout(officeSayNihao, Math.round((0.05 + plan.greetAt) * 1000));
}
// кто-то вошёл в МДР (в сети появился новый человек)
function officeOnJoin(id){
  if (isViewer() || !officeSoundEnabled()) return; // слышат все, кроме наблюдателей — на любой вкладке МДР
  const now = Date.now();
  if (officeJoinSeen[id] && now - officeJoinSeen[id] < 60000) return; // не чаще раза в минуту на человека
  officeJoinSeen[id] = now;
  const key = (x) => (x || '').trim().toLowerCase();
  const p = allProfiles.find(x => x.id === id);
  if (!p) return;
  const e = employees.find(x => key(x.email) === key(p.email));
  const viewer = (e ? e.role : p.role) === 'viewer';
  const g = (e && (officeLookFor(e.full_name, e.email).gender || e.gender)) || null;
  const kind = g === 'f' || g === 'ж' ? 'f' : 'm';
  const wait = Math.max(0, officeSoundBusyUntil - now);
  officeSoundBusyUntil = Math.max(now, officeSoundBusyUntil) + 4500;
  if (wait) setTimeout(() => officePlaySound(kind, viewer, 3.4), wait); else officePlaySound(kind, viewer, 3.4); // несколько вошедших подряд — по очереди
}

// ---- что обновить на экране при изменении присутствия ----
function officeUpdateUi(){
  officeApplyChatDots();
  const room = document.getElementById('officeRoom');
  if (room && activeTab === 'office'){
    officeUpdateCount();
    if (officeArriving) return; // пока вы идёте к столу, комнату не перерисовываем (после прихода она обновится)
    room.innerHTML = officeRoomHtml();
  }
}
// зелёная/жёлтая точка у людей в списке чата
function officeApplyChatDots(){
  document.querySelectorAll('.chat-sidebar-item[data-channel]').forEach(el => {
    const status = officeStatus(el.dataset.channel);
    el.classList.toggle('online', status === 'online');
    el.classList.toggle('away', status === 'away');
  });
}
function officeUpdateCount(){
  const el = document.getElementById('officeCount');
  if (!el) return;
  const desks = officeDesks();
  const on = desks.filter(d => d.status === 'online').length, away = desks.filter(d => d.status === 'away').length;
  const viewers = officeViewerDesks(), vOn = viewers.filter(d => d.status !== 'offline').length;
  el.textContent = 'В сети: ' + on + (away ? ' · отошли: ' + away : '') + ' · всего: ' + desks.length + (viewers.length ? ' · наблюдатели: ' + vOn + ' из ' + viewers.length : '') + (OFFICE_SHOW_ALL_ONLINE ? ' · режим теста: показаны все' : '');
}

// ---- внешний вид персонажей ----
// Наблюдатели — наши коллеги из Хэбэя: тёплый светлый оттенок кожи, чёрные волосы, узкий разрез глаз (look.east или o.east).
// Чтобы человечек был похож на человека, задайте ему вид здесь. Ключ — e-mail или «имя фамилия» (строчными буквами, как в списке «Пользователи»).
//   hair:   цвет волос — название (чёрный, тёмный, каштановый, коричневый, русый, светло-русый, блонд, жёлтый, рыжий, седой, белый, красный, синий, розовый)
//           или код вида '#7a3b2e'
//   length: длина и укладка волос — короткие | средние | длинные | пучок | лысый | назад (короткие, зачёсанные назад) | как у парня (мужская короткая стрижка у девушки)
//   skin:   цвет кожи кодом вида '#f0c19c' (необязательно);  glasses: true/false — очки;  beard: true/false — борода
// Всё, что не задано, берётся из «внешности по умолчанию» (по имени человека).
//   outfit: одежда — рубашка | костюм | толстовка | футболка;  cloth: цвет одежды кодом '#6b7280'
//   cap: true — кепка (capColor — её цвет кодом; capSide: true — козырёк повёрнут вбок);  tall: true — высокий (фигурка вытянута);
//   одежда «свитер на замке» — голубая рубашка и зелёный свитер на молнии (цвет свитера — cloth)
//   laptop: false — нет ноутбука (по умолчанию у всех ноутбук и монитор);  monitors: 0 | 1 | 2 — число мониторов (по умолчанию 1)
//   legs: низ — джинсы | брюки | юбка (видно, когда человек идёт; по умолчанию: у женщин юбка, у мужчин по одежде)
//   outfit 'спортивный костюм' — молния до горла, полосы по бокам и спортивные штаны того же цвета (цвет — cloth, по умолчанию светло-серый)
//   outfit 'комбинезон' — цельный комбинезон с капюшоном, молнией и накладными карманами, штанины того же цвета (цвет — cloth, по умолчанию ярко-красный)
//   forehead: true — лоб побольше (линия волос выше);  stubble: false — совсем гладко выбрит (по умолчанию у мужчин лёгкая тень щетины)
//   age: возраст на вид (по умолчанию 35: лёгкие носогубные складки; до 27 лет — без морщинок, глаза крупнее, румянец ярче; от 50 — заметнее складки)
//   slim: true — худой (фигурка уже в плечах);  gender: 'м' или 'ж' — пол, если он не указан во вкладке «Пользователи»
// Если человек есть в этом списке, очки и борода по умолчанию выключены (включаются только явно).
// Пример:  'иван петров': { hair: 'рыжий', length: 'короткие', glasses: true },
const OFFICE_LOOKS = {
  // администратор: чёрные волосы, кожа светлая, чуть темнее остальных, в рубашке, без очков
  'bekzat.kaiyrtaev@gmail.com': { hair: 'чёрный', length: 'короткие', skin: '#f0c19c', outfit: 'рубашка', glasses: false, beard: false, stubble: false, forehead: true },
  'gulzhamal ashikova': { hair: 'жёлтый', length: 'как у парня', outfit: 'комбинезон', skin: '#f7d6bd' },   // девушка: короткая стрижка как у парня, жёлтые волосы                 // девушка, короткая стрижка, светлые волосы
  'laura salynina': { hair: 'коричневый', length: 'длинные', legs: 'брюки', skin: '#f7d6bd' },                  // прямые коричневые волосы до лопаток
  'aidan uspenbetov': { outfit: 'толстовка', cap: true, capSide: true, tall: true },          // высокий, джинсы и толстовка с капюшоном, кепка
  'arailym auzhan': { hair: 'чёрный', length: 'длинные', skin: '#f7d6bd', outfit: 'костюм', cloth: '#1c1c22', age: 24, legs: 'джинсы' },   // светлая кожа, чёрные волосы до лопаток, чёрный пиджак
  'eldar kalabergen': { gender: 'м', hair: 'чёрный', length: 'короткие', tall: true, slim: true },   // мужчина, высокий и худой, короткая стрижка, чёрные волосы
  'kirill nikitin': { hair: 'блонд', length: 'назад', skin: '#f7d6bd', outfit: 'рубашка', cloth: '#8fbdf0' },    // светлая кожа, светлые волосы зачёсаны назад, голубая рубашка
  'denis akhmetov': { outfit: 'свитер', cloth: '#7a4e2d', laptop: false },   // средний рост, джинсы и коричневый свитер; только монитор (ноутбука нет)
  'zhanna murzassova': { monitors: 2, outfit: 'спортивный костюм', skin: '#f7d6bd', length: 'средние' },
  'laura bolebieva': { hair: 'коричневый', length: 'длинные', skin: '#f7d6bd' },                                     // светлая кожа
  'anuarbek': { skin: '#f7d6bd' },                                          // светлая кожа                                      // ноутбук и два монитора
  'arstan zhakupov': { hair: 'чёрный', length: 'короткие', skin: '#b9855a', tall: true, outfit: 'свитер на замке', laptop: true }, // высокий, смуглый, голубая рубашка и зелёный свитер на молнии, работает на ноутбуке
};
const OFFICE_OUTFITS = {
  'рубашка': 'shirt', 'shirt': 'shirt', 'костюм': 'suit', 'suit': 'suit', 'толстовка': 'hoodie', 'худи': 'hoodie', 'hoodie': 'hoodie', 'футболка': 'tshirt', 'tshirt': 'tshirt',
  'свитер': 'sweater', 'пуловер': 'sweater', 'джемпер': 'sweater', 'sweater': 'sweater', 'свитер на замке': 'zipsweater', 'кофта': 'zipsweater', 'zipsweater': 'zipsweater',
  'спортивный костюм': 'tracksuit', 'спортивный': 'tracksuit', 'костюм спортивный': 'tracksuit', 'tracksuit': 'tracksuit',
  'комбинезон': 'jumpsuit', 'комбез': 'jumpsuit', 'jumpsuit': 'jumpsuit',
};
const OFFICE_HAIR_COLORS = {
  'чёрный': '#1f1812', 'черный': '#1f1812', 'тёмный': '#2b2018', 'темный': '#2b2018', 'каштановый': '#5a3a28', 'коричневый': '#6b4a2f',
  'жёлтый': '#f2cc3a', 'желтый': '#f2cc3a', 'русый': '#8a6d46', 'светло-русый': '#b08f5a', 'блонд': '#d8b44a', 'светлый': '#d8b44a', 'рыжий': '#b5502a', 'седой': '#b4b4b4', 'белый': '#e6e6e6',
  'красный': '#b3262e', 'синий': '#2d5fd6', 'розовый': '#e86aa8',
};
const OFFICE_HAIR_LENGTHS = {
  'короткие': 'short', 'короткая': 'short', 'short': 'short', 'средние': 'medium', 'средняя': 'medium', 'каре': 'medium', 'medium': 'medium',
  'назад': 'slick', 'зачёсанные назад': 'slick', 'зачесанные назад': 'slick', 'slick': 'slick',
  'как у парня': 'boycut', 'мужская': 'boycut', 'под парня': 'boycut', 'boycut': 'boycut',
  'длинные': 'long', 'длинная': 'long', 'long': 'long', 'пучок': 'bun', 'bun': 'bun', 'лысый': 'bald', 'лысая': 'bald', 'bald': 'bald',
};
function officeLookFor(name, email){
  const k1 = (email || '').trim().toLowerCase(), k2 = (name || '').trim().toLowerCase();
  const entry = OFFICE_LOOKS[k1] || OFFICE_LOOKS[k2];
  const raw = entry || {};
  const hairName = (raw.hair || '').toString().trim().toLowerCase();
  const hex = (v) => /^#[0-9a-f]{3,8}$/i.test(v || '') ? v : null;
  return {
    hair: hex(hairName) || OFFICE_HAIR_COLORS[hairName] || null,
    length: OFFICE_HAIR_LENGTHS[(raw.length || '').toString().trim().toLowerCase()] || null,
    skin: hex(raw.skin),
    // у людей из списка внешности очки и борода выключены, пока не заданы явно; у остальных — по умолчанию (по имени)
    glasses: typeof raw.glasses === 'boolean' ? raw.glasses : (entry ? false : null),
    beard: typeof raw.beard === 'boolean' ? raw.beard : (entry ? false : null),
    outfit: OFFICE_OUTFITS[(raw.outfit || '').toString().trim().toLowerCase()] || null,
    cloth: hex(raw.cloth),
    cap: raw.cap === true,
    capColor: hex(raw.capColor),
    capSide: raw.capSide === true,
    forehead: raw.forehead === true,
    stubble: typeof raw.stubble === 'boolean' ? raw.stubble : true,
    tall: raw.tall === true,
    slim: raw.slim === true,
    laptop: typeof raw.laptop === 'boolean' ? raw.laptop : true,   // у всех ноутбук, если не сказано иное
    monitors: [0, 1, 2].includes(raw.monitors) ? raw.monitors : 1, // и монитор рядом
    legs: { 'джинсы': 'jeans', 'jeans': 'jeans', 'брюки': 'trousers', 'trousers': 'trousers', 'юбка': 'skirt', 'skirt': 'skirt' }[(raw.legs || '').toString().trim().toLowerCase()] || null,
    age: Number.isFinite(+raw.age) && +raw.age > 0 ? +raw.age : null,
    gender: { 'м': 'm', 'm': 'm', 'мужчина': 'm', 'ж': 'f', 'f': 'f', 'женщина': 'f' }[(raw.gender || '').toString().trim().toLowerCase()] || null,
  };
}

// ---- столы: руководство (администратор, ГИП, помощник ГИПа) — наверху, затем остальные сотрудники ----
// Столы получают все сотрудники из списка «Пользователи» (кроме наблюдателей) + администратор. Имена — из вкладки «Пользователи».
// наблюдатели (сотрудники с ролью «наблюдатель» из списка «Пользователи»): за длинным столом в кабинете 3, сидят только те, кто в сети
function officeViewerDesks(){
  const key = (s) => (s || '').trim().toLowerCase();
  return sortedEmployeesByRole().filter(e => e.role === 'viewer').map(e => {
    const p = allProfiles.find(x => key(x.email) === key(e.email));
    const d = { name: e.full_name || e.email || 'Без имени', email: e.email, role: 'viewer', gender: officeLookFor(e.full_name, e.email).gender || e.gender || null, profileId: p ? p.id : null, admin: false, lead: false, east: true, table: true };
    d.status = OFFICE_SHOW_ALL_ONLINE ? 'online' : officeStatus(d.profileId);
    d.me = !!d.profileId && d.profileId === profile.id;
    d.seated = d.status !== 'offline';
    return d;
  });
}
function officeDesks(){
  const key = (s) => (s || '').trim().toLowerCase();
  const desks = sortedEmployeesByRole().filter(e => e.role !== 'viewer').map(e => {
    const p = allProfiles.find(x => key(x.email) === key(e.email));
    return { name: e.full_name || e.email || 'Без имени', email: e.email, role: e.role, gender: officeLookFor(e.full_name, e.email).gender || e.gender || null, profileId: p ? p.id : null, admin: isAdminEmail(e.email) };
  });
  const known = new Set(desks.map(d => d.profileId).filter(Boolean));
  // администратор может не быть в списке «Пользователи» — стол ему всё равно нужен, даже если он не в сети
  allProfiles.filter(p => isAdminEmail(p.email) && !known.has(p.id)).forEach(p => {
    desks.push({ name: p.full_name || p.email, email: p.email, role: p.role, gender: null, profileId: p.id, admin: true }); known.add(p.id);
  });
  // зарегистрированные, но не внесённые во вкладку «Пользователи», столов не получают: за столами только люди из этого списка
  desks.forEach(d => {
    d.status = OFFICE_SHOW_ALL_ONLINE ? 'online' : officeStatus(d.profileId);
    d.me =!!d.profileId && d.profileId === profile.id;
    d.lead = !!d.admin || d.role === 'gip' || d.role === 'gip_assistant';
    d.rank = d.admin ? 0 : d.role === 'gip' ? 1 : d.role === 'gip_assistant' ? 2 : 3;
    // администратор и ГИП сидят на месте всегда; остальные — только когда они в МДР
    d.seated = d.admin || d.role === 'gip' || d.status !== 'offline';
  });
  // руководство: администратор → ГИП → помощник ГИПа; дальше — как в списке «Пользователи» (по алфавиту)
  return desks.map((d, i) => ({ d, i })).sort((a, b) => a.d.rank - b.d.rank || a.i - b.i).map(x => x.d);
}
function officeRoleLabel(d){
  if (d.admin) return 'Администратор';
  return (typeof ROLE_LABELS !== 'undefined' && ROLE_LABELS[d.role]) || '';
}

// ---- рисование ----
function officeEsc(s){ return (s ?? '').toString().replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
// у каждого человечка свой вид по умолчанию (цвет кожи и волос, причёска, очки, борода) — по имени, поэтому он не меняется от показа к показу
function officeHash(str){ let h = 2166136261; for (let i = 0; i < str.length; i++){ h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
function officePick(arr, seed, shift){ return arr[(seed >>> shift) % arr.length]; }

const OFFICE_SKIN = ['#f7d6bd', '#f0c19c', '#dba67d', '#b98159'];
const OFFICE_SKIN_EAST = ['#f4d9b6', '#efcea6', '#f1d3ad'];
const OFFICE_HAIR_EAST = ['#14110f', '#1a1512', '#201a15'];
const OFFICE_HAIR_M = ['#1f1812', '#2b2018', '#33261b', '#3d2c1f']; // у всех мужчин тёмные волосы и короткая стрижка
const OFFICE_HAIR_F = ['#2b2018', '#5a2f22', '#7a3b2e', '#c79a2a', '#a8452a'];
const OFFICE_SHIRT_M = ['#3b82f6', '#2f7fd0', '#4f6fe0', '#2a9d8f'];
const OFFICE_SHIRT_F = ['#ec4899', '#e0568a', '#b45be0', '#ef6a6a'];

// причёска: back — волосы за головой/плечами, front — чёлка и макушка поверх лба
function officeHairSvgBase(length, f, hair, style){
  const long = 'M46.2 38 Q42.8 16 60 15.6 Q77.2 16 73.8 38 L75.2 62 Q68 60 67.4 50 L52.6 50 Q52 60 44.8 62 Z';
  const bob = 'M46.6 37 Q43 17 60 16.4 Q77 17 73.4 37 L73.8 51 Q66 54 66 45 L54 45 Q54 54 46.2 51 Z';
  const cap = '<path d="M48.4 34 Q50 21 60 21 Q70 21 71.6 34 Q66.4 27 60 26.6 Q53.6 27 48.4 34 Z" fill="' + hair + '"/><path d="M60 21.4 Q56 27 51.4 31 M60 21.4 Q64 26 69 29" fill="none" stroke="rgba(255,255,255,.28)" stroke-width="1.3" stroke-linecap="round"/>';
  const shortM = [
    '<path d="M48.4 34 Q47.6 20 60 19.8 Q72.4 20 71.6 34 Q70.4 26.6 60 26.2 Q49.6 26.6 48.4 34 Z" fill="' + hair + '"/>',
    '<path d="M48.2 35 Q46.8 19 60 19 Q73.2 19 71.8 35 Q69 27 62 26.6 Q56 30.4 49.6 31.4 Z" fill="' + hair + '"/>',
    '<path d="M48 34.6 Q46.6 18.6 61 18.6 Q74 19.4 72 34.6 Q69.6 25.4 64 25 Q56 24 53 27.4 Q50 29.8 48 34.6 Z" fill="' + hair + '"/>',
  ][style % 3] + '<path d="M54 21.4 Q60 19.6 66 21.8" fill="none" stroke="rgba(255,255,255,.22)" stroke-width="1.3" stroke-linecap="round"/>';
  if (length === 'boycut') return { back: '', front: shortM };
  if (length === 'bald') return { back: '', front: '<path d="M52 24 Q60 20.4 68 24" fill="none" stroke="rgba(255,255,255,.35)" stroke-width="1.6" stroke-linecap="round"/>' };
  const strands = '<path d="M47.2 40 Q43.4 58 45.6 74 Q50.6 76 52.6 70 Q51 56 53 42 Z M72.8 40 Q76.6 58 74.4 74 Q69.4 76 67.4 70 Q69 56 67 42 Z" fill="' + hair + '"/><path d="M46 52 Q45 62 46.4 70 M74 52 Q75 62 73.6 70" fill="none" stroke="rgba(255,255,255,.2)" stroke-width="1.2" stroke-linecap="round"/>';
  // короткие волосы, зачёсанные назад: линия роста выше, видны полосы расчёски
  if (length === 'slick') return { back: '', front: '<path d="M48.6 33 Q47.8 19.6 60 19 Q72.2 19.6 71.4 33 Q70.2 24.4 60 23.2 Q49.8 24.4 48.6 33 Z" fill="' + hair + '"/><path d="M52 24.4 Q60 21.2 68 24.4 M50.4 28.4 Q60 24.6 69.6 28.4 M60 20.2 V23" fill="none" stroke="rgba(255,255,255,.35)" stroke-width="1" stroke-linecap="round"/><path d="M52 25 Q60 22.4 68 25" fill="none" stroke="rgba(0,0,0,.12)" stroke-width="1" stroke-linecap="round"/>' };
  if (length === 'long') return { back: '<path d="' + long + '" fill="' + hair + '"/>', front: cap, strands };
  if (length === 'medium') return { back: '<path d="' + bob + '" fill="' + hair + '"/>', front: cap };
  if (length === 'bun') return { back: '<circle cx="60" cy="14.6" r="6" fill="' + hair + '"/><path d="M47.6 36 Q46 20 60 19.6 Q74 20 72.4 36 Q70 28 60 27.6 Q50 28 47.6 36 Z" fill="' + hair + '"/>', front: '<path d="M60 21 Q56 26 51.6 30 M60 21 Q64 25 68.4 28" fill="none" stroke="rgba(255,255,255,.28)" stroke-width="1.3" stroke-linecap="round"/>' };
  // короткая женская стрижка (пикси): уши открыты, объём на макушке, чёлка набок, мягкие прядки у висков; длиннее — «средние» (каре)
  if (f) return {
    back: '<path d="M46.4 36 Q43 15.6 60 15 Q77 15.6 73.6 36 L73 40.6 Q71 41.4 69.8 38.6 L68 32 Q60 26 52 32 L50.2 38.6 Q49 41.4 47 40.6 Z" fill="' + hair + '"/>',
    front: '<path d="M47.4 35.4 Q44.6 16.8 60 16.4 Q75.6 16.8 72.6 33.8 Q71.8 28.6 68 26.2 Q63.6 25 58 26.4 Q52.6 28.4 50.4 35.6 Q49.4 37.4 47.4 35.4 Z" fill="' + hair + '"/>' +
      '<path d="M50.4 31.6 Q48.8 37.4 50 42.2 Q52 39.6 52 34.4 Z M69.6 31.6 Q71.2 37.4 70 42.2 Q68 39.6 68 34.4 Z" fill="' + hair + '"/>' +
      '<path d="M60 17.6 Q55.4 23.6 51.4 29.6 M64.4 18 Q60 23.4 56.2 27 M68 19.4 Q66.4 23 65.2 25.6" fill="none" stroke="rgba(255,255,255,.32)" stroke-width="1.1" stroke-linecap="round"/>' +
      '<path d="M50.8 34 Q50 38 50.6 41 M69.2 34 Q70 38 69.4 41" fill="none" stroke="rgba(0,0,0,.2)" stroke-width=".5" stroke-linecap="round"/>'
  };
  return { back: '', front: shortM }; // короткие мужские
}

// оттенок цвета: amt от -1 (темнее) до 1 (светлее)
function officeShade(hex, amt){
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex || '');
  if (!m) return hex;
  let h = m[1]; if (h.length === 3) h = h.split('').map(c => c + c).join('');
  const n = parseInt(h, 16), t = amt < 0 ? 0 : 255, p = Math.abs(amt);
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map(c => Math.round(c + (t - c) * p));
  return '#' + ch.map(c => c.toString(16).padStart(2, '0')).join('');
}
// причёска с прорисованными прядями и бликами (поверх базовой формы)
function officeHairSvg(length, f, hair, style, high){
  const h = officeHairSvgBase(length, f, hair, style);
  if (length === 'bald') return h;
  const dark = 'rgba(0,0,0,.26)', light = 'rgba(255,255,255,.34)';
  h.front += '<path d="M51.6 24.4 Q55 21.4 60 21.8 M60 21.8 Q65.4 21.4 68.6 24.6 M49.6 29.4 Q50.2 25.6 53 23.4 M70.4 29.4 Q69.8 25.6 67 23.4" fill="none" stroke="' + dark + '" stroke-width=".7" stroke-linecap="round"/>' +
    '<path d="M54 23 Q60 20.6 66 23.2" fill="none" stroke="' + light + '" stroke-width="1.1" stroke-linecap="round"/>';
  if (length === 'long' || length === 'medium'){
    h.back += '<path d="M47.6 22 Q43.8 40 46 58 M72.4 22 Q76.2 40 74 58 M50 20 Q46.4 36 47.6 52" fill="none" stroke="rgba(255,255,255,.2)" stroke-width="1.1" stroke-linecap="round"/>' +
      '<path d="M46.4 30 Q44.6 44 45.8 56 M73.6 30 Q75.4 44 74.2 56" fill="none" stroke="' + dark + '" stroke-width=".7" stroke-linecap="round"/>';
  }
  if (length === 'long' && h.strands) h.strands += '<path d="M48.4 46 Q46.6 58 47.8 69 M71.6 46 Q73.4 58 72.2 69" fill="none" stroke="rgba(255,255,255,.2)" stroke-width="1" stroke-linecap="round"/><path d="M50 50 Q49 60 50 68 M70 50 Q71 60 70 68" fill="none" stroke="' + dark + '" stroke-width=".6" stroke-linecap="round"/>';
  if (length === 'bun') h.back += '<path d="M56.4 12.6 q3.6 -2 7.2 0 M55.6 15.4 q4.4 -2.4 8.8 0 M57 17.4 q3 -1.4 6 0" fill="none" stroke="' + dark + '" stroke-width=".7" stroke-linecap="round"/><path d="M57 11.6 q3 -1.2 6 0" fill="none" stroke="' + light + '" stroke-width="1" stroke-linecap="round"/>';
  // тонкие пряди по всей причёске, мягкая тень у линии роста; у мужчин — виски (бакенбарды)
  h.front += '<path d="M50.4 29.8 Q60 25.2 69.6 29.8" fill="none" stroke="rgba(0,0,0,.1)" stroke-width="2.2" stroke-linecap="round"/>' +
    '<path d="M49.8 27.4 Q52.4 22.6 56.4 21.2 M63.4 20.8 Q67.6 22.4 70.2 27.2 M55.4 26.4 Q58.4 23.2 61 22.8 M61.2 25.8 Q64.4 23.8 67 26 M52.4 29.2 Q54 26 57 24.6" fill="none" stroke="rgba(0,0,0,.2)" stroke-width=".55" stroke-linecap="round"/>' +
    '<path d="M52.6 22.8 Q57.4 20 63.4 20.6 M56 24.6 Q60 22.6 64.6 23.4 M66.4 22.6 Q69 24 70 27" fill="none" stroke="rgba(255,255,255,.18)" stroke-width=".8" stroke-linecap="round"/>';
  // высокий лоб: чёлка и линия роста сдвинуты выше (волосы сжаты по вертикали от макушки)
  if (high) h.front = '<g transform="translate(0 19) scale(1 .84) translate(0 -19)">' + h.front + '</g>';
  if (!f && (length === 'short' || length === 'slick')) h.front += '<path d="M48.5 35 L48.9 40.4 Q50.2 38.8 50.4 35 Z M71.5 35 L71.1 40.4 Q69.8 38.8 69.6 35 Z" fill="' + hair + '"/><path d="M49.2 36 v2.8 M70.8 36 v2.8" stroke="rgba(255,255,255,.2)" stroke-width=".4"/>';
  if (length === 'long' || length === 'medium') h.front += '<path d="M60 20.6 Q58.6 23.4 56.4 25.8" fill="none" stroke="rgba(0,0,0,.28)" stroke-width=".7" stroke-linecap="round"/>';
  return h;
}

// части фигуры (общие для сидящего и идущего): голова, шея, торс, воротник/жакет, тени
function officeParts(o){
  const seed = officeHash(o.name || '');
  const look = officeLookFor(o.name, o.email);
  const gender = look.gender || o.gender;
  const f = gender === 'f', m = gender === 'm';
  const east = !!(o.east || look.east);
  const skin = look.skin || (east ? officePick(OFFICE_SKIN_EAST, seed, 3) : officePick(OFFICE_SKIN, seed, 3)), skinShade = 'rgba(120,60,20,.18)';
  const hair = look.hair || (east ? officePick(OFFICE_HAIR_EAST, seed, 7) : f ? officePick(OFFICE_HAIR_F, seed, 7) : m ? officePick(OFFICE_HAIR_M, seed, 7) : '#6b625a');
  const outfit = look.outfit || (o.lead ? 'suit' : 'casual');
  const seeded = f ? officePick(OFFICE_SHIRT_F, seed, 11) : m ? officePick(OFFICE_SHIRT_M, seed, 11) : '#8b93a7';
  const cloth = look.cloth || (outfit === 'suit' ? (f ? '#5b2a46' : '#26305a') : outfit === 'hoodie' ? '#6b7280' : outfit === 'zipsweater' ? '#2f8f5b' : outfit === 'tracksuit' ? '#cfd3da' : outfit === 'jumpsuit' ? '#e8142a' : outfit === 'sweater' ? '#7a4e2d' : (outfit === 'shirt' && o.lead) ? '#dfe8f7' : seeded);
  const style = (seed >>> 15) % 3;
  const length = look.length || (f ? ['long', 'bun', 'medium'][style] : 'short');
  const gid = 'o' + officeHash((o.name || '') + '|' + (o.email || '')).toString(36);
  const iris = officePick(['#3b2a20', '#4b3220', '#2d4a6b', '#3f5a3a', '#5a4a2a'], seed, 5);
  const defs = '<defs>' +
    '<radialGradient id="' + gid + 's" cx=".42" cy=".36" r=".78"><stop offset="0" stop-color="' + officeShade(skin, 0.12) + '"/><stop offset=".62" stop-color="' + skin + '"/><stop offset="1" stop-color="' + officeShade(skin, -0.14) + '"/></radialGradient>' +
    '<radialGradient id="' + gid + 'f" cx=".42" cy=".32" r=".8"><stop offset="0" stop-color="#ffffff" stop-opacity=".2"/><stop offset="1" stop-color="#6e3714" stop-opacity=".2"/></radialGradient>' +
    '<linearGradient id="' + gid + 'c" x1="0" y1="0" x2=".9" y2="1"><stop offset="0" stop-color="#ffffff" stop-opacity=".2"/><stop offset=".5" stop-color="#ffffff" stop-opacity="0"/><stop offset="1" stop-color="#000000" stop-opacity=".26"/></linearGradient>' +
    '<pattern id="' + gid + 'w" width="3" height="3" patternUnits="userSpaceOnUse"><path d="M0 3 L3 0" stroke="rgba(255,255,255,.07)" stroke-width=".6"/></pattern>' +
    '<pattern id="' + gid + 'k" width="3.2" height="3.2" patternUnits="userSpaceOnUse"><path d="M0 0 L1.6 2.6 L3.2 0" fill="none" stroke="rgba(0,0,0,.13)" stroke-width=".6"/><path d="M0 1.2 L1.6 3.8 L3.2 1.2" fill="none" stroke="rgba(255,255,255,.07)" stroke-width=".5"/></pattern>' +
    '</defs>';
  const glasses = look.glasses === true; // очков по умолчанию ни у кого нет (включаются только явно)
  const beard = look.beard !== null ? look.beard : false;
  const hairSvg = officeHairSvg(length, f, hair, style, look.forehead);
  const away = !!o.away;
  const age = look.age || 35, young = age < 28, mature = age >= 30;
  const erx = young ? 2.7 : 2.4, ery = young ? 2.45 : 2.1;
  const eyes = away
    ? '<path d="M53.4 36.6 q2.3 2 4.6 0 M62 36.6 q2.3 2 4.6 0" fill="none" stroke="#3a2a22" stroke-width="1.4" stroke-linecap="round"/>'
    : '<ellipse cx="55.8" cy="36.4" rx="' + erx + '" ry="' + ery + '" fill="#fff"/><ellipse cx="64.2" cy="36.4" rx="' + erx + '" ry="' + ery + '" fill="#fff"/>' +
      '<circle cx="56.2" cy="36.6" r="1.55" fill="' + iris + '"/><circle cx="64.6" cy="36.6" r="1.55" fill="' + iris + '"/><circle cx="56.2" cy="36.7" r=".75" fill="#101018"/><circle cx="64.6" cy="36.7" r=".75" fill="#101018"/><circle cx="56.8" cy="36" r=".55" fill="#fff"/><circle cx="65.2" cy="36" r=".55" fill="#fff"/>' +
      '<path d="M53.6 34.5 q2.2 -1.1 4.4 0 M62 34.5 q2.2 -1.1 4.4 0" fill="none" stroke="rgba(50,30,22,.5)" stroke-width=".6" stroke-linecap="round"/>' +
      (f ? '<path d="M52.9 35.4 q2.9 -2.4 5.8 -.2 M61.3 35.2 q2.9 -2.2 5.8 .2" fill="none" stroke="#2b2018" stroke-width="1" stroke-linecap="round"/>' : '');
  const eyeDetail = away ? '' :
    '<path d="M54 38.5 q1.8 1 3.6 0 M62.4 38.5 q1.8 1 3.6 0" fill="none" stroke="rgba(120,60,30,.26)" stroke-width=".5" stroke-linecap="round"/>' +
    '<circle cx="56.2" cy="36.6" r="1.55" fill="none" stroke="rgba(0,0,0,.35)" stroke-width=".3"/><circle cx="64.6" cy="36.6" r="1.55" fill="none" stroke="rgba(0,0,0,.35)" stroke-width=".3"/>' +
    (f ? '<ellipse cx="55.8" cy="34.4" rx="3" ry="1.3" fill="rgba(170,90,150,.2)"/><ellipse cx="64.2" cy="34.4" rx="3" ry="1.3" fill="rgba(170,90,150,.2)"/><path d="M52.8 35.8 l-1 -.9 M67.2 35.8 l1 -.9" stroke="#2b2018" stroke-width=".7" stroke-linecap="round"/>' : '');
  // узкий разрез глаз: миндалевидные, внешний уголок выше, чёткая верхняя линия века
  const eastEyes = '<path d="M52.6 36.3 Q55.8 34.2 59.2 36.9 Q55.9 38.7 52.6 36.3 Z" fill="#fff"/><path d="M67.4 36.3 Q64.2 34.2 60.8 36.9 Q64.1 38.7 67.4 36.3 Z" fill="#fff"/>' +
    '<circle cx="56.2" cy="36.5" r="1.3" fill="' + iris + '"/><circle cx="63.8" cy="36.5" r="1.3" fill="' + iris + '"/><circle cx="56.2" cy="36.6" r=".65" fill="#101018"/><circle cx="63.8" cy="36.6" r=".65" fill="#101018"/><circle cx="56.7" cy="36" r=".42" fill="#fff"/><circle cx="64.3" cy="36" r=".42" fill="#fff"/>' +
    '<path d="M52.3 36.5 Q55.8 33.8 59.4 36.8 M67.7 36.5 Q64.2 33.8 60.6 36.8" fill="none" stroke="#2a1c16" stroke-width=".8" stroke-linecap="round"/>' +
    '<path d="M53.4 37.9 Q55.8 38.9 58.2 37.6 M66.6 37.9 Q64.2 38.9 61.8 37.6" fill="none" stroke="rgba(120,60,30,.28)" stroke-width=".5" stroke-linecap="round"/>';
  const brows = '<path d="M52.6 32 q3.2 -1.9 6.4 -.2 M61 31.8 q3.2 -1.7 6.4 .2" fill="none" stroke="' + (length === 'bald' ? '#6b5a4a' : hair) + '" stroke-width="' + (f ? '1' : '1.5') + '" stroke-linecap="round"/>';
  const nose = '<path d="M60 38 q-1.4 3.6 .4 4.4 q1 .4 1.9 -.2" fill="none" stroke="rgba(150,80,40,.55)" stroke-width="1" stroke-linecap="round"/>' +
    '<circle cx="60.4" cy="42.2" r=".9" fill="rgba(255,255,255,.35)"/><path d="M58.8 43.4 q.6 .5 1.2 0 M61 43.7 q.6 .4 1.2 -.1" fill="none" stroke="rgba(120,60,30,.5)" stroke-width=".7" stroke-linecap="round"/>';
  const mouth = f
    ? '<path d="M56.6 46.4 q3.4 3 6.8 0 q-3.4 .8 -6.8 0 Z" fill="#c9485b" stroke="#c9485b" stroke-width=".8" stroke-linejoin="round"/>'
    : '<path d="M56.8 46.6 q3.2 2.4 6.4 0" fill="none" stroke="#a24a3c" stroke-width="1.4" stroke-linecap="round"/>';
  const mouthDetail = f
    ? '<path d="M58.4 47 q1.6 .5 3.2 0" fill="none" stroke="rgba(255,255,255,.5)" stroke-width=".7" stroke-linecap="round"/><path d="M56.8 46.4 q3.2 -1 6.4 0" fill="none" stroke="rgba(120,20,40,.35)" stroke-width=".6"/>'
    : '<path d="M57.6 48.6 q2.4 1 4.8 0" fill="none" stroke="rgba(150,70,50,.32)" stroke-width=".8" stroke-linecap="round"/>' + (look.stubble ? '<path d="M57.2 46 q2.8 -1.2 5.6 0" fill="none" stroke="rgba(140,70,50,.3)" stroke-width=".7" stroke-linecap="round"/>' : '');
  const earDetail = '<path d="M48.3 36.6 q-.9 1.4 .1 2.7 M71.7 36.6 q.9 1.4 -.1 2.7" fill="none" stroke="rgba(150,80,40,.42)" stroke-width=".7" stroke-linecap="round"/><ellipse cx="48.9" cy="37.6" rx=".8" ry="1.5" fill="rgba(190,90,70,.22)"/><ellipse cx="71.1" cy="37.6" rx=".8" ry="1.5" fill="rgba(190,90,70,.22)"/>';
  const faceShade = '<ellipse cx="60" cy="35" rx="11.6" ry="12.8" fill="url(#' + gid + 'f)"/><ellipse cx="57" cy="27.8" rx="4.4" ry="2.2" fill="rgba(255,255,255,.12)"/><path d="M52.4 44.6 Q60 51 67.6 44.6" fill="none" stroke="rgba(120,60,30,.12)" stroke-width="1.2" stroke-linecap="round"/>';
  const stubble = (!f && !beard && look.stubble) ? '<path d="M50.2 41 Q52 50.4 60 52.2 Q68 50.4 69.8 41 Q66 48.6 60 49 Q54 48.6 50.2 41 Z" fill="rgba(50,35,30,.09)"/>' : '';
  const faceDetail = stubble +
    '<path d="M60.6 34.4 q.5 3 .1 4.2" fill="none" stroke="rgba(255,255,255,.2)" stroke-width="1.1" stroke-linecap="round"/>' +
    '<path d="M59.4 44.2 v1.5 M60.6 44.2 v1.5" stroke="rgba(150,80,40,.22)" stroke-width=".5" stroke-linecap="round"/>' +
    '<ellipse cx="60" cy="50.4" rx="2.8" ry="1.1" fill="rgba(255,255,255,.13)"/>' +
    '<ellipse cx="53.6" cy="40.4" rx="2.6" ry=".9" fill="rgba(255,255,255,.13)" transform="rotate(-24 53.6 40.4)"/><ellipse cx="66.4" cy="40.4" rx="2.6" ry=".9" fill="rgba(255,255,255,.13)" transform="rotate(24 66.4 40.4)"/>' +
    (f ? '' : '<path d="M60 50.8 v1.3" stroke="rgba(120,60,30,.2)" stroke-width=".5" stroke-linecap="round"/>');
  const blush = young ? '.64' : f ? '.5' : '.32';
  const cheeks = '<circle cx="52.6" cy="42.2" r="2.8" fill="#ef8f8f" opacity="' + blush + '"/><circle cx="67.4" cy="42.2" r="2.8" fill="#ef8f8f" opacity="' + blush + '"/>';
  // возраст на вид: от 30 — лёгкие носогубные складки и «гусиные лапки», от 45 — ещё и морщинка на лбу; молодые — гладкое лицо
  const lineA = Math.min(0.5, 0.18 + Math.max(0, age - 30) * 0.012);
  const aging = !mature ? '' :
    '<path d="M53.4 42 q-1.5 3.6 .5 6.4 M66.6 42 q1.5 3.6 -.5 6.4" fill="none" stroke="rgba(130,70,35,' + lineA.toFixed(2) + ')" stroke-width=".9" stroke-linecap="round"/>' +
    '<path d="M51.6 34.4 q-1.4 .5 -1.8 1.7 M51.2 37 q-1.5 0 -2 .9 M68.4 34.4 q1.4 .5 1.8 1.7 M68.8 37 q1.5 0 2 .9" fill="none" stroke="rgba(130,70,35,' + (lineA * 0.8).toFixed(2) + ')" stroke-width=".7" stroke-linecap="round"/>' +
    (age >= 45 ? '<path d="M54.6 27.6 q5.4 -1.2 10.8 0" fill="none" stroke="rgba(130,70,35,' + lineA.toFixed(2) + ')" stroke-width=".8" stroke-linecap="round"/>' : '');
  const specs = glasses ? '<g fill="rgba(180,215,255,.18)" stroke="#2f3447" stroke-width="1.2"><circle cx="55.8" cy="36.4" r="4.3"/><circle cx="64.2" cy="36.4" r="4.3"/></g><path d="M51.5 36 L48.8 35 M68.5 36 L71.2 35" stroke="#2f3447" stroke-width="1.1" stroke-linecap="round"/>' : '';
  const beardSvg = beard ? '<path d="M48.6 38.5 Q49 52 60 53.6 Q71 52 71.4 38.5 Q67.4 46.4 60 46.4 Q52.6 46.4 48.6 38.5 Z" fill="' + hair + '"/><path d="M56.4 45.8 q3.6 2.6 7.2 0" fill="none" stroke="#a24a3c" stroke-width="1.2" stroke-linecap="round"/>' : '';
  const capColor = look.capColor || '#1f3a5f';
  const capDome = '<path d="M48.2 31.4 Q48 15.4 60 15.2 Q72 15.4 71.8 31.4 Q60 26.4 48.2 31.4 Z" fill="' + capColor + '"/><path d="M60 15.4 V27.4" stroke="rgba(255,255,255,.18)" stroke-width="1"/><circle cx="60" cy="15.6" r="1.5" fill="rgba(0,0,0,.3)"/>';
  const capSvg = !look.cap ? ''
    : look.capSide
      // бейсболка козырьком вбок: купол чуть наклонён, козырёк торчит вправо, ободок и шов видны, лоб открыт
      ? '<g transform="rotate(4 60 26)">' + capDome +
        '<path d="M48.4 30.6 Q60 25.8 71.6 30.6 L71.4 33 Q60 28.2 48.6 33 Z" fill="' + capColor + '"/><path d="M48.4 30.6 Q60 25.8 71.6 30.6 L71.4 33 Q60 28.2 48.6 33 Z" fill="rgba(0,0,0,.22)"/>' +
        '<path d="M66 29.4 Q79 27.4 89.6 31.2 Q91.4 34 88.4 35.4 Q77 35.8 66.6 33.4 Z" fill="' + capColor + '"/>' +
        '<path d="M66 29.4 Q79 27.4 89.6 31.2 Q90.2 32.2 89 32.8 Q78 30.2 66.8 32.4 Z" fill="rgba(255,255,255,.22)"/>' +
        '<path d="M66.8 33 Q78 31.8 90.4 33 Q90 35 88.4 35.4 Q77 35.8 66.6 33.4 Z" fill="rgba(0,0,0,.32)"/>' +
        '<path d="M69 30.6 Q79 28.8 87.6 31.6" fill="none" stroke="rgba(255,255,255,.3)" stroke-width=".5" stroke-dasharray="1.4 1.2"/>' +
        '<path d="M52 18 Q55 21 53.4 26 M68 18 Q65 21 66.6 26" fill="none" stroke="rgba(0,0,0,.22)" stroke-width=".6" stroke-linecap="round"/></g>'
      : capDome +
        '<path d="M46.6 31.2 Q60 25.4 73.4 31.2 Q75 35.4 60 37 Q45 35.4 46.6 31.2 Z" fill="' + capColor + '"/><path d="M47.6 32.4 Q60 27.6 72.4 32.4 Q60 35.4 47.6 32.4 Z" fill="rgba(255,255,255,.2)"/>';
  const head = '<g class="o-head">' +
    '<ellipse cx="60" cy="35" rx="11.6" ry="12.8" fill="url(#' + gid + 's)"/>' +
    '<ellipse cx="48.6" cy="37.4" rx="2.1" ry="3" fill="' + skin + '"/><ellipse cx="71.4" cy="37.4" rx="2.1" ry="3" fill="' + skin + '"/>' +
    (f ? '<circle cx="48.4" cy="40.6" r="1.1" fill="#f4d03f"/><circle cx="71.6" cy="40.6" r="1.1" fill="#f4d03f"/>' : '') +
    cheeks + faceShade + faceDetail + aging + hairSvg.front + capSvg + brows + (east && !away ? eastEyes : eyes + eyeDetail) + specs + nose + mouth + mouthDetail + earDetail + beardSvg + '</g>';
  // одежда: руководство — костюм/жакет с белой рубашкой и галстуком; остальные — рубашка (м) или блузка с V-вырезом (ж)
  const torsoPath = 'M41.5 81 Q40.5 52 60 48.4 Q79.5 52 78.5 81 Z';
  let torso, collar = '';
  if (outfit === 'suit'){
    const tie = f ? '' : '<path d="M60 55.4 l-2.6 3.2 2.2 15.6 h.8 l2.2 -15.6 Z" fill="' + (o.admin ? '#c9a227' : '#b3262e') + '"/><path d="M57.8 54.4 l2.2 2.6 2.2 -2.6 Z" fill="#8a1c22"/>';
    torso = '<path d="' + torsoPath + '" fill="' + cloth + '"/>' +
      '<path d="M55 49 L60 61 L65 49 Z" fill="' + (f ? skin : '#f4f6fb') + '"/>' +
      (f ? '<path d="M55 49 L60 61 L65 49" fill="none" stroke="rgba(0,0,0,.12)"/><circle cx="60" cy="58" r="1.6" fill="#f4f1e6" stroke="#cbb98a" stroke-width=".5"/><circle cx="56.8" cy="55.4" r="1.2" fill="#f4f1e6"/><circle cx="63.2" cy="55.4" r="1.2" fill="#f4f1e6"/>' : '') + tie +
      '<path d="M52.6 50 L60 66 L47 81 M67.4 50 L60 66 L73 81" fill="none" stroke="rgba(255,255,255,.18)" stroke-width="1.4"/>';
  } else if (outfit === 'hoodie'){
    // толстовка с капюшоном: валик капюшона вокруг шеи и шнурки
    const dark = 'rgba(0,0,0,.22)';
    torso = '<path d="' + torsoPath + '" fill="' + cloth + '"/>' +
      '<path d="M46 53 Q45 40 60 40 Q75 40 74 53 Q67 60 60 60 Q53 60 46 53 Z" fill="' + cloth + '"/><path d="M46 53 Q45 40 60 40 Q75 40 74 53 Q67 60 60 60 Q53 60 46 53 Z" fill="' + dark + '"/>' +
      '<path d="M52.6 47 Q60 44.4 67.4 47 Q67 54 60 56.4 Q53 54 52.6 47 Z" fill="' + skin + '"/>';
    collar = '<path d="M56.6 57 V70 M63.4 57 V70" stroke="#f1f3f8" stroke-width="1.4" stroke-linecap="round"/><circle cx="56.6" cy="70.6" r="1.2" fill="#f1f3f8"/><circle cx="63.4" cy="70.6" r="1.2" fill="#f1f3f8"/>';
  } else if (outfit === 'zipsweater'){
    // голубая рубашка под зелёным свитером на молнии: воротник рубашки в вырезе, молния с бегунком, резинка снизу
    torso = '<path d="' + torsoPath + '" fill="' + cloth + '"/>' +
      '<path d="M53.4 49 L60 63 L66.6 49 Z" fill="#a9cdf2"/><path d="M53.4 49 L60 63 L66.6 49" fill="none" stroke="rgba(0,0,0,.2)" stroke-width="1"/>' +
      '<path d="M41.5 81 Q41.4 76.6 42 74 L78 74 Q78.6 76.6 78.5 81 Z" fill="rgba(0,0,0,.16)"/>';
    collar = '<path d="M52.6 48.6 L56.6 54.4 L60 50.6 L63.4 54.4 L67.4 48.6 L63.4 47.6 L60 50.6 L56.6 47.6 Z" fill="#c8def6" stroke="rgba(0,0,0,.14)" stroke-width=".6"/>' +
      '<path d="M60 63 V81" stroke="#e8f5ee" stroke-width="1.3"/><path d="M60 63 V81" stroke="rgba(0,0,0,.3)" stroke-width=".5" stroke-dasharray="1.2 1.2"/><rect x="58.8" y="62" width="2.4" height="4.6" rx="1" fill="#d9dde6" stroke="rgba(0,0,0,.25)" stroke-width=".3"/>';
  } else if (outfit === 'jumpsuit'){
    // комбинезон с капюшоном: валик капюшона вокруг шеи, молния до низа, накладные карманы на груди, шнурки; без ремня
    const dark = 'rgba(0,0,0,.2)';
    torso = '<path d="' + torsoPath + '" fill="' + cloth + '"/>' +
      '<path d="M46 53 Q45 40 60 40 Q75 40 74 53 Q67 60 60 60 Q53 60 46 53 Z" fill="' + cloth + '"/><path d="M46 53 Q45 40 60 40 Q75 40 74 53 Q67 60 60 60 Q53 60 46 53 Z" fill="' + dark + '"/>' +
      '<path d="M52.6 47 Q60 44.4 67.4 47 Q67 54 60 56.4 Q53 54 52.6 47 Z" fill="' + skin + '"/>' +
      '<path d="M60 58 V81" stroke="rgba(0,0,0,.34)" stroke-width=".7"/><path d="M60 58 V81" stroke="rgba(255,255,255,.3)" stroke-width=".5" stroke-dasharray="1.2 1.2"/>' +
      '<path d="M47.6 62.4 h6.4 v6.6 q-3.2 2 -6.4 0 Z M66 62.4 h6.4 v6.6 q-3.2 2 -6.4 0 Z" fill="rgba(0,0,0,.1)" stroke="rgba(0,0,0,.28)" stroke-width=".7"/>' +
      '<path d="M47.6 62.4 h6.4 M66 62.4 h6.4" stroke="rgba(255,255,255,.3)" stroke-width=".6"/>';
    collar = '<path d="M56.6 57 V68 M63.4 57 V68" stroke="#f1f3f8" stroke-width="1.3" stroke-linecap="round"/><circle cx="56.6" cy="68.6" r="1.1" fill="#f1f3f8"/><circle cx="63.4" cy="68.6" r="1.1" fill="#f1f3f8"/>' +
      '<rect x="58.9" y="57.4" width="2.2" height="4.2" rx="1" fill="#d9dde6" stroke="rgba(0,0,0,.25)" stroke-width=".3"/>';
  } else if (outfit === 'tracksuit'){
    // спортивная куртка на молнии до горла: воротник-стойка, полосы по бокам, карманы на молнии
    const dk = 'rgba(0,0,0,.2)';
    torso = '<path d="' + torsoPath + '" fill="' + cloth + '"/>' +
      '<path d="M44.4 54 Q42.6 68 43.4 81 M75.6 54 Q77.4 68 76.6 81" fill="none" stroke="#8f96a3" stroke-width="2.2"/><path d="M44.4 54 Q42.6 68 43.4 81 M75.6 54 Q77.4 68 76.6 81" fill="none" stroke="#fff" stroke-width=".6" transform="translate(1.4 0)"/>' +
      '<path d="M47.4 69 L50.6 78 M72.6 69 L69.4 78" stroke="' + dk + '" stroke-width=".7" stroke-linecap="round"/>' +
      '<path d="M41.5 81 Q41.4 76.6 42 74.4 L78 74.4 Q78.6 76.6 78.5 81 Z" fill="rgba(0,0,0,.14)"/>';
    collar = '<path d="M52.2 48.4 Q60 52.6 67.8 48.4 L67.8 53 Q60 57.6 52.2 53 Z" fill="' + cloth + '"/><path d="M52.2 48.4 Q60 52.6 67.8 48.4 L67.8 53 Q60 57.6 52.2 53 Z" fill="rgba(0,0,0,.12)"/>' +
      '<path d="M60 55 V81" stroke="#f3f5f9" stroke-width="1.3"/><path d="M60 55 V81" stroke="rgba(0,0,0,.32)" stroke-width=".5" stroke-dasharray="1.2 1.2"/><rect x="58.9" y="53.6" width="2.2" height="4.4" rx="1" fill="#d9dde6" stroke="rgba(0,0,0,.25)" stroke-width=".3"/>';
  } else if (outfit === 'sweater'){
    // вязаный пуловер: плотный воротник-стойка, вертикальная вязка, резинка снизу
    torso = '<path d="' + torsoPath + '" fill="' + cloth + '"/>' +
      '<path d="M50 56 V80 M55 53 V80 M60 52 V80 M65 53 V80 M70 56 V80" stroke="rgba(0,0,0,.11)" stroke-width="1" stroke-linecap="round"/>' +
      '<path d="M41.5 81 Q41.4 76.6 42 74 L78 74 Q78.6 76.6 78.5 81 Z" fill="rgba(0,0,0,.18)"/>';
    collar = '<path d="M51.6 48.2 Q60 54.4 68.4 48.2 L68.4 52 Q60 58.4 51.6 52 Z" fill="' + cloth + '"/><path d="M51.6 48.2 Q60 54.4 68.4 48.2 L68.4 52 Q60 58.4 51.6 52 Z" fill="rgba(0,0,0,.2)"/>' +
      '<path d="M53 50.6 Q60 56 67 50.6 M52.4 52 Q60 57.4 67.6 52" fill="none" stroke="rgba(0,0,0,.2)" stroke-width=".7"/>';
  } else if (outfit === 'tshirt'){
    torso = '<path d="' + torsoPath + '" fill="' + cloth + '"/>';
    collar = '<path d="M53.4 49 Q60 57 66.6 49 Q60 53 53.4 49 Z" fill="' + skin + '"/><path d="M53.4 49 Q60 57 66.6 49" fill="none" stroke="rgba(0,0,0,.22)" stroke-width="1.3"/>';
  } else {
    torso = '<path d="' + torsoPath + '" fill="' + cloth + '"/>';
    collar = f
      ? '<path d="M53.6 49.6 L60 60 L66.4 49.6 Q60 53 53.6 49.6 Z" fill="' + skin + '"/><circle cx="60" cy="58.6" r="1.4" fill="#fde8a6" stroke="#d7b252" stroke-width=".4"/><path d="M53 50.2 Q60 54.6 67 50.2" fill="none" stroke="#d7b252" stroke-width=".7"/>'
      : '<path d="M53.8 48.6 L60 58.4 L66.2 48.6 L63.2 47.8 L60 52.4 L56.8 47.8 Z" fill="#fff" stroke="rgba(0,0,0,.12)" stroke-width=".6"/><path d="M60 58.4 V80" stroke="rgba(0,0,0,.18)"/><circle cx="60.1" cy="64" r=".9" fill="rgba(255,255,255,.75)"/><circle cx="60.1" cy="70" r=".9" fill="rgba(255,255,255,.75)"/><circle cx="60.1" cy="76" r=".9" fill="rgba(255,255,255,.75)"/>';
  }
  // объём ткани: подсветка слева-сверху, тень справа-снизу, складки, блик на плече; карман у рубашки; пуговица у пиджака
  torso += '<path d="' + torsoPath + '" fill="url(#' + gid + 'c)"/>' +
    '<path d="M49 58 Q46 68 47.4 78 M71 58 Q74 68 72.6 78 M55 63 q-2 8 -.6 16 M65 63 q2 8 .6 16" fill="none" stroke="rgba(0,0,0,.11)" stroke-width="1" stroke-linecap="round"/>' +
    '<path d="M45.6 56.4 Q52 50.6 58.6 50.2 M74.4 56.4 Q68 50.6 61.4 50.2" fill="none" stroke="rgba(255,255,255,.22)" stroke-width="1.2" stroke-linecap="round"/>' +
    (!f && (outfit === 'casual' || outfit === 'shirt') ? '<path d="M64.6 62.4 h6.6 v7.2 q-3.3 2.2 -6.6 0 Z" fill="none" stroke="rgba(0,0,0,.24)" stroke-width=".8"/><path d="M64.6 62.4 h6.6" stroke="rgba(255,255,255,.25)" stroke-width=".6"/>' : '') +
    (outfit === 'suit' ? '<circle cx="60" cy="73" r="1.1" fill="rgba(255,255,255,.35)"/><path d="M49.6 70 h5 M65.4 70 h5" stroke="rgba(0,0,0,.25)" stroke-width=".9" stroke-linecap="round"/>' : '');
  const knit = outfit === 'sweater' || outfit === 'zipsweater' || outfit === 'hoodie';
  torso += '<path d="' + torsoPath + '" fill="url(#' + gid + (knit ? 'k' : 'w') + ')"/>' +
    '<path d="M46.4 56.4 Q44.4 66 45 77 M73.6 56.4 Q75.6 66 75 77" fill="none" stroke="rgba(0,0,0,.13)" stroke-width=".55" stroke-dasharray="1.4 1.2"/>' +
    (outfit === 'hoodie' ? '<path d="M47.4 72.6 Q60 68.6 72.6 72.6 L74.4 81 H45.6 Z" fill="rgba(0,0,0,.13)"/><path d="M47.4 72.6 Q60 68.6 72.6 72.6" fill="none" stroke="rgba(255,255,255,.16)" stroke-width=".8"/><path d="M47.4 72.6 L45.6 81 M72.6 72.6 L74.4 81" stroke="rgba(0,0,0,.25)" stroke-width=".6"/>' : '') +
    (outfit === 'suit' ? '<path d="M53.6 50.4 L61 66.4 L48.2 81 M66.4 50.4 L59 66.4 L71.8 81" fill="none" stroke="rgba(0,0,0,.2)" stroke-width=".5" stroke-dasharray="1 1.2"/>' + (f ? '' : '<path d="M65.4 64.2 l1.3 -2.5 l1.9 2.5 Z" fill="#f4f6fb"/>') : '') +
    (f && (outfit === 'suit' || outfit === 'casual') ? '<path d="M56.6 52.6 Q58.4 53.6 59.6 53 M60.4 53 Q61.6 53.6 63.4 52.6" fill="none" stroke="rgba(120,60,30,.22)" stroke-width=".6" stroke-linecap="round"/>' : '');
  if (o.admin) torso += '<path d="M69.6 62 l1.1 2.4 2.6 .3 -1.9 1.8 .5 2.6 -2.3 -1.3 -2.3 1.3 .5 -2.6 -1.9 -1.8 2.6 -.3 Z" fill="#f4d03f" stroke="#c9a227" stroke-width=".5"/>';
  const shade = '<path d="M41.5 81 Q40.5 52 49 49.6 Q46 66 47.6 81 Z M78.5 81 Q79.5 52 71 49.6 Q74 66 72.4 81 Z" fill="rgba(0,0,0,.16)"/>';
  const neck = '<rect x="55.4" y="42" width="9.2" height="9" rx="3" fill="' + skin + '"/><path d="M55.4 46.6 Q60 50.4 64.6 46.6 V44 H55.4 Z" fill="' + skinShade + '"/><path d="M55.4 44 H64.6 V47 Q60 50 55.4 47 Z" fill="rgba(60,20,0,.14)"/><path d="M57.4 44.8 v4.4 M62.6 44.8 v4.4" stroke="rgba(120,60,30,.14)" stroke-width=".6" stroke-linecap="round"/>';
  return { defs, skin, cloth, f, m, back: hairSvg.back, strands: hairSvg.strands || '', neck, torso, collar, shade, head, outfit, tall: look.tall, slim: look.slim, laptop: look.laptop, legs: look.legs, gender };
}

// высокий — вытянут вверх, худой — уже в плечах; масштаб считается от линии y0 (столешница / пол), центр по x = 60
function officeScaleOf(p){ const sx = p.slim ? 0.86 : 1, sy = p.tall ? 1.16 : 1; return (sx === 1 && sy === 1) ? '' : 'translate(60 ' + 'Y0' + ') scale(' + sx + ' ' + sy + ') translate(-60 -' + 'Y0' + ')'; }
function officeBodyScaleOpen(p, y0){ const t = officeScaleOf(p); return t ? '<g transform="' + t.split('Y0').join(y0) + '">' : ''; }
function officeBodyScaleClose(p){ return officeScaleOf(p) ? '</g>' : ''; }
function officeBodyScale(p, y0, inner){ return officeBodyScaleOpen(p, y0) + inner + officeBodyScaleClose(p); }
// фигурка за столом (по пояс). away — задремал; руководство в офлайне сидит спокойно (без печати)
function officePersonSvg(o){
  const p = officeParts(o);
  const cuff = (p.outfit === 'suit' || p.outfit === 'shirt') ? '#f4f6fb' : null;
  const rib = (p.outfit === 'hoodie' || p.outfit === 'sweater' || p.outfit === 'zipsweater' || p.outfit === 'tracksuit') ? p.cloth : null;
  const armSvg = (side) => {
    const L = side === 'l', cx = L ? 51.2 : 68.8, dir = L ? 1 : -1, wx = L ? 48.6 : 71.4, rot = L ? -34 : 34;
    const path = L ? 'M46 58 Q36 72 50.6 79' : 'M74 58 Q84 72 69.4 79';
    const crease = L ? 'M40 66 q2.4 .4 4.2 2.2' : 'M80 66 q-2.4 .4 -4.2 2.2';
    const hl = L ? 'M44.6 60 Q38 70 49 76.4' : 'M75.4 60 Q82 70 71 76.4';
    const tx = cx + dir * 2.5;
    return '<g class="o-arm ' + side + '"><path d="' + path + '" fill="none" stroke="' + p.cloth + '" stroke-width="8.4" stroke-linecap="round"/>' +
      '<path d="' + hl + '" fill="none" stroke="rgba(255,255,255,.14)" stroke-width="2" stroke-linecap="round"/>' +
      '<path d="' + crease + '" fill="none" stroke="rgba(0,0,0,.16)" stroke-width=".9" stroke-linecap="round"/>' +
      (cuff ? '<ellipse cx="' + wx + '" cy="76.4" rx="4.6" ry="2.1" fill="' + cuff + '" transform="rotate(' + rot + ' ' + wx + ' 76.4)"/><ellipse cx="' + wx + '" cy="76.4" rx="4.6" ry="2.1" fill="none" stroke="rgba(0,0,0,.18)" stroke-width=".4" transform="rotate(' + rot + ' ' + wx + ' 76.4)"/>' : '') +
      (rib ? '<ellipse cx="' + wx + '" cy="76.4" rx="4.6" ry="2.1" fill="' + rib + '" transform="rotate(' + rot + ' ' + wx + ' 76.4)"/><ellipse cx="' + wx + '" cy="76.4" rx="4.6" ry="2.1" fill="rgba(0,0,0,.22)" transform="rotate(' + rot + ' ' + wx + ' 76.4)"/>' : '') +
      '<circle cx="' + cx + '" cy="79" r="3.9" fill="' + p.skin + '"/>' +
      '<ellipse cx="' + tx + '" cy="78.2" rx="1.2" ry="2.3" transform="rotate(' + (dir * 40) + ' ' + tx + ' 78.2)" fill="' + p.skin + '" stroke="rgba(120,60,30,.3)" stroke-width=".4"/>' +
      '<path d="M' + (cx - 1.8) + ' 80 l.5 1.6 M' + cx + ' 80.4 l.3 1.7 M' + (cx + 1.8) + ' 80 l.7 1.5" fill="none" stroke="rgba(120,60,30,.4)" stroke-width=".6" stroke-linecap="round"/>' +
      '<circle cx="' + (cx - 1.8) + '" cy="77.4" r=".4" fill="rgba(120,60,30,.22)"/><circle cx="' + cx + '" cy="77.1" r=".4" fill="rgba(120,60,30,.22)"/><circle cx="' + (cx + 1.8) + '" cy="77.4" r=".4" fill="rgba(120,60,30,.22)"/></g>';
  };
  const inner = p.defs + p.back + p.neck + p.torso + p.collar + p.shade + p.strands + p.head + armSvg('l') + armSvg('r') +
    // поднятая рука — приветствие вошедшему (показывается только пока идёт приветствие)
    '<g class="o-wave"><path d="M74 58 Q90 55 89.4 40" fill="none" stroke="' + p.cloth + '" stroke-width="8.4" stroke-linecap="round"/><circle cx="89.4" cy="36" r="3.9" fill="' + p.skin + '"/></g>';
  // высокий: фигура вытянута вверх от линии стола
  return '<g class="o-person' + (o.away ? ' away' : '') + (p.tall ? ' tall' : '') + (p.slim ? ' slim' : '') + '">' + officeBodyScale(p, 80, inner) + '</g>';
}

// идущий человечек в полный рост (вид спереди) — вы, когда заходите в кабинет
// dy задан — фигурка встроена в рисунок стола (человек встал и танцует): поднята на dy, всё ниже передней кромки стола (y=97) обрезано
function officeWalkerSvg(o, dy){
  const p = officeParts(o);
  const f = p.f;
  const sport = p.outfit === 'tracksuit', jump = p.outfit === 'jumpsuit';
  const shoe = sport ? '#f1f3f8' : '#1c1c20';
  const legColor = (sport || jump) ? p.cloth : p.legs === 'jeans' ? '#3d5a8a' : p.legs === 'trousers' ? (f ? '#2b2433' : '#1f2742') : (p.outfit === 'hoodie' || p.outfit === 'tshirt' || p.outfit === 'sweater') ? '#3d5a8a' : o.lead ? (f ? '#2b2433' : '#1f2742') : f ? '#d9a98a' : '#374061'; // джинсы у повседневной одежды
  const seam = (x) => sport ? '<path d="M' + (x < 60 ? 48.8 : 71.2) + ' 80 V112" stroke="#8f96a3" stroke-width="1.8"/><path d="M' + (x < 60 ? 49.8 : 70.2) + ' 80 V112" stroke="#fff" stroke-width=".5"/><path d="M48 100 h11 M61 100 h11" stroke="rgba(0,0,0,.1)" stroke-width=".6"/>' : jump ? '<path d="M' + (x < 60 ? 48.8 : 71.2) + ' 80 V112" stroke="rgba(0,0,0,.14)" stroke-width=".6"/><path d="M48 101 h11 M61 101 h11" stroke="rgba(0,0,0,.12)" stroke-width=".6"/>' : p.legs === 'jeans' ? '<path d="M' + x + ' 80 V112" stroke="rgba(255,255,255,.2)" stroke-width=".5" stroke-dasharray="1.6 1.2"/>' : '';
  const skirt = f && !sport && !jump && (!p.legs || p.legs === 'skirt') ? '<path d="M44 76 H76 L82 100 H38 Z" fill="' + (o.lead ? '#3a2438' : p.cloth) + '"/><path d="M44 76 H76" stroke="rgba(0,0,0,.18)"/>' : '';
  const nested = dy != null;
  return (nested ? '<svg class="o-dancer" x="28" y="' + (-(dy + 20)) + '" width="64" height="' + (117 + dy) + '" viewBox="28 -20 64 ' + (117 + dy) + '">' : '<svg viewBox="28 12 64 112" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">') + p.defs +
    (nested ? '' : '<ellipse cx="60" cy="119" rx="20" ry="3.2" fill="#000" opacity=".3"/>') + officeBodyScaleOpen(p, 120) +
    '<g class="w-leg a"><rect x="48" y="78" width="11" height="36" rx="4.5" fill="' + legColor + '"/><ellipse cx="53" cy="116" rx="8.4" ry="3.8" fill="' + shoe + '"/>' + seam(53.4) + '</g>' +
    '<g class="w-leg b"><rect x="61" y="78" width="11" height="36" rx="4.5" fill="' + legColor + '"/><ellipse cx="67" cy="116" rx="8.4" ry="3.8" fill="' + shoe + '"/>' + seam(66.6) + '</g>' +
    '<g class="w-body">' + p.back + p.neck + p.torso + p.collar + p.shade + p.strands + skirt + p.head +
      '<g class="w-arm l"><path d="M45 58 Q40 70 43.4 83" fill="none" stroke="' + p.cloth + '" stroke-width="8.2" stroke-linecap="round"/><circle cx="43.4" cy="85" r="3.8" fill="' + p.skin + '"/></g>' +
      '<g class="w-arm r"><path d="M75 58 Q80 70 76.6 83" fill="none" stroke="' + p.cloth + '" stroke-width="8.2" stroke-linecap="round"/><circle cx="76.6" cy="85" r="3.8" fill="' + p.skin + '"/></g>' +
    '</g>' + officeBodyScaleClose(p) + '</svg>';
}

// монитор с подставкой; x — левый край (правый стоит на x=79, левый — на x=11); n — номер монитора (стикер — только на первом)
function officeMonitorSvg(x, online, away, seed, n){
  const X = v => x + v;
  const screen = online ? 'url(#omScr)' : away ? '#2a3350' : '#10131c';
  const ui = online
    ? '<rect x="' + X(3.5) + '" y="49.6" width="23" height="2.4" rx=".6" fill="rgba(255,255,255,.3)"/>' +
      '<circle cx="' + X(5) + '" cy="50.8" r=".5" fill="#ff6b6b"/><circle cx="' + X(6.6) + '" cy="50.8" r=".5" fill="#ffd166"/><circle cx="' + X(8.2) + '" cy="50.8" r=".5" fill="#5be08a"/>' +
      '<rect x="' + X(3.5) + '" y="53.2" width="10" height="9" rx=".8" fill="rgba(255,255,255,.15)"/>' +
      '<rect x="' + X(15.5) + '" y="57.4" width="2" height="4.8" fill="rgba(255,255,255,.4)"/><rect x="' + X(18.7) + '" y="55" width="2" height="7.2" fill="rgba(255,255,255,.4)"/><rect x="' + X(21.9) + '" y="58.6" width="2" height="3.6" fill="rgba(255,255,255,.4)"/><path d="M' + X(15) + ' 62.6 H' + X(24.6) + '" stroke="rgba(255,255,255,.3)" stroke-width=".4"/>' +
      '<g class="o-lines" stroke="#cfe0ff" stroke-width="1.4" stroke-linecap="round"><path d="M' + X(4.8) + ' 56.2 h7"/><path d="M' + X(4.8) + ' 59.4 h5"/><path d="M' + X(15.5) + ' 54.8 h8"/></g>' +
      '<path d="M' + X(4.8) + ' 54.4 h3 M' + X(4.8) + ' 57.8 h2.4 M' + X(4.8) + ' 61 h4" stroke="#ffd166" stroke-width=".9" stroke-linecap="round" opacity=".8"/>' +
      '<rect x="' + X(2.5) + '" y="63.4" width="25" height="3.1" fill="rgba(8,12,30,.55)"/><rect x="' + X(3.4) + '" y="64.2" width="1.6" height="1.5" rx=".3" fill="#7fd1ff"/><rect x="' + X(5.6) + '" y="64.2" width="1.6" height="1.5" rx=".3" fill="#ffd166"/><rect x="' + X(7.8) + '" y="64.2" width="1.6" height="1.5" rx=".3" fill="#9be58a"/><rect x="' + X(23) + '" y="64.4" width="3.2" height="1.1" rx=".3" fill="rgba(255,255,255,.5)"/>' +
      '<path d="M' + X(20.6) + ' 57 v4.4 l1.2 -1.1 l.9 2 l.8 -.4 l-.9 -1.9 l1.6 -.1 Z" fill="#fff" stroke="#1d2232" stroke-width=".3"/>' +
      '<path d="M' + X(3.2) + ' 66 L' + X(9.4) + ' 49 H' + X(12.4) + ' L' + X(6.2) + ' 66 Z" fill="rgba(255,255,255,.07)"/>'
    : '';
  const sticker = n === 0 && seed % 2 === 0 ? '<rect x="' + X(25.6) + '" y="50.4" width="5.2" height="5.2" fill="#f7e463" transform="rotate(7 ' + X(28.2) + ' 53)"/><path d="M' + X(26.6) + ' 52.4 h3 M' + X(26.6) + ' 54 h2" stroke="rgba(0,0,0,.3)" stroke-width=".4" transform="rotate(7 ' + X(28.2) + ' 53)"/>' : '';
  return '<rect x="' + x + '" y="46" width="30" height="23" rx="2.5" fill="#1d2232" stroke="#454d68"/>' +
    '<rect x="' + X(2.5) + '" y="48.5" width="25" height="18" rx="1" fill="' + screen + '"/>' + ui +
    '<path d="M' + X(2) + ' 46.9 H' + X(28) + '" stroke="rgba(255,255,255,.14)" stroke-width=".7"/><circle cx="' + X(15) + '" cy="47.4" r=".6" fill="#3a4056"/>' +
    '<rect x="' + X(12) + '" y="67.4" width="6" height="1" rx=".5" fill="#3a4056"/><circle cx="' + X(26.4) + '" cy="67.7" r=".5" fill="' + (online ? '#5be08a' : away ? '#f5a524' : '#c0392b') + '"/>' +
    '<rect x="' + X(13) + '" y="69" width="4" height="6" fill="#343b52"/><rect x="' + X(8) + '" y="74" width="14" height="3" rx="1.5" fill="#343b52"/><rect x="' + X(8) + '" y="74" width="14" height="1" rx=".5" fill="rgba(255,255,255,.12)"/>' +
    '<path d="M' + X(13.6) + ' 70 v4" stroke="rgba(255,255,255,.1)" stroke-width=".6"/>' + sticker;
}
// мелочь на столе слева (когда нет второго монитора): растение, книги, стакан с карандашами, тубус с чертежами, лампа, кактус — зависит от имени
function officeDeskItemSvg(seed, online){
  const k = seed % 6;
  if (k === 0) return '<path d="M29.4 76 h7.2 l-1 -5.4 h-5.2 Z" fill="#b5654a"/><path d="M29.6 72.6 h6.8" stroke="rgba(0,0,0,.18)" stroke-width=".6"/><path d="M33 70.6 q-4.6 -3.6 -6.4 -.4 M33 70.6 q-.4 -6.4 2 -7.6 M33 70.6 q4.4 -3.8 6.4 -.6 M33 70.6 q1 -4 3.8 -4.6" fill="none" stroke="#3aa06a" stroke-width="1.7" stroke-linecap="round"/><path d="M33 70.6 q-3.4 -2.8 -5 -.3 M33 70.6 q.9 -3 2.8 -3.6" fill="none" stroke="#7bd49a" stroke-width=".6" stroke-linecap="round"/>';
  if (k === 1) return '<rect x="27" y="72.4" width="11" height="3.6" rx=".6" fill="#c0392b"/><rect x="28" y="69" width="9.4" height="3.4" rx=".6" fill="#2e86c1"/><rect x="27.6" y="66" width="9" height="3" rx=".6" fill="#d4ac0d"/><path d="M28 74.2 H37 M29 70.7 H36.6" stroke="rgba(255,255,255,.35)" stroke-width=".6"/><path d="M27.6 73 v2 M28.6 69.6 v2 M28.2 66.4 v2" stroke="rgba(0,0,0,.25)" stroke-width=".5"/>';
  if (k === 2) return '<rect x="30" y="68.4" width="5.6" height="7.8" rx="1" fill="#6c7a89"/><path d="M30.6 70.6 H35" stroke="rgba(255,255,255,.2)" stroke-width=".6"/><path d="M31.2 68.4 l-.6 -4.2 M32.8 68.4 l.2 -5 M34.4 68.4 l1 -4.4" fill="none" stroke="#e5b84b" stroke-width="1" stroke-linecap="round"/><path d="M33 68.4 l-1 -3.6" fill="none" stroke="#d6352b" stroke-width="1" stroke-linecap="round"/><path d="M30.4 73.8 H35.2" stroke="rgba(0,0,0,.18)" stroke-width=".5"/>';
  if (k === 3) return '<rect x="26" y="70" width="3.4" height="6.4" rx="1.7" fill="#e8dcc0" transform="rotate(-8 27.7 73)"/><rect x="29.4" y="68.4" width="3.6" height="8" rx="1.8" fill="#f1e8d0"/><rect x="33" y="70.4" width="3.2" height="6" rx="1.6" fill="#e2d6b8" transform="rotate(7 34.6 73.4)"/><path d="M29.4 72 H33 M29.4 74.4 H33" stroke="#c0392b" stroke-width=".8"/><path d="M30.4 69.4 Q31.2 68.8 32 69.4" stroke="#4a78c8" stroke-width=".5" fill="none"/>';
  if (k === 4) return '<path d="M29.4 76 h7 l-.8 -2.2 h-5.4 Z" fill="#3b4256"/><path d="M33 73.8 L31 66.2 L36.6 62" fill="none" stroke="#9aa3b8" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/><path d="M34.2 61.2 L39.8 64.6 L38 66.4 L33.6 63.8 Z" fill="#c9a227"/>' + (online ? '<path d="M35.2 66.6 L41 76 H31.6 Z" fill="rgba(255,236,170,.16)"/>' : '');
  return '<path d="M29.8 76 h6.4 l-.8 -4.4 h-4.8 Z" fill="#c9784f"/><path d="M33 71.6 v-7.4 q-1.9 0 -1.9 2.1 v2.6 q-2.1 -.4 -2.1 1.4 q0 1.6 2 1.7 M33 70 q2 .2 2.4 -1.4 q.3 -1.6 -1.7 -1.5" fill="none" stroke="#4fae7a" stroke-width="1.6" stroke-linecap="round"/><path d="M31.6 64.8 v.1 M33.8 66.6 v.1" stroke="#f3e9b0" stroke-width=".7" stroke-linecap="round"/>';
}

// d.seated — человечек за столом; иначе стул пустой и отодвинут. d.arriving — это вы, ещё идёте к столу
// По умолчанию у всех ноутбук (перед человеком) и монитор (справа); у кого-то только монитор с клавиатурой, у кого-то два монитора — см. OFFICE_LOOKS
function officeDeskSvg(d){
  const status = d.status, lead = d.lead;
  const online = status === 'online', away = status === 'away';
  const show = d.seated && !d.arriving && !d.dancing;
  const look = officeLookFor(d.name, d.email);
  const laptop = look.laptop, monitors = look.monitors;
  const seed = officeHash((d.name || '') + '|desk');
  const chairBody = lead ? '#4a3b66' : '#3b4256';
  const chair = !show
    ? '<g transform="translate(24 8) rotate(16 60 60)"><rect x="44" y="32" width="32" height="42" rx="9" fill="' + (lead ? '#3a2f4f' : '#343a4e') + '"/><rect x="40" y="70" width="40" height="7" rx="3" fill="#2b3042"/><path d="M48 36 V68 M72 36 V68" stroke="rgba(255,255,255,.07)" stroke-width="1"/></g>'
    : '<rect x="43" y="' + (lead ? 24 : 28) + '" width="34" height="' + (lead ? 52 : 48) + '" rx="10" fill="' + chairBody + '"/>' +
      '<rect x="46" y="' + (lead ? 27 : 31) + '" width="4" height="' + (lead ? 40 : 36) + '" rx="2" fill="rgba(255,255,255,.08)"/><path d="M60 ' + (lead ? 30 : 34) + ' V74" stroke="rgba(0,0,0,.2)" stroke-width="1"/>' +
      '<rect x="46" y="' + (lead ? 27 : 31) + '" width="28" height="' + (lead ? 44 : 40) + '" rx="7" fill="none" stroke="rgba(255,255,255,.1)" stroke-width=".6" stroke-dasharray="1.6 1.4"/>' +
      '<circle cx="60" cy="' + (lead ? 40 : 44) + '" r="1" fill="rgba(255,255,255,.14)"/><circle cx="60" cy="' + (lead ? 56 : 58) + '" r="1" fill="rgba(255,255,255,.14)"/>' +
      (lead ? '<rect x="38" y="62" width="6" height="16" rx="3" fill="#35294c"/><rect x="76" y="62" width="6" height="16" rx="3" fill="#35294c"/>' : '<rect x="39" y="66" width="5" height="12" rx="2.5" fill="#2f3548"/><rect x="76" y="66" width="5" height="12" rx="2.5" fill="#2f3548"/>');
  const person = show ? officePersonSvg({ gender: d.gender, name: d.name, email: d.email, lead, admin: d.admin, away, east: d.east }) : '';
  const dancer = d.seated && !d.arriving && d.dancing && !d.table ? officeWalkerSvg({ gender: d.gender, name: d.name, email: d.email, lead, admin: d.admin, east: d.east }, 12) : '';
  const notes = dancer ? '<g class="o-notes" fill="#ffd166" font-family="Arial,sans-serif"><text x="88" y="30">♪</text><text x="22" y="26">♫</text></g>' : '';
  const zzz = show && away ? '<g class="o-zzz" fill="#cfd6e8" font-family="Arial,sans-serif" font-weight="700"><text x="74" y="22" font-size="11">z</text><text x="82" y="13" font-size="9">z</text><text x="89" y="6" font-size="7">z</text></g>' : '';
  if (d.table){
    // длинный стол: широкая столешница на всю ширину ячейки (соседние места сливаются в один стол), на нём чашка с крышкой, блокнот
    const k = seed % 3;
    const slab = '<rect x="0" y="77" width="120" height="9" fill="#a9733d"/><rect x="0" y="77" width="120" height="3" fill="rgba(255,255,255,.16)"/><path d="M0 82 H40 M50 83.4 H120 M10 85 H70 M82 81.6 H118" stroke="rgba(0,0,0,.14)" stroke-width=".6" fill="none"/>' +
      '<rect x="0" y="86" width="120" height="18" fill="#7f5128"/><rect x="0" y="86" width="120" height="2" fill="rgba(0,0,0,.24)"/><rect x="0" y="95" width="120" height="1" fill="rgba(0,0,0,.14)"/>';
    const cup = '<ellipse cx="22" cy="80.2" rx="6" ry="1.4" fill="#e8e2cf"/><path d="M17 80 h10 l-1.2 -6.4 h-7.6 Z" fill="#f4f1e6"/><path d="M18.6 77 h6.8" stroke="#3a6ab0" stroke-width=".7"/><path d="M19.2 74.8 q2.8 1 5.6 0" stroke="#3a6ab0" stroke-width=".5" fill="none"/><ellipse cx="22" cy="73.6" rx="4.4" ry="1.3" fill="#e6e0cc"/><circle cx="22" cy="72.4" r="1" fill="#cfc7a8"/>' + (online ? '<g class="o-steam" stroke="#e8eaf0" stroke-width="1" fill="none" stroke-linecap="round" opacity=".7"><path d="M20.6 70 q-1.6 -2.4 0 -4.6"/><path d="M23.6 70 q-1.6 -2.4 0 -4.6"/></g>' : '');
    const bottle = '<rect x="19" y="66.6" width="6" height="13.4" rx="2.4" fill="rgba(170,220,255,.55)" stroke="#8fc2e6" stroke-width=".5"/><rect x="20.4" y="64.4" width="3.2" height="2.6" rx=".8" fill="#3a6ab0"/><path d="M19.8 72 h4.4" stroke="rgba(255,255,255,.5)" stroke-width=".6"/>';
    const pad = '<rect x="90" y="76.8" width="15" height="5" rx=".6" fill="#f2efe4" transform="rotate(-4 97.5 79.3)"/><path d="M92 78.4 H103 M92 80 H101" stroke="rgba(70,90,150,.5)" stroke-width=".4" transform="rotate(-4 97.5 79.3)"/><path d="M105 76.6 l-9 4" stroke="#3a56a8" stroke-width=".9" stroke-linecap="round"/>';
    const papers = '<rect x="88" y="77.4" width="12" height="4.4" fill="#f4f1e6" transform="rotate(5 94 79.6)"/><rect x="92" y="76.8" width="12" height="4.4" fill="#fff" transform="rotate(-3 98 79)"/><path d="M94 78.4 H102" stroke="rgba(70,90,150,.5)" stroke-width=".4"/>';
    return '<svg viewBox="0 0 120 104" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">' + chair + person + slab + (k === 2 ? bottle : cup) + (k === 1 ? papers : pad) + zzz + '</svg>';
  }
  const steam = online ? '<g class="o-steam" stroke="#e8eaf0" stroke-width="1.2" fill="none" stroke-linecap="round" opacity=".7"><path d="M17 64 q-2 -3 0 -6"/><path d="M21 64 q-2 -3 0 -6"/></g>' : '';
  // руководство: стол потемнее (орех) и флажок; остальные — светлое дерево
  const top = lead ? '#8a5a35' : '#b07a42', front = lead ? '#6b4326' : '#8a5a2d', edge = lead ? '#4f301a' : '#6d4522';
  const flag = lead ? '<rect x="14" y="46" width="2" height="30" fill="#c9a227"/><path d="M16 46 h13 l-3 4.5 3 4.5 h-13 Z" fill="' + (d.admin ? '#f4d03f' : '#d6352b') + '"/><path d="M17.6 48.4 h7 M17.6 52.6 h7" stroke="rgba(255,255,255,.3)" stroke-width=".5"/>' : '';
  const rugColor = officePick(['#3b4a7a', '#6b3b4a', '#2f5f56', '#5a4a2f'], seed, 4);
  const rug = '<rect x="3" y="95.4" width="114" height="8" rx="3" fill="' + rugColor + '" opacity=".5"/><path d="M8 97.6 H112 M8 100.6 H112" stroke="rgba(255,255,255,.18)" stroke-width=".6" stroke-dasharray="3 2"/><path d="M5 103 v1 M9 103 v1 M13 103 v1 M107 103 v1 M111 103 v1 M115 103 v1" stroke="rgba(255,255,255,.22)" stroke-width=".6"/>';
  const deskTop = '<rect x="8" y="77" width="104" height="9" rx="3" fill="' + top + '"/><rect x="8" y="77" width="104" height="3.2" rx="1.6" fill="rgba(255,255,255,.14)"/>' +
    '<path d="M12 81.6 H46 M54 82.8 H98 M22 84.4 H62 M72 83.6 H106 M14 83 q4 -1 8 0 M80 81.2 q6 -1.2 12 0" stroke="rgba(0,0,0,.13)" stroke-width=".6" stroke-linecap="round" fill="none"/>' +
    '<rect x="8" y="85" width="104" height="1.2" rx=".6" fill="' + edge + '" opacity=".7"/>' +
    '<circle cx="101" cy="82.4" r="1.5" fill="rgba(0,0,0,.4)"/><circle cx="101" cy="82.4" r="1.5" fill="none" stroke="rgba(255,255,255,.18)" stroke-width=".4"/>' +
    '<rect x="12" y="86" width="96" height="12" fill="' + front + '"/><rect x="14" y="90" width="92" height="1.5" fill="' + edge + '" opacity=".6"/>' +
    '<rect x="12" y="86" width="96" height="2" fill="rgba(0,0,0,.18)"/><rect x="12" y="96.4" width="96" height="1.6" fill="rgba(0,0,0,.22)"/>' +
    '<rect x="16" y="88.4" width="40" height="8" rx="1" fill="none" stroke="' + edge + '" stroke-width=".8" opacity=".55"/><rect x="64" y="88.4" width="40" height="8" rx="1" fill="none" stroke="' + edge + '" stroke-width=".8" opacity=".55"/>' +
    '<rect x="32" y="91.6" width="8" height="1.6" rx=".8" fill="#e0c88c"/><rect x="80" y="91.6" width="8" height="1.6" rx=".8" fill="#e0c88c"/>' +
    '<rect x="32" y="91.6" width="8" height=".6" rx=".3" fill="rgba(255,255,255,.5)"/><rect x="80" y="91.6" width="8" height=".6" rx=".3" fill="rgba(255,255,255,.5)"/>' +
    '<rect x="21" y="89.8" width="5" height="2.4" rx=".4" fill="rgba(0,0,0,.18)"/><rect x="109" y="86" width="2" height="12" fill="rgba(0,0,0,.2)"/><rect x="9" y="86" width="2" height="12" fill="rgba(255,255,255,.05)"/>' +
    (lead ? '<rect x="47" y="92.6" width="26" height="4.2" rx=".8" fill="#c9a227"/><rect x="47" y="92.6" width="26" height="1" rx=".5" fill="rgba(255,255,255,.4)"/><path d="M50.4 95 H69.6" stroke="rgba(60,40,5,.6)" stroke-width=".6" stroke-dasharray="2.4 .8"/>' : '');
  // ноутбук: стоит на столе перед человеком, виден тыл крышки; в сети — светящаяся кромка и логотип
  const laptopSvg = '<rect x="38" y="75.6" width="44" height="3.4" rx="1.7" fill="#6f7589"/><rect x="38" y="75.6" width="44" height="1.1" rx=".55" fill="rgba(255,255,255,.22)"/>' +
    '<rect x="42" y="78.6" width="3" height=".8" rx=".4" fill="#20232e"/><rect x="75" y="78.6" width="3" height=".8" rx=".4" fill="#20232e"/>' +
    '<path d="M43 76 L45 58 Q45 56 47.5 56 H72.5 Q75 56 75 58 L77 76 Z" fill="#8a90a3" stroke="#5d6377" stroke-width="1"/>' +
    '<path d="M46.4 74.6 L47.8 59 Q48 57.6 49.4 57.6 H54 L51 74.6 Z" fill="rgba(255,255,255,.1)"/>' +
    '<path d="M47 73 H73" stroke="rgba(0,0,0,.14)" stroke-width=".6"/><rect x="44" y="73.6" width="32" height="2" rx="1" fill="rgba(0,0,0,.14)"/>' +
    '<circle cx="60" cy="66" r="2.6" fill="' + (online ? '#cfe0ff' : '#aab0c2') + '" opacity="' + (online ? '.9' : '.5') + '"/><circle cx="60" cy="66" r="3.6" fill="none" stroke="rgba(255,255,255,.14)" stroke-width=".5"/>' +
    '<rect x="64" y="59.6" width="4.4" height="3.8" rx=".6" fill="' + officePick(['#e0566b', '#f2c14e', '#58b368', '#6a8fe0'], seed, 9) + '" transform="rotate(8 66 61.5)"/><rect x="50.6" y="62" width="3.4" height="3.4" rx="1.7" fill="' + officePick(['#f2c14e', '#6a8fe0', '#e0566b', '#58b368'], seed, 13) + '"/>' +
    (online ? '<path d="M46.4 57.6 H73.6" stroke="#4f8ef7" stroke-width="1.6" stroke-linecap="round" opacity=".9"/>' : '');
  const keyboard = '<rect x="44" y="73" width="32" height="5" rx="2" fill="#2d3344"/><path d="M46 74.6 H74 M46 76.2 H74" stroke="rgba(255,255,255,.26)" stroke-width="1" stroke-dasharray="1.8 1.2"/><path d="M46 73.7 H74" stroke="rgba(255,255,255,.12)" stroke-width=".5"/>';
  const devices = (laptop ? laptopSvg : keyboard) + (monitors >= 1 ? officeMonitorSvg(79, online, away, seed, 0) : '') + (monitors >= 2 ? officeMonitorSvg(11, online, away, seed, 1) : '');
  // на крышке стола: кабели, мышка, телефон, блокнот с ручкой
  const cables = '<path d="M94 77.4 Q90 82.4 80 81.4 Q70 80.4 63 83.2" fill="none" stroke="#1c1f2a" stroke-width=".9" stroke-linecap="round"/><path d="M38.6 78 Q31 81.4 25 79.6" fill="none" stroke="#1c1f2a" stroke-width=".8" stroke-linecap="round"/><path d="M101 82.4 Q98 80.6 95 79" fill="none" stroke="#1c1f2a" stroke-width=".7" stroke-linecap="round"/>';
  const flat = '<ellipse cx="85" cy="80.6" rx="2.3" ry="1.5" fill="#2d3344"/><path d="M85 79.2 v1.2" stroke="rgba(255,255,255,.3)" stroke-width=".4"/>' +
    (monitors >= 2 ? '' : '<rect x="17" y="79.2" width="9" height="5" rx=".6" fill="#f2efe4" transform="rotate(-6 21.5 81.7)"/><path d="M18.4 80.8 H24 M18.4 82.4 H23" stroke="rgba(70,90,150,.5)" stroke-width=".4" transform="rotate(-6 21.5 81.7)"/><path d="M26.6 79.4 l-6 4.8" stroke="#3a56a8" stroke-width=".8" stroke-linecap="round"/>') +
    '<rect x="95.4" y="79.6" width="6.4" height="3.4" rx=".8" fill="#1b1e2b" transform="rotate(-8 98.6 81.3)"/><rect x="96.2" y="80.1" width="4.8" height="2.4" rx=".4" fill="' + (online ? '#3b78e8' : '#2a2f44') + '" opacity=".85" transform="rotate(-8 98.6 81.3)"/>';
  const leftStuff = monitors >= 2 ? '' : (lead ? '' : '<rect x="13" y="66" width="9" height="10" rx="1.5" fill="#e9ecf3"/><path d="M22 69 q4 1 0 5" fill="none" stroke="#e9ecf3" stroke-width="1.6"/><ellipse cx="17.5" cy="67.2" rx="3.6" ry="1" fill="#7a4e2d"/><ellipse cx="16" cy="66.8" rx="1.6" ry=".4" fill="rgba(255,255,255,.35)"/><path d="M14.2 69 V74" stroke="rgba(255,255,255,.6)" stroke-width=".8" stroke-linecap="round"/><rect x="13" y="71.6" width="9" height="1.4" fill="rgba(70,90,150,.35)"/>' + steam) + officeDeskItemSvg(seed, online);
  const defs = '<defs><linearGradient id="omScr" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#5b9cff"/><stop offset="1" stop-color="#3a72dd"/></linearGradient></defs>';
  return '<svg viewBox="0 0 120 104" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">' + defs +
    rug + '<ellipse cx="60" cy="99" rx="50" ry="4.5" fill="#000" opacity=".25"/>' + chair + person + dancer + deskTop + cables + devices + flat + leftStuff + flag + zzz + notes +
    '</svg>';
}
function officeDeskHtml(d){
  const roleName = officeRoleLabel(d);
  const st = OFFICE_STATUS_TEXT[d.status];
  const title = d.name + ' — ' + st + (roleName ? ' · ' + roleName : '') + (d.guest ? ' (не из списка «Пользователи»)' : '') + (d.me ? ' · это вы' : '');
  const sex = d.gender === 'm' ? ' m' : d.gender === 'f' ? ' f' : '';
  const key = officeDeskKey(d), dd = Object.assign({}, d, { arriving: !!(officeArriving && d.me), dancing: !!officeDancing[key] });
  return '<div class="o-desk ' + d.status + (d.seated ? ' seated' : '') + (d.me ? ' me' : '') + (d.lead ? ' lead' : '') + (dd.dancing ? ' dancing' : '') + sex + '" data-who="' + officeEsc(key) + '" title="' + officeEsc(title) + '">' +
    officeDeskSvg(dd) +
    '<div class="o-name">' + (d.admin ? '★ ' : '') + officeEsc(d.name) + '</div>' +
    '<div class="o-sub"><span class="o-dot"></span>' + officeEsc(roleName ? roleName + ' · ' + st : st) + '</div>' +
  '</div>';
}
// ---- планировка: столы стоят так же, как в настоящем кабинете (по чертежу), рядом — второй кабинет для тех, кто не поместился ----
// Единица измерения — «клетка»: col — по горизонтали (1 = ширина одного стола), row — по вертикали (1 = высота стола с человечком).
// via — путь от двери до стола по проходам: точки, где человечек стоит ногами (col, row); последний отрезок — сам стол.
const OFFICE_TOP = 1.77, OFFICE_COR = 2.43, OFFICE_STRIP = 2.15, OFFICE_MID = 4.35, OFFICE_BOT = 6.85;
const OFFICE_ROOM1 = {
  title: 'Кабинет 1', cols: 4, rows: 7,
  // сдвинутые вместе столы
  blocks: [{ col: 0, row: 1.9, w: 2, h: 2 }, { col: 0, row: 4.5, w: 2, h: 2 }, { col: 2.85, row: 4.5, w: 1, h: 2 }],
  // проходы (по ним идут, когда входят): вдоль верхней стены, у двери, между блоками, внизу и вдоль правых столов
  aisles: [
    { col: 1.6, row: 0, w: 1.1, h: 1.25 }, { col: 0, row: 1.25, w: 4, h: 0.65 }, { col: 2, row: 1.9, w: 0.85, h: 5.1 },
    { col: 0, row: 3.9, w: 2.85, h: 0.6 }, { col: 0, row: 6.5, w: 4, h: 0.5 },
  ],
  door: { row: 1.3, h: 0.55 },
  // места (порядок — порядок рассадки тех, кого не закрепили за местом)
  seats: [
    { id: 'T1', col: 0.59, row: 0, via: [[OFFICE_STRIP, OFFICE_TOP], [OFFICE_STRIP, 0.62]] },
    { id: 'T2', col: 2.7, row: 0.25, via: [[OFFICE_STRIP, OFFICE_TOP], [OFFICE_STRIP, 0.22], [3.2, 0.22]] },
    { id: 'A1', col: 0, row: 1.9, via: [[0.5, OFFICE_TOP]] }, { id: 'A2', col: 1, row: 1.9, via: [[1.5, OFFICE_TOP]] },
    { id: 'A3', col: 0, row: 2.9, via: [[OFFICE_COR, OFFICE_TOP], [OFFICE_COR, OFFICE_MID], [0.5, OFFICE_MID]] },
    { id: 'A4', col: 1, row: 2.9, via: [[OFFICE_COR, OFFICE_TOP], [OFFICE_COR, OFFICE_MID], [1.5, OFFICE_MID]] },
    { id: 'R1', col: 2.85, row: 2.4, via: [[3.95, OFFICE_TOP], [3.95, 2.95]] },
    { id: 'B1', col: 0, row: 4.5, via: [[OFFICE_COR, OFFICE_TOP], [OFFICE_COR, OFFICE_MID], [0.5, OFFICE_MID]] },
    { id: 'B2', col: 1, row: 4.5, via: [[OFFICE_COR, OFFICE_TOP], [OFFICE_COR, OFFICE_MID], [1.5, OFFICE_MID]] },
    { id: 'B3', col: 0, row: 5.5, via: [[OFFICE_COR, OFFICE_TOP], [OFFICE_COR, OFFICE_BOT], [0.5, OFFICE_BOT]] },
    { id: 'B4', col: 1, row: 5.5, via: [[OFFICE_COR, OFFICE_TOP], [OFFICE_COR, OFFICE_BOT], [1.5, OFFICE_BOT]] },
    { id: 'S1', col: 2.85, row: 4.5, via: [[OFFICE_COR, OFFICE_TOP], [OFFICE_COR, OFFICE_MID], [3.35, OFFICE_MID]] },
    { id: 'S2', col: 2.85, row: 5.5, via: [[OFFICE_COR, OFFICE_TOP], [OFFICE_COR, OFFICE_BOT], [3.35, OFFICE_BOT]] },
  ],
};
// Кто где сидит (по подписям на чертеже). Ключ — e-mail или «имя фамилия» строчными; значение — номер места:
//   T1 — ГИП (слева у окна), T2 — справа у окна, A1–A4 — верхний блок (A1, A2 — верхний ряд, A3, A4 — нижний), R1 — одиночный стол справа,
//   B1–B4 — нижний блок (B1, B2 — верхний ряд, B3, B4 — нижний), S1 — верхний стол справа внизу, S2 — нижний; во втором кабинете D1, D2…
// Места второго кабинета — D1, D2… (D1, D3 — слева от прохода, D2, D4 — справа)
// Новые сотрудники (кого здесь нет) садятся сами: на свободные места первого кабинета, когда они кончатся — во втором (руководство — первым). Уже сидящих они не сдвигают.
const OFFICE_SEAT_OF = {
  'arstan zhakupov': 'T1', 'kirill nikitin': 'T2', 'aidan uspenbetov': 'A3', 'bekzat.kaiyrtaev@gmail.com': 'A4',
  'denis akhmetov': 'B2', 'zhanna murzassova': 'B3', 'gulzhamal ashikova': 'B4',
  'laura bolebieva': 'R1', 'laura salynina': 'S1', 'arailym auzhan': 'S2',
  'anuarbek': 'D1', 'ayakoz kenzhegulova': 'D2', 'eldar kalabergen': 'D3', 'kristina pavlova': 'D4', 'nurshat': 'D5', // во втором кабинете
};
// Места первого кабинета, которые остаются пустыми: новых сотрудников на них не сажают (убрать из списка — место снова станет доступным)
const OFFICE_SEAT_EMPTY = ['A1', 'A2', 'B1'];
function officeSeatPlan(desks){
  const free = new Set(OFFICE_ROOM1.seats.map(x => x.id)), placed = {}, rest = [];
  const pin = (d) => OFFICE_SEAT_OF[(d.email || '').trim().toLowerCase()] || OFFICE_SEAT_OF[(d.name || '').trim().toLowerCase()];
  const pinned2 = {}; // закреплённые за местами второго кабинета (D1, D2…)
  desks.forEach(d => {
    const id = pin(d);
    if (id && free.has(id)){ placed[id] = d; free.delete(id); }
    else if (id && /^D[1-9]\d*$/.test(id) && !pinned2[id]) pinned2[id] = d;
    else rest.push(d);
  });
  const queue = rest.filter(d => d.lead).concat(rest.filter(d => !d.lead));
  OFFICE_ROOM1.seats.filter(x => free.has(x.id) && !OFFICE_SEAT_EMPTY.includes(x.id)).forEach(x => { const d = queue.shift(); if (d) placed[x.id] = d; });
  // второй кабинет: два ряда столов по сторонам прохода, ряды добавляются по мере надобности (не меньше четырёх мест)
  const maxPin = Math.max(0, ...Object.keys(pinned2).map(k => +k.slice(1))), need = Math.max(maxPin, Object.keys(pinned2).length + queue.length);
  const n = Math.max(4, need + (need % 2)), seats2 = [], rows2 = n / 2;
  for (let i = 0; i < n; i++){
    const left = i % 2 === 0, row = 0.7 + Math.floor(i / 2);
    seats2.push({ id: 'D' + (i + 1), col: left ? 0 : 1.6, row, via: [[1.3, 0.53], [1.3, row + 0.553]] });
  }
  const room2 = {
    title: 'Кабинет 2 — для тех, кто не поместился в первом', cols: 2.6, rows: 0.7 + rows2 + 0.2, second: true,
    blocks: [{ col: 0, row: 0.7, w: 1, h: rows2 }, { col: 1.6, row: 0.7, w: 1, h: rows2 }],
    aisles: [{ col: 0, row: 0, w: 2.6, h: 0.65 }, { col: 1, row: 0.65, w: 0.6, h: rows2 + 0.25 }],
    door: { row: 0.1, h: 0.5 }, seats: seats2,
  };
  seats2.forEach(x => { if (pinned2[x.id]) placed[x.id] = pinned2[x.id]; });
  seats2.forEach(x => { if (!placed[x.id]){ const d = queue.shift(); if (d) placed[x.id] = d; } });
  return [OFFICE_ROOM1, room2].map(r => Object.assign({}, r, { seats: r.seats.map(x => Object.assign({}, x, { desk: placed[x.id] || null })) }));
}
function officeSeatHtml(x){
  const free = '<div class="o-desk free">' + officeDeskSvg({ status: 'offline', seated: false, lead: false, name: '', email: '' }) + '<div class="o-name">Свободное место</div></div>';
  const via = (x.via || []).map(p => p[0] + ',' + p[1]).join(';');
  return '<div class="o-seat" data-seat="' + x.id + '" data-via="' + via + '" style="--col:' + x.col + ';--row:' + x.row + ';">' + (x.desk ? officeDeskHtml(x.desk) : free) + '</div>';
}
function officeViewerDeskHtml(d){
  const st = OFFICE_STATUS_TEXT[d.status];
  const title = d.name + ' — ' + st + ' · наблюдатель' + (d.me ? ' · это вы' : '');
  const dd = Object.assign({}, d, { arriving: false });
  return '<div class="o-desk table ' + d.status + (d.seated ? ' seated' : '') + (d.me ? ' me' : '') + '" title="' + officeEsc(title) + '">' + officeDeskSvg(dd) +
    '<div class="o-plate"><span class="o-dot"></span><span class="o-pname">' + officeEsc(d.name) + '</span></div></div>';
}
// кабинет HEBEI (третий): один длинный стол, места по обе стороны; перед каждым табличка с именем; за столом сидят только те, кто в сети
function officeViewerRoom(){
  const v = officeViewerDesks();
  if (!v.length) return null;
  const m = Math.ceil(v.length / 2);
  const seats = v.map((d, i) => ({ id: 'V' + (i + 1), col: i % m, row: i < m ? 0.4 : 1.4, desk: d, table: true }));
  return {
    title: 'HEBEI', cols: m, rows: 2.8, third: true,
    blocks: [], aisles: [{ col: 0, row: 0, w: m, h: 0.4 }, { col: 0, row: 2.4, w: m, h: 0.4 }],
    door: { row: 0.5, h: 0.8 }, seats,
  };
}
function officeSeatHtml2(x){
  return '<div class="o-seat" data-seat="' + x.id + '" style="--col:' + x.col + ';--row:' + x.row + ';">' + officeViewerDeskHtml(x.desk) + '</div>';
}
function officeRoomBlockHtml(r){
  // стена с окном (в первом кабинете окно — на месте, указанном на чертеже) и вывеской; дверь — в правой стене
  const wall = r.third
    ? '<div class="ow-win"></div><div class="ow-win"></div><div class="ow-sign">HEBEI</div><div class="ow-win"></div><div class="ow-win"></div>'
    : r.second
    ? '<div class="ow-win"></div><div class="ow-sign">EMSS 2</div>'
    : '<div class="ow-win wide"></div><div class="ow-sign">EMSS</div>';
  return '<div class="o-room' + (r.second ? ' second' : '') + (r.third ? ' third' : '') + '"><div class="o-roomtitle">' + officeEsc(r.title) + '</div>' +
    '<div class="office-wall' + (r.second || r.third ? '' : ' first') + '">' + wall + '</div>' +
    '<div class="o-plan" style="--cols:' + r.cols + ';--rows:' + r.rows + ';">' +
      r.aisles.map(k => '<div class="o-aisle" style="--col:' + k.col + ';--row:' + k.row + ';--w:' + k.w + ';--h:' + k.h + ';"></div>').join('') +
      r.blocks.map(k => '<div class="o-block" style="--col:' + k.col + ';--row:' + k.row + ';--w:' + k.w + ';--h:' + k.h + ';"></div>').join('') +
      r.seats.map(r.third ? officeSeatHtml2 : officeSeatHtml).join('') +
      '<div class="o-sidedoor"' + (r.second ? '' : ' id="officeDoor"') + ' style="--row:' + r.door.row + ';--h:' + r.door.h + ';" title="Вход"><i></i></div>' +
    '</div></div>';
}
function officeRoomHtml(){
  const desks = officeDesks();
  if (!desks.length) return '<div class="muted" style="padding:30px;text-align:center;">В списке «Пользователи» пока никого нет — столы появятся, когда добавите сотрудников.</div>';
  const third = officeViewerRoom();
  return '<div class="o-rooms">' + officeSeatPlan(desks).concat(third ? [third] : []).map(officeRoomBlockHtml).join('') + '</div>';
}

function renderOfficeTab(){
  officeEnsureStyle();
  return '<div class="card"><div class="card-header"><span class="title">🏢 EMSS</span><span style="display:flex;align-items:center;gap:12px;"><span class="muted" id="officeCount" style="font-size:12px;"></span><button class="btn secondary small" id="officeSoundBtn" title="Скрип двери и шаги, когда кто-то заходит">' + (officeSoundEnabled() ? '🔊 Звук' : '🔇 Звук выключен') + '</button></span></div>' +
    '<div class="card-body" style="padding:0;">' +
    '<div class="office-stage" id="officeStage"><div class="office" id="officeRoom">' + officeRoomHtml() + '</div><div id="officeWalkLayer"></div></div>' +
    '<div class="office-legend"><span><i class="lg online"></i>в сети</span><span><i class="lg away"></i>отошёл(ла) — нет движений 5 минут</span><span><i class="lg offline"></i>не в сети</span>' +
    '<span><i class="lg m"></i>мужчины</span><span><i class="lg f"></i>женщины</span><span><i class="lg n"></i>пол не указан (во вкладке «Пользователи»)</span>' +
    '<span>Администратор и ГИП всегда за столом, остальные — когда в сети</span><span>Кабинет 2 — для тех, кто не поместился в первом</span><span>HEBEI — кабинет наблюдателей: за столом только те, кто в сети</span><span><i class="lg" style="background:repeating-linear-gradient(135deg,#8a90a8 0 2px,#2a3150 2px 4px);"></i>проходы — по ним вы идёте от двери к своему столу</span></div></div></div>';
}

// ---- вход в кабинет: вы идёте от двери к своему столу, сидящие в сети машут рукой ----
let officeArriving = false;
let officeArrivalTimer = 0;
let officeLastArrival = 0;
const OFFICE_WALK_MS = 3400;

// ---- клик по сотруднику: он встаёт и танцует; администратор отказывается ----
const OFFICE_DANCE_MS = 7000;
const officeDancing = {};   // ключ стола -> таймер конца танца
function officeDeskKey(d){ return ((d && (d.email || d.name)) || '').trim().toLowerCase(); }
function officeRedraw(){
  const room = document.getElementById('officeRoom');
  if (room && activeTab === 'office' && !officeArriving) room.innerHTML = officeRoomHtml();
}
function officeDance(key){
  if (officeDancing[key]) return;
  officeDancing[key] = setTimeout(() => { delete officeDancing[key]; officeRedraw(); }, OFFICE_DANCE_MS);
  officeRedraw();
}
// облачко с репликой над столом (рисуется поверх комнаты и не пропадает при её перерисовке)
function officeSay(el, text){
  const stage = document.getElementById('officeStage'), layer = document.getElementById('officeWalkLayer');
  if (!stage || !layer || !el.getBoundingClientRect) return;
  layer.querySelectorAll('.o-bubble').forEach(b => b.remove());
  const s = stage.getBoundingClientRect(), t = el.getBoundingClientRect(), half = 100;
  const b = document.createElement('div');
  b.className = 'o-bubble'; b.textContent = text;
  b.style.left = Math.round(Math.max(half, Math.min(s.width - half, t.left + t.width / 2 - s.left))) + 'px';
  b.style.top = Math.round(t.top - s.top + 22) + 'px';
  layer.appendChild(b);
  setTimeout(() => { if (b.parentNode) b.parentNode.removeChild(b); }, 2800);
}
function officeRefuse(el){
  el.classList.add('refuse');
  setTimeout(() => el.classList.remove('refuse'), 1400);
  officeSay(el, 'Обломись, я не танцую)');
}
function officeOnRoomClick(e){
  const el = e.target && e.target.closest ? e.target.closest('.o-desk.seated') : null;
  if (!el || el.classList.contains('table')) return;
  if (officeArriving && el.classList.contains('me')) return;
  const key = el.getAttribute('data-who') || '';
  const d = officeDesks().find(x => officeDeskKey(x) === key);
  if (!d) return;
  if (d.admin) officeRefuse(el); else officeDance(key);
}
function officeReducedMotion(){ return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); }
function bindOfficeEvents(){
  const soundBtn = document.getElementById('officeSoundBtn');
  if (soundBtn) soundBtn.onclick = () => officeSetSound(!officeSoundEnabled());
  const roomEl = document.getElementById('officeRoom');
  if (roomEl) roomEl.onclick = officeOnRoomClick;
  officeUpdateCount();
  officeTryArrival();
}
function officeTryArrival(){
  if (officeArriving || officeReducedMotion() || Date.now() - officeLastArrival < 10000) return; // не чаще раза в 10 секунд
  if (!document.querySelector('#officeRoom .o-desk.me')) return; // у вас нет стола (например, вы наблюдатель) — идти некуда
  officeStartArrival();
}
// путь по проходам: от двери через точки seat.via к своему столу (координаты — левый верхний угол человечка относительно сцены)
function officeWalkRoute(meDesk, stage, door, W, H){
  const seatEl = meDesk.closest && meDesk.closest('.o-seat'), plan = meDesk.closest && meDesk.closest('.o-plan');
  if (!seatEl || !plan || !door || typeof getComputedStyle !== 'function' || getComputedStyle(seatEl).position !== 'absolute') return null; // узкий экран — идём напрямую
  const ss = stage.getBoundingClientRect(), ps = plan.getBoundingClientRect(), sr = seatEl.getBoundingClientRect(), dr = door.getBoundingClientRect();
  const cw = sr.width, rh = parseFloat(getComputedStyle(plan).getPropertyValue('--rh')) || 190;
  const foot = (x, y) => ({ x: Math.round(x - W / 2), y: Math.round(y - H) }); // по точке «ноги» — левый верхний угол
  const pts = [foot(dr.left + dr.width / 2 - ss.left, dr.top + dr.height * 0.85 - ss.top)];
  (seatEl.getAttribute('data-via') || '').split(';').filter(Boolean).forEach(p => { const c = p.split(',').map(Number); pts.push(foot(ps.left - ss.left + c[0] * cw, ps.top - ss.top + c[1] * rh)); });
  pts.push(foot(sr.left + sr.width / 2 - ss.left, sr.top - ss.top + 105));
  return pts;
}
let officeWalkMs = OFFICE_WALK_MS;
function officeStartArrival(){
  const room = document.getElementById('officeRoom'), stage = document.getElementById('officeStage'), layer = document.getElementById('officeWalkLayer');
  if (!room || !stage || !layer) return;
  const meData = officeDesks().find(d => d.me);
  if (!meData) return;
  officeArriving = true; officeLastArrival = Date.now();
  room.innerHTML = officeRoomHtml();      // ваш стул пока пустой
  room.classList.add('greeting');         // сидящие в сети машут рукой
  const meDesk = room.querySelector('.o-desk.me');
  let door = document.getElementById('officeDoor');
  const myRoom = meDesk && meDesk.closest && meDesk.closest('.o-room'); // идём от двери того кабинета, где ваш стол
  if (myRoom){ const d2 = myRoom.querySelector('.o-sidedoor'); if (d2) door = d2; }
  if (!meDesk){ officeFinishArrival(); return; }
  const s = stage.getBoundingClientRect(), t = meDesk.getBoundingClientRect(), dr = door ? door.getBoundingClientRect() : null;
  const W = 52, H = 91;
  const sx = (dr ? dr.left + dr.width / 2 : s.left + 30) - s.left - W / 2, sy = (dr ? dr.bottom - s.top : 0) - H;
  const ex = t.left + t.width / 2 - s.left - W / 2, ey = t.top - s.top + 14;
  const route = officeWalkRoute(meDesk, stage, door, W, H);
  const walker = document.createElement('div');
  walker.className = 'o-walker'; walker.innerHTML = officeWalkerSvg({ gender: meData.gender, name: meData.name, email: meData.email, lead: meData.lead, admin: meData.admin });
  const tr = (p) => 'translate(' + p.x + 'px,' + p.y + 'px)';
  layer.appendChild(walker);
  if (route && route.length > 2 && typeof walker.animate === 'function'){
    // идём по проходам: ровный шаг, время зависит от длины пути
    const lens = route.slice(1).map((p, i) => Math.hypot(p.x - route[i].x, p.y - route[i].y)), total = lens.reduce((a, b) => a + b, 0) || 1;
    officeWalkMs = Math.round(Math.min(7500, Math.max(2800, total / 0.26)));
    let acc = 0;
    const frames = route.map((p, i) => { if (i) acc += lens[i - 1]; return { transform: tr(p), offset: acc / total }; });
    walker.style.transform = tr(route[0]);
    walker.animate(frames, { duration: officeWalkMs, easing: 'linear', fill: 'forwards' });
  } else {
    officeWalkMs = OFFICE_WALK_MS;
    walker.style.transform = 'translate(' + Math.round(sx) + 'px,' + Math.round(sy) + 'px)';
    void walker.offsetWidth; // зафиксировать начальную точку, иначе переход не запустится
    walker.style.transition = 'transform ' + OFFICE_WALK_MS + 'ms cubic-bezier(.45,.08,.3,1)';
    walker.style.transform = 'translate(' + Math.round(ex) + 'px,' + Math.round(ey) + 'px)';
  }
  officeArrivalTimer = setTimeout(officeFinishArrival, officeWalkMs + 150);
  officePlaySound(meData.gender === 'f' ? 'f' : 'm', false, officeWalkMs / 1000); // скрип двери и шаги, пока вы идёте
}
function officeFinishArrival(){
  if (officeArrivalTimer){ clearTimeout(officeArrivalTimer); officeArrivalTimer = 0; }
  officeArriving = false;
  const layer = document.getElementById('officeWalkLayer'), room = document.getElementById('officeRoom');
  if (layer) layer.innerHTML = '';
  if (room && activeTab === 'office'){
    room.innerHTML = officeRoomHtml(); // вы сели за стол
    room.classList.add('greeting');
    setTimeout(() => { const r = document.getElementById('officeRoom'); if (r) r.classList.remove('greeting'); }, 1600); // ещё немного помашут вам вслед
  }
}

function officeEnsureStyle(){
  if (document.getElementById('officeStyle')) return;
  const st = document.createElement('style'); st.id = 'officeStyle';
  st.textContent = [
    '.csi-icon{position:relative;}',
    '.chat-sidebar-item.online .csi-icon::after,.chat-sidebar-item.away .csi-icon::after{content:"";position:absolute;right:-3px;bottom:-3px;width:9px;height:9px;border-radius:50%;border:2px solid var(--surface);background:#22c55e;}',
    '.chat-sidebar-item.away .csi-icon::after{background:#f59e0b;}',
    '.office-wall{display:flex;align-items:center;justify-content:space-evenly;gap:14px;padding:14px 20px 0;height:66px;box-sizing:border-box;background:linear-gradient(#2a3150,#232a45);border-bottom:6px solid #6d4522;position:relative;}',
    '.ow-win{width:74px;height:46px;border-radius:5px;border:4px solid #3b4468;background:linear-gradient(115deg,transparent 38%,rgba(255,255,255,.4) 40%,rgba(255,255,255,.4) 46%,transparent 48%),linear-gradient(#7fb4ff 0%,#cfe4ff 70%,#fff 100%);position:relative;align-self:flex-start;box-shadow:0 4px 0 #2d3556,0 6px 0 rgba(0,0,0,.25);}',
    '.ow-win::after{content:"";position:absolute;left:50%;top:0;bottom:0;width:3px;background:#3b4468;transform:translateX(-50%);}',
    '.ow-sign{font-weight:800;font-size:22px;letter-spacing:6px;color:#f4d03f;background:#1b2036;border:2px solid #f4d03f;border-radius:6px;padding:6px 16px;align-self:flex-start;}',
    '.ow-door{align-self:flex-end;width:44px;height:58px;background:linear-gradient(90deg,#7a4a24,#8a5a30 60%,#74441f);border:3px solid #4f301a;border-bottom:0;border-radius:6px 6px 0 0;position:relative;box-sizing:border-box;}',
    '.ow-door::before{content:"";position:absolute;left:5px;right:5px;top:6px;bottom:6px;border:2px solid rgba(0,0,0,.22);border-radius:3px;box-shadow:inset 0 0 0 2px rgba(255,255,255,.05);}',
    '.ow-door i{position:absolute;right:6px;top:30px;width:6px;height:6px;border-radius:50%;background:#f4d03f;}',
    '.office-stage{position:relative;}',
    '#officeWalkLayer{position:absolute;left:0;top:0;width:100%;height:0;pointer-events:none;z-index:30;}',
    '.office{padding:6px 16px 22px;background:repeating-linear-gradient(90deg,rgba(255,255,255,.025) 0 2px,transparent 2px 64px),repeating-linear-gradient(0deg,rgba(255,255,255,.025) 0 2px,transparent 2px 64px),#1a1f33;}',
    '.o-rooms{display:flex;flex-wrap:wrap;gap:22px;align-items:flex-start;--cw:168px;--rh:190px;}',
    '.o-room{flex:none;position:relative;border:3px solid #3b4468;border-radius:8px;background:#1c2136;}',
    '.o-room .office-wall{padding-top:10px;border-radius:0;}',
    '.o-room .office-wall.first{justify-content:flex-start;gap:0;}',
    '.o-room .office-wall.first .ow-sign{margin-left:auto;margin-right:calc(.3 * var(--cw));}',
    '.ow-win.wide{width:calc(.84 * var(--cw));margin-left:calc(.96 * var(--cw) - 10px);}',
    '.o-roomtitle{padding:8px 14px;font-size:12px;font-weight:700;letter-spacing:1.5px;text-transform:uppercase;color:#f4d03f;background:#151a2c;border-bottom:1px solid #2b3250;border-radius:5px 5px 0 0;}',
    '.o-plan{position:relative;margin:10px 24px 10px 10px;width:calc(var(--cols) * var(--cw));height:calc(var(--rows) * var(--rh));}',
    '.o-aisle{position:absolute;left:calc(var(--col) * var(--cw));top:calc(var(--row) * var(--rh));width:calc(var(--w) * var(--cw));height:calc(var(--h) * var(--rh));box-sizing:border-box;border-radius:10px;background:repeating-linear-gradient(135deg,rgba(255,255,255,.045) 0 8px,rgba(255,255,255,.02) 8px 16px);border:1px dashed rgba(244,208,63,.22);}',
    '.o-block{position:absolute;left:calc(var(--col) * var(--cw));top:calc(var(--row) * var(--rh));width:calc(var(--w) * var(--cw));height:calc(var(--h) * var(--rh));box-sizing:border-box;border:1px dashed rgba(255,255,255,.14);border-radius:12px;background:rgba(255,255,255,.025);}',
    '.o-seat{position:absolute;left:calc(var(--col) * var(--cw));top:calc(var(--row) * var(--rh));width:var(--cw);}',
    '.o-sidedoor{position:absolute;left:calc(var(--cols) * var(--cw) + 12px);top:calc(var(--row) * var(--rh));height:calc(var(--h) * var(--rh));width:11px;background:linear-gradient(90deg,#7a4a24,#8a5a30);border:2px solid #4f301a;border-radius:4px 0 0 4px;box-sizing:border-box;}',
    '.o-sidedoor i{position:absolute;left:1px;top:50%;width:5px;height:5px;border-radius:50%;background:#f4d03f;}',
    '.o-room.third{--cw:114px;--rh:108px;max-width:100%;overflow-x:auto;}',
    '.o-room.third .o-desk{padding:0;border:0;background:none;width:var(--cw);}',
    '.o-desk.table svg{width:var(--cw);height:auto;display:block;}',
    '.o-plate{position:relative;z-index:2;margin:-22px 0 0;max-width:calc(var(--cw) - 12px);display:flex;align-items:center;gap:5px;padding:2px 6px;border-radius:3px;background:linear-gradient(#f5f0dc,#d8d0b0);border:1px solid #a8955a;color:#2b2518;font:700 10px/1.5 system-ui,sans-serif;box-shadow:0 2px 3px rgba(0,0,0,.4);}',
    '.o-pname{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
    '.o-desk.table.me .o-plate{border-color:var(--accent);}',
    '.o-desk.table.offline .o-plate{opacity:.75;}',
    '.o-desk.free{opacity:.4;}.o-desk.free .o-name{font-weight:500;color:var(--muted);}',
    '@media (max-width:760px){.o-room.third{--cw:96px;}.o-room.third .o-plan{grid-template-columns:repeat(auto-fill,minmax(96px,1fr));gap:2px;}.o-room.third .o-desk{width:auto;}.o-room{width:100%;box-sizing:border-box;}.o-plan{width:auto;height:auto;margin-right:10px;display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:10px;}.o-block,.o-aisle,.o-sidedoor{display:none;}.o-seat{position:static;width:auto;}.o-desk svg{width:100% !important;max-width:210px;}.ow-win.wide{width:74px;margin-left:0;}.o-room .office-wall.first{justify-content:space-around;}.o-room .office-wall.first .ow-sign{margin:0;}}',
    '.o-group{margin:18px 0 8px;padding-left:12px;font-size:12px;font-weight:700;letter-spacing:2px;text-transform:uppercase;color:#f4d03f;border-left:3px solid #f4d03f;}',
    '.office-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(190px,1fr));gap:14px 8px;}',
    '.office-grid.lead{grid-template-columns:repeat(auto-fill,minmax(238px,1fr));}',
    '.o-desk{display:flex;flex-direction:column;align-items:center;padding:6px 4px 8px;border-radius:10px;border:1px solid transparent;}',
    '.o-desk.me{border-color:var(--accent);background:rgba(79,142,247,.08);}',
    '.o-desk.lead{background:linear-gradient(rgba(244,208,63,.07),rgba(244,208,63,0));border-color:rgba(244,208,63,.22);}',
    '.o-desk.lead.me{border-color:var(--accent);}',
    '.o-desk svg{width:calc(var(--cw) - 6px);height:auto;}',
    
    '.o-name{font-size:12.5px;font-weight:600;color:var(--text);max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;margin-top:2px;}',
    '.o-desk.lead .o-name{font-size:13.5px;color:#f4d03f;}',
    '.o-sub{font-size:11px;color:var(--muted);display:flex;align-items:center;gap:5px;max-width:100%;}',
    '.o-dot{width:7px;height:7px;border-radius:50%;background:#59607a;flex:none;}',
    '.o-desk.online .o-dot{background:#22c55e;box-shadow:0 0 6px #22c55e;}.o-desk.away .o-dot{background:#f59e0b;}',
    '.o-desk.offline{opacity:.72;}.o-desk.offline.seated{opacity:.9;}',
    '.o-desk.online .o-name{color:#fff;}.o-desk.lead.online .o-name{color:#ffe27a;}',
    // анимации: печатает на клавиатуре, кивает головой, мерцает экран, пар от кружки, «z-z-z»
    '.o-desk.online .o-arm.l{animation:oType .5s ease-in-out infinite alternate;}',
    '.o-desk.online .o-arm.r{animation:oType .5s ease-in-out -.25s infinite alternate;}',
    '.o-desk.online .o-head{animation:oNod 3.2s ease-in-out infinite;transform-origin:60px 48px;transform-box:view-box;}',
    '.o-desk.online .o-lines{animation:oScreen 1.6s steps(1,end) infinite;}',
    '.o-desk.online .o-steam{animation:oSteam 2.4s ease-in-out infinite;}',
    '.o-person.away .o-head{transform:rotate(12deg);transform-origin:60px 48px;transform-box:view-box;}',
    '.o-desk.away .o-zzz{animation:oZ 2.4s ease-in-out infinite;}',
    // приветствие: пока вы идёте к столу, сидящие в сети (кроме вас) поднимают руку и машут
    '.o-wave{display:none;}',
    '.office.greeting .o-desk.online:not(.me) .o-arm.r{display:none;}',
    '.office.greeting .o-desk.online:not(.me) .o-wave{display:block;transform-origin:74px 58px;transform-box:view-box;animation:oWave .42s ease-in-out infinite alternate;}',
    // идущий человечек
    '.o-walker{position:absolute;left:0;top:0;width:52px;pointer-events:none;will-change:transform;}',
    '.o-walker svg{width:52px;height:auto;display:block;animation:oWalkBob .5s ease-in-out infinite alternate;overflow:visible;}',
    '.o-walker .w-leg{transform-box:view-box;}',
    '.o-walker .w-leg.a{transform-origin:53px 80px;animation:oLegA .5s ease-in-out infinite alternate;}',
    '.o-walker .w-leg.b{transform-origin:67px 80px;animation:oLegB .5s ease-in-out infinite alternate;}',
    '.o-walker .w-arm{transform-box:view-box;}',
    '.o-walker .w-arm.l{transform-origin:45px 58px;animation:oArmA .5s ease-in-out infinite alternate;}',
    '.o-walker .w-arm.r{transform-origin:75px 58px;animation:oArmB .5s ease-in-out infinite alternate;}',
    '.o-desk.seated:not(.table){cursor:pointer;user-select:none;-webkit-user-select:none;}',
    '.o-desk.dancing svg{overflow:visible;}',
    '.o-dancer .w-body{transform-box:view-box;transform-origin:60px 80px;animation:oDBody .55s ease-in-out infinite alternate;}',
    '.o-dancer .w-arm.l{transform-box:view-box;transform-origin:45px 58px;animation:oDArmL 1.1s ease-in-out infinite;}',
    '.o-dancer .w-arm.r{transform-box:view-box;transform-origin:75px 58px;animation:oDArmR 1.1s ease-in-out infinite;}',
    '.o-desk.dancing .o-dancer .o-head{transform-box:view-box;transform-origin:60px 48px;animation:oDHead 1.1s ease-in-out infinite;}',
    '@keyframes oDHead{0%,100%{transform:rotate(9deg);}50%{transform:rotate(-9deg);}}',
    '.o-notes text{font-size:12px;font-weight:700;animation:oNote 1.3s ease-in infinite;}',
    '.o-notes text:nth-child(2){animation-delay:-.65s;}',
    '.o-bubble{position:absolute;transform:translate(-50%,-100%);background:#fff;color:#1b2036;font-weight:700;font-size:13px;line-height:1.25;padding:7px 12px;border-radius:12px;white-space:nowrap;box-shadow:0 4px 14px rgba(0,0,0,.4);animation:oPop .22s ease-out;}',
    '.o-bubble::after{content:"";position:absolute;left:50%;bottom:-6px;width:12px;height:12px;background:#fff;transform:translateX(-50%) rotate(45deg);border-radius:0 0 3px 0;}',
    '.o-desk.refuse .o-person .o-head{transform-origin:60px 48px;transform-box:view-box;animation:oShake .6s ease-in-out 2 !important;}',
    '@keyframes oDBody{from{transform:translate(-3px,0) rotate(-7deg);}to{transform:translate(3px,-4px) rotate(7deg);}}',
    '@keyframes oDArmL{0%,100%{transform:rotate(150deg);}50%{transform:rotate(35deg);}}',
    '@keyframes oDArmR{0%,100%{transform:rotate(-35deg);}50%{transform:rotate(-150deg);}}',
    '@keyframes oNote{0%{opacity:0;transform:translateY(6px);}25%{opacity:1;}100%{opacity:0;transform:translateY(-14px);}}',
    '@keyframes oPop{from{opacity:0;transform:translate(-50%,-90%) scale(.85);}to{opacity:1;transform:translate(-50%,-100%) scale(1);}}',
    '@keyframes oShake{0%,100%{transform:rotate(0);}20%{transform:rotate(-9deg);}40%{transform:rotate(9deg);}60%{transform:rotate(-7deg);}80%{transform:rotate(7deg);}}',
    '@keyframes oType{from{transform:translateY(0);}to{transform:translateY(-2.5px);}}',
    '@keyframes oNod{0%,100%{transform:rotate(0);}50%{transform:rotate(-2.5deg);}}',
    '@keyframes oScreen{0%{opacity:1;}60%{opacity:.55;}80%{opacity:1;}}',
    '@keyframes oSteam{0%,100%{opacity:.2;transform:translateY(1px);}50%{opacity:.8;transform:translateY(-2px);}}',
    '@keyframes oZ{0%,100%{opacity:.35;transform:translateY(2px);}50%{opacity:1;transform:translateY(-2px);}}',
    '@keyframes oWave{from{transform:rotate(-16deg);}to{transform:rotate(14deg);}}',
    '@keyframes oWalkBob{from{transform:translateY(0);}to{transform:translateY(-3px);}}',
    '@keyframes oLegA{from{transform:rotate(-20deg);}to{transform:rotate(20deg);}}',
    '@keyframes oLegB{from{transform:rotate(20deg);}to{transform:rotate(-20deg);}}',
    '@keyframes oArmA{from{transform:rotate(14deg);}to{transform:rotate(-14deg);}}',
    '@keyframes oArmB{from{transform:rotate(-14deg);}to{transform:rotate(14deg);}}',
    '.office-legend{display:flex;flex-wrap:wrap;gap:8px 18px;padding:10px 18px 14px;font-size:12px;color:var(--muted);border-top:1px solid var(--border);}',
    '.office-legend .lg{display:inline-block;width:9px;height:9px;border-radius:50%;margin-right:6px;background:#59607a;}',
    '.office-legend .lg.online{background:#22c55e;}.office-legend .lg.away{background:#f59e0b;}',
    '.office-legend .lg.m{background:#3b82f6;}.office-legend .lg.f{background:#ec4899;}.office-legend .lg.n{background:#8b93a7;}',
    '@media (prefers-reduced-motion:reduce){.o-desk *,.o-walker *{animation:none !important;}.o-bubble{animation:none;}}',
    '@media print{.office,.office-wall,.office-legend,.office-stage{display:none;}}',
  ].join('\n');
  document.head.appendChild(st);
}
