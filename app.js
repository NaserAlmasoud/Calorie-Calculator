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
const UNITS = ['غ', 'مل', 'حبة'];

const DEFAULT_STATE = {
  settings: {
    goals: { kcal: 2000, protein: 150, carb: 250, fat: 65 },
    theme: 'system',
  },
  ingredients: [],   // {id, name, qty, unit, macros}
  meals: [],         // {id, name, items: [{ingId, name, amount, unit, macros}], macros}
  log: {},           // {'YYYY-MM-DD': [{id, mealId, name, items, macros, servings}]}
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
    ingredients: Array.isArray(s.ingredients) ? s.ingredients : [],
    meals: Array.isArray(s.meals) ? s.meals : [],
    log: s.log && typeof s.log === 'object' ? s.log : {},
  };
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
    (t, e) => addMacros(t, scaleMacros(e.macros, e.servings || 1)),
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
 *  - ولم يتجاوز الهدفَ كلٌّ من:
 *      متوسط هذا اليوم والأيام الثلاثة التي قبله
 *      ومتوسط هذا اليوم والأيام الثلاثة التي بعده
 *    (إذا لم تكتمل الأيام الثلاثة التالية بعد، لا ينكسر الالتزام)
 */
function dayKeepsStreak(date) {
  const t = dayTotals(date);
  if (!t.count) return false;
  const g = state.settings.goals;
  if (t.protein < g.protein) return false;

  const before = avgKcal([0, -1, -2, -3].map((i) => addDays(date, i)));
  if (before <= g.kcal) return true;
  if (addDays(date, 3) >= todayStr()) return true; // الأيام التالية لم تكتمل بعد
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

/** يعيد حساب وجبات المكتبة التي تستخدم مكوناً بعد تعديله */
function refreshMealsUsing(ing) {
  state.meals.forEach((meal) => {
    let touched = false;
    meal.items.forEach((item) => {
      if (item.ingId === ing.id) {
        item.name = ing.name;
        item.unit = ing.unit;
        item.macros = roundMacros(scaleMacros(ing.macros, item.amount / ing.qty));
        touched = true;
      }
    });
    if (touched) {
      meal.macros = roundMacros(meal.items.reduce((t, i) => addMacros(t, i.macros), emptyMacros()));
    }
  });
}

function addEntryToDay(date, meal, servings = 1) {
  if (!state.log[date]) state.log[date] = [];
  state.log[date].push({
    id: uid(),
    mealId: meal.id,
    name: meal.name,
    items: (meal.items || []).map((i) => ({ ...clone(i), base: { amount: i.amount, macros: { ...i.macros } } })),
    macros: { ...meal.macros },
    servings,
  });
  save();
}

/** ماكروز مكون داخل وجبة مسجّلة بكمية جديدة (نسبةً إلى كميته الأصلية) */
function scaledItemMacros(item, amount) {
  const base = item.base || { amount: item.amount, macros: item.macros };
  return roundMacros(scaleMacros(base.macros, base.amount ? amount / base.amount : 0));
}

/** يغيّر كمية مكون واحد في وجبة مسجّلة ويعيد حساب مجموعها */
function setEntryItemAmount(entry, idx, amount) {
  entry.items.forEach((i) => {
    if (!i.base) i.base = { amount: i.amount, macros: { ...i.macros } };
  });
  // دمج الحصص القديمة في كميات المكونات
  if (entry.servings !== 1) {
    entry.items.forEach((i) => {
      i.amount = round(i.amount * entry.servings);
      i.macros = scaledItemMacros(i, i.amount);
    });
    entry.servings = 1;
  }
  const item = entry.items[idx];
  item.amount = amount;
  item.macros = scaledItemMacros(item, amount);
  entry.macros = roundMacros(entry.items.reduce((t, i) => addMacros(t, i.macros), emptyMacros()));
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

      <nav class="actions" aria-label="إضافة">
        <a class="action-btn" href="#/meal">
          <span class="action-icon">${ICONS.meal}</span>
          <span>إضافة وجبة</span>
        </a>
        <a class="action-btn" href="#/ingredient">
          <span class="action-icon">${ICONS.ingredient}</span>
          <span>إضافة مكون</span>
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
        ${e.items?.length ? '' : `
          <label class="servings">
            <span>الحصص</span>
            <input type="text" inputmode="decimal" value="${e.servings}" data-servings aria-label="عدد الحصص">
          </label>`}
        <button class="icon-btn icon-btn-sm danger" data-remove aria-label="حذف ${esc(e.name)}">${ICONS.trash}</button>
      </div>
      ${e.items?.length ? `
        <ul class="entry-items">
          ${e.items.map((i, idx) => `
            <li class="entry-item">
              <span class="entry-item-name">${esc(i.name)}</span>
              <label class="entry-item-amount">
                <span class="sr-only">كمية ${esc(i.name)}</span>
                <input type="text" inputmode="decimal" value="${fmt(i.amount * e.servings)}" data-item="${idx}">
                <span class="unit">${esc(i.unit)}</span>
              </label>
              <span class="inline-macros">${macroInline(scaleMacros(i.macros, e.servings))}</span>
            </li>`).join('')}
        </ul>` : ''}
      ${macroRow(e.macros, { servings: e.servings })}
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

      <h2 class="section-title">الوجبات</h2>
      <div class="entries">
        ${entriesHtml || '<p class="subtle">لم تُسجَّل أي وجبة بعد.</p>'}
        <button class="add-card" data-open-picker>
          ${ICONS.plus}<span>إضافة وجبة لهذا اليوم</span>
        </button>
      </div>

      <dialog class="picker float" id="picker" aria-label="اختر وجبة">
        <div class="picker-head">
          <h2>اختر وجبة</h2>
          <button class="icon-btn icon-btn-sm" data-close aria-label="إغلاق">${ICONS.close}</button>
        </div>
        <input type="search" placeholder="ابحث عن وجبة…" data-search aria-label="بحث">
        <ul class="picker-list" data-list></ul>
        <a class="btn btn-secondary picker-new" href="#/meal?date=${date}">${ICONS.plus} وجبة جديدة</a>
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
        $('[data-servings]', card)?.addEventListener('change', (ev) => {
          const n = readNum(ev.target);
          if (!n || isNaN(n)) { ev.target.value = entry.servings; toast('أدخل عدد حصص أكبر من صفر'); return; }
          entry.servings = n;
          save();
          render();
        });
        $('[data-remove]', card).addEventListener('click', () => {
          state.log[date] = entries.filter((e) => e.id !== entry.id);
          if (!state.log[date].length) delete state.log[date];
          save();
          render();
          toast('تم حذف الوجبة');
        });
      });

      // نافذة اختيار الوجبة
      const dlg = $('#picker', root);
      const list = $('[data-list]', dlg);
      const search = $('[data-search]', dlg);
      const fill = () => {
        const q = search.value.trim();
        const meals = state.meals.filter((m) => !q || m.name.includes(q));
        list.innerHTML = meals.length
          ? meals.map((m) => `
              <li><button class="picker-item" data-meal="${m.id}">
                <strong>${esc(m.name)}</strong>
                <span class="inline-macros">${macroInline(m.macros)}</span>
              </button></li>`).join('')
          : `<li class="subtle">${state.meals.length ? 'لا توجد نتائج' : 'لا توجد وجبات محفوظة بعد.'}</li>`;
      };
      $('[data-open-picker]', root).addEventListener('click', () => {
        search.value = '';
        fill();
        dlg.showModal();
        if (state.meals.length) search.focus();
      });
      search.addEventListener('input', fill);
      $('[data-close]', dlg).addEventListener('click', () => dlg.close());
      dlg.addEventListener('click', (ev) => { if (ev.target === dlg) dlg.close(); });
      list.addEventListener('click', (ev) => {
        const btn = ev.target.closest('[data-meal]');
        if (!btn) return;
        const meal = state.meals.find((m) => m.id === btn.dataset.meal);
        addEntryToDay(date, meal);
        dlg.close();
        render();
        toast(`أُضيفت ${meal.name}`);
      });
    },
  };
}

