'use strict';

/* =========================================================
   طبقة البيانات
   - Supabase عند ضبط config.js (حسابات + قاعدة بيانات)
   - وإلا: التخزين المحلي في المتصفح بدون حسابات
   ========================================================= */

const DB = (() => {
  const cfg = window.APP_CONFIG || {};
  const remote = Boolean(cfg.SUPABASE_URL && cfg.SUPABASE_ANON_KEY);
  const LOCAL_KEY = 'calorie-calculator-v2';
  const PAGE = 1000; // الحد الأقصى للصفوف في الطلب الواحد على Supabase

  let sb = null;
  let user = null;
  let getState = () => null;

  /** يحوّل نتيجة supabase-js إلى بيانات أو يرمي الخطأ */
  const check = ({ data, error }) => {
    if (error) throw error;
    return data;
  };

  /** رابط العودة إلى الموقع (لاسترجاع كلمة المرور) */
  const siteUrl = () => location.origin + location.pathname;

  /* ---------- التهيئة والحسابات ---------- */

  /** يحمّل مكتبة supabase-js (نسخة محفوظة مع الموقع) عند الحاجة فقط */
  function loadLibrary() {
    if (window.supabase?.createClient) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'vendor/supabase-js-2.45.4.min.js';
      s.onload = resolve;
      s.onerror = () => reject(new Error('supabase_not_loaded'));
      document.head.append(s);
    });
  }

  async function init() {
    if (!remote) return;
    await loadLibrary();
    if (!window.supabase?.createClient) throw new Error('supabase_not_loaded');
    sb = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY, {
      auth: {
        // PKCE يعيد المستخدم برابط ?code=… بدل #access_token حتى لا يتعارض مع توجيه الصفحات بالـ #
        flowType: 'pkce',
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
      },
    });
    const { data } = await sb.auth.getSession();
    user = data.session?.user || null;
  }

  /** يُستدعى عند الدخول/الخروج. لا تُنفّذ طلبات Supabase داخل المستمع مباشرة (توصية المكتبة). */
  function onAuthChange(cb) {
    if (!remote) return;
    sb.auth.onAuthStateChange((event, session) => {
      user = session?.user || null;
      setTimeout(() => cb(event, user), 0);
    });
  }

  async function signUp(email, password) {
    const data = check(await sb.auth.signUp({ email, password, options: { emailRedirectTo: siteUrl() } }));
    if (data.session) user = data.session.user;
    return { needsConfirmation: !data.session };
  }

  async function signIn(email, password) {
    const data = check(await sb.auth.signInWithPassword({ email, password }));
    user = data.user;
  }

  async function signOut() {
    check(await sb.auth.signOut());
    user = null;
  }

  async function sendPasswordReset(email) {
    check(await sb.auth.resetPasswordForEmail(email, { redirectTo: `${siteUrl()}?recovery=1` }));
  }

  async function updatePassword(password) {
    check(await sb.auth.updateUser({ password }));
  }

  /* ---------- القراءة ---------- */

  async function fetchAll(build) {
    const rows = [];
    for (let from = 0; ; from += PAGE) {
      const page = check(await build().range(from, from + PAGE - 1));
      rows.push(...page);
      if (page.length < PAGE) return rows;
    }
  }

  const foodFromRow = (r) => ({
    id: r.id,
    ownerId: r.owner_id,
    isPublic: r.is_public,
    name: r.name,
    qty: Number(r.qty),
    unit: r.unit,
    macros: r.macros,
    items: r.items || [],
    categoryId: r.category_id || null,
  });

  const catFromRow = (r) => ({ id: r.id, ownerId: r.owner_id, isPublic: r.is_public, name: r.name, sort: r.sort });

  /* ---------- بيانات النسخ السابقة في المتصفح ---------- */

  const LEGACY_KEY = 'calorie-calculator-v1';

  /** يقرأ بيانات النسخة السابقة (المكونات والوجبات) ويحوّلها إلى "أكلات" */
  function readLegacy() {
    const s = JSON.parse(localStorage.getItem(LEGACY_KEY));
    if (!s || typeof s !== 'object') return null;
    return {
      settings: s.settings,
      foods: Array.isArray(s.foods) ? s.foods : migrateFoods(s),
      log: migrateLog(s.log && typeof s.log === 'object' ? s.log : {}),
    };
  }

  function migrateFoods(s) {
    const foods = [];
    (s.ingredients || []).forEach((i) => foods.push({
      id: i.id, isPublic: false, name: i.name, qty: i.qty, unit: i.unit, items: [], macros: i.macros,
    }));
    (s.meals || []).forEach((m) => foods.push({
      id: m.id, isPublic: false, name: m.name, qty: 1, unit: 'حصة',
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

  /** يرجع {settings, foods, log, isAdmin, email} */
  async function load(defaults) {
    if (!remote) {
      try {
        const saved = JSON.parse(localStorage.getItem(LOCAL_KEY)) || readLegacy();
        if (saved && Array.isArray(saved.foods)) {
          return {
            settings: {
              goals: { ...defaults.settings.goals, ...(saved.settings?.goals || {}) },
              theme: saved.settings?.theme || 'system',
            },
            foods: saved.foods,
            log: saved.log || {},
            templates: Array.isArray(saved.templates) ? saved.templates : [],
            weights: saved.weights && typeof saved.weights === 'object' ? saved.weights : {},
            // الأقسام الرئيسية ثابتة + أقسام المستخدم
            categories: [...defaults.categories, ...(Array.isArray(saved.categories) ? saved.categories.filter((c) => !c.isPublic) : [])],
            isAdmin: false,
            email: null,
          };
        }
      } catch (e) { /* التخزين غير متاح */ }
      return { ...JSON.parse(JSON.stringify(defaults)), isAdmin: false, email: null };
    }

    // الجداول الأحدث اختيارية: إذا لم يُشغَّل schema.sql المحدّث بعد، يعمل الموقع بدونها
    const optional = (promise) => promise.catch((e) => { console.warn(e); return []; });

    let [profile, foods, entries, templates, weightRows, cats] = await Promise.all([
      sb.from('profiles').select('goals, theme, is_admin').eq('id', user.id).maybeSingle().then(check),
      fetchAll(() => sb.from('foods').select('*').order('created_at').order('id')),
      fetchAll(() => sb.from('log_entries').select('id, day, data').order('created_at').order('id')),
      optional(fetchAll(() => sb.from('meal_templates').select('id, name, items').order('created_at').order('id'))),
      optional(fetchAll(() => sb.from('weights').select('day, kg').order('day'))),
      optional(fetchAll(() => sb.from('categories').select('id, owner_id, is_public, name, sort').order('sort').order('created_at'))),
    ]);

    if (!profile) {
      // حساب أُنشئ قبل تشغيل schema.sql
      check(await sb.from('profiles').insert({ id: user.id }));
      profile = { goals: defaults.settings.goals, theme: 'system', is_admin: false };
    }

    const log = {};
    entries.forEach((r) => { (log[r.day] ||= []).push({ ...r.data, id: r.id }); });

    return {
      settings: {
        goals: { ...defaults.settings.goals, ...(profile.goals || {}) },
        theme: profile.theme || 'system',
      },
      foods: foods.map(foodFromRow),
      log,
      templates: templates.map((r) => ({ id: r.id, name: r.name, items: r.items || [] })),
      weights: Object.fromEntries(weightRows.map((r) => [r.day, Number(r.kg)])),
      categories: cats.length ? cats.map(catFromRow) : [...defaults.categories],
      isAdmin: Boolean(profile.is_admin),
      email: user.email,
    };
  }

  /* ---------- الكتابة ---------- */

  function saveLocal() {
    const s = getState();
    try {
      localStorage.setItem(LOCAL_KEY, JSON.stringify({
        settings: s.settings, foods: s.foods, log: s.log, templates: s.templates, weights: s.weights,
        categories: s.categories.filter((c) => !c.isPublic),
      }));
    } catch (e) {
      throw new Error('local_storage_failed');
    }
  }

  /** تحديث يجب أن يصيب صفاً واحداً على الأقل، وإلا فالصلاحية مرفوضة */
  async function updateOne(query) {
    const rows = check(await query.select('id'));
    if (!rows.length) throw new Error('not_allowed');
  }

  async function saveSettings(settings) {
    if (!remote) return saveLocal();
    await updateOne(sb.from('profiles').update({ goals: settings.goals, theme: settings.theme }).eq('id', user.id));
  }

  async function saveFood(food, isNew) {
    if (!remote) return saveLocal();
    const row = {
      is_public: Boolean(food.isPublic),
      name: food.name,
      qty: food.qty,
      unit: food.unit,
      macros: food.macros,
      items: food.items,
      category_id: food.categoryId || null,
    };
    if (isNew) check(await sb.from('foods').insert({ ...row, id: food.id, owner_id: user.id }));
    else await updateOne(sb.from('foods').update(row).eq('id', food.id));
  }

  async function deleteFood(id) {
    if (!remote) return saveLocal();
    check(await sb.from('foods').delete().eq('id', id));
  }

  async function saveEntry(date, entry, isNew) {
    if (!remote) return saveLocal();
    const { id, ...data } = entry;
    if (isNew) check(await sb.from('log_entries').insert({ id, day: date, data, user_id: user.id }));
    else await updateOne(sb.from('log_entries').update({ data }).eq('id', id));
  }

  async function deleteEntry(id) {
    if (!remote) return saveLocal();
    check(await sb.from('log_entries').delete().eq('id', id));
  }

  /* أقسام الأكلات: {id, ownerId, isPublic, name, sort} */
  async function saveCategory(c) {
    if (!remote) return saveLocal();
    check(await sb.from('categories').insert({ id: c.id, name: c.name, is_public: Boolean(c.isPublic), owner_id: user.id }));
  }

  /** حذف قسم — أكلاته تبقى بدون قسم */
  async function deleteCategory(id) {
    if (!remote) return saveLocal();
    check(await sb.from('categories').delete().eq('id', id));
  }

  /* قوالب الوجبات: {id, name, items: [نسخ أكلات بنفس شكل السجل بدون id]} */
  async function saveTemplate(t, isNew = true) {
    if (!remote) return saveLocal();
    if (isNew) check(await sb.from('meal_templates').insert({ id: t.id, name: t.name, items: t.items, user_id: user.id }));
    else await updateOne(sb.from('meal_templates').update({ name: t.name, items: t.items }).eq('id', t.id));
  }

  async function deleteTemplate(id) {
    if (!remote) return saveLocal();
    check(await sb.from('meal_templates').delete().eq('id', id));
  }

  /* الوزن: يوم واحد = قراءة واحدة (تُستبدل إذا سُجّلت مرة ثانية في نفس اليوم) */
  async function saveWeight(day, kg) {
    if (!remote) return saveLocal();
    check(await sb.from('weights').upsert({ user_id: user.id, day, kg }, { onConflict: 'user_id,day' }));
  }

  async function deleteWeight(day) {
    if (!remote) return saveLocal();
    check(await sb.from('weights').delete().eq('user_id', user.id).eq('day', day));
  }

  /** يحذف كل بيانات المستخدم الخاصة (لا يمس الأكلات العامة) */
  async function resetAll(settings) {
    if (!remote) return saveLocal();
    // قد لا تكون هذه الجداول موجودة بعد
    await sb.from('meal_templates').delete().eq('user_id', user.id);
    await sb.from('weights').delete().eq('user_id', user.id);
    check(await sb.from('log_entries').delete().eq('user_id', user.id));
    check(await sb.from('foods').delete().eq('owner_id', user.id).eq('is_public', false));
    await sb.from('categories').delete().eq('owner_id', user.id).eq('is_public', false);
    await saveSettings(settings);
  }

  /** استيراد نسخة كاملة — في الوضع المحلي فقط */
  async function replaceAll() {
    return saveLocal();
  }

  return {
    get remote() { return remote; },
    get user() { return user; },
    attach(fn) { getState = fn; },
    init, onAuthChange,
    signUp, signIn, signOut, sendPasswordReset, updatePassword,
    load, saveSettings, saveFood, deleteFood, saveEntry, deleteEntry,
    saveCategory, deleteCategory, saveTemplate, deleteTemplate, saveWeight, deleteWeight, resetAll, replaceAll,
  };
})();
