-- DJIGIT TAU CRM · 0028 · «Продление абонемента» для закреплённых клиентов (страница «Напоминания»).
-- Отдел продаж не видит продажи чужих менеджеров (sales_select), поэтому даты окончания отдаёт функция:
-- только дата окончания и контакты, без цен. Менеджер продаж видит своих закреплённых клиентов,
-- директор/управляющий/администратор — закреплённых в своих филиалах.
-- Окно: абонемент кончается в ближайшие 7 дней или кончился за последние 14.

create function public.renewals()
returns table (student_id uuid, full_name text, parent_name text, phone text, branch text, valid_to date)
language sql stable security definer set search_path = '' as $$
  select st.id, st.full_name, pa.full_name, pa.phone, b.name, e.valid_to
  from public.students st
  cross join lateral (
    select max(s.valid_to) as valid_to from public.sales s
    where s.student_id = st.id and s.status = 'active' and s.valid_to is not null) e
  left join public.parents pa on pa.id = st.parent_id
  left join public.branches b on b.id = st.branch_id
  where st.status = 'active' and st.sales_manager_id is not null
    and e.valid_to between private.local_date(now()) - 14 and private.local_date(now()) + 7
    and (
      (private.my_role() = 'sales' and st.sales_manager_id = auth.uid())
      or private.office(st.branch_id))
  order by e.valid_to, st.full_name
$$;

revoke all on function public.renewals() from public, anon;
grant execute on function public.renewals() to authenticated;