/* ---------- إضافة مكون ---------- */

function viewIngredient(id, query) {
  const editing = id ? state.ingredients.find((i) => i.id === id) : null;
  const returnTo = query.get('return'); // 'meal' عند القدوم من صفحة الوجبة
  const v = editing ? { ...editing.macros } : {};

  const listHtml = state.ingredients.map((i) => `
    <li class="saved-item">
      <div>
        <strong>${esc(i.name)}</strong> <span class="subtle">${fmt(i.qty)} ${esc(i.unit)}</span>
        <div class="inline-macros">${macroInline(i.macros)}</div>
      </div>
      <div class="saved-actions">
        <a class="icon-btn icon-btn-sm" href="#/ingredient/${i.id}" aria-label="تعديل ${esc(i.name)}">${ICONS.edit}</a>
        <button class="icon-btn icon-btn-sm danger" data-delete="${i.id}" aria-label="حذف ${esc(i.name)}">${ICONS.trash}</button>
      </div>
    </li>`).join('');

  return {
    title: editing ? 'تعديل مكون' : 'إضافة مكون',
    html: `
      ${topBar(editing ? 'تعديل مكون' : 'إضافة مكون', { back: returnTo === 'meal' ? mealHref() : '#/' })}

      <form class="card form" novalidate>
        <label class="field">
          <span class="field-label">المكون</span>
          <input name="name" type="text" required placeholder="مثال: بطاطس" value="${esc(editing?.name)}">
        </label>

        <div class="qty-row">
          <label class="field">
            <span class="field-label">الكمية</span>
            <input name="qty" type="text" inputmode="decimal" placeholder="100" value="${editing?.qty ?? ''}">
          </label>
          <fieldset class="unit-picker">
            <legend class="field-label">الوحدة</legend>
            ${UNITS.map((u) => `
              <label><input type="radio" name="unit" value="${u}" ${(editing?.unit || 'غ') === u ? 'checked' : ''}><span>${u}</span></label>`).join('')}
          </fieldset>
        </div>

        <p class="form-note">القيم الغذائية للكمية المدخلة أعلاه. اترك حقلاً واحداً فارغاً ليُحسب تلقائياً.</p>
        ${macroFields(v)}
        <p class="hint" data-hint aria-live="polite"></p>

        <div class="form-actions">
          <button class="btn btn-primary" type="submit">${editing ? 'حفظ التعديلات' : 'حفظ المكون'}</button>
          ${editing ? '<a class="btn btn-secondary" href="#/ingredient">إلغاء</a>' : ''}
        </div>
      </form>

      ${state.ingredients.length ? `
        <h2 class="section-title">المكونات المحفوظة</h2>
        <ul class="saved-list">${listHtml}</ul>` : ''}`,

    bind(root) {
      const form = $('form', root);
      wireSolver(form, $('[data-hint]', form));

      form.addEventListener('submit', (ev) => {
        ev.preventDefault();
        const name = form.elements.name.value.trim();
        const qty = readNum(form.elements.qty);
        if (!name) { toast('أدخل اسم المكون'); form.elements.name.focus(); return; }
        if (!qty || isNaN(qty)) { toast('أدخل كمية أكبر من صفر'); form.elements.qty.focus(); return; }
        const r = solveMissing(readMacroFields(form));
        if (!r.ok) { toast(r.error); return; }

        const unit = form.elements.unit.value;
        let ing;
        if (editing) {
          Object.assign(editing, { name, qty, unit, macros: r.values });
          refreshMealsUsing(editing);
          ing = editing;
        } else {
          ing = { id: uid(), name, qty, unit, macros: r.values };
          state.ingredients.push(ing);
        }
        save();
        toast(r.solved
          ? `تم الحفظ — ${MACROS.find((m) => m.k === r.solved).def} المحسوبة: ${r.values[r.solved]}`
          : 'تم حفظ المكون');

        if (returnTo === 'meal') {
          if (mealDraft) mealDraft.items.push({ ingId: ing.id, amount: ing.qty });
          location.hash = mealHref();
        } else if (editing) {
          location.hash = '#/ingredient';
        } else {
          render();
        }
      });

      $$('[data-delete]', root).forEach((btn) => btn.addEventListener('click', () => {
        const ing = state.ingredients.find((i) => i.id === btn.dataset.delete);
        if (!confirm(`حذف «${ing.name}»؟ الوجبات المحفوظة ستحتفظ بقيمها الحالية.`)) return;
        state.ingredients = state.ingredients.filter((i) => i.id !== ing.id);
        save();
        if (editing?.id === ing.id) location.hash = '#/ingredient'; else render();
      }));
    },
  };
}

