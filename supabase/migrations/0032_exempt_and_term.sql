-- DJIGIT TAU CRM · 0032 · Разбор «без абонемента» и обязательный срок абонемента.
-- Льгота: ученик занимается без оплаты до даты (pay_exempt_until) с причиной — не считается должником.
-- Каждая новая продажа получает дату окончания: указанную или «начало + месяц − 1 день».

alter table public.students add column pay_exempt_until date, add column pay_exempt_reason text;

drop function public.lesson_unpaid(uuid);
create function public.lesson_unpaid(p_lesson uuid) returns table (student_id uuid)
language sql stable security definer set search_path = '' as $$
  select m.student_id
  from public.lessons l
  join public.group_members m on m.group_id = l.group_id and m.left_at is null
  join public.students st on st.id = m.student_id
  where l.id = p_lesson
    and (private.clients(l.branch_id) or private.trains_group(l.group_id))
    and (st.pay_exempt_until is null or st.pay_exempt_until < private.local_date(l.starts_at))
    and not exists (
      select 1 from public.sales s
      where s.student_id = m.student_id and s.status = 'active'
        and s.valid_from <= private.local_date(l.starts_at)
        and (s.valid_to is null or s.valid_to >= private.local_date(l.starts_at)))
$$;
revoke all on function public.lesson_unpaid(uuid) from public, anon;
grant execute on function public.lesson_unpaid(uuid) to authenticated;

drop function public.buy_subscription(uuid, uuid, uuid, text, int, numeric, numeric, numeric, public.payment_method, text, date, date);

create function public.buy_subscription(
  p_trial uuid, p_student uuid, p_group uuid, p_title text, p_lessons int,
  p_price numeric, p_discount numeric, p_paid numeric, p_method public.payment_method, p_key text,
  p_valid_from date default null, p_paid_on date default null, p_valid_to date default null)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare t public.trial_leads; s public.students; sid uuid := p_student; r uuid;
  d date := coalesce(p_paid_on, private.local_date(now()));
  vf date := coalesce(p_valid_from, coalesce(p_paid_on, private.local_date(now())));
  vt date;
  ts timestamptz;
begin
  if p_key is not null then
    select id into r from public.sales where idempotency_key = p_key;
    if r is not null then return r; end if;
  end if;
  if d > private.local_date(now()) then raise exception 'Дата оплаты не может быть в будущем'; end if;
  if d < private.local_date(now()) - 60 then raise exception 'Дата оплаты — не раньше чем 60 дней назад'; end if;
  ts := case when d = private.local_date(now()) then now() else (d + time '12:00') at time zone private.tz() end;
  vt := coalesce(p_valid_to,
                 case when p_valid_from is not null then (date_trunc('month', p_valid_from) + interval '1 month - 1 day')::date end,
                 (vf + interval '1 month' - interval '1 day')::date);
  if vt < vf then raise exception 'Дата окончания абонемента раньше даты начала'; end if;

  if p_trial is not null then
    select * into t from public.trial_leads where id = p_trial;
    if t.id is null or not private.can_trial(t.branch_id) then raise exception 'Нет доступа к пробнику' using errcode = '42501'; end if;
    if t.branch_id is null then raise exception 'Укажите филиал в пробнике'; end if;
    sid := coalesce(sid, t.student_id);
    if sid is null then
      insert into public.students (full_name, birth_date, parent_id, branch_id, dance_type_id)
      values (t.child_name, t.child_birth_date, t.parent_id, t.branch_id, t.dance_type_id) returning id into sid;
    end if;
  end if;

  select * into s from public.students where id = sid;
  if s.id is null or not private.clients(s.branch_id) then raise exception 'Нет доступа к ученику' using errcode = '42501'; end if;
  if coalesce(trim(p_title), '') = '' then raise exception 'Укажите название абонемента'; end if;
  if p_lessons is not null and p_lessons <= 0 then raise exception 'Количество занятий должно быть больше нуля'; end if;
  if p_price is null or p_price < 0 or coalesce(p_discount, 0) < 0 or coalesce(p_discount, 0) > p_price then
    raise exception 'Проверьте цену и скидку';
  end if;
  if coalesce(p_paid, 0) < 0 or coalesce(p_paid, 0) > p_price - coalesce(p_discount, 0) then
    raise exception 'Оплата больше суммы к оплате';
  end if;

  if p_group is not null then perform public.move_student_group(sid, p_group); end if;

  insert into public.sales (student_id, parent_id, branch_id, trial_lead_id, manager_id, dance_type_id,
                            title, lessons_total, price, discount, idempotency_key, valid_from, valid_to, created_at)
  values (sid, s.parent_id, s.branch_id, p_trial,
          case when private.my_role() = 'sales' then auth.uid() else coalesce(t.manager_id, auth.uid()) end,
          s.dance_type_id, trim(p_title), p_lessons, p_price, coalesce(p_discount, 0), p_key, vf, vt, ts)
  returning id into r;

  if coalesce(p_paid, 0) > 0 then
    insert into public.payments (sale_id, student_id, parent_id, branch_id, amount, method, received_by, idempotency_key, paid_at)
    values (r, sid, s.parent_id, s.branch_id, p_paid, p_method, auth.uid(), p_key, ts);
  end if;

  if p_trial is not null then
    update public.trial_leads set status = 'bought', student_id = sid, refusal_reason = null where id = p_trial;
  end if;
  return r;
end $$;

revoke all on function public.buy_subscription(uuid, uuid, uuid, text, int, numeric, numeric, numeric, public.payment_method, text, date, date, date) from public, anon;
grant execute on function public.buy_subscription(uuid, uuid, uuid, text, int, numeric, numeric, numeric, public.payment_method, text, date, date, date) to authenticated;
