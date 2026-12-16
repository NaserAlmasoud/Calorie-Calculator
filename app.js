'use strict';

/* =========================================================
   حاسبة السعرات — تطبيق صفحة واحدة
   البيانات عبر DB (db.js): Supabase مع حسابات، أو المتصفح إن لم تُضبط config.js
   ========================================================= */

/* ---------- ثوابت ---------- */

const MACROS = [
  { k: 'protein', l: 'بروتين', def: 'البروتين', short: 'ب', u: 'غ' },
  { k: 'carb',    l: 'كارب',   def: 'الكارب',   short: 'ك', u: 'غ' },
  { k: 'fat',     l: 'دهون',   def: 'الدهون',   short: 'د', u: 'غ' },
  { k: 'kcal',    l: 'سعرات',  def: 'السعرات',  short: 'س', u: 'سعرة' },
];
const KCAL_PER_GRAM = { protein: 4, carb: 4, fat: 9 };
const UNITS = ['غ', 'مل', 'حبة', 'حصة'];

// الأقسام الرئيسية — نفس المعرّفات في قاعدة البيانات (schema.sql)
const MAIN_CATEGORIES = [
  { id: '00000000-0000-4000-8000-000000000001', ownerId: null, isPublic: true, name: 'بروتين', sort: 1 },
  { id: '00000000-0000-4000-8000-000000000002', ownerId: null, isPublic: true, name: 'كارب',   sort: 2 },
  { id: '00000000-0000-4000-8000-000000000003', ownerId: null, isPublic: true, name: 'مشروب',  sort: 3 },
  { id: '00000000-0000-4000-8000-000000000004', ownerId: null, isPublic: true, name: 'وجبة',   sort: 4 },
];
const MAIN_IDS = new Set(MAIN_CATEGORIES.map((c) => c.id));

const DEFAULT_STATE = {
  settings: {
    goals: { kcal: 2000, protein: 150, carb: 250, fat: 65 },
    theme: 'system',
  },
  // أكلة: إما قيم مُدخلة مباشرة، أو مكونة من أكلات أخرى (items)؛ القيم لكمية qty
  // isPublic: أكلة عامة يضيفها المشرف ويشوفها الجميع
  foods: [],  // {id, ownerId, isPublic, categoryId, name, qty, unit, items: [{foodId, name, unit, amount, macros}], macros}
  // أقسام الأكلات: الرئيسية والعامة يضيفها المشرف، والخاصة يضيفها المستخدم لأكلاته
  categories: MAIN_CATEGORIES, // {id, ownerId, isPublic, name, sort}
  // foodId = null للأكلات المسجّلة لليوم فقط (غير محفوظة)
  // planned: true = أكلة مخطط لها (من قالب) لم يؤكد المستخدم أنه أكلها — لا تُحسب في المجموع
  log: {},    // {'YYYY-MM-DD': [{id, v, foodId, name, unit, amount, base, items, macros, planned?}]}
  // قوالب الوجبات: أكلات تُضاف ليوم دفعة واحدة كـ«مخطط لها»
  templates: [], // {id, name, items: [نسخة أكلة مسجّلة بدون id]}
  weights: {},   // {'YYYY-MM-DD': كغ}
};

/* ---------- أدوات عامة ---------- */

const $  = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[c]));

/** معرّف UUID v4 (نفس صيغة معرّفات قاعدة البيانات) */
function uid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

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

/* ---------- الحالة والمزامنة ---------- */

let state = { ...clone(DEFAULT_STATE), isAdmin: false, email: null };
DB.attach(() => state);

/** الأكلات العامة يعدّلها المشرف فقط؛ الخاصة لصاحبها (ولا تصل لغيره أصلاً) */
const canEdit = (f) => !f.isPublic || state.isAdmin;

function dbErrorText(e) {
  const msg = String(e?.message || e);
  if (msg.includes('public_food_private_item')) return 'الأكلة العامة لا يمكن أن تحتوي مكوناً خاصاً';
  if (msg.includes('public_food_in_use')) return 'هذه الأكلة مكوّن في أكلة عامة أخرى';
  if (msg.includes('bad_category')) return 'القسم غير متاح لهذه الأكلة';
  if (msg.includes('not_allowed') || msg.includes('row-level security')) return 'ليس لديك صلاحية لهذا التعديل';
  if (msg.includes('local_storage_failed')) return 'تعذّر الحفظ في المتصفح';
  if (/Failed to fetch|NetworkError/i.test(msg)) return 'تعذّر الاتصال — تحقق من الإنترنت';
  return 'تعذّر الحفظ — حاول مرة أخرى';
}

/**
 * يحفظ تغييراً سبق تطبيقه على الواجهة. عند الفشل ينبّه المستخدم
 * ويعيد تحميل البيانات من قاعدة البيانات حتى لا تبقى الواجهة مختلفة عنها.
 */
