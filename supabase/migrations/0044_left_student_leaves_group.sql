-- Ученик со статусом «ушёл» не должен оставаться в группе: иначе он попадает в отметки, списки и счётчик мест.
-- Заморозка группу не трогает (ученик вернётся).
create or replace function private.close_group_on_left() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.group_members set left_at = private.local_date(now())
  where student_id = new.id and left_at is null;
  return new;
end $$;

drop trigger if exists close_group_on_left on public.students;
create trigger close_group_on_left after update of status on public.students
  for each row when (new.status = 'left' and old.status is distinct from 'left')
  execute function private.close_group_on_left();

-- Уже ушедшие: закрыть открытое участие в группе (запись остаётся в истории).
update public.group_members gm set left_at = private.local_date(now())
from public.students s
where s.id = gm.student_id and s.status = 'left' and gm.left_at is null;
