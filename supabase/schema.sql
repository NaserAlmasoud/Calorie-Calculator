-- =========================================================
--  حاسبة السعرات — مخطط قاعدة البيانات على Supabase
--  شغّل هذا الملف مرة واحدة من: Supabase → SQL Editor → New query
--  (آمن لإعادة التشغيل: يستخدم if not exists و create or replace)
-- =========================================================

-- ---------- الملف الشخصي: الأهداف والمظهر وصلاحية المشرف ----------

create table if not exists public.profiles (
  id         uuid primary key references auth.users (id) on delete cascade,
  goals      jsonb not null default '{"kcal":2000,"protein":150,"carb":250,"fat":65}'::jsonb
             check (jsonb_typeof(goals) = 'object'),
  theme      text not null default 'system' check (theme in ('system', 'light', 'dark')),
  is_admin   boolean not null default false,
  created_at timestamptz not null default now()
);

-- ---------- الأكلات: عامة (يضيفها المشرف) أو خاصة بصاحبها ----------

create table if not exists public.foods (
  id         uuid primary key default gen_random_uuid(),
  owner_id   uuid not null default auth.uid() references auth.users (id) on delete cascade,
  is_public  boolean not null default false,
  name       text not null check (char_length(btrim(name)) between 1 and 120),
  qty        numeric not null check (qty > 0),
  unit       text not null check (unit in ('غ', 'مل', 'حبة', 'حصة')),
  macros     jsonb not null check (jsonb_typeof(macros) = 'object'),
  -- المكونات: [{foodId, name, unit, amount, macros}] — نسخة من قيم كل مكون
  items      jsonb not null default '[]'::jsonb check (jsonb_typeof(items) = 'array'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists foods_owner_idx  on public.foods (owner_id);
create index if not exists foods_public_idx on public.foods (is_public) where is_public;

-- ---------- أقسام الأكلات: عامة (يضيفها المشرف) أو خاصة بصاحبها ----------

create table if not exists public.categories (
  id         uuid primary key default gen_random_uuid(),
  -- الأقسام الرئيسية الأربعة بلا مالك
  owner_id   uuid default auth.uid() references auth.users (id) on delete cascade,
  is_public  boolean not null default false,
  name       text not null check (char_length(btrim(name)) between 1 and 40),
  sort       int not null default 100,
  created_at timestamptz not null default now(),
  check (is_public or owner_id is not null)
);

insert into public.categories (id, owner_id, is_public, name, sort) values
  ('00000000-0000-4000-8000-000000000001', null, true, 'بروتين', 1),
  ('00000000-0000-4000-8000-000000000002', null, true, 'كارب',   2),
  ('00000000-0000-4000-8000-000000000003', null, true, 'مشروب',  3),
  ('00000000-0000-4000-8000-000000000004', null, true, 'وجبة',   4)
on conflict (id) do nothing;

alter table public.foods
  add column if not exists category_id uuid references public.categories (id) on delete set null;
create index if not exists foods_category_idx on public.foods (category_id);

-- ---------- السجل اليومي: نسخة مستقلة من الأكلة وقت تسجيلها ----------

create table if not exists public.log_entries (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  day        date not null,
  -- {foodId|null, name, unit, amount, base, items, macros}
  data       jsonb not null check (jsonb_typeof(data) = 'object'),
  created_at timestamptz not null default now()
);

create index if not exists log_entries_user_day_idx on public.log_entries (user_id, day);

-- ---------- قوالب الوجبات: مجموعة أكلات تُضاف ليوم كاملة كـ«مخطط لها» ----------

create table if not exists public.meal_templates (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name       text not null check (char_length(btrim(name)) between 1 and 80),
  -- [{foodId|null, name, unit, amount, base, items, macros}] — نفس شكل السجل بدون id
  items      jsonb not null default '[]'::jsonb check (jsonb_typeof(items) = 'array'),
  created_at timestamptz not null default now()
);

create index if not exists meal_templates_user_idx on public.meal_templates (user_id);

-- ---------- الوزن: قراءة واحدة لكل يوم ----------

create table if not exists public.weights (
  user_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  day        date not null,
  kg         numeric not null check (kg >= 20 and kg <= 400),
  created_at timestamptz not null default now(),
  primary key (user_id, day)
);

-- =========================================================
--  دوال مساعدة
-- =========================================================

-- هل المستخدم الحالي مشرف؟ (security definer لتجنب الدوران في سياسات profiles)
create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select p.is_admin from public.profiles p where p.id = auth.uid()), false);
$$;

-- إنشاء ملف شخصي تلقائياً عند تسجيل مستخدم جديد
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id) values (new.id) on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- قواعد سلامة الأكلات العامة:
--  - الأكلة العامة لا تحتوي مكوناً خاصاً (حتى تبقى مكوناتها ظاهرة للجميع)
--  - لا تتحول أكلة عامة إلى خاصة ما دامت مكوناً في أكلة عامة أخرى
--  - تحديث updated_at
create or replace function public.check_food()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  new.updated_at := now();

  if new.is_public and exists (
    select 1
    from jsonb_array_elements(new.items) as item
    join public.foods f on f.id::text = item ->> 'foodId'
    where not f.is_public
  ) then
    raise exception 'public_food_private_item'
      using hint = 'الأكلة العامة لا يمكن أن تحتوي مكوناً خاصاً';
  end if;

  if tg_op = 'UPDATE' and old.is_public and not new.is_public and exists (
    select 1
    from public.foods f, jsonb_array_elements(f.items) as item
    where f.is_public and f.id <> new.id and item ->> 'foodId' = new.id::text
  ) then
    raise exception 'public_food_in_use'
      using hint = 'هذه الأكلة مكون في أكلة عامة أخرى';
  end if;

  -- القسم: عام، أو خاص بصاحب الأكلة (والأكلة العامة في قسم عام فقط)
  if new.category_id is not null and not exists (
    select 1 from public.categories c
    where c.id = new.category_id
      and (c.is_public or (not new.is_public and c.owner_id = new.owner_id))
  ) then
    raise exception 'bad_category'
      using hint = 'القسم غير متاح لهذه الأكلة';
  end if;

  return new;