/* ---------- إضافة وجبة ---------- */

// مسودة الوجبة تبقى عند الانتقال لإضافة مكون جديد ثم العودة
let mealDraft = null;

/** رابط صفحة الوجبة الحالية (مع المعرّف والتاريخ إن وُجدا) */
function mealHref() {
  if (!mealDraft) return '#/meal';
  return '#/meal' + (mealDraft.editId ? `/${mealDraft.editId}` : '')
    + (mealDraft.date ? `?date=${mealDraft.date}` : '');
}

function newDraft(meal, date) {
  return {
    editId: meal?.id || null,
    date: date || null,
    name: meal?.name || '',
    direct: meal && !meal.items.length ? { ...meal.macros } : {},
    items: meal ? meal.items.map((i) => ({ ingId: i.ingId, amount: i.amount, snapshot: i })) : [],
  };
}

/** يحسب ماكروز سطر مكون — من المكون المحفوظ، أو من النسخة المحفوظة إن حُذف */
function itemInfo(item) {
  const ing = state.ingredients.find((i) => i.id === item.ingId);
  if (ing) {
    return {
      ingId: ing.id, name: ing.name, unit: ing.unit, amount: item.amount,
      macros: roundMacros(scaleMacros(ing.macros, (item.amount || 0) / ing.qty)),
    };
  }
  if (item.snapshot) {
    const s = item.snapshot;
    return {
      ingId: null, name: s.name, unit: s.unit, amount: item.amount,
      macros: roundMacros(scaleMacros(s.macros, (item.amount || 0) / (s.amount || 1))),
    };
  }
  return null;
}

