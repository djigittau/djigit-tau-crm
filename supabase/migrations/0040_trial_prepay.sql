-- Предоплата пробника: деньги до покупки абонемента.
-- Предоплата = платёж (purpose 'trial') с trial_lead_id и без продажи. При покупке абонемента
-- (buy_subscription) такие платежи привязываются к новой продаже и засчитываются в неё.
-- Отказ: возврат предоплаты (refund) + пробник в статус «Отказ» с причиной.
alter table public.payments add column if not exists trial_lead_id uuid references public.trial_leads(id) on delete restrict;
create index if not exists payments_trial_lead_idx on public.payments(trial_lead_id) where trial_lead_id is not null;
alter table public.trial_leads add column if not exists prepaid numeric not null default 0;

-- Возврат без продажи разрешён только для предоплаты пробника.
create or replace function private.guard_payment()
returns trigger language plpgsql security definer set search_path = '' as $$
declare s public.sales; paid numeric; t public.trial_leads;
begin
  if new.kind <> 'refund' then return new; end if;
  if new.sale_id is null and new.trial_lead_id is not null then
    select * into t from public.trial_leads where id = new.trial_lead_id for update;
    if t.id is null or not private.lead_ok(t.branch_id, t.manager_id) then raise exception 'Нет доступа к пробнику' using errcode = '42501'; end if;
    if coalesce(trim(new.comment), '') = '' then raise exception 'Укажите причину возврата'; end if;
    if new.amount > t.prepaid then
      raise exception 'Возврат больше предоплаты: можно вернуть %', replace(to_char(round(t.prepaid), 'FM999,999,999,990'), ',', ' ') || ' ₸';
    end if;
    return new;
  end if;
  if not private.boss(new.branch_id) then raise exception 'Возврат оформляет директор или управляющий филиала'; end if;
  if new.sale_id is null then raise exception 'Возврат оформляется по продаже'; end if;
  if coalesce(trim(new.comment), '') = '' then raise exception 'Укажите причину возврата'; end if;
  select * into s from public.sales where id = new.sale_id for update;
  if s.branch_id <> new.branch_id then raise exception 'Возврат не совпадает с филиалом продажи'; end if;
  select coalesce(sum(case when kind = 'refund' then -amount else amount end), 0) into paid from public.payments where sale_id = new.sale_id;
  if new.amount > paid then
    raise exception 'Возврат больше оплаченного: можно вернуть %', replace(to_char(round(paid), 'FM999,999,999,990'), ',', ' ') || ' ₸';
  end if;
  if new.amount = paid then update public.sales set status = 'cancelled' where id = s.id; end if;
  new.student_id := s.student_id;
  new.parent_id := s.parent_id;
  return new;
end $$;

create or replace function public.trial_prepay(p_trial uuid, p_amount numeric, p_method public.payment_method, p_key text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare t public.trial_leads; r uuid;
begin
  if p_key is not null then
    select id into r from public.payments where idempotency_key = p_key;
    if r is not null then return r; end if;
  end if;
  select * into t from public.trial_leads where id = p_trial for update;
  if t.id is null or not private.lead_ok(t.branch_id, t.manager_id) then raise exception 'Нет доступа к пробнику' using errcode = '42501'; end if;
  if t.branch_id is null then raise exception 'Укажите филиал в пробнике'; end if;
  if t.status in ('bought', 'refused') then raise exception 'Пробник уже закрыт'; end if;
  if p_amount is null or p_amount <= 0 then raise exception 'Сумма предоплаты должна быть больше нуля'; end if;
  insert into public.payments (trial_lead_id, student_id, parent_id, branch_id, kind, purpose, amount, method, received_by, idempotency_key, paid_at, comment)
  values (t.id, t.student_id, t.parent_id, t.branch_id, 'payment', 'trial', p_amount, p_method, auth.uid(), p_key, now(), 'Предоплата за пробник')
  returning id into r;
  update public.trial_leads set prepaid = prepaid + p_amount where id = t.id;
  return r;
end $$;

create or replace function public.trial_refund(p_trial uuid, p_amount numeric, p_reason text, p_method public.payment_method, p_key text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare t public.trial_leads; r uuid;
begin
  if p_key is not null then
    select id into r from public.payments where idempotency_key = p_key;
    if r is not null then return r; end if;
  end if;
  select * into t from public.trial_leads where id = p_trial;
  if t.id is null or not private.lead_ok(t.branch_id, t.manager_id) then raise exception 'Нет доступа к пробнику' using errcode = '42501'; end if;
  if t.status = 'bought' then raise exception 'Абонемент уже куплен — возврат оформляется по продаже'; end if;
  if coalesce(trim(p_reason), '') = '' then raise exception 'Укажите причину отказа'; end if;
  if coalesce(p_amount, 0) > 0 then
    insert into public.payments (trial_lead_id, student_id, parent_id, branch_id, kind, purpose, amount, method, received_by, idempotency_key, paid_at, comment)
    values (t.id, t.student_id, t.parent_id, t.branch_id, 'refund', 'trial', p_amount, p_method, auth.uid(), p_key, now(), trim(p_reason))
    returning id into r;
  end if;
  update public.trial_leads set prepaid = prepaid - coalesce(p_amount, 0), status = 'refused', refusal_reason = trim(p_reason) where id = t.id;
  return r;
end $$;

revoke all on function public.trial_prepay(uuid, numeric, public.payment_method, text) from public, anon;
revoke all on function public.trial_refund(uuid, numeric, text, public.payment_method, text) from public, anon;
grant execute on function public.trial_prepay(uuid, numeric, public.payment_method, text) to authenticated;
grant execute on function public.trial_refund(uuid, numeric, text, public.payment_method, text) to authenticated;

-- Покупка абонемента засчитывает предоплату пробника.
create or replace function public.buy_subscription(p_trial uuid, p_student uuid, p_group uuid, p_title text, p_lessons integer, p_price numeric, p_discount numeric, p_paid numeric, p_method public.payment_method, p_key text, p_valid_from date default null, p_paid_on date default null, p_valid_to date default null)
returns uuid language plpgsql security definer set search_path = '' as $$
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
  if d < private.local_date(now()) - 60 and not private.is_director() then raise exception 'Дата оплаты — не раньше чем 60 дней назад'; end if;
  ts := case when d = private.local_date(now()) then now() else (d + time '12:00') at time zone private.tz() end;
  vt := coalesce(p_valid_to,
                 case when p_valid_from is not null then (date_trunc('month', p_valid_from) + interval '1 month - 1 day')::date end,
                 (vf + interval '1 month' - interval '1 day')::date);
  if vt < vf then raise exception 'Дата окончания абонемента раньше даты начала'; end if;

  if p_trial is not null then
    select * into t from public.trial_leads where id = p_trial for update;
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
  if coalesce(p_paid, 0) < 0 or coalesce(p_paid, 0) + coalesce(t.prepaid, 0) > p_price - coalesce(p_discount, 0) then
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
    -- предоплата (и её частичные возвраты) переходит в продажу
    update public.payments set sale_id = r, student_id = sid, parent_id = s.parent_id where trial_lead_id = p_trial and sale_id is null;
    update public.trial_leads set status = 'bought', student_id = sid, refusal_reason = null, prepaid = 0 where id = p_trial;
  end if;
  return r;
end $$;