async function persist(promise) {
  try {
    await promise;
    return true;
  } catch (e) {
    console.error(e);
    toast(dbErrorText(e));
    if (DB.remote && DB.user) {
      try { await reloadData(); render(); } catch (err) { console.error(err); }
    }
    return false;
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

function sumEntries(entries) {
  const totals = entries.reduce((t, e) => addMacros(t, e.macros), emptyMacros());
  totals.count = entries.length;
  return totals;
}

/** مجموع ما أُكل فعلاً — الأكلات المخطط لها لا تدخل في الأهداف ولا في الالتزام */
const dayTotals = (date) => sumEntries((state.log[date] || []).filter((e) => !e.planned));

const plannedTotals = (date) => sumEntries((state.log[date] || []).filter((e) => e.planned));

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

/* ---------- الأقسام ---------- */

const findCat = (id) => state.categories.find((c) => c.id === id);
const canEditCat = (c) => !MAIN_IDS.has(c.id) && (!c.isPublic || state.isAdmin);

/** الأقسام مرتبة: الرئيسية أولاً، ثم العامة، ثم الخاصة */
function sortedCats() {
  return [...state.categories].sort((a, b) =>
    (a.sort - b.sort) || (Number(b.isPublic) - Number(a.isPublic)) || a.name.localeCompare(b.name, 'ar'));
}

/** الأقسام المتاحة لأكلة: العامة دائماً، والخاصة للأكلات الخاصة فقط */
const catsFor = (isPublic) => sortedCats().filter((c) => c.isPublic || !isPublic);

function addCategory(name, isPublic) {
  const cat = { id: uid(), ownerId: DB.user?.id || null, isPublic: Boolean(isPublic), name, sort: 100 };
  state.categories.push(cat);
  persist(DB.saveCategory(cat));
  return cat;
}

function deleteCategory(cat) {
  state.categories = state.categories.filter((c) => c.id !== cat.id);
  state.foods.forEach((f) => { if (f.categoryId === cat.id) f.categoryId = null; });
  persist(DB.deleteCategory(cat.id));
}

/** فلتر قوائم الأكلات — يبقى بين الصفحات */
const foodFilter = { cat: 'all', scope: 'all', q: '' };

function filterFoods(foods) {
  const { cat, scope, q } = foodFilter;
  return foods.filter((f) =>
    (cat === 'all' || (cat === 'none' ? !findCat(f.categoryId) : f.categoryId === cat))
    && (scope === 'all' || (scope === 'public') === Boolean(f.isPublic))
    && (!q || f.name.includes(q)));
}

/** أزرار الفلترة: الأقسام، وعامة/خاصة (إذا فيه أكلات عامة) */
function filterBar() {
  const cats = sortedCats();
  const hasUncat = state.foods.some((f) => !findCat(f.categoryId));
  if (foodFilter.cat !== 'all' && foodFilter.cat !== 'none' && !findCat(foodFilter.cat)) foodFilter.cat = 'all';
  const chip = (group, value, label, current) => `
    <label><input type="radio" name="${group}" value="${value}" ${current === value ? 'checked' : ''}><span>${esc(label)}</span></label>`;
  const showScope = DB.remote || state.foods.some((f) => f.isPublic);
  return `
    <div class="filters">
      <input type="search" placeholder="ابحث عن أكلة…" value="${esc(foodFilter.q)}" data-filter-q aria-label="بحث">
      <div class="segmented chips" role="radiogroup" aria-label="القسم">
        ${chip('fcat', 'all', 'الكل', foodFilter.cat)}
        ${cats.map((c) => chip('fcat', c.id, c.name, foodFilter.cat)).join('')}
        ${hasUncat ? chip('fcat', 'none', 'بدون قسم', foodFilter.cat) : ''}
      </div>
      ${showScope ? `
        <div class="segmented chips chips-sm" role="radiogroup" aria-label="النوع">
          ${chip('fscope', 'all', 'الكل', foodFilter.scope)}
          ${chip('fscope', 'public', 'عامة', foodFilter.scope)}
          ${chip('fscope', 'private', 'خاصة', foodFilter.scope)}
        </div>` : ''}
    </div>`;
}

/** يربط أزرار الفلترة ويستدعي onChange عند أي تغيير */
function wireFilters(root, onChange) {
  $('[data-filter-q]', root).addEventListener('input', (ev) => { foodFilter.q = ev.target.value.trim(); onChange(); });
  $$('input[name="fcat"]', root).forEach((r) => r.addEventListener('change', () => { foodFilter.cat = r.value; onChange(); }));
  $$('input[name="fscope"]', root).forEach((r) => r.addEventListener('change', () => { foodFilter.scope = r.value; onChange(); }));
}

const catBadge = (f) => {
  const c = findCat(f.categoryId);
  return c ? `<span class="tag tag-pill tag-cat">${esc(c.name)}</span>` : '';
};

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

/**
 * يعيد حساب كل الأكلات المركّبة (بما فيها المتداخلة) بعد أي تعديل،
 * ويرجع الأكلات القابلة للتعديل التي تغيّرت قيمها (لحفظها)
 */
function recomputeFoods() {
  const before = new Map(state.foods.map((f) => [f.id, JSON.stringify([f.items, f.macros])]));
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
  return state.foods.filter((f) => canEdit(f) && before.get(f.id) !== JSON.stringify([f.items, f.macros]));
}

/**
 * يسجّل أكلة في يوم — نسخة مستقلة لا تتأثر بتعديل الأكلة لاحقاً.
 * food.id = null لأكلة مؤقتة (لليوم فقط).
 */
function addFoodToDay(date, food, { planned = false } = {}) {
  if (!state.log[date]) state.log[date] = [];
  const entry = {
    id: uid(),
    v: 2,
    foodId: food.id,
    name: food.name,
    unit: food.unit,
    amount: food.qty,
    base: { amount: food.qty, macros: { ...food.macros } },
    items: food.items.map((i) => ({ ...clone(i), base: { amount: i.amount, macros: { ...i.macros } } })),
    macros: { ...food.macros },
  };
  if (planned) entry.planned = true;
  state.log[date].push(entry);
  persist(DB.saveEntry(date, entry, true));
  return entry;
}

/** نسخة أكلة مسجّلة بدون معرّفها وحالتها — تصلح لقالب أو لنسخها ليوم آخر */
function entrySnapshot(entry) {
  const { id, planned, ...rest } = entry;
  return clone(rest);
}

/** يضيف نسخة أكلة ليوم، كـ«مخطط لها» أو كأكلة مأكولة */
function addSnapshotToDay(date, snap, { planned = false } = {}) {
  const entry = { ...clone(snap), id: uid() };
  if (planned) entry.planned = true;
  (state.log[date] ||= []).push(entry);
  persist(DB.saveEntry(date, entry, true));
  return entry;
}

/** كم مرة سُجّلت كل أكلة محفوظة في آخر 60 يوماً (للأكثر استخداماً) */
function foodUsage() {
  const from = addDays(todayStr(), -60);
  const counts = new Map();
  Object.entries(state.log).forEach(([day, list]) => {
    if (day < from) return;
    list.forEach((e) => {
      if (e.foodId && !e.planned) counts.set(e.foodId, (counts.get(e.foodId) || 0) + 1);
    });
  });
  return counts;
}

/** يؤكد أن أكلة مخطط لها أُكلت */
function confirmEaten(date, entry) {
  delete entry.planned;
  return persist(DB.saveEntry(date, entry, false));
}

/** يحفظ أكلة مسجّلة لليوم فقط في الأكلات المحفوظة */
function saveEntryAsFood(date, entry) {
  const food = {
    id: uid(),
    ownerId: DB.user?.id || null,
    isPublic: false,
    name: entry.name,
    qty: entry.amount || entry.base?.amount || 1,
    unit: entry.unit,
    items: entry.items.map(({ base, ...item }) => item),
    macros: { ...entry.macros },
  };
  state.foods.push(food);
  entry.foodId = food.id;
  (async () => {
    if (await persist(DB.saveFood(food, true))) persist(DB.saveEntry(date, entry, false));
  })();
  return food;
}

/** يغيّر كمية مكون واحد في أكلة مسجّلة ويعيد حساب مجموعها */
function setEntryItemAmount(entry, idx, amount) {
  const item = entry.items[idx];
  item.amount = amount;
  item.macros = scaleFromBase(item.base, amount);
  entry.macros = sumItems(entry.items);
}

/**
 * يغيّر كمية أكلة مسجّلة. للأكلة المركّبة تُضرب كل المكونات في نسبة التغيير
 * (حصة → حصة ونص = كل مكون × 1.5)
 */
function setEntryAmount(entry, amount) {
  if (entry.items.length) {
    const old = entry.amount;
    const ref = entry.base?.amount || 1;
    entry.items.forEach((item, idx) => {
      const a = old > 0 ? item.amount * amount / old : item.base.amount * amount / ref;
      setEntryItemAmount(entry, idx, Math.round(a * 100) / 100);
    });
    entry.amount = amount;
    return;
  }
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
  check: svg('<path d="m5 12 5 5L20 7"/>', 'icon icon-sm'),
  template: svg('<rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 8h8M8 12h8M8 16h5"/>', 'icon icon-sm'),
  copy: svg('<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/>', 'icon icon-sm'),
  templateLg: svg('<rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 8h8M8 12h8M8 16h5"/>'),
  prep: svg('<path d="M4 10h16v6a4 4 0 0 1-4 4H8a4 4 0 0 1-4-4z"/><path d="M2 10h20M9 6c0-1 .7-1.5.7-2.5M13 6c0-1 .7-1.5.7-2.5"/>'),
  scale: svg('<rect x="3" y="4" width="18" height="16" rx="4"/><path d="M8 10a4 4 0 0 1 8 0"/><path d="m12 10 1.5-2.5"/>'),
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

function progressBar(value, goal, { big = false, label = '', tone = '', planned = 0 } = {}) {
  const pct = goal > 0 ? Math.min(100, (value / goal) * 100) : 0;
  const over = goal > 0 && value > goal;
  const planPct = goal > 0 && planned > 0 ? Math.min(100 - pct, (planned / goal) * 100) : 0;
  return `
    <div class="bar ${big ? 'bar-big' : ''} ${over ? 'is-over' : ''} ${tone ? `tone-${tone}` : ''}"
         role="progressbar" aria-label="${esc(label)}"
         aria-valuemin="0" aria-valuemax="${goal}" aria-valuenow="${round(value, 'kcal')}">
      ${planPct > 0 ? `<span class="bar-plan" style="inset-inline-start:${pct}%;inline-size:${planPct}%"></span>` : ''}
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
/** تنبيه قصير. action = {label, onClick} يضيف زراً (مثل «تراجع») ويطيل مدة الظهور */
function toast(msg, action = null) {
  const el = $('#toast');
  el.replaceChildren(Object.assign(document.createElement('span'), { textContent: msg }));
  if (action) {
    const btn = Object.assign(document.createElement('button'), {
      type: 'button', className: 'toast-action', textContent: action.label,
    });
    btn.addEventListener('click', () => {
      clearTimeout(toastTimer);
      el.hidden = true;
      action.onClick();
    });
    el.append(btn);
  }
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, action ? UNDO_MS : 2600);
}

/* ---------- الحذف مع إمكانية التراجع ---------- */

const UNDO_MS = 5000;
const pendingDeletes = new Map(); // entryId → {timer, run}

/** يحذف أكلة مسجّلة من الواجهة فوراً، ويؤجّل حذفها من قاعدة البيانات حتى تنتهي مهلة التراجع */
function deleteEntryWithUndo(date, entry) {
  const list = state.log[date] || [];
  const idx = list.indexOf(entry);
  if (idx < 0) return;
  list.splice(idx, 1);
  if (!list.length) delete state.log[date];
  render();

  const run = () => {
    pendingDeletes.delete(entry.id);
    persist(DB.deleteEntry(entry.id));
  };
  pendingDeletes.set(entry.id, { timer: setTimeout(run, UNDO_MS), run });

  toast(`حُذفت ${entry.name}`, {
    label: 'تراجع',
    onClick: () => {
      const p = pendingDeletes.get(entry.id);
      if (!p) return;
      clearTimeout(p.timer);
      pendingDeletes.delete(entry.id);
      const day = (state.log[date] ||= []);
      day.splice(Math.min(idx, day.length), 0, entry);
      render();
      persist(DB.saveEntry(date, entry, false));
    },
  });
}

/** ينفّذ الحذف المؤجّل فوراً (عند إخفاء الصفحة أو إغلاقها) */
function flushDeletes() {
  [...pendingDeletes.values()].forEach((p) => { clearTimeout(p.timer); p.run(); });
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') flushDeletes();
});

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
  const lastWeighDay = Object.keys(state.weights).sort().at(-1);

  return {
    title: 'حاسبة السعرات',
    html: `
      <header class="home-head">
        <h1>حاسبة السعرات</h1>
        <a class="icon-btn" href="#/settings" aria-label="الإعدادات">${ICONS.settings}</a>
      </header>

      <nav class="actions actions-single" aria-label="إضافة">
        <a class="action-btn" href="#/foods">
          <span class="action-icon">${ICONS.meal}</span>
          <span>قائمة الأكلات</span>
        </a>
      </nav>

      <div class="tiles">
        <a class="card tile tile-today" href="#/today">
          <span class="tile-icon">${ICONS.today}</span>
          <h2>اليوم</h2>
          <p class="tile-figure"><strong>${fmt(t.kcal, 'kcal')}</strong> / ${g.kcal} <small>سعرة</small></p>
          ${progressBar(t.kcal, g.kcal, { label: 'سعرات اليوم', tone: 'kcal' })}
        </a>
        <a class="card tile tile-cal" href="#/calendar">
          <span class="tile-icon">${ICONS.calendar}</span>
          <h2>التقويم</h2>
          <p class="tile-figure">
            ${streak ? `<strong>${daysWord(streak)}</strong> التزام متتالية ${ICONS.flame}` : 'ابدأ سلسلة التزامك اليوم'}
          </p>
        </a>
        <a class="card tile tile-wide tile-weight" href="#/weight">
          <span class="tile-icon">${ICONS.scale}</span>
          <h2>الوزن</h2>
          <p class="tile-figure">
            ${lastWeighDay ? `<strong>${fmt(state.weights[lastWeighDay])}</strong> كغ · ${esc(dateLabel(lastWeighDay))}` : 'سجّل وزنك وتابع تغيّره'}
          </p>
        </a>
        <a class="card tile tile-wide tile-tpl" href="#/templates">
          <span class="tile-icon">${ICONS.templateLg}</span>
          <h2>القوالب</h2>
          <p class="tile-figure">
            ${state.templates.length ? `<strong>${state.templates.length}</strong> ${state.templates.length > 2 && state.templates.length < 11 ? 'قوالب' : 'قالب'} — أنشئ واحفظ ونزّل وجباتك` : 'أنشئ قوالب لوجباتك ونزّلها على يومك بضغطة'}
          </p>
        </a>
        <a class="card tile tile-wide tile-prep" href="#/prep">
          <span class="tile-icon">${ICONS.prep}</span>
          <h2>تجهيز وجبات</h2>
          <p class="tile-figure">اطبخ كمية وقسّمها على حصص</p>
        </a>
      </div>`,
  };
}

/* ---------- اليوم ---------- */

function viewToday(date) {
  entDraft = null; // الرجوع لليوم يلغي أي تعديل لم يُحفظ
  const isToday = date === todayStr();
  const g = state.settings.goals;
  const t = dayTotals(date);
  const entries = state.log[date] || [];
  const eaten = entries.filter((e) => !e.planned);
  const planned = entries.filter((e) => e.planned);
  const p = plannedTotals(date);
  const remaining = g.kcal - t.kcal;
  const prevEaten = (state.log[addDays(date, -1)] || []).filter((e) => !e.planned);

  const entryCard = (e) => `
    <article class="card entry ${e.planned ? 'is-planned' : ''}" data-id="${e.id}">
      <div class="entry-head">
        <h3>
          <input class="entry-name" type="text" maxlength="120" value="${esc(e.name)}" data-entry-name aria-label="اسم الأكلة">
          ${e.planned ? '<span class="tag tag-pill tag-plan">مخطط لها</span>' : e.foodId ? '' : '<span class="tag tag-pill tag-temp">لليوم فقط</span>'}
        </h3>
        <label class="entry-item-amount entry-amount">
          <span class="sr-only">كمية ${esc(e.name)}${e.items.length ? ' (تُضرب فيها كل المكونات)' : ''}</span>
          <input type="text" inputmode="decimal" value="${fmt(e.amount)}" data-entry-amount>
          <span class="unit">${esc(e.unit)}</span>
        </label>
        <a class="icon-btn icon-btn-sm" href="#/entry/${date}/${e.id}" aria-label="تعديل ${esc(e.name)}">${ICONS.edit}</a>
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
      <div class="entry-actions">
        ${e.planned ? `<button class="btn btn-primary btn-sm" data-eat>${ICONS.check} أكلتها</button>` : ''}
        ${e.foodId ? '' : `<button class="btn btn-ghost btn-sm" data-save-food>${ICONS.plus} حفظ في أكلاتي</button>`}
      </div>
    </article>`;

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
        ${progressBar(t.kcal, g.kcal, { big: true, label: 'السعرات', tone: 'kcal', planned: p.kcal })}
        <p class="summary-note ${remaining < 0 ? 'is-over-text' : ''}">
          ${remaining >= 0 ? `متبقٍ ${fmt(remaining, 'kcal')} سعرة` : `تجاوزت الهدف بـ ${fmt(-remaining, 'kcal')} سعرة`}
        </p>
        ${p.count ? `<p class="summary-planned"><span class="plan-dot" aria-hidden="true"></span> مخطط لها <span dir="ltr">+${fmt(p.kcal, 'kcal')}</span> سعرة، تنحسب لما تأكدها${t.kcal + p.kcal > g.kcal ? ` — بتصير ${fmt(t.kcal + p.kcal, 'kcal')} وتتجاوز الهدف` : ''}</p>` : ''}
      </section>

      <section class="macro-bars" aria-label="الماكروز">
        ${MACROS.filter(({ k }) => k !== 'kcal').map(({ k, l }) => `
          <div class="macro-bar tone-${k}">
            <div class="macro-bar-head"><span>${l}</span><span class="num ${t[k] > g[k] ? 'is-over-text' : ''}">${fmt(t[k], k)} / ${g[k]}</span>${p[k] ? `<span class="num plan-num">مخطط <span dir="ltr">+${fmt(p[k], k)}</span></span>` : ''}</div>
            ${progressBar(t[k], g[k], { label: l, tone: k, planned: p[k] })}
          </div>`).join('')}
      </section>

      <h2 class="section-title">الأكلات</h2>
      <div class="entries">
        ${eaten.map(entryCard).join('') || `<p class="subtle">${planned.length ? 'لم تؤكد أي أكلة بعد.' : 'لم تُسجَّل أي أكلة بعد.'}</p>`}
      </div>

      ${planned.length ? `
        <div class="section-head">
          <h2 class="section-title">مخطط لها <small class="subtle">(${planned.length})</small></h2>
          <button class="btn btn-secondary btn-sm" data-eat-all>${ICONS.check} أكلتها كلها</button>
        </div>
        <div class="entries">${planned.map(entryCard).join('')}</div>` : ''}

      <div class="entries add-zone">
        <a class="add-card" href="#/add/${date}">
          ${ICONS.plus}<span>إضافة أكلة لهذا اليوم</span>
        </a>
        <div class="temp-actions">
          <a class="btn btn-secondary" href="#/food?date=${date}&temp=quick">${ICONS.plus} أكلة لليوم فقط</a>
          <a class="btn btn-secondary" href="#/food?date=${date}&temp=quick&planned=1">${ICONS.plus} أكلة مخطط لها</a>
          ${prevEaten.length ? `
            <button class="btn btn-secondary" type="button" data-copy-prev>
              ${ICONS.copy} كرر ${isToday ? 'أمس' : 'اليوم السابق'} (${prevEaten.length})
            </button>` : ''}
          <a class="btn btn-secondary" href="#/templates?date=${date}">${ICONS.template} قوالب الوجبات</a>
        </div>
        <p class="form-note center">«لليوم فقط» اسم وقيم تُسجَّل في هذا اليوم بدون ما تنحفظ في أكلاتك.</p>
      </div>

      <a class="fab" href="#/" aria-label="العودة للرئيسية">${ICONS.back}</a>`,

    bind(root) {
      // تعديل الكميات / الحذف / الحفظ
      $$('.entry', root).forEach((card) => {
        const entry = entries.find((e) => e.id === card.dataset.id);
        $$('[data-item]', card).forEach((inp) => inp.addEventListener('change', () => {
          const n = readNum(inp);
          if (n == null || isNaN(n)) { toast('أدخل كمية صحيحة'); render(); return; }
          setEntryItemAmount(entry, Number(inp.dataset.item), n);
          render();
          persist(DB.saveEntry(date, entry, false));
        }));
        $('[data-entry-amount]', card)?.addEventListener('change', (ev) => {
          const n = readNum(ev.target);
          if (n == null || isNaN(n)) { toast('أدخل كمية صحيحة'); render(); return; }
          setEntryAmount(entry, n);
          render();
          persist(DB.saveEntry(date, entry, false));
        });
        // تعديل الاسم: يغيّر هذا السجل فقط، لا الأكلة المحفوظة
        $('[data-entry-name]', card).addEventListener('change', (ev) => {
          const name = ev.target.value.trim();
          if (!name) { ev.target.value = entry.name; return; }
          entry.name = name;
          persist(DB.saveEntry(date, entry, false));
          toast('تم تعديل الاسم');
        });
        $('[data-entry-name]', card).addEventListener('keydown', (ev) => { if (ev.key === 'Enter') ev.target.blur(); });
        $('[data-remove]', card).addEventListener('click', () => deleteEntryWithUndo(date, entry));
        $('[data-save-food]', card)?.addEventListener('click', () => {
          const food = saveEntryAsFood(date, entry);
          render();
          toast(`حُفظت ${food.name} في أكلاتك`);
        });
        $('[data-eat]', card)?.addEventListener('click', () => {
          confirmEaten(date, entry);
          render();
          toast(`سُجّلت ${entry.name}`);
        });
      });

      $('[data-eat-all]', root)?.addEventListener('click', () => {
        planned.forEach((e) => confirmEaten(date, e));
        render();
        toast(`سُجّلت ${planned.length} أكلات`);
      });

      // تكرار أكلات اليوم السابق — تُضاف كمخطط لها وتُؤكَّد واحدة واحدة
      $('[data-copy-prev]', root)?.addEventListener('click', () => {
        prevEaten.forEach((e) => addSnapshotToDay(date, entrySnapshot(e), { planned: true }));
        render();
        toast(`أُضيفت ${prevEaten.length} أكلات كمخطط لها — أكّد اللي تاكله`);
      });


    },
  };
}

/* ---------- إضافة أكلة ---------- */

// المسودات تبقى عند الانتقال لإنشاء أكلة فرعية ثم العودة (حتى مع زر رجوع المتصفح)
const drafts = new Map();

// أكلة مؤقتة: اسم وماكروز فقط، تُسجَّل في اليوم ولا تُحفظ في الأكلات
// (دمج عدة أكلات صار من صفحة الإضافة: #/add)
const TEMP_MODES = {
  quick: { title: 'أكلة لليوم فقط', name: 'أكلة سريعة' },
};

function draftHref(d) {
  return `#/food${d.editId ? `/${d.editId}` : ''}?d=${d.key}`;
}

// تجهيز وجبات: مكونات الطبخة كاملة + عدد الحصص → أكلة «1 حصة» قيمها مقسومة
const PREP_CATEGORY = MAIN_CATEGORIES[3].id; // وجبة

function newFoodDraft(food, { date = null, parentKey = null, temp = null, isPublic = false, prep = false } = {}) {
  const d = {
    prep,
    portions: '',
    key: uid(),
    editId: food?.id || null,
    date,
    parentKey,
    temp,
    isPublic: food ? Boolean(food.isPublic) : isPublic,
    categoryId: food?.categoryId || (prep ? PREP_CATEGORY : null),
    name: food?.name || '',
    qty: food?.qty ?? (temp ? '1' : ''),
    unit: food?.unit || (temp ? 'حصة' : 'غ'),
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

/**
 * الأكلات المتاحة كمكونات: لا تحتوي الأكلة نفسها (منعاً للتكرار اللانهائي)،
 * والأكلة العامة مكوناتها عامة فقط
 */
const ingSelectable = (draft) => state.foods
  .filter((f) => f.id !== draft.editId && !(draft.editId && containsFood(f, draft.editId)))
  .filter((f) => !draft.isPublic || f.isPublic);

/** مكون خاص في أكلة عامة؟ (المكون اليدوي بلا foodId مسموح) */
const hasPrivateItem = (draft) => draft.items.some((i) => i.foodId && !findFood(i.foodId)?.isPublic);

/** عند إضافة أول مكون لأكلة بلا كمية، تصبح "1 حصة" */
function defaultServing(draft) {
  if (draft.qty === '') { draft.qty = '1'; draft.unit = 'حصة'; }
}

const publicBadge = (f) => (f.isPublic ? '<span class="tag tag-pill tag-public">عامة</span>' : '');

function foodListItem(f) {
  return `
    <li class="saved-item">
      <div>
        <strong>${esc(f.name)}</strong>
        <span class="subtle">${fmt(f.qty)} ${esc(f.unit)}</span>
        ${catBadge(f)}
        ${publicBadge(f)}
        ${f.items.length ? `<span class="tag tag-pill">${f.items.length} مكونات</span>` : ''}
        <div class="inline-macros">${macroInline(f.macros)}</div>
      </div>
      ${canEdit(f) ? `
        <div class="saved-actions">
          <a class="icon-btn icon-btn-sm" href="#/food/${f.id}" aria-label="تعديل ${esc(f.name)}">${ICONS.edit}</a>
          <button class="icon-btn icon-btn-sm danger" data-delete="${f.id}" aria-label="حذف ${esc(f.name)}">${ICONS.trash}</button>
        </div>` : ''}
    </li>`;
}

/** يحفظ أكلة ثم الأكلات المركّبة التي تغيّرت بسببها */
async function persistFood(food, isNew, dependents) {
  if (!(await persist(DB.saveFood(food, isNew)))) return;
  for (const f of dependents) {
    if (!(await persist(DB.saveFood(f, false)))) return;
  }
}

function viewFood(id, query) {
  let draft = drafts.get(query.get('d'));
  if (!draft) {
    let food = id ? findFood(id) : null;
    if (food && !canEdit(food)) food = null; // أكلة عامة والمستخدم ليس مشرفاً
    const date = isValidYmd(query.get('date')) ? query.get('date') : null;
    const temp = date && TEMP_MODES[query.get('temp')] ? query.get('temp') : null;
    draft = newFoodDraft(food, { date, temp, prep: !food && !temp && query.get('prep') === '1' });
    draft.planned = Boolean(temp && query.get('planned') === '1');
    history.replaceState(null, '', draftHref(draft));
  }
  const editing = draft.editId ? findFood(draft.editId) : null;
  const parent = draft.parentKey ? drafts.get(draft.parentKey) : null;
  const temp = draft.temp ? TEMP_MODES[draft.temp] : null;
  const prep = draft.prep;
  const backHref = parent ? draftHref(parent) : draft.date ? `#/today/${draft.date}` : prep ? '#/' : '#/foods';
  const title = temp && draft.planned ? 'أكلة مخطط لها' : temp ? temp.title : prep ? 'تجهيز وجبات' : editing ? 'تعديل أكلة' : parent ? 'أكلة جديدة' : 'إضافة أكلة';
  const dayLabel = draft.date && draft.date !== todayStr() ? esc(dateLabel(draft.date)) : 'اليوم';
  const showPublic = state.isAdmin && DB.remote && !temp;

  // اختيار القسم + إضافة قسم جديد (عام إذا كانت الأكلة عامة)
  const catChips = () => `
    ${catsFor(draft.isPublic).map((c) => `
      <label><input type="radio" name="category" value="${c.id}" ${draft.categoryId === c.id ? 'checked' : ''}><span>${esc(c.name)}</span></label>`).join('')}
    <button type="button" class="chip-add" data-new-cat>${ICONS.plus} قسم جديد</button>`;

  let actions;
  if (temp) {
    actions = `
      <label class="check">
        <input type="checkbox" name="planned" ${draft.planned ? 'checked' : ''}>
        <span>مخطط لها — ما أكلتها بعد (تنحسب لما تأكدها)</span>
      </label>
      <button class="btn btn-primary" type="submit" value="temp">إضافة إلى ${dayLabel}</button>`;
  } else if (parent) {
    actions = '<button class="btn btn-primary" type="submit" value="save">حفظ وإضافتها كمكون</button>';
  } else if (prep) {
    actions = `
      <button class="btn btn-primary" type="submit" value="save">حفظ الوجبة</button>
      <button class="btn btn-secondary" type="submit" value="log">حفظ وإضافة حصة إلى اليوم</button>`;
  } else {
    actions = `
      <button class="btn btn-primary" type="submit" value="save">${editing ? 'حفظ التعديلات' : 'حفظ الأكلة'}</button>
      <button class="btn btn-secondary" type="submit" value="log">حفظ وإضافة إلى ${dayLabel}</button>`;
  }

  return {
    title,
    html: `
      ${topBar(title, { back: backHref })}
      ${temp && draft.planned ? '<p class="notice">أكلة مخطط لها: حط اسمها وقيمها التقريبية. تظهر بالرمادي وما تنحسب إلا لما تضغط «أكلتها».</p>' : ''}
      ${temp && !draft.planned ? `<p class="notice">لن تُحفظ في أكلاتك — تُسجَّل في ${dayLabel} فقط. تقدر تحفظها لاحقاً من صفحة اليوم.</p>` : ''}
      ${prep ? '<p class="notice">أدخل مكونات الطبخة بكمياتها الكاملة وعدد الحصص. نقسّم القيم على الحصص ونضيف الوجبة لقائمة أكلاتك كـ«1 حصة».</p>' : ''}
      ${parent ? `<p class="form-note">ستُضاف هذه الأكلة كمكون في «${esc(parent.name || 'الأكلة السابقة')}» بعد حفظها.</p>` : ''}

      <form class="card form" novalidate>
        <label class="field">
          <span class="field-label">اسم الأكلة ${temp ? '<small>(اختياري)</small>' : ''}</span>
          <input name="name" type="text" ${temp ? '' : 'required'} placeholder="${temp ? esc(temp.name) : prep ? 'مثال: كبسة دجاج' : 'مثال: كوكو بوبس مع حليب'}" value="${esc(draft.name)}">
        </label>

        ${prep ? `
          <label class="field">
            <span class="field-label">عدد الحصص</span>
            <input name="portions" type="text" inputmode="decimal" placeholder="4" value="${esc(draft.portions)}">
          </label>` : ''}

        <div class="qty-row" ${temp || prep ? 'hidden' : ''}>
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

        ${showPublic ? `
          <label class="check">
            <input type="checkbox" name="isPublic" ${draft.isPublic ? 'checked' : ''}>
            <span>أكلة عامة — يشوفها كل المستخدمين</span>
          </label>` : ''}

        ${temp ? '' : `
          <fieldset class="segmented cat-picker">
            <legend class="field-label">القسم</legend>
            <div class="chips-wrap" data-cats>${catChips()}</div>
            <div class="cat-new" data-cat-new hidden>
              <input type="text" maxlength="40" placeholder="اسم القسم" data-cat-name aria-label="اسم القسم الجديد">
              <button type="button" class="btn btn-secondary btn-sm" data-cat-save>إضافة</button>
            </div>
          </fieldset>`}

        <h2 class="section-title">القيم الغذائية${prep ? ' <small class="subtle">(للطبخة كاملة)</small>' : ''}</h2>
        <p class="form-note" data-mode-note></p>
        <div data-macros></div>
        <p class="hint" data-hint aria-live="polite"></p>

        ${temp ? '' : `
          <h2 class="section-title">المكونات ${prep ? '' : '<small class="subtle">(اختياري)</small>'}</h2>
          <p class="form-note">${prep ? 'بكمياتها الكاملة قبل التقسيم.' : 'إذا كانت هذه الأكلة تتكون من مكونات أضفها هنا، وستُحسب القيم من مجموعها.'}</p>
          <ul class="ing-rows" data-rows></ul>
          <div class="ing-add">
            <a class="add-card add-card-sm" href="#/ing/${draft.key}">${ICONS.plus}<span>من أكلاتي</span></a>
            <a class="add-card add-card-sm" href="#/ing/${draft.key}/manual">${ICONS.plus}<span>إدخال يدوي</span></a>
          </div>`}

        ${prep ? `
          <section class="prep-portion" aria-live="polite">
            <h2 class="section-title">الحصة الواحدة</h2>
            <div data-portion></div>
          </section>` : ''}

        <div class="form-actions">${actions}</div>
      </form>`,

    bind(root) {
      const form = $('form', root);
      const rowsEl = $('[data-rows]', form);
      const macrosEl = $('[data-macros]', form);
      const hintEl = $('[data-hint]', form);
      const noteEl = $('[data-mode-note]', form);

      const syncQtyNote = () => {
        if (prep) {
          noteEl.textContent = draft.items.length
            ? 'محسوبة من المكونات أدناه.'
            : 'أضف المكونات أدناه، أو أدخل قيم الطبخة كاملة مباشرة.';
        } else if (temp) {
          noteEl.textContent = 'القيم للأكلة كاملة. اترك حقلاً واحداً فارغاً ليُحسب تلقائياً.';
        } else if (draft.items.length) {
          noteEl.textContent = 'القيم محسوبة من المكونات أدناه.';
        } else {
          const q = draft.qty === '' ? '…' : draft.qty;
          noteEl.textContent = `القيم لكمية ${q} ${draft.unit}. اترك حقلاً واحداً فارغاً ليُحسب تلقائياً.`;
        }
      };

      form.elements.name.addEventListener('input', (ev) => { draft.name = ev.target.value; });

      // تجهيز وجبات: معاينة قيم الحصة الواحدة
      const portionEl = $('[data-portion]', form);
      const portionCount = () => {
        const n = readNum(form.elements.portions);
        return n && !isNaN(n) ? n : null;
      };
      const syncPortion = () => {
        if (!portionEl) return;
        const n = portionCount();
        let whole = null;
        if (draft.items.length) whole = totals();
        else {
          const r = solveMissing(readMacroFields(form));
          if (r.ok) whole = r.values;
        }
        portionEl.innerHTML = n && whole
          ? macroRow(roundMacros(scaleMacros(whole, 1 / n)))
          : '<p class="subtle">أدخل عدد الحصص والقيم عشان تشوف قيم الحصة.</p>';
      };
      form.elements.portions?.addEventListener('input', (ev) => { draft.portions = ev.target.value.trim(); syncPortion(); });
      form.addEventListener('input', (ev) => { if (ev.target.closest('[data-macros]')) syncPortion(); });
      form.elements.qty.addEventListener('input', (ev) => { draft.qty = ev.target.value.trim(); syncQtyNote(); });
      $$('input[name="unit"]', form).forEach((r) => r.addEventListener('change', () => { draft.unit = r.value; syncQtyNote(); }));
      // القسم
      const catsEl = $('[data-cats]', form);
      const catNew = $('[data-cat-new]', form);
      const renderCats = () => {
        if (draft.categoryId && !catsFor(draft.isPublic).some((c) => c.id === draft.categoryId)) draft.categoryId = null;
        catsEl.innerHTML = catChips();
      };
      catsEl?.addEventListener('change', (ev) => {
        if (ev.target.name === 'category') draft.categoryId = ev.target.value;
      });
      catsEl?.addEventListener('click', (ev) => {
        if (!ev.target.closest('[data-new-cat]')) return;
        catNew.hidden = false;
        $('[data-cat-name]', catNew).focus();
      });
      const saveCat = () => {
        const inp = $('[data-cat-name]', catNew);
        const name = inp.value.trim();
        if (!name) { toast('اكتب اسم القسم'); inp.focus(); return; }
        if (catsFor(draft.isPublic).some((c) => c.name === name)) { toast('القسم موجود'); return; }
        const cat = addCategory(name, draft.isPublic);
        draft.categoryId = cat.id;
        inp.value = '';
        catNew.hidden = true;
        renderCats();
        toast(`أُضيف قسم «${name}»${cat.isPublic ? ' (عام)' : ''}`);
      };
      $('[data-cat-save]', form)?.addEventListener('click', saveCat);
      $('[data-cat-name]', form)?.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter') { ev.preventDefault(); saveCat(); }
      });

      form.elements.isPublic?.addEventListener('change', (ev) => {
        draft.isPublic = ev.target.checked;
        renderCats();
        renderRows();
        if (draft.isPublic && hasPrivateItem(draft)) {
          toast('الأكلة العامة لازم تكون كل مكوناتها عامة');
        }
      });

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
        syncPortion();
      };

      const renderRows = () => {
        if (!rowsEl) { renderMacros(); return; } // أكلة لليوم فقط: بدون مكونات
        const allowed = new Set(ingSelectable(draft).map((f) => f.id));
        rowsEl.innerHTML = draft.items.map((item, idx) => {
          const info = draftItemInfo(item);
          let tag = '';
          if (!item.foodId) tag = '<span class="tag tag-pill">يدوي</span>';
          else if (!findFood(item.foodId)) tag = '<span class="tag tag-pill">محذوفة</span>';
          else if (!allowed.has(item.foodId)) tag = '<span class="tag tag-pill">غير متاحة هنا</span>';
          return `
            <li class="ing-row" data-idx="${idx}">
              <span class="ing-name"><strong>${esc(info?.name || '')}</strong> ${tag}</span>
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

      rowsEl?.addEventListener('input', (ev) => {
        if (!ev.target.matches('[data-amount]')) return;
        const row = ev.target.closest('.ing-row');
        const item = draft.items[+row.dataset.idx];
        const n = readNum(ev.target);
        item.amount = n == null || isNaN(n) ? 0 : n;
        const info = draftItemInfo(item);
        $('.ing-macros', row).innerHTML = info ? macroInline(info.macros) : '';
        renderMacros();
      });
      rowsEl?.addEventListener('click', (ev) => {
        const btn = ev.target.closest('[data-remove-row]');
        if (!btn) return;
        draft.items.splice(+btn.closest('.ing-row').dataset.idx, 1);
        renderRows();
      });

      renderRows();

      form.addEventListener('submit', (ev) => {
        ev.preventDefault();
        const action = ev.submitter?.value || (draft.temp ? 'temp' : 'save');
        const name = form.elements.name.value.trim() || (temp ? temp.name : '');
        if (!name) { toast('أدخل اسم الأكلة'); form.elements.name.focus(); return; }
        let qty = prep ? 1 : readNum(form.elements.qty);
        if (qty == null && (draft.items.length || temp)) qty = 1;
        if (!qty || isNaN(qty)) { toast('أدخل كمية أكبر من صفر'); form.elements.qty.focus(); return; }
        const unit = prep ? 'حصة' : form.elements.unit.value;
        const portions = prep ? portionCount() : 1;
        if (!portions) { toast('أدخل عدد الحصص'); form.elements.portions.focus(); return; }

        let items = [];
        let macros;
        if (draft.items.length) {
          const infos = draft.items.map(draftItemInfo).filter(Boolean);
          if (infos.some((i) => !i.amount)) { toast('أدخل كمية لكل مكون'); return; }
          if (draft.isPublic && !temp && hasPrivateItem(draft)) {
            toast('الأكلة العامة لازم تكون كل مكوناتها عامة');
            return;
          }
          items = portions === 1 ? infos : draft.items
            .map((i) => draftItemInfo({ ...i, amount: Math.round((i.amount / portions) * 100) / 100 }))
            .filter(Boolean);
          macros = sumItems(items);
        } else {
          const r = solveMissing(readMacroFields(form));
          if (!r.ok) { toast(r.error); return; }
          macros = portions === 1 ? r.values : roundMacros(scaleMacros(r.values, 1 / portions));
        }

        // أكلة لليوم فقط: تُسجَّل ولا تُحفظ
        if (action === 'temp') {
          const target = draft.date || todayStr();
          const planned = Boolean(form.elements.planned?.checked);
          drafts.delete(draft.key);
          addFoodToDay(target, { id: null, name, qty, unit, items, macros }, { planned });
          toast(`أُضيفت ${name} إلى ${target === todayStr() ? 'اليوم' : dateLabel(target)}${planned ? ' — مخطط لها' : ''}`);
          location.hash = target === todayStr() ? '#/today' : `#/today/${target}`;
          return;
        }

        const isNew = !editing;
        let food = editing;
        const categoryId = draft.categoryId;
        if (food) {
          Object.assign(food, { name, qty, unit, items, macros, isPublic: draft.isPublic, categoryId });
        } else {
          food = { id: uid(), ownerId: DB.user?.id || null, isPublic: draft.isPublic, categoryId, name, qty, unit, items, macros };
          state.foods.push(food);
        }
        const dependents = recomputeFoods().filter((f) => f.id !== food.id);
        drafts.delete(draft.key);
        persistFood(food, isNew, dependents);

        if (parent) {
          defaultServing(parent);
          parent.items.push({ foodId: food.id, amount: food.qty });
          toast(`حُفظت ${name} وأُضيفت كمكون`);
          location.hash = draftHref(parent);
        } else if (action === 'log') {
          const target = draft.date || todayStr();
          addFoodToDay(target, food);
          toast(`حُفظت ${name} وأُضيفت`);
          location.hash = target === todayStr() ? '#/today' : `#/today/${target}`;
        } else {
          toast(prep ? `أُضيفت ${name} — الحصة ${fmt(macros.kcal, 'kcal')} سعرة` : 'تم حفظ الأكلة');
          location.hash = '#/foods';
        }
      });
    },
  };
}

/* ---------- إضافة مكون: من الأكلات المحفوظة أو إدخال يدوي ---------- */

let ingSel = { key: null, picked: new Map() }; // picked: foodId → الكمية

function viewIng(key, mode) {
  const draft = drafts.get(key);
  if (!draft || draft.temp) {
    history.replaceState(null, '', '#/foods');
    return viewFoods();
  }
  const backHref = draftHref(draft);
  const forName = draft.name ? ` — ${esc(draft.name)}` : '';

  if (mode === 'manual') {
    return {
      title: 'مكون يدوي',
      html: `
        ${topBar('مكون يدوي', { back: backHref })}
        <p class="form-note">يُضاف كمكون في هذه الأكلة${forName} فقط، ولا يُحفظ في أكلاتك.</p>
        <form class="card form" novalidate>
          <label class="field">
            <span class="field-label">اسم المكون</span>
            <input name="name" type="text" maxlength="120" required placeholder="مثال: صوص">
          </label>
          <h2 class="section-title">القيم الغذائية</h2>
          <p class="form-note">القيم للمكون كامل. اترك حقلاً واحداً فارغاً ليُحسب تلقائياً.</p>
          ${macroFields()}
          <p class="hint" data-hint aria-live="polite"></p>
          <div class="form-actions"><button class="btn btn-primary" type="submit">إضافة المكون</button></div>
        </form>`,
      bind(root) {
        const form = $('form', root);
        wireSolver(form, $('[data-hint]', form));
        form.elements.name.focus();
        form.addEventListener('submit', (ev) => {
          ev.preventDefault();
          const name = form.elements.name.value.trim();
          if (!name) { toast('أدخل اسم المكون'); form.elements.name.focus(); return; }
          const r = solveMissing(readMacroFields(form));
          if (!r.ok) { toast(r.error); return; }
          defaultServing(draft);
          draft.items.push({
            foodId: null, amount: 1,
            snap: { foodId: null, name, unit: 'حصة', amount: 1, macros: r.values },
          });
          toast(`أُضيف ${name}`);
          location.hash = backHref;
        });
      },
    };
  }

  if (ingSel.key !== key) ingSel = { key, picked: new Map() };
  const allowed = ingSelectable(draft);
  const allowedIds = new Set(allowed.map((f) => f.id));
  [...ingSel.picked.keys()].forEach((id) => { if (!allowedIds.has(id)) ingSel.picked.delete(id); });
  const inDraft = new Set(draft.items.map((i) => i.foodId));

  return {
    title: 'إضافة مكون',
    html: `
      ${topBar('إضافة مكون', { back: backHref })}
      <p class="form-note">اختر مكوناً أو أكثر${forName}.</p>
      ${filterBar()}
      <ul class="picker-list add-list" data-list></ul>
      <a class="btn btn-secondary picker-new" href="#" data-new-child>${ICONS.plus} المكون غير موجود؟ أنشئ أكلة جديدة</a>

      <section class="card add-tray" data-tray hidden>
        <ul class="ing-rows" data-picked></ul>
        <div data-total></div>
        <button class="btn btn-primary" type="button" data-add></button>
      </section>`,

    bind(root) {
      const listEl = $('[data-list]', root);
      const tray = $('[data-tray]', root);
      const pickedEl = $('[data-picked]', root);
      const info = (id, amount) => itemFromFood(findFood(id), amount);

      const fillList = () => {
        const foods = filterFoods(allowed).sort(byName);
        listEl.innerHTML = foods.length ? foods.map((f) => {
          const on = ingSel.picked.has(f.id);
          return `
            <li><button class="picker-item ${on ? 'is-picked' : ''}" data-food="${f.id}" aria-pressed="${on}">
              <span class="pick-check" aria-hidden="true">${on ? ICONS.check : ''}</span>
              <span class="pick-body">
                <strong>${esc(f.name)} <span class="subtle">${fmt(f.qty)} ${esc(f.unit)}</span> ${catBadge(f)} ${publicBadge(f)}
                  ${inDraft.has(f.id) ? '<span class="tag tag-pill">مضاف</span>' : ''}</strong>
                <span class="inline-macros">${macroInline(f.macros)}</span>
              </span>
            </button></li>`;
        }).join('') : `<li class="subtle">${allowed.length ? 'لا توجد نتائج' : 'لا توجد أكلات متاحة كمكونات بعد.'}</li>`;
      };

      const fillTotal = () => {
        const list = [...ingSel.picked].map(([id, a]) => info(id, a));
        $('[data-total]', root).innerHTML = macroRow(sumItems(list));
        $('[data-add]', root).textContent = list.length > 1 ? `إضافة ${list.length} مكونات` : 'إضافة المكون';
      };

      const fillTray = () => {
        tray.hidden = !ingSel.picked.size;
        pickedEl.innerHTML = [...ingSel.picked].map(([id, amount]) => {
          const f = findFood(id);
          return `
            <li class="ing-row" data-id="${id}">
              <span class="ing-name"><strong>${esc(f.name)}</strong></span>
              <label class="field ing-amount">
                <span class="sr-only">كمية ${esc(f.name)}</span>
                <input type="text" inputmode="decimal" value="${fmt(amount)}" data-amount>
                <span class="unit">${esc(f.unit)}</span>
              </label>
              <button type="button" class="icon-btn icon-btn-sm danger" data-unpick aria-label="إزالة ${esc(f.name)}">${ICONS.close}</button>
              <div class="inline-macros ing-macros">${macroInline(info(id, amount).macros)}</div>
            </li>`;
        }).join('');
        fillTotal();
      };

      wireFilters(root, fillList);
      fillList();
      fillTray();

      listEl.addEventListener('click', (ev) => {
        const btn = ev.target.closest('[data-food]');
        if (!btn) return;
        const f = findFood(btn.dataset.food);
        if (ingSel.picked.has(f.id)) ingSel.picked.delete(f.id);
        else ingSel.picked.set(f.id, f.qty);
        fillList();
        fillTray();
      });
      pickedEl.addEventListener('input', (ev) => {
        if (!ev.target.matches('[data-amount]')) return;
        const li = ev.target.closest('.ing-row');
        const n = readNum(ev.target);
        ingSel.picked.set(li.dataset.id, n == null || isNaN(n) ? 0 : n);
        $('.ing-macros', li).innerHTML = macroInline(info(li.dataset.id, ingSel.picked.get(li.dataset.id)).macros);
        fillTotal();
      });
      pickedEl.addEventListener('click', (ev) => {
        const btn = ev.target.closest('[data-unpick]');
        if (!btn) return;
        ingSel.picked.delete(btn.closest('.ing-row').dataset.id);
        fillList();
        fillTray();
      });

      $('[data-new-child]', root).addEventListener('click', (ev) => {
        ev.preventDefault();
        const child = newFoodDraft(null, { parentKey: draft.key, isPublic: draft.isPublic });
        location.hash = draftHref(child);
      });

      $('[data-add]', root).addEventListener('click', () => {
        if ([...ingSel.picked.values()].some((a) => !a)) { toast('أدخل كمية لكل مكون'); return; }
        defaultServing(draft);
        ingSel.picked.forEach((amount, foodId) => draft.items.push({ foodId, amount }));
        const n = ingSel.picked.size;
        ingSel = { key: null, picked: new Map() };
        toast(n > 1 ? `أُضيفت ${n} مكونات` : 'أُضيف المكون');
        location.hash = backHref;
      });
    },
  };
}

/* ---------- قائمة الأكلات ---------- */

function viewFoods() {
  const editableCats = sortedCats().filter(canEditCat);
  return {
    title: 'قائمة الأكلات',
    html: `
      ${topBar('قائمة الأكلات')}
      <a class="add-card" href="#/food">${ICONS.plus}<span>إضافة أكلة</span></a>
      ${filterBar()}
      <ul class="saved-list" data-saved></ul>

      <details class="card cats-manage">
        <summary>الأقسام</summary>
        <p class="form-note">${state.isAdmin
          ? 'أقسامك الخاصة تظهر لك فقط. علّم «عام» عشان يظهر القسم للجميع.'
          : 'أضف أقساماً خاصة لأكلاتك — تظهر لك فقط.'}</p>
        <ul class="saved-list">
          ${editableCats.map((c) => `
            <li class="saved-item">
              <div><strong>${esc(c.name)}</strong> ${c.isPublic ? '<span class="tag tag-pill tag-public">عام</span>' : ''}</div>
              <button class="icon-btn icon-btn-sm danger" data-del-cat="${c.id}" aria-label="حذف قسم ${esc(c.name)}">${ICONS.trash}</button>
            </li>`).join('') || '<li class="subtle">لا توجد أقسام مضافة.</li>'}
        </ul>
        <form class="cat-new" data-cat-form novalidate>
          <input name="catName" type="text" maxlength="40" placeholder="اسم القسم" aria-label="اسم القسم الجديد">
          <button class="btn btn-secondary btn-sm" type="submit">إضافة قسم</button>
          ${state.isAdmin && DB.remote ? '<label class="check check-sm"><input type="checkbox" name="catPublic" checked><span>عام</span></label>' : ''}
        </form>
      </details>`,

    bind(root) {
      const listEl = $('[data-saved]', root);
      const fill = () => {
        const foods = filterFoods(state.foods).sort(byName);
        listEl.innerHTML = foods.map(foodListItem).join('')
          || `<li class="subtle">${state.foods.length ? 'لا توجد أكلات بهذا الفلتر.' : 'لا توجد أكلات محفوظة بعد.'}</li>`;
      };
      wireFilters(root, fill);
      fill();

      listEl.addEventListener('click', (ev) => {
        const btn = ev.target.closest('[data-delete]');
        if (!btn) return;
        const f = findFood(btn.dataset.delete);
        const users = state.foods.filter((x) => x.items.some((i) => i.foodId === f.id)).length;
        const note = users ? ` الأكلات التي تحتويها (${users}) ستحتفظ بقيمها الحالية.` : '';
        if (!confirm(`حذف «${f.name}»؟${note} لن تتأثر الأيام المسجّلة.`)) return;
        state.foods = state.foods.filter((x) => x.id !== f.id);
        persist(DB.deleteFood(f.id));
        fill();
      });

      const keepOpen = () => { render(); $('.cats-manage').open = true; };
      $$('[data-del-cat]', root).forEach((btn) => btn.addEventListener('click', () => {
        const cat = findCat(btn.dataset.delCat);
        const n = state.foods.filter((f) => f.categoryId === cat.id).length;
        if (!confirm(`حذف قسم «${cat.name}»؟${n ? ` أكلاته (${n}) تبقى بدون قسم.` : ''}`)) return;
        deleteCategory(cat);
        keepOpen();
      }));
      const catForm = $('[data-cat-form]', root);
      catForm.addEventListener('submit', (ev) => {
        ev.preventDefault();
        const name = catForm.elements.catName.value.trim();
        if (!name) { toast('اكتب اسم القسم'); return; }
        const isPublic = Boolean(catForm.elements.catPublic?.checked);
        if (catsFor(isPublic).some((c) => c.name === name)) { toast('القسم موجود'); return; }
        addCategory(name, isPublic);
        toast(`أُضيف قسم «${name}»`);
        keepOpen();
      });
    },
  };
}

/* ---------- تعديل أكلة مسجّلة ---------- */

// مسودة التعديل تبقى أثناء الذهاب لاختيار مكونات والعودة
let entDraft = null; // {key, date, id, name, items, simple}

const entHref = () => `#/entry/${entDraft.date}/${entDraft.id}`;

/** الأكلة البسيطة (بدون مكونات) تظهر كمكون واحد هو نفسها */
const selfItem = (e) => ({ foodId: e.foodId, name: e.name, unit: e.unit, amount: e.amount, base: clone(e.base), macros: { ...e.macros }, self: true });

function viewEntry(date, id) {
  const entry = (state.log[date] || []).find((e) => e.id === id);
  const back = date === todayStr() ? '#/today' : `#/today/${date}`;
  if (!entry) { history.replaceState(null, '', back); return viewToday(date); }
  const key = `${date}/${id}`;
  if (!entDraft || entDraft.key !== key) {
    entDraft = {
      key, date, id,
      name: entry.name,
      simple: !entry.items.length,
      items: entry.items.length ? clone(entry.items) : [selfItem(entry)],
    };
  }
  const d = entDraft;

  return {
    title: 'تعديل الأكلة',
    html: `
      ${topBar('تعديل الأكلة', { back })}
      <p class="form-note">التعديل على هذا اليوم فقط، الأكلة المحفوظة ما تتغير.</p>
      <form class="card form" novalidate data-form>
        <label class="field">
          <span class="field-label">الاسم</span>
          <input name="name" type="text" maxlength="120" required value="${esc(d.name)}">
        </label>

        <h2 class="section-title">المكونات</h2>
        <ul class="ing-rows" data-rows></ul>
        <div class="ing-add">
          <a class="add-card add-card-sm" href="#/add/ent">${ICONS.plus}<span>من أكلاتي</span></a>
          <button type="button" class="add-card add-card-sm" data-open-manual>${ICONS.plus}<span>إدخال يدوي</span></button>
        </div>

        <div data-total></div>
        <div class="form-actions">
          <button class="btn btn-primary" type="submit">حفظ التعديلات</button>
        </div>
      </form>

      <form class="card form" data-manual hidden novalidate>
        <h2 class="section-title">مكون يدوي</h2>
        <label class="field">
          <span class="field-label">الاسم</span>
          <input name="mName" type="text" maxlength="120" placeholder="مثال: صوص">
        </label>
        <p class="form-note">القيم للمكون كامل. اترك حقلاً واحداً فارغاً ليُحسب تلقائياً.</p>
        ${macroFields()}
        <p class="hint" data-hint aria-live="polite"></p>
        <div class="form-actions">
          <button class="btn btn-secondary" type="submit">إضافة المكون</button>
        </div>
      </form>`,

    bind(root) {
      const form = $('[data-form]', root);
      const rowsEl = $('[data-rows]', root);
      const manual = $('[data-manual]', root);
      form.elements.name.addEventListener('input', (ev) => { d.name = ev.target.value; });

      const fillTotal = () => {
        $('[data-total]', root).innerHTML = d.items.length ? macroRow(sumItems(d.items)) : '';
      };
      const fillRows = () => {
        rowsEl.innerHTML = d.items.map((i, idx) => `
          <li class="ing-row" data-idx="${idx}">
            <span class="ing-name"><strong>${esc(i.name)}</strong> ${i.foodId ? '' : '<span class="tag tag-pill">يدوي</span>'}</span>
            <label class="field ing-amount">
              <span class="sr-only">كمية ${esc(i.name)}</span>
              <input type="text" inputmode="decimal" value="${fmt(i.amount)}" data-amount>
              <span class="unit">${esc(i.unit)}</span>
            </label>
            <button type="button" class="icon-btn icon-btn-sm danger" data-remove aria-label="حذف ${esc(i.name)}">${ICONS.trash}</button>
            <div class="inline-macros ing-macros">${macroInline(i.macros)}</div>
          </li>`).join('') || '<li class="subtle">ما فيه مكونات. أضف مكوناً أو احذف الأكلة من صفحة اليوم.</li>';
        fillTotal();
      };
      fillRows();

      rowsEl.addEventListener('input', (ev) => {
        if (!ev.target.matches('[data-amount]')) return;
        const li = ev.target.closest('.ing-row');
        const item = d.items[+li.dataset.idx];
        const n = readNum(ev.target);
        item.amount = n == null || isNaN(n) ? 0 : n;
        item.macros = scaleFromBase(item.base, item.amount);
        $('.ing-macros', li).innerHTML = macroInline(item.macros);
        fillTotal();
      });
      rowsEl.addEventListener('click', (ev) => {
        if (!ev.target.closest('[data-remove]')) return;
        d.items.splice(+ev.target.closest('.ing-row').dataset.idx, 1);
        fillRows();
      });

      // مكون يدوي: اسم وقيم فقط
      $('[data-open-manual]', root).addEventListener('click', () => {
        manual.hidden = false;
        manual.elements.mName.focus();
        manual.scrollIntoView({ block: 'nearest' });
      });
      wireSolver(manual, $('[data-hint]', manual));
      manual.addEventListener('submit', (ev) => {
        ev.preventDefault();
        const name = manual.elements.mName.value.trim();
        if (!name) { toast('اكتب اسم المكون'); manual.elements.mName.focus(); return; }
        const r = solveMissing(readMacroFields(manual));
        if (!r.ok) { toast(r.error); return; }
        d.items.push({ foodId: null, name, unit: 'حصة', amount: 1, base: { amount: 1, macros: r.values }, macros: { ...r.values } });
        manual.reset();
        manual.hidden = true;
        fillRows();
        toast(`أُضيف ${name}`);
      });

      form.addEventListener('submit', (ev) => {
        ev.preventDefault();
        const name = form.elements.name.value.trim();
        if (!name) { toast('اكتب اسم الأكلة'); form.elements.name.focus(); return; }
        if (!d.items.length) { toast('أضف مكوناً وحداً على الأقل'); return; }
        if (d.items.some((i) => !i.amount)) { toast('أدخل كمية لكل مكون'); return; }

        const target = (state.log[date] || []).find((e) => e.id === id);
        if (!target) { entDraft = null; location.hash = back; return; }
        const onlySelf = d.items.length === 1 && d.items[0].self;
        if (onlySelf) {
          // أكلة بسيطة: تغيّرت الكمية أو الاسم فقط
          target.amount = d.items[0].amount;
          target.macros = scaleFromBase(target.base, target.amount);
        } else {
          // صارت/بقيت مركّبة؛ تغيير المكونات يفصلها عن الأكلة المحفوظة
          const items = d.items.map(({ self, ...i }) => i);
          const changed = d.simple || JSON.stringify(items.map((i) => [i.foodId, i.name]))
            !== JSON.stringify(target.items.map((i) => [i.foodId, i.name]));
          const macros = sumItems(items);
          if (d.simple) { target.unit = 'حصة'; target.amount = 1; }
          Object.assign(target, { items, macros, base: { amount: target.amount, macros: { ...macros } } });
          if (changed) target.foodId = null;
        }
        target.name = name;
        entDraft = null;
        toast('تم حفظ التعديلات');
        location.hash = back;
        persist(DB.saveEntry(date, target, false));
      });
    },
  };
}

/* ---------- قوالب الوجبات ---------- */

// مسودة القالب تبقى أثناء الذهاب لصفحة اختيار الأكلات والعودة
let tplDraft = null; // {key, editId, name, items}

const tplHref = () => (tplDraft?.editId ? `#/template/${tplDraft.editId}` : '#/template/new');

function viewTemplates(query) {
  tplDraft = null; // العودة للقائمة تنهي أي مسودة
  const fromDay = isValidYmd(query.get('date')) ? query.get('date') : null;
  const date = fromDay || todayStr();
  const back = fromDay ? (fromDay === todayStr() ? '#/today' : `#/today/${fromDay}`) : '#/';
  const dayEntries = state.log[date] || [];
  const dayWord = date === todayStr() ? 'اليوم' : dateLabel(date);
  const list = [...state.templates].sort(byName);

  const card = (tpl) => `
    <article class="card tpl-card" data-id="${tpl.id}">
      <div class="tpl-head">
        <h3>${esc(tpl.name)}</h3>
        <a class="icon-btn icon-btn-sm" href="#/template/${tpl.id}" aria-label="تعديل ${esc(tpl.name)}">${ICONS.edit}</a>
        <button class="icon-btn icon-btn-sm danger" data-del aria-label="حذف ${esc(tpl.name)}">${ICONS.trash}</button>
      </div>
      <ul class="tpl-items">
        ${tpl.items.map((i) => `
          <li><span>${esc(i.name)}</span><span class="subtle">${fmt(i.amount)} ${esc(i.unit)} · ${fmt(i.macros.kcal, 'kcal')} سعرة</span></li>`).join('')}
      </ul>
      ${macroRow(sumEntries(tpl.items))}
      <button class="btn btn-primary btn-sm" data-apply>${ICONS.plus} تنزيل على اليوم المختار</button>
    </article>`;

  return {
    title: 'قوالب الوجبات',
    html: `
      ${topBar('قوالب الوجبات', { back })}
      <p class="form-note">القالب مجموعة أكلات تنزّلها على يوم بضغطة. تنزل كـ«مخطط لها» وتأكد كل أكلة لما تاكلها.</p>

      <div class="tpl-actions">
        <a class="add-card" href="#/template/new">${ICONS.plus}<span>قالب جديد</span></a>
        ${dayEntries.length ? `
          <a class="btn btn-secondary" href="#/template/new?from=${date}">${ICONS.copy} حفظ أكلات ${esc(dayWord)} كقالب</a>` : ''}
      </div>

      ${list.length ? `
        <label class="field tpl-day">
          <span class="field-label">التنزيل على يوم</span>
          <input type="date" value="${date}" data-day>
        </label>
        <div class="entries">${list.map(card).join('')}</div>`
      : '<p class="subtle center">لا توجد قوالب بعد.</p>'}`,

    bind(root) {
      const dayInp = $('[data-day]', root);
      $$('.tpl-card', root).forEach((el) => {
        const tpl = state.templates.find((x) => x.id === el.dataset.id);
        $('[data-apply]', el).addEventListener('click', () => {
          const day = isValidYmd(dayInp?.value) ? dayInp.value : date;
          tpl.items.forEach((snap) => addSnapshotToDay(day, snap, { planned: true }));
          toast(`نزل قالب «${tpl.name}» — أكّد كل أكلة لما تاكلها`);
          location.hash = day === todayStr() ? '#/today' : `#/today/${day}`;
        });
        $('[data-del]', el).addEventListener('click', () => {
          if (!confirm(`حذف قالب «${tpl.name}»؟ الأيام اللي نزل عليها ما تتأثر.`)) return;
          state.templates = state.templates.filter((x) => x.id !== tpl.id);
          render();
          toast('تم حذف القالب');
          persist(DB.deleteTemplate(tpl.id));
        });
      });
    },
  };
}

function viewTemplate(id, query) {
  const editing = id && id !== 'new' ? state.templates.find((x) => x.id === id) : null;
  const key = editing ? editing.id : 'new';
  if (!tplDraft || tplDraft.key !== key) {
    const from = isValidYmd(query.get('from')) ? query.get('from') : null;
    tplDraft = {
      key,
      editId: editing?.id || null,
      name: editing?.name || '',
      items: editing ? clone(editing.items) : (from ? (state.log[from] || []).map(entrySnapshot) : []),
    };
    if (from) history.replaceState(null, '', tplHref());
  }
  const d = tplDraft;
  const title = editing ? 'تعديل قالب' : 'قالب جديد';

  return {
    title,
    html: `
      ${topBar(title, { back: '#/templates' })}
      <form class="card form" novalidate>
        <label class="field">
          <span class="field-label">اسم القالب</span>
          <input name="name" type="text" maxlength="80" required placeholder="مثال: يوم دوام" value="${esc(d.name)}">
        </label>

        <h2 class="section-title">الأكلات</h2>
        <ul class="ing-rows" data-rows></ul>
        <a class="add-card add-card-sm" href="#/add/tpl">${ICONS.plus}<span>إضافة أكلات</span></a>
        <div data-total></div>

        <div class="form-actions">
          <button class="btn btn-primary" type="submit">${editing ? 'حفظ التعديلات' : 'حفظ القالب'}</button>
        </div>
      </form>`,

    bind(root) {
      const form = $('form', root);
      const rowsEl = $('[data-rows]', root);
      form.elements.name.addEventListener('input', (ev) => { d.name = ev.target.value; });

      const fillTotal = () => {
        $('[data-total]', root).innerHTML = d.items.length ? macroRow(sumEntries(d.items)) : '';
      };
      const fillRows = () => {
        rowsEl.innerHTML = d.items.map((s, idx) => `
          <li class="ing-row" data-idx="${idx}">
            <span class="ing-name"><strong>${esc(s.name)}</strong></span>
            <label class="field ing-amount">
              <span class="sr-only">كمية ${esc(s.name)}</span>
              <input type="text" inputmode="decimal" value="${fmt(s.amount)}" data-amount>
              <span class="unit">${esc(s.unit)}</span>
            </label>
            <button type="button" class="icon-btn icon-btn-sm danger" data-remove aria-label="إزالة ${esc(s.name)}">${ICONS.close}</button>
            <div class="inline-macros ing-macros">${macroInline(s.macros)}</div>
          </li>`).join('') || '<li class="subtle">ما فيه أكلات بعد.</li>';
        fillTotal();
      };
      fillRows();

      rowsEl.addEventListener('change', (ev) => {
        if (!ev.target.matches('[data-amount]')) return;
        const li = ev.target.closest('.ing-row');
        const snap = d.items[+li.dataset.idx];
        const n = readNum(ev.target);
        if (!n || isNaN(n)) { toast('أدخل كمية صحيحة'); ev.target.value = fmt(snap.amount); return; }
        setEntryAmount(snap, n);
        $('.ing-macros', li).innerHTML = macroInline(snap.macros);
        fillTotal();
      });
      rowsEl.addEventListener('click', (ev) => {
        if (!ev.target.closest('[data-remove]')) return;
        d.items.splice(+ev.target.closest('.ing-row').dataset.idx, 1);
        fillRows();
      });

      form.addEventListener('submit', (ev) => {
        ev.preventDefault();
        const name = form.elements.name.value.trim();
        if (!name) { toast('اكتب اسم القالب'); form.elements.name.focus(); return; }
        if (!d.items.length) { toast('أضف أكلة وحدة على الأقل'); return; }
        let tpl = editing;
        if (tpl) {
          Object.assign(tpl, { name, items: d.items });
        } else {
          tpl = { id: uid(), name, items: d.items };
          state.templates.push(tpl);
        }
        tplDraft = null;
        toast(`حُفظ قالب «${name}»`);
        location.hash = '#/templates';
        persist(DB.saveTemplate(tpl, !editing));
      });
    },
  };
}

/* ---------- إضافة أكلات لليوم (اختيار متعدد) ---------- */

const ORDINALS = ['الأولى', 'الثانية', 'الثالثة', 'الرابعة', 'الخامسة', 'السادسة', 'السابعة', 'الثامنة', 'التاسعة', 'العاشرة'];
const mealName = (n) => `الوجبة ${ORDINALS[n - 1] || n}`;

/** نسخة سجل من أكلة محفوظة بكمية معينة (المكونات تتغير بنفس النسبة) */
function snapshotFromFood(food, amount) {
  const base = { amount: food.qty, macros: { ...food.macros } };
  const factor = food.qty ? amount / food.qty : 0;
  const items = food.items.map((i) => {
    const a = round(i.amount * factor);
    return { ...clone(i), amount: a, base: { amount: i.amount, macros: { ...i.macros } }, macros: scaleFromBase({ amount: i.amount, macros: i.macros }, a) };
  });
  return {
    v: 2, foodId: food.id, name: food.name, unit: food.unit, amount, base, items,
    macros: items.length ? sumItems(items) : scaleFromBase(base, amount),
  };
}

// الاختيار يبقى لو المستخدم راح ينشئ أكلة جديدة ورجع
let addSel = { date: null, picked: new Map(), name: null }; // picked: foodId → الكمية

function viewAdd(date) {
  // date = 'tpl': اختيار أكلات لمسودة قالب، كل أكلة تنضاف لحالها
  const forTpl = date === 'tpl';
  const forEnt = date === 'ent';
  if (forTpl && !tplDraft) { history.replaceState(null, '', '#/templates'); return viewTemplates(new URLSearchParams()); }
  if (forEnt && !entDraft) { history.replaceState(null, '', '#/today'); return viewToday(todayStr()); }
  if (addSel.date !== date) addSel = { date, picked: new Map(), name: null };
  [...addSel.picked.keys()].forEach((id) => { if (!findFood(id)) addSel.picked.delete(id); });
  const backHref = forTpl ? tplHref() : forEnt ? entHref() : date === todayStr() ? '#/today' : `#/today/${date}`;
  const dayLabel = forTpl ? 'القالب' : forEnt ? 'الأكلة' : date === todayStr() ? 'اليوم' : esc(dateLabel(date));
  const defaultName = mealName((forTpl || forEnt ? 0 : (state.log[date] || []).length) + 1);

  return {
    title: 'إضافة أكلة',
    html: `
      ${topBar('إضافة أكلة', { back: backHref })}
      <p class="form-note">${forTpl ? 'اختر الأكلات اللي تبيها في القالب.' : forEnt ? 'اختر المكونات اللي تبي تضيفها للأكلة.' : 'اختر أكلة أو أكثر. لو اخترت أكثر من وحدة تندمج في وجبة وحدة.'}</p>
      ${filterBar()}
      <ul class="picker-list add-list" data-list></ul>
      ${forTpl || forEnt ? '' : `<a class="btn btn-secondary picker-new" href="#/food?date=${date}">${ICONS.plus} أكلة جديدة (تُحفظ)</a>`}

      <section class="card add-tray" data-tray hidden>
        <ul class="ing-rows" data-picked></ul>
        <label class="field" data-name-field>
          <span class="field-label">اسم الوجبة</span>
          <input type="text" maxlength="120" data-meal-name placeholder="${esc(defaultName)}">
        </label>
        <div data-total></div>
        ${forTpl || forEnt ? '' : `
          <label class="check">
            <input type="checkbox" data-planned>
            <span>مخطط لها — ما أكلتها بعد</span>
          </label>`}
        <button class="btn btn-primary" type="button" data-add></button>
      </section>`,

    bind(root) {
      const listEl = $('[data-list]', root);
      const tray = $('[data-tray]', root);
      const pickedEl = $('[data-picked]', root);
      const nameInp = $('[data-meal-name]', root);
      nameInp.value = addSel.name ?? '';
      nameInp.addEventListener('input', () => { addSel.name = nameInp.value; });

      const row = (f, uses = 0) => {
        const on = addSel.picked.has(f.id);
        return `
          <li><button class="picker-item ${on ? 'is-picked' : ''}" data-food="${f.id}" aria-pressed="${on}">
            <span class="pick-check" aria-hidden="true">${on ? ICONS.check : ''}</span>
            <span class="pick-body">
              <strong>${esc(f.name)} <span class="subtle">${fmt(f.qty)} ${esc(f.unit)}</span> ${catBadge(f)} ${publicBadge(f)}</strong>
              <span class="inline-macros">${macroInline(f.macros)}${uses ? `<span>· ${uses} مرات</span>` : ''}</span>
            </span>
          </button></li>`;
      };

      const fillList = () => {
        const foods = filterFoods(state.foods).sort(byName);
        if (!foods.length) {
          listEl.innerHTML = `<li class="subtle">${state.foods.length ? 'لا توجد نتائج' : 'لا توجد أكلات محفوظة بعد.'}</li>`;
          return;
        }
        const usage = foodUsage();
        const filtered = foodFilter.q || foodFilter.cat !== 'all' || foodFilter.scope !== 'all';
        const top = filtered ? [] : foods
          .filter((f) => usage.get(f.id) >= 2)
          .sort((a, b) => usage.get(b.id) - usage.get(a.id))
          .slice(0, 5);
        const topIds = new Set(top.map((f) => f.id));
        listEl.innerHTML = top.length
          ? `<li class="picker-group">الأكثر استخداماً</li>
             ${top.map((f) => row(f, usage.get(f.id))).join('')}
             <li class="picker-group">كل الأكلات</li>
             ${foods.filter((f) => !topIds.has(f.id)).map((f) => row(f)).join('')}`
          : foods.map((f) => row(f)).join('');
      };

      const snaps = () => [...addSel.picked].map(([id, amount]) => snapshotFromFood(findFood(id), amount));

      const fillTotal = () => {
        const n = addSel.picked.size;
        $('[data-total]', root).innerHTML = macroRow(sumEntries(snaps()));
        $('[data-add]', root).textContent = forTpl || forEnt ? `إضافة ${n > 1 ? `${n} أكلات ` : ''}إلى ${dayLabel}` : n > 1 ? `إضافة الوجبة (${n} أكلات) إلى ${dayLabel}` : `إضافة إلى ${dayLabel}`;
      };

      const fillTray = () => {
        const n = addSel.picked.size;
        tray.hidden = !n;
        $('[data-name-field]', root).hidden = forTpl || forEnt || n < 2;
        pickedEl.innerHTML = [...addSel.picked].map(([id, amount]) => {
          const f = findFood(id);
          return `
            <li class="ing-row" data-id="${id}">
              <span class="ing-name"><strong>${esc(f.name)}</strong></span>
              <label class="field ing-amount">
                <span class="sr-only">كمية ${esc(f.name)}</span>
                <input type="text" inputmode="decimal" value="${fmt(amount)}" data-amount>
                <span class="unit">${esc(f.unit)}</span>
              </label>
              <button type="button" class="icon-btn icon-btn-sm danger" data-unpick aria-label="إزالة ${esc(f.name)}">${ICONS.close}</button>
              <div class="inline-macros ing-macros">${macroInline(snapshotFromFood(f, amount).macros)}</div>
            </li>`;
        }).join('');
        fillTotal();
      };

      wireFilters(root, fillList);
      fillList();
      fillTray();

      listEl.addEventListener('click', (ev) => {
        const btn = ev.target.closest('[data-food]');
        if (!btn) return;
        const f = findFood(btn.dataset.food);
        if (addSel.picked.has(f.id)) addSel.picked.delete(f.id);
        else addSel.picked.set(f.id, f.qty);
        fillList();
        fillTray();
      });

      pickedEl.addEventListener('input', (ev) => {
        if (!ev.target.matches('[data-amount]')) return;
        const li = ev.target.closest('.ing-row');
        const n = readNum(ev.target);
        addSel.picked.set(li.dataset.id, n == null || isNaN(n) ? 0 : n);
        $('.ing-macros', li).innerHTML = macroInline(snapshotFromFood(findFood(li.dataset.id), addSel.picked.get(li.dataset.id)).macros);
        fillTotal();
      });
      pickedEl.addEventListener('click', (ev) => {
        const btn = ev.target.closest('[data-unpick]');
        if (!btn) return;
        addSel.picked.delete(btn.closest('.ing-row').dataset.id);
        fillList();
        fillTray();
      });

      $('[data-add]', root).addEventListener('click', () => {
        const list = snaps();
        if (list.some((s) => !s.amount)) { toast('أدخل كمية لكل أكلة'); return; }
        if (forEnt) {
          entDraft.items.push(...list.map((x) => ({
            foodId: x.foodId, name: x.name, unit: x.unit, amount: x.amount, base: x.base, macros: x.macros,
          })));
          addSel = { date: null, picked: new Map(), name: null };
          location.hash = backHref;
          return;
        }
        if (forTpl) {
          tplDraft.items.push(...list);
          addSel = { date: null, picked: new Map(), name: null };
          location.hash = backHref;
          return;
        }
        let snap;
        if (list.length === 1) {
          snap = list[0];
        } else {
          // دمج: وجبة لليوم فقط مكوناتها الأكلات المختارة
          const items = list.map((s) => ({
            foodId: s.foodId, name: s.name, unit: s.unit, amount: s.amount, base: s.base, macros: s.macros,
          }));
          const name = nameInp.value.trim() || defaultName;
          snap = { v: 2, foodId: null, name, unit: 'حصة', amount: 1, base: { amount: 1, macros: sumItems(items) }, items, macros: sumItems(items) };
        }
        const planned = Boolean($('[data-planned]', root)?.checked);
        addSnapshotToDay(date, snap, { planned });
        addSel = { date: null, picked: new Map(), name: null };
        toast(`أُضيفت ${snap.name}${planned ? ' — مخطط لها' : ''}`);
        location.hash = backHref;
      });
    },
  };
}

/* ---------- التقويم ---------- */

/** رسم أعمدة لآخر 7 أيام لقيمة واحدة (سعرات أو بروتين) مع خط الهدف */
function weekChart(days, k, goal) {
  const values = days.map((d) => dayTotals(d)[k]);
  const max = Math.max(goal * 1.25, ...values) || 1;
  const { l, u } = MACROS.find((m) => m.k === k);
  const weekday = new Intl.DateTimeFormat(LOCALE, { weekday: 'short' });
  const summary = days.map((d, i) => `${weekday.format(parseYmd(d))} ${fmt(values[i], k)}`).join('، ');
  // السعرات: تجاوز الهدف سيء. البروتين: الوصول للهدف جيد
  const barClass = (v) => {
    if (!v) return 'is-empty';
    if (k === 'kcal') return v > goal ? 'is-over' : '';
    return v >= goal ? 'is-met' : '';
  };
  return `
    <figure class="week-chart tone-${k}">
      <figcaption><span>${l}</span><span class="subtle">الهدف ${fmt(goal, k)} ${u}</span></figcaption>
      <div class="chart" role="img" aria-label="${l} لآخر 7 أيام: ${esc(summary)}">
        <span class="chart-goal" style="inset-block-end:calc(var(--space-2) + (100% - 2 * var(--space-2)) * ${(goal / max).toFixed(3)})"></span>
        ${values.map((v) => `
          <div class="chart-col"><span class="chart-bar ${barClass(v)}" style="block-size:${Math.max(v ? 3 : 0, (v / max) * 100)}%"></span></div>`).join('')}
      </div>
      <div class="chart-labels" aria-hidden="true">${days.map((d) => `<span>${weekday.format(parseYmd(d))}</span>`).join('')}</div>
    </figure>`;
}

function weekSection() {
  const g = state.settings.goals;
  const days = [6, 5, 4, 3, 2, 1, 0].map((i) => addDays(todayStr(), -i));
  const logged = days.map(dayTotals).filter((t) => t.count);
  const avg = (k) => (logged.length ? logged.reduce((s, t) => s + t[k], 0) / logged.length : 0);
  const proteinDays = logged.filter((t) => t.protein >= g.protein).length;
  return `
    <section class="card week">
      <h2 class="section-title">آخر 7 أيام</h2>
      ${logged.length ? `
        <dl class="week-stats">
          <div><dt>متوسط السعرات</dt><dd>${fmt(avg('kcal'), 'kcal')}</dd></div>
          <div><dt>متوسط البروتين</dt><dd>${fmt(avg('protein'), 'protein')} غ</dd></div>
          <div><dt>أيام هدف البروتين</dt><dd>${proteinDays} / ${logged.length}</dd></div>
        </dl>
        ${weekChart(days, 'kcal', g.kcal)}
        ${weekChart(days, 'protein', g.protein)}` : '<p class="form-note">سجّل أكلاتك وبيظهر هنا ملخص أسبوعك.</p>'}
    </section>`;
}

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

      ${weekSection()}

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

/* ---------- الوزن ---------- */

/** خط تغيّر الوزن — في RTL الأقدم يمين والأحدث يسار */
function weightChart(days) {
  if (days.length < 2) return '';
  const W = 320;
  const H = 140;
  const P = 12;
  const vals = days.map((d) => state.weights[d]);
  let min = Math.min(...vals);
  let max = Math.max(...vals);
  if (max - min < 1) { min -= 0.5; max += 0.5; }
  const t0 = parseYmd(days[0]).getTime();
  const span = parseYmd(days.at(-1)).getTime() - t0 || 1;
  const x = (d) => (W - P - ((parseYmd(d).getTime() - t0) / span) * (W - 2 * P)).toFixed(1);
  const y = (v) => (P + (1 - (v - min) / (max - min)) * (H - 2 * P)).toFixed(1);
  const label = `الوزن من ${fmt(vals[0])} إلى ${fmt(vals.at(-1))} كغ، بين ${dateLabel(days[0])} و${dateLabel(days.at(-1))}`;
  return `
    <figure class="weight-chart">
      <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(label)}">
        <polyline points="${days.map((d) => `${x(d)},${y(state.weights[d])}`).join(' ')}"/>
        ${days.map((d) => `<circle cx="${x(d)}" cy="${y(state.weights[d])}" r="3.5"/>`).join('')}
      </svg>
      <figcaption aria-hidden="true">
        <span>${esc(dateLabel(days[0]))}</span>
        <span>أعلى ${fmt(Math.max(...vals))} · أقل ${fmt(Math.min(...vals))}</span>
        <span>${esc(dateLabel(days.at(-1)))}</span>
      </figcaption>
    </figure>`;
}

function viewWeight() {
  const days = Object.keys(state.weights).sort();
  const lastDay = days.at(-1);
  const latest = lastDay ? state.weights[lastDay] : null;
  /** الفرق بين آخر قراءة وآخر قراءة قبلها بـ n يوم أو أكثر */
  const diffSince = (n) => {
    const ref = days.filter((d) => d <= addDays(lastDay, -n)).at(-1);
    return ref ? latest - state.weights[ref] : null;
  };
  const diffText = (v) => {
    if (v == null) return '—';
    const r = round(v);
    return r > 0 ? `+${r}` : r < 0 ? `−${-r}` : '0';
  };
  const recent = days.filter((d) => d >= addDays(todayStr(), -90));
  const chartDays = recent.length >= 2 ? recent : days.slice(-30);

  return {
    title: 'الوزن',
    html: `
      ${topBar('الوزن')}

      <form class="card form" data-weight novalidate>
        <div class="weight-row">
          <label class="field">
            <span class="field-label">الوزن <small>(كغ)</small></span>
            <input name="kg" type="text" inputmode="decimal" autocomplete="off" placeholder="${latest != null ? fmt(latest) : '70'}">
          </label>
          <label class="field">
            <span class="field-label">التاريخ</span>
            <input name="day" type="date" value="${todayStr()}" max="${todayStr()}">
          </label>
        </div>
        <div class="form-actions"><button class="btn btn-primary" type="submit">تسجيل الوزن</button></div>
      </form>

      ${latest != null ? `
        <section class="card weight-summary">
          <p class="weight-figure"><strong>${fmt(latest)}</strong> كغ <span class="subtle">· ${esc(dateLabel(lastDay))}</span></p>
          <dl class="week-stats">
            <div><dt>آخر 7 أيام</dt><dd dir="ltr">${diffText(diffSince(7))}</dd></div>
            <div><dt>آخر 30 يوم</dt><dd dir="ltr">${diffText(diffSince(30))}</dd></div>
            <div><dt>منذ البداية</dt><dd dir="ltr">${diffText(latest - state.weights[days[0]])}</dd></div>
          </dl>
          ${weightChart(chartDays)}
        </section>

        <h2 class="section-title">السجل</h2>
        <ul class="saved-list">
          ${[...days].reverse().slice(0, 30).map((d) => `
            <li class="saved-item">
              <div><strong>${fmt(state.weights[d])} كغ</strong> <span class="subtle">${esc(dateLabel(d))}</span></div>
              <button class="icon-btn icon-btn-sm danger" data-del-weight="${d}" aria-label="حذف وزن ${esc(dateLabel(d))}">${ICONS.trash}</button>
            </li>`).join('')}
        </ul>` : '<p class="subtle center">سجّل وزنك أول مرة وبيظهر هنا تغيّره مع الأيام.</p>'}`,

    bind(root) {
      const form = $('[data-weight]', root);
      form.addEventListener('submit', (ev) => {
        ev.preventDefault();
        const kg = readNum(form.elements.kg);
        const day = form.elements.day.value;
        if (kg == null || isNaN(kg) || kg < 20 || kg > 400) { toast('أدخل وزناً صحيحاً بالكيلوغرام'); form.elements.kg.focus(); return; }
        if (!isValidYmd(day) || day > todayStr()) { toast('اختر تاريخاً صحيحاً'); return; }
        state.weights[day] = round(kg);
        render();
        toast(`سُجّل ${fmt(kg)} كغ`);
        persist(DB.saveWeight(day, state.weights[day]));
      });

      $$('[data-del-weight]', root).forEach((btn) => btn.addEventListener('click', () => {
        const day = btn.dataset.delWeight;
        const kg = state.weights[day];
        delete state.weights[day];
        render();
        persist(DB.deleteWeight(day));
        toast('حُذفت القراءة', {
          label: 'تراجع',
          onClick: () => {
            state.weights[day] = kg;
            render();
            persist(DB.saveWeight(day, kg));
          },
        });
      }));
    },
  };
}

/* ---------- التثبيت كتطبيق (PWA) ---------- */

let installPrompt = null; // يوفره المتصفح (أندرويد/كروم) لما يكون الموقع قابلاً للتثبيت
window.addEventListener('beforeinstallprompt', (ev) => {
  ev.preventDefault();
  installPrompt = ev;
  $('[data-install-wrap]')?.removeAttribute('hidden');
  $('[data-install-help]')?.setAttribute('hidden', '');
});
window.addEventListener('appinstalled', () => {
  installPrompt = null;
  toast('تم تثبيت التطبيق');
});
const isStandalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

/* ---------- الإعدادات ---------- */

function viewSettings() {
  const g = state.settings.goals;
  const themes = [['system', 'حسب النظام'], ['light', 'فاتح'], ['dark', 'داكن']];

  return {
    title: 'الإعدادات',
    html: `
      ${topBar('الإعدادات')}

      ${DB.remote ? `
        <section class="card form">
          <h2 class="section-title">الحساب</h2>
          <p class="account-line">
            <span class="subtle">مسجّل باسم</span>
            <bdi class="account-email">${esc(state.email)}</bdi>
            ${state.isAdmin ? '<span class="tag tag-pill tag-public">مشرف</span>' : ''}
          </p>
          <details class="password-box">
            <summary>تغيير كلمة المرور</summary>
            <form class="form" data-password novalidate>
              ${passwordFields('new-password')}
              <p class="hint is-error" data-error aria-live="polite"></p>
              <div class="form-actions"><button class="btn btn-secondary" type="submit">تحديث كلمة المرور</button></div>
            </form>
          </details>
          <div class="form-actions">
            <button class="btn btn-secondary" type="button" data-signout>تسجيل الخروج</button>
          </div>
        </section>` : ''}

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

      ${isStandalone() ? '' : `
        <section class="card form">
          <h2 class="section-title">التطبيق</h2>
          <p class="form-note">ثبّت الموقع على جوالك ويفتح مثل التطبيق، بأيقونة على الشاشة الرئيسية.</p>
          <div data-install-wrap ${installPrompt ? '' : 'hidden'}>
            <button class="btn btn-primary" type="button" data-install>تثبيت التطبيق</button>
          </div>
          <p class="form-note" data-install-help ${installPrompt ? 'hidden' : ''}>
            في الآيفون: افتح الموقع في Safari ← زر المشاركة ← «إضافة إلى الشاشة الرئيسية».
            وفي أندرويد: قائمة المتصفح ← «تثبيت التطبيق».
          </p>
        </section>`}

      <section class="card form">
        <h2 class="section-title">البيانات</h2>
        <p class="form-note">${DB.remote
          ? 'بياناتك محفوظة في حسابك. تقدر تنزّل نسخة منها.'
          : 'بياناتك محفوظة في هذا المتصفح فقط. صدّرها كنسخة احتياطية أو لنقلها إلى جهاز آخر.'}</p>
        <div class="form-actions">
          <button class="btn btn-secondary" type="button" data-export>تصدير نسخة</button>
          ${DB.remote ? '' : `
            <label class="btn btn-secondary file-btn">
              استيراد نسخة
              <input type="file" accept="application/json,.json" data-import hidden>
            </label>`}
          <button class="btn btn-ghost danger" type="button" data-reset>حذف كل بياناتي</button>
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
        render();
        toast('تم حفظ الأهداف');
        persist(DB.saveSettings(state.settings));
      });

      $$('input[name="theme"]', root).forEach((inp) => inp.addEventListener('change', () => {
        state.settings.theme = inp.value;
        applyTheme();
        persist(DB.saveSettings(state.settings));
      }));

      $('[data-install]', root)?.addEventListener('click', async () => {
        if (!installPrompt) return;
        installPrompt.prompt();
        await installPrompt.userChoice;
        installPrompt = null;
        render();
      });

      $('[data-signout]', root)?.addEventListener('click', async () => {
        try { await DB.signOut(); } catch (e) { toast(authErrorText(e)); return; }
        handleAuthEvent('SIGNED_OUT', null);
      });

      const pwForm = $('[data-password]', root);
      pwForm && wireAuthForm(pwForm, async () => {
        const password = checkPasswords(pwForm);
        await DB.updatePassword(password);
        pwForm.reset();
        pwForm.closest('details').open = false;
        toast('تم تحديث كلمة المرور');
      });

      $('[data-export]', root).addEventListener('click', () => {
        const own = { settings: state.settings, foods: state.foods.filter(canEdit), log: state.log, templates: state.templates, weights: state.weights, categories: state.categories.filter(canEditCat) };
        const blob = new Blob([JSON.stringify(own, null, 2)], { type: 'application/json' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `calories-backup-${todayStr()}.json`;
        document.body.append(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      });

      $('[data-import]', root)?.addEventListener('change', async (ev) => {
        const file = ev.target.files[0];
        if (!file) return;
        try {
          const data = JSON.parse(await file.text());
          if (!data || !data.settings || !Array.isArray(data.foods) || typeof data.log !== 'object') throw new Error('bad');
          if (!confirm('سيتم استبدال بياناتك الحالية بالنسخة المستوردة. متابعة؟')) return;
          state.settings = { goals: { ...DEFAULT_STATE.settings.goals, ...data.settings.goals }, theme: data.settings.theme || 'system' };
          state.foods = data.foods;
          state.log = data.log || {};
          state.templates = Array.isArray(data.templates) ? data.templates : [];
          state.weights = data.weights && typeof data.weights === 'object' ? data.weights : {};
          state.categories = [...MAIN_CATEGORIES, ...(Array.isArray(data.categories) ? data.categories.filter((c) => !c.isPublic) : [])];
          await persist(DB.replaceAll());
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
        const what = DB.remote ? 'كل أكلاتك الخاصة وسجلاتك' : 'كل الأكلات والسجلات';
        if (!confirm(`سيتم حذف ${what} نهائياً. هل أنت متأكد؟`)) return;
        state.foods = state.foods.filter((f) => f.isPublic);
        state.log = {};
        state.templates = [];
        state.weights = {};
        state.categories = state.categories.filter((c) => c.isPublic);
        state.settings = clone(DEFAULT_STATE.settings);
        applyTheme();
        render();
        toast('تم حذف البيانات');
        persist(DB.resetAll(state.settings));
      });
    },
  };
}

/* =========================================================
   الحسابات: الدخول، التسجيل، استرجاع كلمة المرور
   ========================================================= */

function authErrorText(e) {
  const msg = String(e?.message || e);
  if (/Invalid login credentials/i.test(msg)) return 'البريد الإلكتروني أو كلمة المرور غير صحيحة';
  if (/already registered|already been registered/i.test(msg)) return 'هذا البريد مسجّل مسبقاً — سجّل دخولك';
  if (/Password should be at least|weak password/i.test(msg)) return 'كلمة المرور لازم تكون 6 أحرف على الأقل';
  if (/should be different/i.test(msg)) return 'كلمة المرور الجديدة لازم تختلف عن القديمة';
  if (/Email not confirmed/i.test(msg)) return 'البريد غير مؤكد بعد';
  if (/invalid.*email|email.*invalid|validate email/i.test(msg)) return 'البريد الإلكتروني غير صحيح';
  if (/rate limit|too many|security purposes/i.test(msg)) return 'محاولات كثيرة — انتظر قليلاً ثم حاول';
  if (/Failed to fetch|NetworkError|network/i.test(msg)) return 'تعذّر الاتصال — تحقق من الإنترنت';
  if (/mismatch/.test(msg)) return 'كلمتا المرور غير متطابقتين';
  if (/too_short/.test(msg)) return 'كلمة المرور لازم تكون 6 أحرف على الأقل';
  if (/bad_email/.test(msg)) return 'البريد الإلكتروني غير صحيح';
  return 'حدث خطأ، حاول مرة أخرى';
}

const emailField = () => `
  <label class="field">
    <span class="field-label">البريد الإلكتروني</span>
    <input name="email" type="email" autocomplete="email" inputmode="email" dir="ltr" required>
  </label>`;

function passwordFields(autocomplete) {
  return `
    <label class="field">
      <span class="field-label">كلمة المرور <small>(6 أحرف على الأقل)</small></span>
      <input name="password" type="password" autocomplete="${autocomplete}" dir="ltr" minlength="6" required>
    </label>
    <label class="field">
      <span class="field-label">تأكيد كلمة المرور</span>
      <input name="confirm" type="password" autocomplete="${autocomplete}" dir="ltr" minlength="6" required>
    </label>`;
}

function readEmail(form) {
  const email = form.elements.email.value.trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('bad_email');
  return email;
}

function checkPasswords(form) {
  const password = form.elements.password.value;
  if (password.length < 6) throw new Error('too_short');
  if (form.elements.confirm && password !== form.elements.confirm.value) throw new Error('mismatch');
  return password;
}

/** يربط نموذجاً بدالة غير متزامنة: يعطّل الزر أثناء الإرسال ويعرض الخطأ */
function wireAuthForm(form, handler) {
  const errEl = $('[data-error]', form);
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const btn = $('button[type="submit"]', form);
    errEl.textContent = '';
    btn.disabled = true;
    try {
      await handler();
    } catch (e) {
      console.error(e);
      errEl.textContent = authErrorText(e);
    } finally {
      btn.disabled = false;
    }
  });
}

function authPage(title, body, links) {
  return `
    <div class="auth">
      <header class="auth-head">
        <span class="auth-icon">${ICONS.meal}</span>
        <h1>حاسبة السعرات</h1>
      </header>
      <form class="card form auth-card" novalidate>
        <h2 class="section-title">${title}</h2>
        ${body}
        <p class="hint is-error" data-error aria-live="polite"></p>
        <p class="hint" data-ok aria-live="polite"></p>
      </form>
      <p class="auth-links">${links}</p>
    </div>`;
}

function viewLogin() {
  return {
    title: 'تسجيل الدخول',
    html: authPage('تسجيل الدخول', `
      ${emailField()}
      <label class="field">
        <span class="field-label">كلمة المرور</span>
        <input name="password" type="password" autocomplete="current-password" dir="ltr" required>
      </label>
      <button class="btn btn-primary" type="submit">دخول</button>`,
      '<a href="#/signup">إنشاء حساب جديد</a> · <a href="#/forgot">نسيت كلمة المرور؟</a>'),
    bind(root) {
      const form = $('form', root);
      wireAuthForm(form, async () => {
        const email = readEmail(form);
        if (!form.elements.password.value) throw new Error('too_short');
        await DB.signIn(email, form.elements.password.value);
        await handleAuthEvent('SIGNED_IN', DB.user);
      });
    },
  };
}

function viewSignup() {
  return {
    title: 'إنشاء حساب',
    html: authPage('إنشاء حساب جديد', `
      ${emailField()}
      ${passwordFields('new-password')}
      <button class="btn btn-primary" type="submit">إنشاء الحساب</button>`,
      'عندك حساب؟ <a href="#/login">سجّل دخولك</a>'),
    bind(root) {
      const form = $('form', root);
      wireAuthForm(form, async () => {
        const email = readEmail(form);
        const password = checkPasswords(form);
        const { needsConfirmation } = await DB.signUp(email, password);
        if (needsConfirmation) {
          $('[data-ok]', form).textContent = 'أرسلنا رابط تأكيد إلى بريدك — افتحه ثم سجّل دخولك.';
          return;
        }
        await handleAuthEvent('SIGNED_IN', DB.user);
      });
    },
  };
}

function viewForgot() {
  return {
    title: 'استرجاع كلمة المرور',
    html: authPage('استرجاع كلمة المرور', `
      <p class="form-note">اكتب بريدك وبنرسل لك رابط لتعيين كلمة مرور جديدة.</p>
      ${emailField()}
      <button class="btn btn-primary" type="submit">إرسال الرابط</button>`,
      '<a href="#/login">الرجوع لتسجيل الدخول</a>'),
    bind(root) {
      const form = $('form', root);
      wireAuthForm(form, async () => {
        await DB.sendPasswordReset(readEmail(form));
        $('[data-ok]', form).textContent = 'إذا كان البريد مسجّلاً، بيوصلك رابط خلال دقائق.';
      });
    },
  };
}

function viewReset() {
  return {
    title: 'كلمة مرور جديدة',
    html: authPage('تعيين كلمة مرور جديدة', `
      ${passwordFields('new-password')}
      <button class="btn btn-primary" type="submit">حفظ كلمة المرور</button>`,
      '<a href="#/">تخطي</a>'),
    bind(root) {
      const form = $('form', root);
      wireAuthForm(form, async () => {
        await DB.updatePassword(checkPasswords(form));
        toast('تم تحديث كلمة المرور');
        location.hash = '#/';
      });
    },
  };
}

function viewMessage(title, text) {
  return {
    title,
    html: `
      <div class="auth">
        <header class="auth-head">
          <span class="auth-icon">${ICONS.meal}</span>
          <h1>حاسبة السعرات</h1>
        </header>
        <div class="card center-card" role="status">
          ${title === 'جارِ التحميل' ? '<span class="spinner" aria-hidden="true"></span>' : ''}
          <p>${esc(text)}</p>
        </div>
      </div>`,
  };
}

/* =========================================================
   التوجيه والتشغيل
   ========================================================= */

const AUTH_ROUTES = ['login', 'signup', 'forgot'];
let ready = false;       // اكتمل تحميل البيانات
let bootError = null;
let loadedUserId = null; // صاحب البيانات المحمّلة حالياً

/** يحمّل بيانات المستخدم الحالي من قاعدة البيانات (أو المتصفح) */
async function reloadData() {
  const data = await DB.load(DEFAULT_STATE);
  state = data;
  // أكلاتي المركّبة التي تغيّرت قيم مكوناتها العامة منذ آخر حفظ
  recomputeFoods().forEach((f) => DB.saveFood(f, false).catch((e) => console.error(e)));
  applyTheme();
}

/** تغيّر حالة الدخول (من Supabase أو بعد الدخول/الخروج يدوياً) */
async function handleAuthEvent(event, user) {
  if (!DB.remote) return;
  if (!user) {
    if (loadedUserId !== null || event === 'SIGNED_OUT') {
      loadedUserId = null;
      state = { ...clone(DEFAULT_STATE), isAdmin: false, email: null };
      drafts.clear();
      applyTheme();
      location.hash = '#/login';
      render();
    }
    return;
  }
  if (user.id === loadedUserId) return;
  loadedUserId = user.id;
  ready = false;
  render();
  try {
    await reloadData();
  } catch (e) {
    console.error(e);
    bootError = 'تعذّر تحميل بياناتك — تحقق من الاتصال وحدّث الصفحة';
  }
  ready = true;
  const route = (location.hash.slice(2).split(/[/?]/)[0]) || '';
  if (AUTH_ROUTES.includes(route)) location.hash = '#/';
  else render();
}

function render() {
  const hash = location.hash.slice(1) || '/';
  const [path, qs] = hash.split('?');
  const parts = path.split('/').filter(Boolean);
  const query = new URLSearchParams(qs || '');
  const route = parts[0] || 'home';

  let view;
  if (bootError) {
    view = viewMessage('خطأ', bootError);
  } else if (!ready) {
    view = viewMessage('جارِ التحميل', 'جارِ التحميل…');
  } else if (DB.remote && !DB.user) {
    if (route === 'signup') view = viewSignup();
    else if (route === 'forgot') view = viewForgot();
    else {
      if (route !== 'login') history.replaceState(null, '', '#/login');
      view = viewLogin();
    }
  } else {
    switch (route) {
      case 'today':
        view = viewToday(isValidYmd(parts[1]) ? parts[1] : todayStr());
        break;
      case 'food':      view = viewFood(parts[1], query); break;
      case 'foods':     view = viewFoods(); break;
      case 'ing':       view = viewIng(parts[1], parts[2]); break;
      case 'entry':     view = viewEntry(isValidYmd(parts[1]) ? parts[1] : todayStr(), parts[2]); break;
      case 'add':       view = viewAdd(['tpl', 'ent'].includes(parts[1]) ? parts[1] : isValidYmd(parts[1]) ? parts[1] : todayStr()); break;
      case 'templates': view = viewTemplates(query); break;
      case 'template':  view = viewTemplate(parts[1], query); break;
      case 'prep':      view = viewFood(null, new URLSearchParams('prep=1')); break;
      case 'calendar':  view = viewCalendar(); break;
      case 'weight':    view = viewWeight(); break;
      case 'settings':  view = viewSettings(); break;
      case 'reset':     view = DB.remote ? viewReset() : viewHome(); break;
      default:          view = viewHome();
    }
  }

  const root = $('#app');
  root.innerHTML = view.html;
  root.dataset.view = route;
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

async function boot() {
  applyTheme();
  render();
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js').catch((e) => console.warn(e));
  }
  try {
    await DB.init();
  } catch (e) {
    console.error(e);
    bootError = 'تعذّر الاتصال بقاعدة البيانات — تحقق من الإنترنت وحدّث الصفحة';
    render();
    return;
  }

  // رابط استرجاع كلمة المرور يرجع بـ ?recovery=1 — ننظف الرابط ونفتح صفحة كلمة المرور الجديدة
  const recovery = new URLSearchParams(location.search).has('recovery');
  if (location.search) {
    history.replaceState(null, '', location.pathname + (recovery && DB.user ? '#/reset' : location.hash));
  }

  loadedUserId = DB.user?.id || null;
  DB.onAuthChange(handleAuthEvent);

  if (!DB.remote || DB.user) {
    try {
      await reloadData();
    } catch (e) {
      console.error(e);
      bootError = 'تعذّر تحميل بياناتك — تحقق من الاتصال وحدّث الصفحة';
    }
  }
  ready = true;
  render();
}

boot();