end;
$$;

drop trigger if exists foods_check on public.foods;
create trigger foods_check
  before insert or update on public.foods
  for each row execute function public.check_food();

-- =========================================================
--  الصلاحيات و Row Level Security
-- =========================================================

alter table public.profiles    enable row level security;
alter table public.foods       enable row level security;
alter table public.log_entries enable row level security;
alter table public.meal_templates enable row level security;
alter table public.weights     enable row level security;
alter table public.categories  enable row level security;

-- الزوار غير المسجلين لا يصلون لأي شيء
revoke all on public.profiles, public.foods, public.log_entries, public.meal_templates, public.weights, public.categories from anon;

-- الأقسام: لا يتغير كونها عامة أو مالكها بعد إنشائها
revoke update on public.categories from authenticated;
grant select, insert, delete on public.categories to authenticated;
grant update (name, sort) on public.categories to authenticated;

-- المستخدم يعدّل أهدافه ومظهره فقط — لا يستطيع منح نفسه صلاحية المشرف
revoke insert, update on public.profiles from authenticated;
grant select on public.profiles to authenticated;
grant insert (id, goals, theme) on public.profiles to authenticated;  -- احتياط لو أُنشئ الحساب قبل تشغيل هذا الملف
grant update (goals, theme) on public.profiles to authenticated;
grant select, insert, update, delete on public.foods, public.log_entries, public.meal_templates, public.weights to authenticated;

-- ---------- profiles ----------
drop policy if exists "profiles: read own" on public.profiles;
create policy "profiles: read own" on public.profiles
  for select to authenticated
  using (id = (select auth.uid()));

drop policy if exists "profiles: insert own" on public.profiles;
create policy "profiles: insert own" on public.profiles
  for insert to authenticated
  with check (id = (select auth.uid()));

drop policy if exists "profiles: update own" on public.profiles;
create policy "profiles: update own" on public.profiles
  for update to authenticated
  using (id = (select auth.uid()))
  with check (id = (select auth.uid()));

-- ---------- foods ----------
drop policy if exists "foods: read public or own" on public.foods;
create policy "foods: read public or own" on public.foods
  for select to authenticated
  using (is_public or owner_id = (select auth.uid()));

drop policy if exists "foods: insert" on public.foods;
create policy "foods: insert" on public.foods
  for insert to authenticated
  with check (
    owner_id = (select auth.uid())
    and (not is_public or (select public.is_admin()))
  );

drop policy if exists "foods: update" on public.foods;
create policy "foods: update" on public.foods
  for update to authenticated
  using (
    (not is_public and owner_id = (select auth.uid()))
    or (is_public and (select public.is_admin()))
  )
  with check (
    (not is_public and owner_id = (select auth.uid()))
    or (is_public and (select public.is_admin()))
  );

drop policy if exists "foods: delete" on public.foods;
create policy "foods: delete" on public.foods
  for delete to authenticated
  using (
    (not is_public and owner_id = (select auth.uid()))
    or (is_public and (select public.is_admin()))
  );

-- ---------- categories ----------
drop policy if exists "categories: read public or own" on public.categories;
create policy "categories: read public or own" on public.categories
  for select to authenticated
  using (is_public or owner_id = (select auth.uid()));

drop policy if exists "categories: insert" on public.categories;
create policy "categories: insert" on public.categories
  for insert to authenticated
  with check (
    owner_id = (select auth.uid())
    and (not is_public or (select public.is_admin()))
  );

drop policy if exists "categories: update" on public.categories;
create policy "categories: update" on public.categories
  for update to authenticated
  using (
    (not is_public and owner_id = (select auth.uid()))
    or (is_public and (select public.is_admin()))
  );

drop policy if exists "categories: delete" on public.categories;
create policy "categories: delete" on public.categories
  for delete to authenticated
  using (
    (not is_public and owner_id = (select auth.uid()))
    or (is_public and (select public.is_admin()))
  );

-- ---------- log_entries ----------
drop policy if exists "log: own only" on public.log_entries;
create policy "log: own only" on public.log_entries
  for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

-- ---------- meal_templates ----------
drop policy if exists "templates: own only" on public.meal_templates;
create policy "templates: own only" on public.meal_templates
  for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

-- ---------- weights ----------
drop policy if exists "weights: own only" on public.weights;
create policy "weights: own only" on public.weights
  for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

-- =========================================================
--  لجعل حسابك مشرفاً (بعد إنشاء الحساب من الموقع) شغّل:
--    update public.profiles set is_admin = true
--    where id = (select id from auth.users where email = 'you@example.com');
-- =========================================================
