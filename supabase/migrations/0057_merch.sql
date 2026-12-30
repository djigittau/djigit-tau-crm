-- DJIGIT TAU CRM · 0057 · Мерч: товары по филиалам, продажи с отменой, 15% со всех продаж — управляющему (30.12).
-- Пока раздел открыт директору и управляющему: доступ — одна функция private.merch_ok. Старые таблицы не меняются.

create function private.merch_ok(b uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select private.is_director() or (coalesce(private.my_role() = 'manager', false) and private.has_branch(b))
$$;
-- Остаток: {"S": 4, "M": 0} или {"": 14}, если у товара нет размеров.
create function private.merch_stock_ok(s jsonb) returns boolean
language sql immutable set search_path = '' as $$
  select jsonb_typeof(s) = 'object' and s <> '{}'::jsonb
     and not exists (select 1 from jsonb_each_text(s) e where e.value !~ '^[0-9]{1,6}$')
$$;

create table public.merch_items (
  id          uuid primary key default gen_random_uuid(),
  branch_id   uuid not null references public.branches(id),
  kind        text not null check (length(trim(kind)) between 1 and 40),
  name        text not null check (length(trim(name)) between 1 and 120),
  price       numeric(12,2) not null check (price > 0),
  stock       jsonb not null check (private.merch_stock_ok(stock)),
  photo_url   text,
  is_active   boolean not null default true,
  created_by  uuid references public.profiles(id) on delete set null default auth.uid(),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index merch_items_branch_idx on public.merch_items (branch_id);

create table public.merch_sales (
  id              uuid primary key default gen_random_uuid(),
  item_id         uuid not null references public.merch_items(id) on delete restrict,
  branch_id       uuid not null references public.branches(id),
  item_name       text not null,
  size            text not null default '',
  qty             int not null check (qty > 0),
  price           numeric(12,2) not null check (price > 0),
  amount          numeric(12,2) generated always as (price * qty) stored,
  method          public.payment_method not null,
  student_id      uuid references public.students(id) on delete set null,
  buyer           text,
  sold_by         uuid references public.profiles(id) on delete set null default auth.uid(),
  sold_at         timestamptz not null default now(),
  status          text not null default 'active' check (status in ('active', 'cancelled')),
  cancelled_by    uuid references public.profiles(id) on delete set null,
  cancelled_at    timestamptz,
  idempotency_key text unique
);
create index merch_sales_branch_time_idx on public.merch_sales (branch_id, sold_at);
create index merch_sales_item_idx on public.merch_sales (item_id);
create index merch_sales_student_idx on public.merch_sales (student_id);

alter table public.merch_items enable row level security;
alter table public.merch_sales enable row level security;
revoke all on public.merch_items, public.merch_sales from anon, authenticated;
grant select, insert, update on public.merch_items to authenticated;
grant select on public.merch_sales to authenticated; -- продажа и отмена — только через RPC ниже
create policy merch_items_select on public.merch_items for select to authenticated using (private.merch_ok(branch_id));
create policy merch_items_insert on public.merch_items for insert to authenticated with check (private.merch_ok(branch_id));
create policy merch_items_update on public.merch_items for update to authenticated using (private.merch_ok(branch_id)) with check (private.merch_ok(branch_id));
create policy merch_sales_select on public.merch_sales for select to authenticated using (private.merch_ok(branch_id));

create trigger audit after insert or update or delete on public.merch_items for each row execute function private.audit();
create trigger audit after insert or update or delete on public.merch_sales for each row execute function private.audit();
create trigger touch before update on public.merch_items for each row execute function private.touch();

create function public.sell_merch(p_item uuid, p_size text, p_qty int, p_method public.payment_method, p_student uuid, p_buyer text, p_key text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare i public.merch_items; z text := coalesce(p_size, ''); have int; sid uuid;
begin
  select * into i from public.merch_items where id = p_item for update;
  if i.id is null or not private.merch_ok(i.branch_id) then raise exception 'Нет доступа к товару' using errcode = '42501'; end if;
  select id into sid from public.merch_sales where idempotency_key = p_key;
  if sid is not null then return sid; end if; -- повторное нажатие
  if not i.is_active then raise exception 'Товар убран из продажи'; end if;
  if p_method is null then raise exception 'Выберите способ оплаты'; end if;
  if p_qty is null or p_qty < 1 then raise exception 'Количество — от 1'; end if;
  have := (i.stock ->> z)::int;
  if have is null then raise exception 'Выберите размер'; end if;
  if have < p_qty then raise exception 'Осталось только % шт.', have; end if;
  if p_student is not null and not exists (select 1 from public.students s where s.id = p_student and private.has_branch(s.branch_id)) then
    raise exception 'Нет доступа к ученику' using errcode = '42501';
  end if;
  update public.merch_items set stock = jsonb_set(stock, array[z], to_jsonb(have - p_qty)) where id = i.id;
  insert into public.merch_sales (item_id, branch_id, item_name, size, qty, price, method, student_id, buyer, sold_by, idempotency_key)
  values (i.id, i.branch_id, i.name, z, p_qty, i.price, p_method, p_student, nullif(left(trim(p_buyer), 120), ''), auth.uid(), p_key)
  returning id into sid;
  return sid;
end $$;

create function public.cancel_merch_sale(p_sale uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare s public.merch_sales;
begin
  select * into s from public.merch_sales where id = p_sale for update;
  if s.id is null or not private.merch_ok(s.branch_id) then raise exception 'Нет доступа к продаже' using errcode = '42501'; end if;
  if s.status = 'cancelled' then return; end if;
  update public.merch_sales set status = 'cancelled', cancelled_by = auth.uid(), cancelled_at = now() where id = s.id;
  update public.merch_items set stock = jsonb_set(stock, array[s.size], to_jsonb(coalesce((stock ->> s.size)::int, 0) + s.qty)) where id = s.item_id;
end $$;
revoke all on function public.sell_merch(uuid, text, int, public.payment_method, uuid, text, text), public.cancel_merch_sale(uuid) from public, anon;
grant execute on function public.sell_merch(uuid, text, int, public.payment_method, uuid, text, text), public.cancel_merch_sale(uuid) to authenticated;

-- 15% со всех продаж мерча филиала — управляющему этого филиала (если их несколько, поровну).
insert into public.crm_settings (key, value) values ('merch_percent', '15') on conflict (key) do nothing;
create function private.merch_base(p_branch uuid, m0 date, m1 date) returns numeric
language sql stable security definer set search_path = '' as $$
  select coalesce(sum(s.amount), 0) / greatest(1, (
    select count(*) from public.employee_branches e join public.profiles p on p.id = e.profile_id
    where e.branch_id = p_branch and p.role = 'manager' and p.status = 'active'))
  from public.merch_sales s
  where s.branch_id = p_branch and s.status = 'active'
    and s.sold_at >= (m0::timestamp at time zone private.tz()) and s.sold_at < (m1::timestamp at time zone private.tz())
$$;

-- Прежний расчёт 0034, добавлен только управляющий: sales_amount = продажи мерча, percent = merch_percent.
create or replace function public.salary_preview(p_period date, p_branch uuid)
returns table (profile_id uuid, full_name text, role public.app_role, base_amount numeric, lessons_count integer,
               lesson_rate numeric, sales_amount numeric, percent numeric, bonus_amount numeric, fine_amount numeric, total numeric)
language sql stable security definer set search_path = '' as $$
  with per as (
    select date_trunc('month', p_period)::date as m0, (date_trunc('month', p_period) + interval '1 month')::date as m1),
  def as (
    select coalesce((select (value #>> '{}')::numeric from public.crm_settings where key = 'trainer_percent'), 0) as v,
           coalesce((select (value #>> '{}')::numeric from public.crm_settings where key = 'merch_percent'), 0) as mv),
  x as (
    select p.id, p.full_name, p.role,
      case when p.role = 'trainer' then 0 else eb.base_salary end as base,
      (select count(*)::int from public.lessons l
        where l.trainer_id = p.id and l.branch_id = p_branch and l.status in ('scheduled','completed')
          and l.starts_at >= (per.m0::timestamp at time zone private.tz())
          and l.starts_at <  (per.m1::timestamp at time zone private.tz())) as lc,
      case when p.role = 'trainer' then round(private.trainer_sales(p.id, p_branch, per.m0, per.m1), 2)
           when p.role = 'manager' and p.status = 'active' then round(private.merch_base(p_branch, per.m0, per.m1), 2) else 0 end as sales,
      case when p.role = 'trainer' then coalesce(p.salary_percent, def.v)
           when p.role = 'manager' and p.status = 'active' then def.mv else 0 end as pct,
      (select coalesce(sum(amount), 0) from public.bonuses b
        where b.profile_id = p.id and b.branch_id = p_branch and b.given_on >= per.m0 and b.given_on < per.m1) as bonus,
      (select coalesce(sum(amount), 0) from public.fines f
        where f.profile_id = p.id and f.branch_id = p_branch and f.fined_on >= per.m0 and f.fined_on < per.m1) as fine
    from public.employee_branches eb join public.profiles p on p.id = eb.profile_id, per, def
    where eb.branch_id = p_branch and private.office(p_branch))
  select id, full_name, role, base, lc, 0::numeric, sales, pct, bonus, fine, base + round(sales * pct / 100, 2) + bonus - fine from x
$$;

-- Фото товаров: открытая корзина, загружают директор и управляющий.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('merch', 'merch', true, 2097152, array['image/jpeg']) on conflict (id) do nothing;
create policy merch_photo_insert on storage.objects for insert to authenticated with check (
  bucket_id = 'merch' and (private.is_director() or coalesce(private.my_role() = 'manager', false)));
