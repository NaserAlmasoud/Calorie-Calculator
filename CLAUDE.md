# Calorie Calculator — Project Context

Arabic-first (RTL) daily calorie and macro tracker.
Live site: https://naseralmasoud.github.io/Calorie-Calculator/ (GitHub Pages, served from `main`).

## Working with the owner
- Reply in **Arabic**, briefly. No long explanations.
- Do **not** merge to `main` or open a PR unless asked.
- The owner works in WSL + VS Code. The clone is at `/mnt/c/naser_md/تطوير مواقع/calorie-calculator`.

## Stack
A static SPA with no build step and no server. The backend is **Supabase** (Postgres + Auth + RLS).

| File | Purpose |
|---|---|
| `index.html` | Shell (`lang="ar" dir="rtl"`). Loads `styles.css`, `config.js`, `db.js` and `app.js` with a `?v=N` version. **Bump `?v=` here and in `sw.js` (with `CACHE`) on every change to those files**, or browsers keep old copies for up to 10 minutes and can mix old JS with new CSS. |
| `styles.css` | The only stylesheet: fonts, the soft pastel tokens (light + dark via `data-theme`), base elements and all components. The personal theme (`theme.css`) was removed. |
| `fonts/` | Thmanyah (Sans for UI, Serif Display for headings) and Manrope (numbers). Other files there are unused but kept. |
| `manifest.webmanifest`, `sw.js`, `icons/` | PWA. The service worker is network-first for site files and cache-first for `fonts/`, `vendor/`, `icons/`. |
| `app.js` | Views, hash router, calculations, auth pages |
| `db.js` | Data layer. Uses Supabase when `config.js` is filled, otherwise localStorage (`calorie-calculator-v2`, with v1 migration). |
| `config.js` | Supabase URL + **anon** key (public by design; RLS protects data) |
| `supabase/schema.sql` | Tables, triggers, grants, RLS. Re-runnable. |
| `vendor/supabase-js-2.45.4.min.js` | Vendored UMD build (MIT), lazy-loaded |

## Routes (hash)
- `#/` Home
- `#/today[/YYYY-MM-DD]`
- `#/foods` food list ("قائمة الأكلات" on Home): "إضافة أكلة" button, filters (category, public/private, search), category management
- `#/food[/id]?d=draftKey&date=&temp=quick` food form; `temp=quick` = name + macros only, logged for the day without saving
- `#/ing/<draftKey>[/manual]` add components to the food form's draft: pick saved foods (multi-select with amounts), or `manual` = name + macros, stored only inside the food (`foodId: null`, 1 حصة)
- `#/add/YYYY-MM-DD` add-to-day page: multi-select. One food → logged under its name with the chosen amount; 2+ → merged into one `foodId:null` entry named "الوجبة <ordinal>" (editable before, and on the Today page after)
- `#/templates[?date=YYYY-MM-DD]` meal templates (Home tile under weight; Today links here with its date): list, apply to a chosen day (as planned), edit, delete, "حفظ أكلات اليوم كقالب"
- `#/template/<id|new>[?from=YYYY-MM-DD]` template editor (name + meals with amounts). Meals are picked on `#/add/tpl` (each picked food becomes its own item). The draft lives in `tplDraft` while navigating.
- `#/prep` meal prep ("تجهيز وجبات", Home tile under templates): the food form with `draft.prep`. Enter the whole batch (ingredients or direct macros) + number of portions; saves a food of `1 حصة` in category وجبة with item amounts and macros divided by the portions.
- `#/calendar` (includes the last-7-days summary)
- `#/weight`
- `#/settings`
- `#/login`, `#/signup`, `#/forgot`, `#/reset`

Auth uses the PKCE flow, so redirects come back as `?code=` and don't clash with the hash router. Password recovery returns with `?recovery=1`, which maps to `#/reset`.

## Data model

### Food
`{id (uuid), ownerId, isPublic, categoryId|null, name, qty, unit, items:[{foodId,name,unit,amount,macros}], macros}`
- Macros are for `qty`. Units: غ / مل / حبة / حصة.
- Foods can contain other foods, nested to any depth.
  - `containsFood` prevents cycles.
  - `recomputeFoods()` recalculates composites and returns the changed editable foods so they can be saved.

