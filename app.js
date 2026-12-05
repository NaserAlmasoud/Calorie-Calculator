'use strict';

/* =========================================================
   حاسبة السعرات — تطبيق صفحة واحدة، البيانات محفوظة في المتصفح
   ========================================================= */

/* ---------- ثوابت ---------- */

const STORAGE_KEY = 'calorie-calculator-v1';

const MACROS = [
  { k: 'protein', l: 'بروتين', def: 'البروتين', short: 'ب', u: 'غ' },
  { k: 'carb',    l: 'كارب',   def: 'الكارب',   short: 'ك', u: 'غ' },
  { k: 'fat',     l: 'دهون',   def: 'الدهون',   short: 'د', u: 'غ' },
  { k: 'kcal',    l: 'سعرات',  def: 'السعرات',  short: 'س', u: 'سعرة' },
];
const KCAL_PER_GRAM = { protein: 4, carb: 4, fat: 9 };
const UNITS = ['غ', 'مل', 'حبة', 'حصة'];

const DEFAULT_STATE = {
  settings: {
    goals: { kcal: 2000, protein: 150, carb: 250, fat: 65 },
    theme: 'system',
  },
  // أكلة: إما قيم مُدخلة مباشرة، أو مكونة من أكلات أخرى (items)؛ القيم لكمية qty
  foods: [],  // {id, name, qty, unit, items: [{foodId, name, unit, amount, macros}], macros}
  log: {},    // {'YYYY-MM-DD': [{id, v, foodId, name, unit, amount, base, items, macros}]}
};

/* ---------- أدوات عامة ---------- */

const $  = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[c]));

const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

const clone = (o) => JSON.parse(JSON.stringify(o));

function round(n, k) {
  if (n == null || !isFinite(n)) return 0;
  return k === 'kcal' ? Math.round(n) : Math.round(n * 10) / 10;
}

const fmt = (n, k) => String(round(n, k));

/** يقرأ رقماً من حقل نصي ويقبل الأرقام العربية والفاصلة العشرية العربية */
function readNum(input) {
  if (!input) return null;
  const raw = input.value.trim()
    .replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d))
    .replace(/[٫,]/g, '.');
  if (raw === '') return null;
  const n = parseFloat(raw);
  return isFinite(n) && n >= 0 ? n : NaN;
}

function emptyMacros() {
  return { protein: 0, carb: 0, fat: 0, kcal: 0 };
}

function scaleMacros(macros, factor) {
  const out = emptyMacros();
  MACROS.forEach(({ k }) => { out[k] = (macros[k] || 0) * factor; });
  return out;
}

function addMacros(a, b) {
  const out = emptyMacros();
  MACROS.forEach(({ k }) => { out[k] = (a[k] || 0) + (b[k] || 0); });
  return out;
}

function roundMacros(m) {
  const out = emptyMacros();
  MACROS.forEach(({ k }) => { out[k] = round(m[k], k); });
  return out;
}

/** ماكروز كمية جديدة نسبةً إلى كمية أصلية معروفة قيمها */
function scaleFromBase(base, amount) {
  return roundMacros(scaleMacros(base.macros, base.amount ? amount / base.amount : 0));
}

function sumItems(items) {
  return roundMacros(items.reduce((t, i) => addMacros(t, i.macros), emptyMacros()));
}

/** صيغة الجمع العربية لـ "يوم" */
function daysWord(n) {
  if (n === 1) return 'يوم واحد';
  if (n === 2) return 'يومان';
  if (n >= 3 && n <= 10) return `${n} أيام`;
  return `${n} يوماً`;
}

/* ---------- التواريخ ---------- */

function ymd(d) {
  const p = (x) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function parseYmd(s) {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
}

const todayStr = () => ymd(new Date());

function addDays(s, n) {
  const d = parseYmd(s);
  d.setDate(d.getDate() + n);
  return ymd(d);
}

const isValidYmd = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || '') && !isNaN(parseYmd(s));

const LOCALE = 'ar-u-ca-gregory-nu-latn';

const dateLabel = (s) => new Intl.DateTimeFormat(LOCALE, {
  weekday: 'long', day: 'numeric', month: 'long',
}).format(parseYmd(s));

const monthLabel = (d) => new Intl.DateTimeFormat(LOCALE, {
  month: 'long', year: 'numeric',
}).format(d);

/* ---------- الحالة والتخزين ---------- */

let state = load();

function load() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return normalize(JSON.parse(raw));
  } catch (e) { /* التخزين غير متاح */ }
  return clone(DEFAULT_STATE);
}

function normalize(s) {
  const base = clone(DEFAULT_STATE);
  if (!s || typeof s !== 'object') return base;
  return {
    settings: {
      goals: { ...base.settings.goals, ...(s.settings?.goals || {}) },
      theme: s.settings?.theme || 'system',
    },
    foods: Array.isArray(s.foods) ? s.foods : migrateFoods(s),
    log: migrateLog(s.log && typeof s.log === 'object' ? s.log : {}),
  };
}

/* ترحيل البيانات القديمة: المكونات والوجبات صارت "أكلات" */

function migrateFoods(s) {
  const foods = [];
  (s.ingredients || []).forEach((i) => foods.push({
    id: i.id, name: i.name, qty: i.qty, unit: i.unit, items: [], macros: i.macros,
  }));
  (s.meals || []).forEach((m) => foods.push({
    id: m.id, name: m.name, qty: 1, unit: 'حصة',
    items: (m.items || []).map((i) => ({ foodId: i.ingId, name: i.name, unit: i.unit, amount: i.amount, macros: i.macros })),
    macros: m.macros,
  }));
  return foods;
}