function viewMeal(id, query) {
  const editing = id ? state.meals.find((m) => m.id === id) : null;
  const date = isValidYmd(query.get('date')) ? query.get('date') : null;

  // مسودة جديدة إلا إذا عدنا من صفحة المكون لنفس الوجبة
  if (!mealDraft || query.get('fresh') || mealDraft.editId !== (editing?.id || null)) {
    mealDraft = newDraft(editing, date);
  }
  if (date) mealDraft.date = date;
  if (query.get('fresh')) history.replaceState(null, '', mealHref());
  const draft = mealDraft;
  const backHref = draft.date ? `#/today/${draft.date}` : '#/';

  const listHtml = state.meals.map((m) => `
    <li class="saved-item">
      <div>
        <strong>${esc(m.name)}</strong>
        <div class="inline-macros">${macroInline(m.macros)}</div>
      </div>
      <div class="saved-actions">
        <a class="icon-btn icon-btn-sm" href="#/meal/${m.id}?fresh=1" aria-label="تعديل ${esc(m.name)}">${ICONS.edit}</a>
        <button class="icon-btn icon-btn-sm danger" data-delete="${m.id}" aria-label="حذف ${esc(m.name)}">${ICONS.trash}</button>
      </div>
    </li>`).join('');

  return {
    title: editing ? 'تعديل وجبة' : 'إضافة وجبة',
    html: `
      ${topBar(editing ? 'تعديل وجبة' : 'إضافة وجبة', { back: backHref })}

      <form class="card form" novalidate>
        <label class="field">
          <span class="field-label">اسم الوجبة</span>
          <input name="name" type="text" required placeholder="مثال: كوكو بوبس مع حليب" value="${esc(draft.name)}">
        </label>

        <p class="form-note" data-mode-note></p>
        <div data-macros></div>
        <p class="hint" data-hint aria-live="polite"></p>

        <h2 class="section-title">المكونات</h2>
        <ul class="ing-rows" data-rows></ul>
        <button type="button" class="add-card add-card-sm" data-add-row>
          ${ICONS.plus}<span>إضافة مكون</span>
        </button>

        <div class="form-actions">
          <button class="btn btn-primary" type="submit" name="action" value="save">${editing ? 'حفظ التعديلات' : 'حفظ الوجبة'}</button>
          <button class="btn btn-secondary" type="submit" name="action" value="log">
            حفظ وإضافة إلى ${draft.date && draft.date !== todayStr() ? esc(dateLabel(draft.date)) : 'اليوم'}
          </button>
        </div>
      </form>

      ${state.meals.length ? `
        <h2 class="section-title">الوجبات المحفوظة</h2>
        <ul class="saved-list">${listHtml}</ul>` : ''}`,

    bind(root) {
      const form = $('form', root);
      const rowsEl = $('[data-rows]', form);
      const macrosEl = $('[data-macros]', form);
      const hintEl = $('[data-hint]', form);
      const noteEl = $('[data-mode-note]', form);

      form.elements.name.addEventListener('input', (ev) => { draft.name = ev.target.value; });

      const totals = () => draft.items
        .map(itemInfo).filter(Boolean)
        .reduce((t, i) => addMacros(t, i.macros), emptyMacros());

      // حقول الماكروز: تُحسب من المكونات إن وُجدت، وإلا تُدخل يدوياً
      const renderMacros = () => {
        const fromItems = draft.items.length > 0;
        macrosEl.innerHTML = macroFields(fromItems ? roundMacros(totals()) : draft.direct, { disabled: fromItems });
        noteEl.textContent = fromItems
          ? 'القيم محسوبة من المكونات أدناه.'
          : 'أدخل القيم مباشرة، أو أضف مكونات لتُحسب تلقائياً.';
        if (!fromItems) {
          $$('input', macrosEl).forEach((inp) => inp.addEventListener('input', () => {
            draft.direct[inp.name] = inp.value;
          }));
        }
        wireSolver(form, hintEl);
      };

      const ingOptions = (selected) => state.ingredients.map((i) =>
        `<option value="${i.id}" ${i.id === selected ? 'selected' : ''}>${esc(i.name)}</option>`).join('');

      const renderRows = () => {
        rowsEl.innerHTML = draft.items.map((item, idx) => {
          const info = itemInfo(item);
          const missing = !state.ingredients.some((i) => i.id === item.ingId);
          return `
            <li class="ing-row" data-idx="${idx}">
              <label class="field ing-name">
                <span class="sr-only">المكون</span>
                <select data-ing>
                  ${missing && info ? `<option value="" selected>${esc(info.name)} (محذوف)</option>` : ''}
                  ${ingOptions(item.ingId)}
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

      rowsEl.addEventListener('change', (ev) => {
        const row = ev.target.closest('.ing-row');
        if (!row) return;
        const item = draft.items[+row.dataset.idx];
        if (ev.target.matches('[data-ing]')) {
          const ing = state.ingredients.find((i) => i.id === ev.target.value);
          if (ing) { item.ingId = ing.id; item.amount = ing.qty; delete item.snapshot; }
          renderRows();
        }
      });
      rowsEl.addEventListener('input', (ev) => {
        if (!ev.target.matches('[data-amount]')) return;
        const row = ev.target.closest('.ing-row');
        const item = draft.items[+row.dataset.idx];
        const n = readNum(ev.target);
        item.amount = n == null || isNaN(n) ? 0 : n;
        const info = itemInfo(item);
        $('.ing-macros', row).innerHTML = info ? macroInline(info.macros) : '';
        renderMacros();
      });
      rowsEl.addEventListener('click', (ev) => {
        const btn = ev.target.closest('[data-remove-row]');
        if (!btn) return;
        draft.items.splice(+btn.closest('.ing-row').dataset.idx, 1);
        renderRows();
      });

      $('[data-add-row]', form).addEventListener('click', () => {
        if (!state.ingredients.length) {
          toast('لا توجد مكونات محفوظة — أضف مكوناً أولاً');
          location.hash = '#/ingredient?return=meal';
          return;
        }
        const first = state.ingredients[0];
        draft.items.push({ ingId: first.id, amount: first.qty });
        renderRows();
        const sel = $$('[data-ing]', rowsEl).pop();
        sel?.focus();
      });

      renderRows();

      // إضافة مكون جديد غير موجود في القائمة
      const addNew = document.createElement('a');
      addNew.className = 'link-sm';
      addNew.href = '#/ingredient?return=meal';
      addNew.textContent = 'مكون غير موجود؟ أنشئ مكوناً جديداً';
      $('[data-add-row]', form).after(addNew);

      form.addEventListener('submit', (ev) => {
        ev.preventDefault();
        const action = ev.submitter?.value || 'save';
        const name = form.elements.name.value.trim();
        if (!name) { toast('أدخل اسم الوجبة'); form.elements.name.focus(); return; }

        let macros, items = [];
        if (draft.items.length) {
          const infos = draft.items.map(itemInfo).filter(Boolean);
          if (infos.some((i) => !i.amount)) { toast('أدخل كمية لكل مكون'); return; }
          items = infos.map((i) => ({ ingId: i.ingId, name: i.name, amount: i.amount, unit: i.unit, macros: i.macros }));
          macros = roundMacros(items.reduce((t, i) => addMacros(t, i.macros), emptyMacros()));
        } else {
          const r = solveMissing(readMacroFields(form));
          if (!r.ok) { toast(r.error); return; }
          macros = r.values;
        }

        let meal;
        if (draft.editId) {
          meal = state.meals.find((m) => m.id === draft.editId);
          Object.assign(meal, { name, items, macros });
        } else {
          meal = { id: uid(), name, items, macros };
          state.meals.push(meal);
        }
        save();
        mealDraft = null;

        if (action === 'log') {
          const target = draft.date || todayStr();
          addEntryToDay(target, meal);
          toast(`حُفظت ${name} وأُضيفت`);
          location.hash = target === todayStr() ? '#/today' : `#/today/${target}`;
        } else {
          toast('تم حفظ الوجبة');
          if (location.hash === '#/meal') render();
          else location.hash = '#/meal';
        }
      });

      $$('[data-delete]', root).forEach((btn) => btn.addEventListener('click', () => {
        const meal = state.meals.find((m) => m.id === btn.dataset.delete);
        if (!confirm(`حذف «${meal.name}»؟ لن تتأثر الأيام المسجّلة.`)) return;
        state.meals = state.meals.filter((m) => m.id !== meal.id);
        save();
        if (draft.editId === meal.id) { mealDraft = null; location.hash = '#/meal'; } else render();
      }));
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
        <p class="form-note">يستمر الالتزام ما دمت تحقق هدف البروتين كاملاً. اليوم الذي يتجاوز هدف السعرات (${state.settings.goals.kcal}) لا يكسر السلسلة إلا إذا تجاوز الهدفَ متوسطُه مع الأيام الثلاثة التي قبله ومتوسطُه مع الأيام الثلاثة التي بعده معاً.</p>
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
          if (!data || !data.settings || !Array.isArray(data.meals)) throw new Error('bad');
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
        if (!confirm('سيتم حذف كل المكونات والوجبات والسجلات نهائياً. هل أنت متأكد؟')) return;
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
    case 'meal':        view = viewMeal(parts[1], query); break;
    case 'ingredient':  view = viewIngredient(parts[1], query); break;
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
