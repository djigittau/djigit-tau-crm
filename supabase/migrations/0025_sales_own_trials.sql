-- DJIGIT TAU CRM · 0025 · Отдел продаж видит только своих пробников (где он ответственный, trial_leads.manager_id).
-- Директор, управляющий и администратор видят пробников своих филиалов, как раньше.

-- Пробник доступен: по филиалу (can_trial) и, для отдела продаж, только свой.
create function private.lead_ok(b uuid, m uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select private.can_trial(b) and (private.my_role() is distinct from 'sales' or m = auth.uid())
$$;

create function private.trial_ok(p_trial uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select private.lead_ok(t.branch_id, t.manager_id) from public.trial_leads t where t.id = p_trial), false)
$$;

drop policy trial_leads_select on public.trial_leads;
drop policy trial_leads_insert on public.trial_leads;
drop policy trial_leads_update on public.trial_leads;
create policy trial_leads_select on public.trial_leads for select to authenticated using (private.lead_ok(branch_id, manager_id));
create policy trial_leads_insert on public.trial_leads for insert to authenticated with check (private.lead_ok(branch_id, manager_id));
create policy trial_leads_update on public.trial_leads for update to authenticated
  using (private.lead_ok(branch_id, manager_id)) with check (private.lead_ok(branch_id, manager_id));

drop policy trial_events_select on public.trial_events;
drop policy trial_events_insert on public.trial_events;
drop policy trial_events_update on public.trial_events;
create policy trial_events_select on public.trial_events for select to authenticated using (private.trial_ok(trial_lead_id));
create policy trial_events_insert on public.trial_events for insert to authenticated with check (private.trial_ok(trial_lead_id) and author_id = auth.uid());
create policy trial_events_update on public.trial_events for update to authenticated
  using (author_id = auth.uid() or private.office(private.trial_branch(trial_lead_id)))
  with check (private.trial_ok(trial_lead_id));

-- История пробника: тренеру пробника и тем, кому пробник доступен.
create or replace function public.trial_comments(p_trial uuid)
returns table (created_at timestamptz, kind text, text text, from_status public.trial_status, to_status public.trial_status, author text, role public.app_role)
language sql stable security definer set search_path = '' as $$
  select e.created_at, e.kind, e.text, e.from_status, e.to_status, p.full_name, p.role
  from public.trial_events e left join public.profiles p on p.id = e.author_id
  where e.trial_lead_id = p_trial and e.kind in ('status', 'comment')
    and (private.trial_mine(p_trial) or private.trial_ok(p_trial))
  order by e.created_at desc
$$;

-- Проверка дублей по телефону при записи: видно, что номер уже есть и у кого, без доступа к чужой заявке.
create function public.trial_phone_dupes(p_phone text)
returns table (child_name text, status public.trial_status, created_at timestamptz, manager text)
language sql stable security definer set search_path = '' as $$
  select t.child_name, t.status, t.created_at, p.full_name
  from public.trial_leads t join public.parents pa on pa.id = t.parent_id
  left join public.profiles p on p.id = t.manager_id
  where private.role_in('{director,manager,admin,sales}') and length(private.norm_phone(p_phone)) >= 11
    and pa.phone_norm = private.norm_phone(p_phone) and (t.branch_id is null or private.clients(t.branch_id))
  order by t.created_at desc
$$;

revoke all on function private.lead_ok(uuid, uuid), private.trial_ok(uuid), public.trial_phone_dupes(text) from public, anon;
grant execute on function private.lead_ok(uuid, uuid), private.trial_ok(uuid), public.trial_phone_dupes(text) to authenticated;