function migrateLog(log) {
  Object.values(log).forEach((entries) => entries.forEach((e) => {
    if (e.v === 2) return;
    const servings = e.servings || 1;
    e.foodId = e.foodId ?? e.mealId ?? null;
    if (e.items?.length) {
      e.items = e.items.map((i) => {
        const base = i.base || { amount: i.amount, macros: i.macros };
        const amount = round(i.amount * servings);
        return { foodId: i.foodId ?? i.ingId ?? null, name: i.name, unit: i.unit, amount, base, macros: scaleFromBase(base, amount) };
      });
      e.macros = sumItems(e.items);
    } else {
      e.items = [];
      e.unit = e.unit || 'حصة';
      e.base = e.base || { amount: 1, macros: { ...e.macros } };
      e.amount = servings * e.base.amount;
      e.macros = scaleFromBase(e.base, e.amount);
    }
    delete e.servings;
    delete e.mealId;
    e.v = 2;
  }));
  return log;
}

function save() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch (e) {
    toast('تعذّر الحفظ في المتصفح');
  }
}

/* ---------- الحسابات ---------- */

/**
 * إذا كانت قيمة واحدة فقط من الأربع فارغة تُحسب من الباقي:
 * السعرات = ٤×البروتين + ٤×الكارب + ٩×الدهون
 */
function solveMissing(v) {
  if (MACROS.some(({ k }) => Number.isNaN(v[k]))) {
    return { ok: false, error: 'تأكد من إدخال أرقام صحيحة' };
  }
  const missing = MACROS.filter(({ k }) => v[k] == null);
  if (missing.length === 0) return { ok: true, values: { ...v }, solved: null };
  if (missing.length > 1) {
    return { ok: false, error: 'أدخل ثلاث قيم على الأقل ليتم حساب الرابعة تلقائياً' };
  }

  const k = missing[0].k;
  const out = { ...v };
  if (k === 'kcal') {
    out.kcal = 4 * v.protein + 4 * v.carb + 9 * v.fat;
  } else {
    const others = ['protein', 'carb', 'fat']
      .filter((x) => x !== k)
      .reduce((sum, x) => sum + KCAL_PER_GRAM[x] * v[x], 0);
    out[k] = (v.kcal - others) / KCAL_PER_GRAM[k];
  }

  if (out[k] < 0) {
    return { ok: false, error: `القيم غير متوافقة: ناتج ${missing[0].def} سالب` };
  }
  out[k] = round(out[k], k);
  return { ok: true, values: out, solved: k };
}

function dayTotals(date) {
  const entries = state.log[date] || [];
  const totals = entries.reduce(
    (t, e) => addMacros(t, e.macros),
    emptyMacros(),
  );
  totals.count = entries.length;
  return totals;
}

/** علامة اليوم في التقويم: ✓ ضمن الهدف، ✗ تجاوز، − لا يوجد تسجيل */
function dayMark(date) {
  const t = dayTotals(date);
  if (!t.count) return 'none';
  return t.kcal <= state.settings.goals.kcal ? 'ok' : 'over';
}

/** متوسط سعرات الأيام المسجّلة فقط من بين التواريخ المعطاة */
function avgKcal(dates) {
  const days = dates.map(dayTotals).filter((x) => x.count);
  return days.length ? days.reduce((s, x) => s + x.kcal, 0) / days.length : 0;
}

/**
 * يستمر الالتزام في يوم ما إذا:
 *  - سُجّل فيه طعام
 *  - وتحقق هدف البروتين بالكامل
 *  - وإذا تجاوز هدف السعرات، يجب أن تعوّضه الأيام الثلاثة التالية:
 *      متوسط هذا اليوم والأيام الثلاثة التي بعده لا يتجاوز الهدف
 *    (إذا لم تكتمل الأيام الثلاثة التالية بعد، لا ينكسر الالتزام حتى تكتمل)
 */
function dayKeepsStreak(date) {
  const t = dayTotals(date);
  if (!t.count) return false;
  const g = state.settings.goals;
  if (t.protein < g.protein) return false;

  if (t.kcal <= g.kcal) return true;
  if (addDays(date, 3) >= todayStr()) return true; // فرصة التعويض لم تنتهِ بعد
  const after = avgKcal([0, 1, 2, 3].map((i) => addDays(date, i)));
  return after <= g.kcal;
}

/** أيام الالتزام المتتالية — اليوم الحالي لا يكسر السلسلة ما دام لم ينتهِ */
function streakDays() {
  const days = [];
  let d = todayStr();
  if (!dayKeepsStreak(d)) d = addDays(d, -1);
  while (dayKeepsStreak(d)) {
    days.push(d);
    d = addDays(d, -1);
  }
  return days;
}

const findFood = (id) => state.foods.find((f) => f.id === id);

/** هل تحتوي الأكلة (مباشرة أو عبر أكلات داخلها) على الأكلة targetId؟ */
function containsFood(food, targetId, seen = new Set()) {
  if (!food || seen.has(food.id)) return false;
  seen.add(food.id);
  return food.items.some((i) => i.foodId === targetId || containsFood(findFood(i.foodId), targetId, seen));
}

/** مكون بكمية معينة من أكلة محفوظة */
function itemFromFood(food, amount) {
  return {
    foodId: food.id, name: food.name, unit: food.unit, amount,
    macros: scaleFromBase({ amount: food.qty, macros: food.macros }, amount),
  };
}

/** يعيد حساب كل الأكلات المركّبة (بما فيها المتداخلة) بعد أي تعديل */
function recomputeFoods() {
  const done = new Set();
  const visiting = new Set();
  const calc = (f) => {
    if (!f.items.length || done.has(f.id) || visiting.has(f.id)) return;
    visiting.add(f.id);
    f.items = f.items.map((i) => {
      const src = findFood(i.foodId);
      if (!src) return i; // محذوفة: تبقى بقيمها الأخيرة
      calc(src);
      return itemFromFood(src, i.amount);
    });
    f.macros = sumItems(f.items);
    visiting.delete(f.id);
    done.add(f.id);
  };
  state.foods.forEach(calc);
}

/** يسجّل أكلة في يوم — نسخة مستقلة لا تتأثر بتعديل الأكلة لاحقاً */
function addFoodToDay(date, food) {
  if (!state.log[date]) state.log[date] = [];
  state.log[date].push({
    id: uid(),
    v: 2,
    foodId: food.id,
    name: food.name,
    unit: food.unit,
    amount: food.qty,
    base: { amount: food.qty, macros: { ...food.macros } },
    items: food.items.map((i) => ({ ...clone(i), base: { amount: i.amount, macros: { ...i.macros } } })),
    macros: { ...food.macros },
  });
  save();
}

