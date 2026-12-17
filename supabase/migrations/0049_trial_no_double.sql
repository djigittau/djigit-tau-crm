-- 0049: одна заявка на пробное на ребёнка (17.12.2026).
-- Двойное нажатие «Сохранить заявку» создало два одинаковых пробника (лишний «Бакберген»).
-- Сотрудник не может создать заявку, если с этого телефона уже есть заявка на ребёнка с тем же именем:
-- нужно открыть существующую. Синхронизация amoCRM (сервис, auth.uid() пустой) и правка заявок не затронуты.

create function private.trial_no_double() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null or new.phone is null or coalesce(btrim(new.child_name), '') = '' then
    return new;
  end if;
  if exists (
    select 1 from public.trial_leads t
    where private.norm_phone(t.phone) = private.norm_phone(new.phone)
      and lower(btrim(t.child_name)) = lower(btrim(new.child_name))
  ) then
    raise exception 'Заявка на «%» с этого телефона уже есть — откройте её в «Пробниках», вторую создавать не нужно', btrim(new.child_name);
  end if;
  return new;
end $$;

create trigger no_double before insert on public.trial_leads for each row execute function private.trial_no_double();
