-- DJIGIT TAU CRM · 0034 · Ускорение: права в RLS считаются один раз на запрос, а не на каждую строку.
-- Раньше политики вызывали private.office(branch_id) / clients / trains_group для каждой строки — каждый вызов
-- снова читал profiles и employee_branches. Теперь списки «мои филиалы / мои группы / мои ученики» считаются
-- один раз (initplan через `(select ...)`), а строка проверяется через `= any(...)`. Кто что видит — не меняется.
-- Расчёт зарплаты: фильтры по месяцу переписаны на диапазон времени, чтобы работали индексы.

-- 1. Кэшируемые списки прав (для директора — все филиалы).
create function private.my_branch_ids() returns uuid[]
language sql stable security definer set search_path = '' as $$
  select case
    when private.is_director() then (select coalesce(array_agg(id), '{}') from public.branches)
    when private.my_role() is not null then
      (select coalesce(array_agg(branch_id), '{}') from public.employee_branches where profile_id = auth.uid())
    else '{}'::uuid[] end
$$;

create function private.office_ids() returns uuid[]
language sql stable security definer set search_path = '' as $$
  select case when private.role_in('{director,manager,admin}') then private.my_branch_ids() else '{}'::uuid[] end
$$;

create function private.client_ids() returns uuid[]
language sql stable security definer set search_path = '' as $$
  select case when private.role_in('{director,manager,admin,sales}') then private.my_branch_ids() else '{}'::uuid[] end
$$;

create function private.my_group_ids() returns uuid[]
language sql stable security definer set search_path = '' as $$
  select case when private.my_role() = 'trainer' then
    (select coalesce(array_agg(group_id), '{}') from public.group_trainers where trainer_id = auth.uid())
  else '{}'::uuid[] end
$$;

create function private.my_student_ids() returns uuid[]
language sql stable security definer set search_path = '' as $$
  select case when private.my_role() = 'trainer' then
    (select coalesce(array_agg(distinct m.student_id), '{}') from public.group_members m
      join public.group_trainers t on t.group_id = m.group_id
      where m.left_at is null and t.trainer_id = auth.uid())
  else '{}'::uuid[] end
$$;

revoke all on function private.my_branch_ids(), private.office_ids(), private.client_ids(),
  private.my_group_ids(), private.my_student_ids() from public, anon;
grant execute on function private.my_branch_ids(), private.office_ids(), private.client_ids(),
  private.my_group_ids(), private.my_student_ids() to authenticated;

-- 2. Политики чтения: та же логика, что была, но с кэшированными списками.
-- office(b)  = (select private.is_director()) or b = any((select private.office_ids())::uuid[])
-- clients(b) = (select private.is_director()) or b = any((select private.client_ids())::uuid[])

alter policy payments_select on public.payments using (
  (select private.is_director()) or branch_id = any((select private.office_ids())::uuid[])
  or ((select private.my_role()) = 'sales' and branch_id = any((select private.my_branch_ids())::uuid[])
      and exists (select 1 from public.sales s where s.id = payments.sale_id and s.manager_id = (select auth.uid()))));

alter policy sales_select on public.sales using (
  (select private.is_director()) or branch_id = any((select private.office_ids())::uuid[])
  or ((select private.my_role()) = 'sales' and manager_id = (select auth.uid())
      and branch_id = any((select private.my_branch_ids())::uuid[])));

alter policy students_select on public.students using (
  (select private.is_director()) or branch_id = any((select private.client_ids())::uuid[])
  or id = any((select private.my_student_ids())::uuid[]));

alter policy parents_select on public.parents using (
  (select private.is_director()) or branch_id = any((select private.client_ids())::uuid[])
  or exists (select 1 from public.students s
             where s.parent_id = parents.id and s.branch_id = any((select private.client_ids())::uuid[])));

alter policy groups_select on public.groups using (
  (select private.is_director()) or branch_id = any((select private.client_ids())::uuid[])
  or id = any((select private.my_group_ids())::uuid[]));

alter policy lessons_select on public.lessons using (
  (select private.is_director()) or branch_id = any((select private.client_ids())::uuid[])
  or group_id = any((select private.my_group_ids())::uuid[]));

alter policy group_members_select on public.group_members using (
  (select private.is_director()) or group_id = any((select private.my_group_ids())::uuid[])
  or exists (select 1 from public.groups g
             where g.id = group_members.group_id and g.branch_id = any((select private.client_ids())::uuid[])));

alter policy group_slots_select on public.group_slots using (
  (select private.is_director()) or group_id = any((select private.my_group_ids())::uuid[])
  or exists (select 1 from public.groups g
             where g.id = group_slots.group_id and g.branch_id = any((select private.client_ids())::uuid[])));