/** يغيّر كمية مكون واحد في أكلة مسجّلة ويعيد حساب مجموعها */
function setEntryItemAmount(entry, idx, amount) {
  const item = entry.items[idx];
  item.amount = amount;
  item.macros = scaleFromBase(item.base, amount);
  entry.macros = sumItems(entry.items);
}

/** يغيّر كمية أكلة بسيطة مسجّلة */
function setEntryAmount(entry, amount) {
  entry.amount = amount;
  entry.macros = scaleFromBase(entry.base, amount);
}

/* ---------- الأيقونات ---------- */

const svg = (body, cls = 'icon') =>
  `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

const ICONS = {
  meal: svg('<path d="M3 11h18a9 9 0 0 1-18 0z"/><path d="M8 7c0-1.5 1-1.5 1-3M12 7c0-1.5 1-1.5 1-3M16 7c0-1.5 1-1.5 1-3"/>'),
  ingredient: svg('<path d="M12 21c-4.5 0-7-3.5-7-7.5C5 9 8 6 12 6s7 3 7 7.5c0 4-2.5 7.5-7 7.5z"/><path d="M12 6c0-2 1-3.5 3-4"/>'),
  calendar: svg('<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/><path d="m9 15 2 2 4-4"/>'),
  today: svg('<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>'),
  settings: svg('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>'),
  back: svg('<path d="M5 12h14M13 6l6 6-6 6"/>'),          // يشير لليمين = رجوع في RTL
  next: svg('<path d="M15 6l-6 6 6 6"/>', 'icon icon-sm'),  // التالي (يسار)
  prev: svg('<path d="M9 6l6 6-6 6"/>', 'icon icon-sm'),    // السابق (يمين)
  plus: svg('<path d="M12 5v14M5 12h14"/>'),
  trash: svg('<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>', 'icon icon-sm'),
  edit: svg('<path d="M4 20h4L19 9l-4-4L4 16v4z"/>', 'icon icon-sm'),
  close: svg('<path d="M6 6l12 12M18 6 6 18"/>', 'icon icon-sm'),
  flame: '🔥',
};

/* ---------- مكونات واجهة مشتركة ---------- */

function topBar(title, { back = '#/' } = {}) {
  return `
    <header class="topbar">
      <a class="icon-btn" href="${back}" aria-label="رجوع">${ICONS.back}</a>
      <h1 class="topbar-title">${esc(title)}</h1>
    </header>`;
}

function progressBar(value, goal, { big = false, label = '', tone = '' } = {}) {
  const pct = goal > 0 ? Math.min(100, (value / goal) * 100) : 0;
  const over = goal > 0 && value > goal;
  return `
    <div class="bar ${big ? 'bar-big' : ''} ${over ? 'is-over' : ''} ${tone ? `tone-${tone}` : ''}"
         role="progressbar" aria-label="${esc(label)}"
         aria-valuemin="0" aria-valuemax="${goal}" aria-valuenow="${round(value, 'kcal')}">
      <span class="bar-fill" style="inline-size:${pct}%"></span>
    </div>`;
}

function macroRow(m, { servings = 1 } = {}) {
  return `
    <dl class="macro-row">
      ${MACROS.map(({ k, l }) => `
        <div class="tone-${k}"><dt>${l}</dt><dd>${fmt((m[k] || 0) * servings, k)}</dd></div>`).join('')}
    </dl>`;
}

function macroInline(m) {
  return MACROS.map(({ k, short }) => `<span>${short} ${fmt(m[k], k)}</span>`).join('');
}

/** حقول الماكروز الأربعة */
function macroFields(values = {}, { disabled = false } = {}) {
  return `
    <div class="macro-fields">
      ${MACROS.map(({ k, l, u }) => `
        <label class="field">
          <span class="field-label">${l} <small>(${u})</small></span>
          <input name="${k}" type="text" inputmode="decimal" autocomplete="off"
                 value="${values[k] ?? ''}" ${disabled ? 'disabled' : ''}>
        </label>`).join('')}
    </div>`;
}

function readMacroFields(form) {
  const v = {};
  MACROS.forEach(({ k }) => { v[k] = readNum(form.elements[k]); });
  return v;
}

/** يعرض القيمة المحسوبة تلقائياً في الحقل الفارغ أثناء الكتابة */
function wireSolver(form, hintEl) {
  const update = () => {
    MACROS.forEach(({ k }) => { form.elements[k].placeholder = ''; });
    if (MACROS.some(({ k }) => form.elements[k].disabled)) { hintEl.textContent = ''; return; }
    const v = readMacroFields(form);
    const missing = MACROS.filter(({ k }) => v[k] == null);
    if (missing.length !== 1) {
      hintEl.textContent = missing.length > 1 ? 'اترك حقلاً واحداً فارغاً وسيُحسب تلقائياً' : '';
      hintEl.classList.remove('is-error');
      return;
    }
    const r = solveMissing(v);
    if (r.ok) {
      form.elements[r.solved].placeholder = `≈ ${r.values[r.solved]}`;
      hintEl.textContent = `حساب تلقائي — ${missing[0].def}: ${r.values[r.solved]} ${missing[0].u}`;
      hintEl.classList.remove('is-error');
    } else {
      hintEl.textContent = r.error;
      hintEl.classList.add('is-error');
    }
  };
  form.addEventListener('input', update);
  update();
}

let toastTimer;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 2600);
}

function applyTheme() {
  const t = state.settings.theme;
  if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t;
  else delete document.documentElement.dataset.theme;
}

/* =========================================================
   الصفحات
   ========================================================= */

/* ---------- الرئيسية ---------- */

function viewHome() {
  const g = state.settings.goals;
  const t = dayTotals(todayStr());
  const streak = streakDays().length;

  return {
    title: 'حاسبة السعرات',
    html: `
      <header class="home-head">
        <h1>حاسبة السعرات</h1>
        <a class="icon-btn" href="#/settings" aria-label="الإعدادات">${ICONS.settings}</a>
      </header>

      <nav class="actions actions-single" aria-label="إضافة">
        <a class="action-btn" href="#/food">
          <span class="action-icon">${ICONS.meal}</span>
          <span>إضافة أكلة</span>
        </a>
      </nav>

      <div class="tiles">
        <a class="card tile" href="#/today">
          <span class="tile-icon">${ICONS.today}</span>
          <h2>اليوم</h2>
          <p class="tile-figure"><strong>${fmt(t.kcal, 'kcal')}</strong> / ${g.kcal} <small>سعرة</small></p>
          ${progressBar(t.kcal, g.kcal, { label: 'سعرات اليوم', tone: 'kcal' })}
        </a>
        <a class="card tile" href="#/calendar">
          <span class="tile-icon">${ICONS.calendar}</span>
          <h2>التقويم</h2>
          <p class="tile-figure">
            ${streak ? `<strong>${daysWord(streak)}</strong> التزام متتالية ${ICONS.flame}` : 'ابدأ سلسلة التزامك اليوم'}
          </p>
        </a>
      </div>`,
  };
}

/* ---------- اليوم ---------- */

function viewToday(date) {
  const isToday = date === todayStr();
  const g = state.settings.goals;
  const t = dayTotals(date);
  const entries = state.log[date] || [];
  const remaining = g.kcal - t.kcal;

  const entriesHtml = entries.map((e) => `
    <article class="card entry" data-id="${e.id}">
      <div class="entry-head">
        <h3>${esc(e.name)}</h3>
        ${e.items.length ? '' : `
          <label class="entry-item-amount entry-amount">
            <span class="sr-only">كمية ${esc(e.name)}</span>
            <input type="text" inputmode="decimal" value="${fmt(e.amount)}" data-entry-amount>
            <span class="unit">${esc(e.unit)}</span>
          </label>`}
        <button class="icon-btn icon-btn-sm danger" data-remove aria-label="حذف ${esc(e.name)}">${ICONS.trash}</button>
      </div>
      ${e.items.length ? `
        <ul class="entry-items">
          ${e.items.map((i, idx) => `
            <li class="entry-item">
              <span class="entry-item-name">${esc(i.name)}</span>
              <label class="entry-item-amount">
                <span class="sr-only">كمية ${esc(i.name)}</span>
                <input type="text" inputmode="decimal" value="${fmt(i.amount)}" data-item="${idx}">
                <span class="unit">${esc(i.unit)}</span>
              </label>
              <span class="inline-macros">${macroInline(i.macros)}</span>
            </li>`).join('')}
        </ul>` : ''}
      ${macroRow(e.macros)}
    </article>`).join('');

  return {
    title: isToday ? 'اليوم' : dateLabel(date),
    html: `
      <header class="topbar">
        <div class="day-nav">
          <a class="icon-btn icon-btn-sm" href="#/today/${addDays(date, -1)}" aria-label="اليوم السابق">${ICONS.prev}</a>
          <h1 class="topbar-title">${isToday ? 'اليوم' : esc(dateLabel(date))}</h1>
          <a class="icon-btn icon-btn-sm" href="#/today/${addDays(date, 1)}" aria-label="اليوم التالي">${ICONS.next}</a>
        </div>
      </header>
      ${isToday ? `<p class="subtle center">${esc(dateLabel(date))}</p>` : `<p class="center"><a href="#/today">العودة إلى اليوم</a></p>`}

      <section class="card summary" aria-label="ملخص السعرات">
        <p class="summary-figure tone-kcal"><strong>${fmt(t.kcal, 'kcal')}</strong> / ${g.kcal} <small>سعرة</small></p>
        ${progressBar(t.kcal, g.kcal, { big: true, label: 'السعرات', tone: 'kcal' })}
        <p class="summary-note ${remaining < 0 ? 'is-over-text' : ''}">
          ${remaining >= 0 ? `متبقٍ ${fmt(remaining, 'kcal')} سعرة` : `تجاوزت الهدف بـ ${fmt(-remaining, 'kcal')} سعرة`}
        </p>
      </section>

      <section class="macro-bars" aria-label="الماكروز">
        ${MACROS.filter(({ k }) => k !== 'kcal').map(({ k, l }) => `
          <div class="macro-bar tone-${k}">
            <div class="macro-bar-head"><span>${l}</span><span class="num ${t[k] > g[k] ? 'is-over-text' : ''}">${fmt(t[k], k)} / ${g[k]}</span></div>
            ${progressBar(t[k], g[k], { label: l, tone: k })}
          </div>`).join('')}
      </section>

      <h2 class="section-title">الأكلات</h2>
      <div class="entries">
        ${entriesHtml || '<p class="subtle">لم تُسجَّل أي أكلة بعد.</p>'}
        <button class="add-card" data-open-picker>
          ${ICONS.plus}<span>إضافة أكلة لهذا اليوم</span>
        </button>
      </div>

      <dialog class="picker float" id="picker" aria-label="اختر أكلة">
        <div class="picker-head">
          <h2>اختر أكلة</h2>
          <button class="icon-btn icon-btn-sm" data-close aria-label="إغلاق">${ICONS.close}</button>
        </div>
        <input type="search" placeholder="ابحث عن أكلة…" data-search aria-label="بحث">
        <ul class="picker-list" data-list></ul>
        <a class="btn btn-secondary picker-new" href="#/food?date=${date}">${ICONS.plus} أكلة جديدة</a>
      </dialog>

      <a class="fab" href="#/" aria-label="العودة للرئيسية">${ICONS.back}</a>`,

    bind(root) {
      // تعديل الحصص / الحذف
      $$('.entry', root).forEach((card) => {
        const entry = entries.find((e) => e.id === card.dataset.id);
        $$('[data-item]', card).forEach((inp) => inp.addEventListener('change', () => {
          const n = readNum(inp);
          if (n == null || isNaN(n)) { toast('أدخل كمية صحيحة'); render(); return; }
          setEntryItemAmount(entry, Number(inp.dataset.item), n);
          save();
          render();
        }));
        $('[data-entry-amount]', card)?.addEventListener('change', (ev) => {
          const n = readNum(ev.target);
          if (n == null || isNaN(n)) { toast('أدخل كمية صحيحة'); render(); return; }
          setEntryAmount(entry, n);
          save();
          render();
        });
        $('[data-remove]', card).addEventListener('click', () => {
          state.log[date] = entries.filter((e) => e.id !== entry.id);
          if (!state.log[date].length) delete state.log[date];
          save();
          render();
          toast('تم الحذف');
        });
      });

      // نافذة اختيار الوجبة
      const dlg = $('#picker', root);
      const list = $('[data-list]', dlg);
      const search = $('[data-search]', dlg);
      const fill = () => {
        const q = search.value.trim();
        const foods = state.foods.filter((f) => !q || f.name.includes(q)).sort(byName);
        list.innerHTML = foods.length
          ? foods.map((f) => `
              <li><button class="picker-item" data-food="${f.id}">
                <strong>${esc(f.name)} <span class="subtle">${fmt(f.qty)} ${esc(f.unit)}</span></strong>
                <span class="inline-macros">${macroInline(f.macros)}</span>
              </button></li>`).join('')
          : `<li class="subtle">${state.foods.length ? 'لا توجد نتائج' : 'لا توجد أكلات محفوظة بعد.'}</li>`;
      };
      $('[data-open-picker]', root).addEventListener('click', () => {
        search.value = '';
        fill();
        dlg.showModal();
        if (state.foods.length) search.focus();
      });
      search.addEventListener('input', fill);
      $('[data-close]', dlg).addEventListener('click', () => dlg.close());
      dlg.addEventListener('click', (ev) => { if (ev.target === dlg) dlg.close(); });
      list.addEventListener('click', (ev) => {
        const btn = ev.target.closest('[data-food]');
        if (!btn) return;
        const food = findFood(btn.dataset.food);
        addFoodToDay(date, food);
        dlg.close();
        render();
        toast(`أُضيفت ${food.name}`);
      });
    },
  };
}

/* ---------- إضافة أكلة ---------- */

// المسودات تبقى عند الانتقال لإنشاء أكلة فرعية ثم العودة (حتى مع زر رجوع المتصفح)
const drafts = new Map();

function draftHref(d) {
  return `#/food${d.editId ? `/${d.editId}` : ''}?d=${d.key}`;
}

