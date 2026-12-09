-- Расшифровка зарплаты тренера за месяц: каждая оплата ученика его групп.
-- Та же логика, что private.trainer_sales (0038): группа = текущая/последняя группа ученика в филиале,
-- оплата делится на число его групп и на число тренеров группы.
-- Видят: сам тренер (свои), директор, управляющий/админ своих филиалов (private.office).
create or replace function public.trainer_salary_detail(p_trainer uuid, p_month date)
returns table(group_id uuid, group_name text, branch_id uuid, branch_name text,
              student_id uuid, student_name text, paid_at timestamptz, amount numeric, share numeric)
language sql stable security definer set search_path = '' as $$
  with cur as (
    select x.student_id, x.group_id, x.branch_id,
           count(*) over (partition by x.student_id, x.branch_id) as n
    from (select gm.student_id, gm.group_id, g.branch_id,
                 rank() over (partition by gm.student_id, g.branch_id order by gm.left_at desc nulls first) as rk
          from public.group_members gm
          join public.groups g on g.id = gm.group_id) x
    where x.rk = 1)
  select g.id, g.name, b.id, b.name, st.id, st.full_name, pay.paid_at,
         (case when pay.kind = 'refund' then -pay.amount else pay.amount end),
         (case when pay.kind = 'refund' then -pay.amount else pay.amount end) / cur.n
           / (select count(*) from public.group_trainers gt2 where gt2.group_id = cur.group_id)
  from public.payments pay
  join public.sales s on s.id = pay.sale_id
  join cur on cur.student_id = s.student_id and cur.branch_id = s.branch_id
  join public.group_trainers gt on gt.group_id = cur.group_id and gt.trainer_id = p_trainer
  join public.groups g on g.id = cur.group_id
  join public.branches b on b.id = g.branch_id
  join public.students st on st.id = s.student_id
  where pay.paid_at >= (date_trunc('month', p_month)::date::timestamp at time zone private.tz())
    and pay.paid_at <  ((date_trunc('month', p_month) + interval '1 month')::date::timestamp at time zone private.tz())
    and (p_trainer = (select auth.uid()) or private.office(s.branch_id))
  order by b.name, g.name, st.full_name, pay.paid_at
$$;
revoke all on function public.trainer_salary_detail(uuid, date) from public, anon;
grant execute on function public.trainer_salary_detail(uuid, date) to authenticated;