alter policy group_trainers_select on public.group_trainers using (
  (select private.is_director()) or trainer_id = (select auth.uid())
  or exists (select 1 from public.groups g
             where g.id = group_trainers.group_id and g.branch_id = any((select private.client_ids())::uuid[])));

alter policy attendance_select on public.attendance using (
  (select private.is_director())
  or exists (select 1 from public.lessons l where l.id = attendance.lesson_id
             and (l.branch_id = any((select private.client_ids())::uuid[]) or l.group_id = any((select private.my_group_ids())::uuid[]))));

-- Пробник: lead_ok = can_trial(филиал) и (не отдел продаж или свой менеджер).
alter policy trial_leads_select on public.trial_leads using (
  ((select private.is_director())
   or (branch_id is null and (select private.role_in('{director,manager,admin,sales}')))
   or branch_id = any((select private.client_ids())::uuid[]))
  and ((select private.my_role()) is distinct from 'sales' or manager_id = (select auth.uid())));

-- События и сообщения пробника видны тем, кому виден сам пробник (через политику trial_leads).
alter policy trial_events_select on public.trial_events using (
  exists (select 1 from public.trial_leads t where t.id = trial_events.trial_lead_id));

alter policy wa_messages_select on public.wa_messages using (
  trial_lead_id is not null and exists (select 1 from public.trial_leads t where t.id = wa_messages.trial_lead_id));

alter policy branches_select on public.branches using (id = any((select private.my_branch_ids())::uuid[]));

alter policy profiles_select on public.profiles using (
  id = (select auth.uid()) or (select private.is_director())
  or ((select private.my_role()) is not null and exists (
       select 1 from public.employee_branches a
       where a.profile_id = profiles.id and a.branch_id = any((select private.my_branch_ids())::uuid[]))));

alter policy employee_branches_select on public.employee_branches using (
  profile_id = (select auth.uid()) or (select private.is_director()) or branch_id = any((select private.office_ids())::uuid[]));

alter policy shifts_select on public.shifts using (
  profile_id = (select auth.uid()) or (select private.is_director()) or branch_id = any((select private.office_ids())::uuid[]));
alter policy fines_select on public.fines using (
  profile_id = (select auth.uid()) or (select private.is_director()) or branch_id = any((select private.office_ids())::uuid[]));
alter policy bonuses_select on public.bonuses using (
  profile_id = (select auth.uid()) or (select private.is_director()) or branch_id = any((select private.office_ids())::uuid[]));
alter policy salary_accruals_select on public.salary_accruals using (
  profile_id = (select auth.uid()) or (select private.is_director()) or branch_id = any((select private.office_ids())::uuid[]));
alter policy salary_payments_select on public.salary_payments using (
  profile_id = (select auth.uid()) or (select private.is_director()) or branch_id = any((select private.office_ids())::uuid[]));
alter policy expenses_select on public.expenses using (
  (select private.is_director()) or branch_id = any((select private.office_ids())::uuid[]));

-- Политики «for all» (запись) Postgres проверяет и при чтении — их тоже переводим на кэшированные списки.
alter policy groups_write on public.groups
  using ((select private.is_director()) or branch_id = any((select private.office_ids())::uuid[]))
  with check ((select private.is_director()) or branch_id = any((select private.office_ids())::uuid[]));
alter policy lessons_write on public.lessons
  using ((select private.is_director()) or branch_id = any((select private.office_ids())::uuid[]))
  with check ((select private.is_director()) or branch_id = any((select private.office_ids())::uuid[]));
alter policy group_members_write on public.group_members
  using ((select private.is_director()) or exists (select 1 from public.groups g
    where g.id = group_members.group_id and g.branch_id = any((select private.client_ids())::uuid[])))
  with check ((select private.is_director()) or exists (select 1 from public.groups g
    where g.id = group_members.group_id and g.branch_id = any((select private.client_ids())::uuid[])));
alter policy group_slots_write on public.group_slots
  using ((select private.is_director()) or exists (select 1 from public.groups g
    where g.id = group_slots.group_id and g.branch_id = any((select private.office_ids())::uuid[])))
  with check ((select private.is_director()) or exists (select 1 from public.groups g
    where g.id = group_slots.group_id and g.branch_id = any((select private.office_ids())::uuid[])));
alter policy group_trainers_write on public.group_trainers
  using ((select private.is_director()) or exists (select 1 from public.groups g
    where g.id = group_trainers.group_id and g.branch_id = any((select private.office_ids())::uuid[])))
  with check ((select private.is_director()) or exists (select 1 from public.groups g
    where g.id = group_trainers.group_id and g.branch_id = any((select private.office_ids())::uuid[])));