function newFoodDraft(food, date, parentKey = null) {
  const d = {
    key: uid(),
    editId: food?.id || null,
    date: date || null,
    parentKey,
    name: food?.name || '',
    qty: food?.qty ?? '',
    unit: food?.unit || 'غ',
    direct: food && !food.items.length ? { ...food.macros } : {},
    items: food ? food.items.map((i) => ({ foodId: i.foodId, amount: i.amount, snap: { ...i } })) : [],
  };
  drafts.set(d.key, d);
  return d;
}

/** سطر مكون في المسودة: من الأكلة المحفوظة، أو من نسخته القديمة إن حُذفت */
function draftItemInfo(item) {
  const src = findFood(item.foodId);
  if (src) return itemFromFood(src, item.amount || 0);
  if (item.snap) {
    const s = item.snap;
    return {
      foodId: s.foodId, name: s.name, unit: s.unit, amount: item.amount,
      macros: scaleFromBase({ amount: s.amount, macros: s.macros }, item.amount || 0),
    };
  }
  return null;
}

const byName = (a, b) => a.name.localeCompare(b.name, 'ar');

function foodListItem(f) {
  return `
    <li class="saved-item">
      <div>
        <strong>${esc(f.name)}</strong>
        <span class="subtle">${fmt(f.qty)} ${esc(f.unit)}</span>
        ${f.items.length ? `<span class="tag tag-pill">${f.items.length} مكونات</span>` : ''}
        <div class="inline-macros">${macroInline(f.macros)}</div>
      </div>
      <div class="saved-actions">
        <a class="icon-btn icon-btn-sm" href="#/food/${f.id}" aria-label="تعديل ${esc(f.name)}">${ICONS.edit}</a>
        <button class="icon-btn icon-btn-sm danger" data-delete="${f.id}" aria-label="حذف ${esc(f.name)}">${ICONS.trash}</button>
      </div>
    </li>`;
}

