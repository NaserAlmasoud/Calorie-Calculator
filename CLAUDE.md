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
| `index.html` | Shell (`lang="ar" dir="rtl"`). Loads `config.js`, `db.js` and `app.js` with `defer`. |
| `theme.css`, `fonts/` | Owner's personal theme (from the `NaserAlmasoud/Personal-Theme` repo). Thmanyah fonts, light/dark via `data-theme`. Don't edit it here. |
| `styles.css` | App styles. Its last section ("النمط الناعم") overrides the theme's colors with the soft pastel look, light and dark. |
| `manifest.webmanifest`, `sw.js`, `icons/` | PWA. The service worker is network-first for site files and cache-first for `fonts/`, `vendor/`, `icons/`. Bump `CACHE` in `sw.js` when the shell list changes. |
| `app.js` | Views, hash router, calculations, auth pages |
| `db.js` | Data layer. Uses Supabase when `config.js` is filled, otherwise localStorage (`calorie-calculator-v2`, with v1 migration). |
| `config.js` | Supabase URL + **anon** key (public by design; RLS protects data) |
| `supabase/schema.sql` | Tables, triggers, grants, RLS. Re-runnable. |
| `vendor/supabase-js-2.45.4.min.js` | Vendored UMD build (MIT), lazy-loaded |

## Routes (hash)
- `#/` Home
- `#/today[/YYYY-MM-DD]`
- `#/food[/id]?d=draftKey&date=&temp=quick|combine`
- `#/calendar` (includes the last-7-days summary)
- `#/weight`
- `#/settings`
- `#/login`, `#/signup`, `#/forgot`, `#/reset`

Auth uses the PKCE flow, so redirects come back as `?code=` and don't clash with the hash router. Password recovery returns with `?recovery=1`, which maps to `#/reset`.

## Data model

### Food
`{id (uuid), ownerId, isPublic, name, qty, unit, items:[{foodId,name,unit,amount,macros}], macros}`
- Macros are for `qty`. Units: غ / مل / حبة / حصة.
- Foods can contain other foods, nested to any depth.
  - `containsFood` prevents cycles.
  - `recomputeFoods()` recalculates composites and returns the changed editable foods so they can be saved.

### Log entry
`{id, v:2, foodId|null, name, unit, amount, base:{amount,macros}, items(with base), macros}`
- An entry is an independent snapshot, so later edits to the food don't change past days.
- `foodId: null` marks a **today-only** food:
  - "أكلة لليوم فقط" (quick) or "تجميع أكلات" (combine).
  - It isn't saved to the user's foods unless "حفظ في أكلاتي" is clicked.
- `planned: true` marks a meal added from a template or "كرر أمس" that the user hasn't confirmed eating.
  - Planned meals don't count in `dayTotals`, so they don't affect goals, the calendar or the streak.
  - "أكلتها" removes the flag.
- Deleting a logged meal waits 5 s (`UNDO_MS`) before the DB delete, so "تراجع" can restore it.

### Meal template
`{id, name, items:[log entry without id/planned]}`. Applying one adds its items as planned meals.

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
- `foods` (owner_id, is_public, items jsonb, macros jsonb)
- `log_entries` (user_id, day, data jsonb)
- `meal_templates` (user_id, name, items jsonb)
- `weights` (user_id, day, kg), primary key (user_id, day)

`db.js` loads `meal_templates` and `weights` as optional, so the site still works before they exist.

### RLS
- **Private** foods are visible only to their owner.
- **Public** foods:
  - are visible to everyone;
  - can only be created, edited or deleted by an admin;
  - can't contain private foods (trigger `check_food`).
- Users can't set `is_admin` themselves.

### Already done
- Schema applied.
- Email confirmation disabled.
- Site / redirect URLs set.
- Tested live with 15/15 checks.

### Pending for the owner
- Re-run `supabase/schema.sql` in the SQL Editor to create `meal_templates` and `weights`. Until then, saving templates or weights fails with a toast.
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
- `theme.css` sets `direction: rtl` on every `:lang(ar)` element. `styles.css` restores `[dir="ltr"]`, so use `dir="ltr"` for signed numbers.
