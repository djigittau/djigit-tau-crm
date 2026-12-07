-- DJIGIT TAU CRM · 0029 · Статус пробника «Не пришёл» (no_show).
-- Ставит менеджер в карточке пробника или тренер кнопкой «Не пришёл»; ребёнок может прийти позже — тогда «Пришёл» возвращает статус «Пробное проведено».
-- Смена статуса пишется в историю триггером trial_after, отдельный комментарий «Не пришёл на пробное» больше не нужен.

alter type public.trial_status add value if not exists 'no_show';

create or replace function public.trial_trainer_note(p_trial uuid, p_text text, p_came boolean default null) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not private.trial_mine(p_trial) then raise exception 'Это не ваш пробник' using errcode = '42501'; end if;
  if p_came is null and coalesce(trim(p_text), '') = '' then raise exception 'Напишите комментарий'; end if;
  if p_came is true then
    update public.trial_leads set status = 'attended' where id = p_trial and status in ('new', 'contacted', 'booked', 'thinking', 'no_show');
  elsif p_came is false then
    update public.trial_leads set status = 'no_show' where id = p_trial and status in ('new', 'contacted', 'booked', 'thinking');
  end if;
  if coalesce(trim(p_text), '') <> '' then
    insert into public.trial_events (trial_lead_id, kind, text, author_id) values (p_trial, 'comment', trim(p_text), auth.uid());
  end if;
end $$;