function viewFood(id, query) {
  let draft = drafts.get(query.get('d'));
  if (!draft) {
    const food = id ? findFood(id) : null;
    draft = newFoodDraft(food, isValidYmd(query.get('date')) ? query.get('date') : null);
    history.replaceState(null, '', draftHref(draft));
  }
  const editing = draft.editId ? findFood(draft.editId) : null;
  const parent = draft.parentKey ? drafts.get(draft.parentKey) : null;
  const backHref = parent ? draftHref(parent) : draft.date ? `#/today/${draft.date}` : '#/';
  const title = editing ? 'تعديل أكلة' : parent ? 'أكلة جديدة' : 'إضافة أكلة';
  const logLabel = draft.date && draft.date !== todayStr() ? esc(dateLabel(draft.date)) : 'اليوم';

  // الأكلات التي يمكن إضافتها كمكونات (لا تحتوي على الأكلة نفسها لمنع التكرار اللانهائي)
  const selectable = () => state.foods
    .filter((f) => f.id !== draft.editId && !(draft.editId && containsFood(f, draft.editId)))
    .sort(byName);

  const foods = [...state.foods].sort(byName);

  return {
    title,
    html: `
      ${topBar(title, { back: backHref })}
      ${parent ? `<p class="form-note">ستُضاف هذه الأكلة كمكون في «${esc(parent.name || 'الأكلة السابقة')}» بعد حفظها.</p>` : ''}

      <form class="card form" novalidate>
        <label class="field">
          <span class="field-label">اسم الأكلة</span>
          <input name="name" type="text" required placeholder="مثال: كوكو بوبس مع حليب" value="${esc(draft.name)}">
        </label>

        <div class="qty-row">
          <label class="field">
            <span class="field-label">الكمية</span>
            <input name="qty" type="text" inputmode="decimal" placeholder="100" value="${draft.qty}">
          </label>
          <fieldset class="unit-picker">
            <legend class="field-label">الوحدة</legend>
            ${UNITS.map((u) => `
              <label><input type="radio" name="unit" value="${u}" ${draft.unit === u ? 'checked' : ''}><span>${u}</span></label>`).join('')}
          </fieldset>
        </div>

        <h2 class="section-title">القيم الغذائية</h2>
        <p class="form-note" data-mode-note></p>
        <div data-macros></div>
        <p class="hint" data-hint aria-live="polite"></p>

        <h2 class="section-title">المكونات <small class="subtle">(اختياري)</small></h2>
        <p class="form-note">إذا كانت هذه الأكلة تتكون من أكلات أخرى أضفها هنا، وستُحسب القيم من مجموعها.</p>
        <ul class="ing-rows" data-rows></ul>
        <button type="button" class="add-card add-card-sm" data-add-row>
          ${ICONS.plus}<span>إضافة مكون</span>
        </button>
        <a class="link-sm" href="#" data-new-child>المكون غير موجود؟ أنشئ أكلة جديدة</a>

        <div class="form-actions">
          ${parent
            ? '<button class="btn btn-primary" type="submit" value="save">حفظ وإضافتها كمكون</button>'
            : `<button class="btn btn-primary" type="submit" value="save">${editing ? 'حفظ التعديلات' : 'حفظ الأكلة'}</button>
               <button class="btn btn-secondary" type="submit" value="log">حفظ وإضافة إلى ${logLabel}</button>`}
        </div>
      </form>

      ${foods.length && !parent ? `
        <h2 class="section-title">الأكلات المحفوظة</h2>
        ${foods.length > 6 ? '<input type="search" class="list-search" placeholder="ابحث…" data-list-search aria-label="بحث في الأكلات">' : ''}
        <ul class="saved-list" data-saved>${foods.map(foodListItem).join('')}</ul>` : ''}`,

    bind(root) {
      const form = $('form', root);
      const rowsEl = $('[data-rows]', form);
      const macrosEl = $('[data-macros]', form);
      const hintEl = $('[data-hint]', form);
      const noteEl = $('[data-mode-note]', form);

      const syncQtyNote = () => {
        if (draft.items.length) {
          noteEl.textContent = 'القيم محسوبة من المكونات أدناه.';
        } else {
          const q = draft.qty === '' ? '…' : draft.qty;
          noteEl.textContent = `القيم لكمية ${q} ${draft.unit}. اترك حقلاً واحداً فارغاً ليُحسب تلقائياً.`;
        }
      };

      form.elements.name.addEventListener('input', (ev) => { draft.name = ev.target.value; });
      form.elements.qty.addEventListener('input', (ev) => { draft.qty = ev.target.value.trim(); syncQtyNote(); });
      $$('input[name="unit"]', form).forEach((r) => r.addEventListener('change', () => { draft.unit = r.value; syncQtyNote(); }));

      const totals = () => sumItems(draft.items.map(draftItemInfo).filter(Boolean));

      // حقول الماكروز: محسوبة من المكونات إن وُجدت، وإلا تُدخل يدوياً
      const renderMacros = () => {
        const fromItems = draft.items.length > 0;
        macrosEl.innerHTML = macroFields(fromItems ? totals() : draft.direct, { disabled: fromItems });
        if (!fromItems) {
          $$('input', macrosEl).forEach((inp) => inp.addEventListener('input', () => {
            draft.direct[inp.name] = inp.value;
          }));
        }
        syncQtyNote();
        wireSolver(form, hintEl);
      };

      const options = (selected) => selectable().map((f) =>
        `<option value="${f.id}" ${f.id === selected ? 'selected' : ''}>${esc(f.name)}</option>`).join('');

      const renderRows = () => {
        rowsEl.innerHTML = draft.items.map((item, idx) => {
          const info = draftItemInfo(item);
          const missing = !findFood(item.foodId);
          return `
            <li class="ing-row" data-idx="${idx}">
              <label class="field ing-name">
                <span class="sr-only">المكون</span>
                <select data-ing>
                  ${missing && info ? `<option value="" selected>${esc(info.name)} (محذوفة)</option>` : ''}
                  ${options(item.foodId)}
                </select>
              </label>
              <label class="field ing-amount">
                <span class="sr-only">الكمية</span>
                <input type="text" inputmode="decimal" value="${item.amount ?? ''}" data-amount>
                <span class="unit">${esc(info?.unit || '')}</span>
              </label>
              <button type="button" class="icon-btn icon-btn-sm danger" data-remove-row aria-label="حذف المكون">${ICONS.trash}</button>
              <div class="inline-macros ing-macros">${info ? macroInline(info.macros) : ''}</div>
            </li>`;
        }).join('');
        renderMacros();
      };

      // عند إضافة أول مكون لأكلة بلا كمية، تصبح "1 حصة"
      const defaultServing = () => {
        if (draft.qty === '') {
          draft.qty = '1';
          draft.unit = 'حصة';
          form.elements.qty.value = '1';
          $(`input[name="unit"][value="حصة"]`, form).checked = true;
        }
      };

      rowsEl.addEventListener('change', (ev) => {
        if (!ev.target.matches('[data-ing]')) return;
        const item = draft.items[+ev.target.closest('.ing-row').dataset.idx];
        const f = findFood(ev.target.value);
        if (f) { item.foodId = f.id; item.amount = f.qty; delete item.snap; }
        renderRows();
      });
      rowsEl.addEventListener('input', (ev) => {
        if (!ev.target.matches('[data-amount]')) return;
        const row = ev.target.closest('.ing-row');
        const item = draft.items[+row.dataset.idx];
        const n = readNum(ev.target);
        item.amount = n == null || isNaN(n) ? 0 : n;
        const info = draftItemInfo(item);
        $('.ing-macros', row).innerHTML = info ? macroInline(info.macros) : '';
        renderMacros();
      });
      rowsEl.addEventListener('click', (ev) => {
        const btn = ev.target.closest('[data-remove-row]');
        if (!btn) return;
        draft.items.splice(+btn.closest('.ing-row').dataset.idx, 1);
        renderRows();
      });

      const startChild = () => {
        const child = newFoodDraft(null, null, draft.key);
        location.hash = draftHref(child);
      };

      $('[data-add-row]', form).addEventListener('click', () => {
        const list = selectable();
        if (!list.length) {
          toast('لا توجد أكلات محفوظة بعد — أنشئ المكون أولاً');
          startChild();
          return;
        }
        defaultServing();
        draft.items.push({ foodId: list[0].id, amount: list[0].qty });
        renderRows();
        $$('[data-ing]', rowsEl).pop()?.focus();
      });
      $('[data-new-child]', form).addEventListener('click', (ev) => { ev.preventDefault(); startChild(); });

      renderRows();

      form.addEventListener('submit', (ev) => {
        ev.preventDefault();
        const action = ev.submitter?.value || 'save';
        const name = form.elements.name.value.trim();
        if (!name) { toast('أدخل اسم الأكلة'); form.elements.name.focus(); return; }
        let qty = readNum(form.elements.qty);
        if (qty == null && draft.items.length) qty = 1;
        if (!qty || isNaN(qty)) { toast('أدخل كمية أكبر من صفر'); form.elements.qty.focus(); return; }
        const unit = form.elements.unit.value;

        let items = [];
        let macros;
        if (draft.items.length) {
          const infos = draft.items.map(draftItemInfo).filter(Boolean);
          if (infos.some((i) => !i.amount)) { toast('أدخل كمية لكل مكون'); return; }
          items = infos;
          macros = sumItems(items);
        } else {
          const r = solveMissing(readMacroFields(form));
          if (!r.ok) { toast(r.error); return; }
          macros = r.values;
        }

        let food = editing;
        if (food) Object.assign(food, { name, qty, unit, items, macros });
        else {
          food = { id: uid(), name, qty, unit, items, macros };
          state.foods.push(food);
        }
        recomputeFoods();
        save();
        drafts.delete(draft.key);

        if (parent) {
          if (parent.qty === '') { parent.qty = '1'; parent.unit = 'حصة'; }
          parent.items.push({ foodId: food.id, amount: food.qty });
          toast(`حُفظت ${name} وأُضيفت كمكون`);
          location.hash = draftHref(parent);
        } else if (action === 'log') {
          const target = draft.date || todayStr();
          addFoodToDay(target, food);
          toast(`حُفظت ${name} وأُضيفت`);
          location.hash = target === todayStr() ? '#/today' : `#/today/${target}`;
        } else {
          toast('تم حفظ الأكلة');
          location.hash = '#/food';
        }
      });

      // قائمة الأكلات المحفوظة
      const savedEl = $('[data-saved]', root);
      $('[data-list-search]', root)?.addEventListener('input', (ev) => {
        const q = ev.target.value.trim();
        $$('.saved-item', savedEl).forEach((li) => {
          li.hidden = q && !$('strong', li).textContent.includes(q);
        });
      });
      savedEl?.addEventListener('click', (ev) => {
        const btn = ev.target.closest('[data-delete]');
        if (!btn) return;
        const f = findFood(btn.dataset.delete);
        const users = state.foods.filter((x) => x.items.some((i) => i.foodId === f.id)).length;
        const note = users ? ` الأكلات التي تحتويها (${users}) ستحتفظ بقيمها الحالية.` : '';
        if (!confirm(`حذف «${f.name}»؟${note} لن تتأثر الأيام المسجّلة.`)) return;
        state.foods = state.foods.filter((x) => x.id !== f.id);
        save();
        if (draft.editId === f.id) { drafts.delete(draft.key); location.hash = '#/food'; } else render();
      });
    },
  };
}