### Log entry
`{id, v:2, foodId|null, name, unit, amount, base:{amount,macros}, items(with base), macros}`
- An entry is an independent snapshot, so later edits to the food don't change past days.
- `foodId: null` marks a **today-only** food:
  - "أكلة لليوم فقط" (quick) or a merged meal from `#/add`.
  - It isn't saved to the user's foods unless "حفظ في أكلاتي" is clicked.
- `planned: true` marks a placeholder meal the user hasn't confirmed eating: from a template, "كرر أمس", the "أكلة مخطط لها" button on Today (quick form with `&planned=1`, checkbox `planned`), or the "مخطط لها" checkbox on `#/add`.
  - Shown in grey (`--plan`, `--plan-ink`): a striped grey segment after the eaten part of each progress bar, "مخطط +N" under each macro, and greyed macros on the card.
  - Planned meals don't count in `dayTotals`, so they don't affect goals, the calendar or the streak.
  - "أكلتها" removes the flag.
- Deleting a logged meal waits 5 s (`UNDO_MS`) before the DB delete, so "تراجع" can restore it.

### Category
`{id, ownerId, isPublic, name, sort}`
- 4 main public categories with fixed ids `00000000-0000-4000-8000-00000000000{1..4}` (بروتين، كارب، مشروب، وجبة), `sort` 1–4; same ids in `MAIN_CATEGORIES` (app.js) and the DB seed. They can't be deleted from the UI.
- Admin adds public categories; any user adds private ones (visible only to them). Public foods can only use public categories (trigger `check_food` → `bad_category`).
- Deleting a category leaves its foods uncategorized (`on delete set null`).

### Meal template
`{id, name, items:[log entry without id/planned]}`. Applying one adds its items as planned meals. `DB.saveTemplate(t, isNew)` inserts or updates.

### Weight
`{'YYYY-MM-DD': kg}`, one reading per day (upsert).

### Macro rules
- kcal = 4·protein + 4·carb + 9·fat. A missing field is auto-calculated.
- Colors: protein red, carb green, fat yellow, calories blue.

## Business rules
- **Calendar:** ✓ within the kcal goal, ✗ over, − nothing logged.
- **Streak:** a day keeps the streak if it's logged **and** protein ≥ goal.
  - A day over the kcal goal breaks it **unless** the average of that day plus the next 3 days is ≤ goal (the following days make up for it).
  - A window still pending (day + 3 ≥ today) doesn't break the streak yet.
  - Today never breaks the streak while it's in progress.

## Supabase (project ref `qtleismrdwqysbfrpdig`)

### Tables
- `profiles` (goals, theme, is_admin)
- `foods` (owner_id, is_public, category_id, items jsonb, macros jsonb)
- `categories` (owner_id null for the main 4, is_public, name, sort); only `name, sort` are updatable
- `log_entries` (user_id, day, data jsonb)
- `meal_templates` (user_id, name, items jsonb)
- `weights` (user_id, day, kg), primary key (user_id, day)

`db.js` loads `meal_templates`, `weights` and `categories` as optional, so the site still works before they exist.

### RLS
- **Private** foods are visible only to their owner.
- **Public** foods:
  - are visible to everyone;
  - can only be created, edited or deleted by an admin;
  - can't contain private foods (trigger `check_food`).
- Users can't set `is_admin` themselves.

### Already done
- Schema applied, including `meal_templates`, `weights` and `categories` + `foods.category_id` (2026-12-12, RLS tested).
- Email confirmation disabled.
- Site / redirect URLs set.
- Tested live with 15/15 checks.

### Pending for the owner
- Sign up, then make the account admin in the SQL Editor:
  ```sql
  update public.profiles set is_admin = true
  where id = (select id from auth.users where email = '<email>');
  ```
- Delete the test users `cc-test-a-…@example.com` and `cc-test-b-…@example.com` in Authentication → Users.
- Password-reset emails need custom SMTP before real use (the free tier's limits are tiny).

### Client patterns
- The UI is optimistic. Writes go through `persist(promise)`, which on error shows an Arabic toast and reloads from the DB.

## Testing
- No test suite is committed.
- Verify in a browser (Playwright) by serving the folder over http, not `file://`, because fonts need CORS.
- Check the layout at a 390px phone width in RTL.
- To test without Supabase, serve a copy whose `config.js` has empty values (localStorage mode).
- The desktop app's built-in browser blocks service workers. Test the PWA in Chrome.
- Use `dir="ltr"` for signed numbers (e.g. −1.2) so the sign stays on the left.