alter policy branches_write on public.branches
  using ((select private.is_director())) with check ((select private.is_director()));
alter policy employee_branches_write on public.employee_branches
  using ((select private.is_director())) with check ((select private.is_director()));
alter policy crm_settings_write on public.crm_settings
  using ((select private.is_director())) with check ((select private.is_director()));
alter policy dance_types_write on public.dance_types
  using ((select private.role_in('{director,manager,admin}'))) with check ((select private.role_in('{director,manager,admin}')));

-- 3. Зарплата: месяц по Алматы как диапазон времени (индексы lessons/payments по времени).
create or replace function private.trainer_sales(p_trainer uuid, p_branch uuid, m0 date, m1 date)
returns numeric
language sql stable security definer set search_path = '' as $$
  select coalesce(sum(
    (case when pay.kind = 'refund' then -pay.amount else pay.amount end)
    / (select count(*) from public.group_members gm2 join public.groups g2 on g2.id = gm2.group_id
        where gm2.student_id = s.student_id and g2.branch_id = s.branch_id
          and gm2.joined_at <= s.valid_from and (gm2.left_at is null or gm2.left_at > s.valid_from))
    / (select count(*) from public.group_trainers gt2 where gt2.group_id = gm.group_id)
  ), 0)
  from public.payments pay
  join public.sales s on s.id = pay.sale_id
  join public.group_members gm on gm.student_id = s.student_id
    and gm.joined_at <= s.valid_from and (gm.left_at is null or gm.left_at > s.valid_from)
  join public.groups g on g.id = gm.group_id and g.branch_id = s.branch_id
  join public.group_trainers gt on gt.group_id = gm.group_id and gt.trainer_id = p_trainer
  where s.branch_id = p_branch
    and pay.paid_at >= (m0::timestamp at time zone private.tz())
    and pay.paid_at <  (m1::timestamp at time zone private.tz())
$$;

create or replace function public.salary_preview(p_period date, p_branch uuid)
returns table (profile_id uuid, full_name text, role public.app_role, base_amount numeric, lessons_count integer,
               lesson_rate numeric, sales_amount numeric, percent numeric, bonus_amount numeric, fine_amount numeric, total numeric)
language sql stable security definer set search_path = '' as $$
  with per as (
    select date_trunc('month', p_period)::date as m0, (date_trunc('month', p_period) + interval '1 month')::date as m1),
  def as (
    select coalesce((select (value #>> '{}')::numeric from public.crm_settings where key = 'trainer_percent'), 0) as v),
  x as (
    select p.id, p.full_name, p.role,
      case when p.role = 'trainer' then 0 else eb.base_salary end as base,
      (select count(*)::int from public.lessons l
        where l.trainer_id = p.id and l.branch_id = p_branch and l.status in ('scheduled','completed')
          and l.starts_at >= (per.m0::timestamp at time zone private.tz())
          and l.starts_at <  (per.m1::timestamp at time zone private.tz())) as lc,
      case when p.role = 'trainer' then round(private.trainer_sales(p.id, p_branch, per.m0, per.m1), 2) else 0 end as sales,
      case when p.role = 'trainer' then coalesce(p.salary_percent, def.v) else 0 end as pct,
      (select coalesce(sum(amount), 0) from public.bonuses b
        where b.profile_id = p.id and b.branch_id = p_branch and b.given_on >= per.m0 and b.given_on < per.m1) as bonus,
      (select coalesce(sum(amount), 0) from public.fines f
        where f.profile_id = p.id and f.branch_id = p_branch and f.fined_on >= per.m0 and f.fined_on < per.m1) as fine
    from public.employee_branches eb join public.profiles p on p.id = eb.profile_id, per, def
    where eb.branch_id = p_branch and private.office(p_branch))
  select id, full_name, role, base, lc, 0::numeric, sales, pct, bonus, fine, base + round(sales * pct / 100, 2) + bonus - fine from x
$$;

-- 4. Индексы на внешние ключи, по которым идут выборки.
create index if not exists sales_trial_lead_idx    on public.sales (trial_lead_id);
create index if not exists sales_parent_idx        on public.sales (parent_id);
create index if not exists payments_parent_idx     on public.payments (parent_id);
create index if not exists trial_leads_parent_idx  on public.trial_leads (parent_id);
create index if not exists trial_leads_student_idx on public.trial_leads (student_id);
create index if not exists trial_leads_group_idx   on public.trial_leads (group_id);
create index if not exists trial_events_author_idx on public.trial_events (author_id);