/* ---------- التقويم ---------- */

let calMonth = null; // أول يوم في الشهر المعروض

function viewCalendar() {
  const now = new Date();
  if (!calMonth) calMonth = new Date(now.getFullYear(), now.getMonth(), 1);
  const year = calMonth.getFullYear();
  const month = calMonth.getMonth();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const startOffset = new Date(year, month, 1).getDay(); // الأحد = 0
  const today = todayStr();
  const streak = streakDays();
  const streakSet = new Set(streak);

  const weekdays = ['أحد', 'إثنين', 'ثلاثاء', 'أربعاء', 'خميس', 'جمعة', 'سبت'];
  const marks = { ok: '✓', over: '✗', none: '−' };
  const markLabels = { ok: 'ضمن الهدف', over: 'تجاوز الهدف', none: 'لا يوجد تسجيل' };

  let cells = '';
  for (let i = 0; i < startOffset; i++) cells += '<div class="cal-cell is-empty" aria-hidden="true"></div>';
  for (let d = 1; d <= daysInMonth; d++) {
    const ds = ymd(new Date(year, month, d));
    const future = ds > today;
    const mark = future ? null : dayMark(ds);
    cells += `
      <a class="cal-cell ${ds === today ? 'is-today' : ''} ${streakSet.has(ds) ? 'in-streak' : ''} ${future ? 'is-future' : ''} mark-${mark || 'future'}"
         href="#/today/${ds}" aria-label="${esc(dateLabel(ds))}${mark ? '، ' + markLabels[mark] : ''}">
        <span class="cal-day">${d}</span>
        <span class="cal-mark" aria-hidden="true">${mark ? marks[mark] : ''}</span>
      </a>`;
  }
  const trailing = (7 - ((startOffset + daysInMonth) % 7)) % 7;
  for (let i = 0; i < trailing; i++) cells += '<div class="cal-cell is-empty" aria-hidden="true"></div>';

  return {
    title: 'التقويم',
    html: `
      ${topBar('التقويم')}

      <section class="card streak-card">
        <p class="streak-figure">${ICONS.flame} <strong>${daysWord(streak.length)}</strong> التزام متتالية</p>
        <p class="form-note">يستمر الالتزام ما دمت تحقق هدف البروتين كاملاً. اليوم الذي يتجاوز هدف السعرات (${state.settings.goals.kcal}) يكسر السلسلة ما لم تعوّضه الأيام الثلاثة التالية، أي أن يبقى متوسطه معها ضمن الهدف.</p>
      </section>

      <section class="card calendar">
        <div class="cal-head">
          <button class="icon-btn icon-btn-sm" data-month="-1" aria-label="الشهر السابق">${ICONS.prev}</button>
          <h2>${esc(monthLabel(calMonth))}</h2>
          <button class="icon-btn icon-btn-sm" data-month="1" aria-label="الشهر التالي">${ICONS.next}</button>
        </div>
        <div class="cal-grid" role="grid">
          ${weekdays.map((w) => `<div class="cal-weekday" role="columnheader">${w}</div>`).join('')}
          ${cells}
        </div>
        <ul class="legend">
          <li><span class="cal-mark mark-ok">✓</span> ضمن هدف السعرات</li>
          <li><span class="cal-mark mark-over">✗</span> تجاوز الهدف</li>
          <li><span class="cal-mark mark-none">−</span> لا يوجد تسجيل</li>
          <li><span class="legend-swatch"></span> ضمن سلسلة الالتزام</li>
        </ul>
      </section>`,

    bind(root) {
      $$('[data-month]', root).forEach((btn) => btn.addEventListener('click', () => {
        calMonth = new Date(year, month + Number(btn.dataset.month), 1);
        render();
      }));
    },
  };
}

