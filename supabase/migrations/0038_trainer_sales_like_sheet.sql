-- Зарплата тренера как в листе «ПРОЕКТЫ»: 20% от оплат месяца идут тренеру
-- текущей группы ученика (если ученик ушёл — тренеру его последней группы).
-- Раньше бралась группа на дату начала абонемента: после перевода ученика
-- прошлые месяцы оставались у старого тренера, а оплаты ушедших не шли никому.
create or replace function private.trainer_sales(p_trainer uuid, p_branch uuid, m0 date, m1 date)
returns numeric language sql stable security definer set search_path = '' as $$
  with cur as (
    select x.student_id, x.group_id, count(*) over (partition by x.student_id) as n
    from (select gm.student_id, gm.group_id,
                 rank() over (partition by gm.student_id order by gm.left_at desc nulls first) as rk
          from public.group_members gm
          join public.groups g on g.id = gm.group_id and g.branch_id = p_branch) x
    where x.rk = 1)
  select coalesce(sum(
    (case when pay.kind = 'refund' then -pay.amount else pay.amount end)
    / cur.n
    / (select count(*) from public.group_trainers gt2 where gt2.group_id = cur.group_id)
  ), 0)
  from public.payments pay
  join public.sales s on s.id = pay.sale_id and s.branch_id = p_branch
  join cur on cur.student_id = s.student_id
  join public.group_trainers gt on gt.group_id = cur.group_id and gt.trainer_id = p_trainer
  where pay.paid_at >= (m0::timestamp at time zone private.tz())
    and pay.paid_at <  (m1::timestamp at time zone private.tz())
$$;
