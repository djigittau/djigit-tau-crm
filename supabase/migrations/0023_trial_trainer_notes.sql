-- DJIGIT TAU CRM · 0023 · Тренер отмечает пробник («пришёл / не пришёл») и пишет комментарии;
-- комментарии отдела продаж, тренера и администратора видны всем троим в истории пробника.

-- Тренер этого пробника: закреплён за ним или (если тренер не указан) ведёт группу пробника.
create function private.trial_mine(p_trial uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select private.my_role() = 'trainer' and exists (
    select 1 from public.trial_leads t where t.id = p_trial and (t.trainer_id = auth.uid()
      or (t.trainer_id is null and exists (select 1 from public.group_trainers gt where gt.group_id = t.group_id and gt.trainer_id = auth.uid()))))
$$;

-- Отметка и комментарий тренера. p_came: true — пришёл (статус «Был на пробном»), false — не пришёл (запись в истории), null — только комментарий.
create function public.trial_trainer_note(p_trial uuid, p_text text, p_came boolean default null) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not private.trial_mine(p_trial) then raise exception 'Это не ваш пробник' using errcode = '42501'; end if;
  if p_came is null and coalesce(trim(p_text), '') = '' then raise exception 'Напишите комментарий'; end if;
  if p_came is true then
    update public.trial_leads set status = 'attended' where id = p_trial and status in ('new', 'contacted', 'booked', 'thinking');
  elsif p_came is false then
    insert into public.trial_events (trial_lead_id, kind, text, author_id) values (p_trial, 'comment', 'Не пришёл на пробное', auth.uid());
  end if;
  if coalesce(trim(p_text), '') <> '' then
    insert into public.trial_events (trial_lead_id, kind, text, author_id) values (p_trial, 'comment', trim(p_text), auth.uid());
  end if;
end $$;

-- История пробника (статусы и комментарии) с автором и его ролью — тренеру пробника и тем, кто работает с пробниками.
create function public.trial_comments(p_trial uuid)
returns table (created_at timestamptz, kind text, text text, from_status public.trial_status, to_status public.trial_status, author text, role public.app_role)
language sql stable security definer set search_path = '' as $$
  select e.created_at, e.kind, e.text, e.from_status, e.to_status, p.full_name, p.role
  from public.trial_events e left join public.profiles p on p.id = e.author_id
  where e.trial_lead_id = p_trial and e.kind in ('status', 'comment')
    and (private.trial_mine(p_trial) or private.can_trial(private.trial_branch(p_trial)))
  order by e.created_at desc
$$;

revoke all on function private.trial_mine(uuid), public.trial_trainer_note(uuid, text, boolean), public.trial_comments(uuid) from public, anon;
grant execute on function private.trial_mine(uuid), public.trial_trainer_note(uuid, text, boolean), public.trial_comments(uuid) to authenticated;