/* ---------- الإعدادات ---------- */

function viewSettings() {
  const g = state.settings.goals;
  const themes = [['system', 'حسب النظام'], ['light', 'فاتح'], ['dark', 'داكن']];

  return {
    title: 'الإعدادات',
    html: `
      ${topBar('الإعدادات')}

      <form class="card form" data-goals novalidate>
        <h2 class="section-title">الأهداف اليومية</h2>
        <p class="form-note">اترك حقلاً واحداً فارغاً ليُحسب من الباقي.</p>
        ${macroFields(g)}
        <p class="hint" data-hint aria-live="polite"></p>
        <div class="form-actions">
          <button class="btn btn-primary" type="submit">حفظ الأهداف</button>
        </div>
      </form>

      <section class="card form">
        <h2 class="section-title">المظهر</h2>
        <div class="segmented" role="radiogroup" aria-label="المظهر">
          ${themes.map(([v, l]) => `
            <label><input type="radio" name="theme" value="${v}" ${state.settings.theme === v ? 'checked' : ''}><span>${l}</span></label>`).join('')}
        </div>
      </section>

      <section class="card form">
        <h2 class="section-title">البيانات</h2>
        <p class="form-note">بياناتك محفوظة في هذا المتصفح فقط. صدّرها كنسخة احتياطية أو لنقلها إلى جهاز آخر.</p>
        <div class="form-actions">
          <button class="btn btn-secondary" type="button" data-export>تصدير نسخة احتياطية</button>
          <label class="btn btn-secondary file-btn">
            استيراد نسخة
            <input type="file" accept="application/json,.json" data-import hidden>
          </label>
          <button class="btn btn-ghost danger" type="button" data-reset>حذف كل البيانات</button>
        </div>
      </section>`,

    bind(root) {
      const form = $('[data-goals]', root);
      wireSolver(form, $('[data-hint]', form));
      form.addEventListener('submit', (ev) => {
        ev.preventDefault();
        const r = solveMissing(readMacroFields(form));
        if (!r.ok) { toast(r.error); return; }
        if (!r.values.kcal) { toast('هدف السعرات يجب أن يكون أكبر من صفر'); return; }
        state.settings.goals = r.values;
        save();
        render();
        toast('تم حفظ الأهداف');
      });

      $$('input[name="theme"]', root).forEach((inp) => inp.addEventListener('change', () => {
        state.settings.theme = inp.value;
        save();
        applyTheme();
      }));

      $('[data-export]', root).addEventListener('click', () => {
        const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `calories-backup-${todayStr()}.json`;
        document.body.append(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      });

      $('[data-import]', root).addEventListener('change', async (ev) => {
        const file = ev.target.files[0];
        if (!file) return;
        try {
          const data = JSON.parse(await file.text());
          if (!data || !data.settings || !(Array.isArray(data.foods) || Array.isArray(data.meals))) throw new Error('bad');
          if (!confirm('سيتم استبدال بياناتك الحالية بالنسخة المستوردة. متابعة؟')) return;
          state = normalize(data);
          save();
          applyTheme();
          render();
          toast('تم استيراد البيانات');
        } catch (e) {
          toast('الملف غير صالح');
        } finally {
          ev.target.value = '';
        }
      });

      $('[data-reset]', root).addEventListener('click', () => {
        if (!confirm('سيتم حذف كل الأكلات والسجلات نهائياً. هل أنت متأكد؟')) return;
        state = clone(DEFAULT_STATE);
        save();
        applyTheme();
        render();
        toast('تم حذف البيانات');
      });
    },
  };
}

/* =========================================================
   التوجيه
   ========================================================= */

function render() {
  const hash = location.hash.slice(1) || '/';
  const [path, qs] = hash.split('?');
  const parts = path.split('/').filter(Boolean);
  const query = new URLSearchParams(qs || '');

  let view;
  switch (parts[0]) {
    case 'today':
      view = viewToday(isValidYmd(parts[1]) ? parts[1] : todayStr());
      break;
    case 'food':        view = viewFood(parts[1], query); break;
    case 'meal':        // روابط قديمة
    case 'ingredient':  view = viewFood(null, query); break;
    case 'calendar':    view = viewCalendar(); break;
    case 'settings':    view = viewSettings(); break;
    default:            view = viewHome();
  }

  const root = $('#app');
  root.innerHTML = view.html;
  root.dataset.view = parts[0] || 'home';
  document.title = view.title === 'حاسبة السعرات' ? view.title : `${view.title} — حاسبة السعرات`;
  view.bind?.(root);
}

let lastPath = null;
window.addEventListener('hashchange', () => {
  const path = location.hash.split('?')[0];
  if (path !== lastPath) window.scrollTo(0, 0);
  lastPath = path;
  render();
});

applyTheme();
render();
