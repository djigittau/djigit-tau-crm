-- Возврат предоплаты пробника одобряет руководитель (директор, управляющий, администратор — private.boss).
-- Отдел продаж оформляет запрос: refund_request/refund_note. Руководитель одобряет — деньги возвращаются,
-- пробник уходит в «Отказ». Отказ без возврата денег (сумма 0) может закрыть и продавец.
alter table public.trial_leads add column if not exists refund_request numeric;
alter table public.trial_leads add column if not exists refund_note text;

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
  if coalesce(p_amount, 0) > t.prepaid then
    raise exception 'Возврат больше предоплаты: можно вернуть %', replace(to_char(round(t.prepaid), 'FM999,999,999,990'), ',', ' ') || ' ₸';
  end if;
  if coalesce(p_amount, 0) > 0 and not private.boss(t.branch_id) then
    -- продавец: только запрос, деньги и статус не трогаем
    update public.trial_leads set refund_request = p_amount, refund_note = trim(p_reason) where id = t.id;
    return null;
  end if;
  if coalesce(p_amount, 0) > 0 then
    insert into public.payments (trial_lead_id, student_id, parent_id, branch_id, kind, purpose, amount, method, received_by, idempotency_key, paid_at, comment)
    values (t.id, t.student_id, t.parent_id, t.branch_id, 'refund', 'trial', p_amount, p_method, auth.uid(), p_key, now(), trim(p_reason))
    returning id into r;
  end if;
  update public.trial_leads set prepaid = prepaid - coalesce(p_amount, 0), status = 'refused', refusal_reason = trim(p_reason),
    refund_request = null, refund_note = null where id = t.id;
  return r;
end $$;

-- Возврат без продажи (предоплата пробника) — только руководитель филиала.
create or replace function private.guard_payment()
returns trigger language plpgsql security definer set search_path = '' as $$
declare s public.sales; paid numeric; t public.trial_leads;
begin
  if new.kind <> 'refund' then return new; end if;
  if new.sale_id is null and new.trial_lead_id is not null then
    select * into t from public.trial_leads where id = new.trial_lead_id for update;
    if t.id is null or not private.boss(t.branch_id) then raise exception 'Возврат одобряет администратор или управляющий филиала' using errcode = '42501'; end if;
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
