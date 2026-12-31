-- DJIGIT TAU CRM · 0058 · Мерч: себестоимость (только директор) и предзаказы (31.12).

-- Себестоимость лежит отдельно от товара и продажи: управляющий читает merch_items и merch_sales, но не её.
create table public.merch_costs (
  id         uuid primary key references public.merch_items(id) on delete cascade, -- = товар
  cost       numeric(12,2) not null check (cost >= 0),
  updated_at timestamptz not null default now()
);
create table public.merch_sale_costs (
  id   uuid primary key references public.merch_sales(id) on delete cascade, -- = продажа
  cost numeric(12,2) not null check (cost >= 0) -- за штуку на момент продажи
);
alter table public.merch_costs enable row level security;
alter table public.merch_sale_costs enable row level security;
revoke all on public.merch_costs, public.merch_sale_costs from anon, authenticated;
grant select on public.merch_costs, public.merch_sale_costs to authenticated;
create policy merch_costs_select on public.merch_costs for select to authenticated using ((select private.is_director()));
create policy merch_sale_costs_select on public.merch_sale_costs for select to authenticated using ((select private.is_director()));
create trigger audit after insert or update or delete on public.merch_costs for each row execute function private.audit();

create function private.merch_sale_cost() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.merch_sale_costs (id, cost) select new.id, c.cost from public.merch_costs c where c.id = new.item_id;
  return new;
end $$;
create trigger sale_cost after insert on public.merch_sales for each row execute function private.merch_sale_cost();

-- Новая себестоимость действует на будущие продажи; прошлые продажи без себестоимости получают её же.
create function public.set_merch_cost(p_item uuid, p_cost numeric) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not coalesce(private.is_director(), false) then raise exception 'Себестоимость меняет только директор' using errcode = '42501'; end if;
  if p_cost is null then delete from public.merch_costs where id = p_item; return; end if;
  if p_cost < 0 then raise exception 'Себестоимость не может быть меньше нуля'; end if;
  insert into public.merch_costs (id, cost) values (p_item, p_cost) on conflict (id) do update set cost = excluded.cost, updated_at = now();
  insert into public.merch_sale_costs (id, cost) select s.id, p_cost from public.merch_sales s where s.item_id = p_item on conflict (id) do nothing;
end $$;

-- Предзаказ. Оплачен сразу — продажа (и 15%) пишется в день оплаты, товар списывается при выдаче. Не оплачен — всё при выдаче.
create table public.merch_orders (
  id              uuid primary key default gen_random_uuid(),
  item_id         uuid not null references public.merch_items(id) on delete restrict,
  branch_id       uuid not null references public.branches(id),
  item_name       text not null,
  size            text not null default '' check (length(size) <= 20),
  qty             int not null check (qty between 1 and 1000),
  price           numeric(12,2) not null check (price > 0),
  student_id      uuid references public.students(id) on delete set null,
  buyer           text not null check (length(trim(buyer)) between 1 and 120),
  sale_id         uuid unique references public.merch_sales(id) on delete restrict, -- есть = оплачен
  status          text not null default 'waiting' check (status in ('waiting', 'issued', 'cancelled')),
  created_by      uuid references public.profiles(id) on delete set null default auth.uid(),
  created_at      timestamptz not null default now(),
  closed_by       uuid references public.profiles(id) on delete set null,
  closed_at       timestamptz,
  idempotency_key text unique
);
create index merch_orders_branch_idx on public.merch_orders (branch_id, status);
create index merch_orders_item_idx on public.merch_orders (item_id);
create index merch_orders_student_idx on public.merch_orders (student_id);
alter table public.merch_orders enable row level security;
revoke all on public.merch_orders from anon, authenticated;
grant select on public.merch_orders to authenticated; -- запись — только через RPC ниже
create policy merch_orders_select on public.merch_orders for select to authenticated using (private.merch_ok(branch_id));
create trigger audit after insert or update or delete on public.merch_orders for each row execute function private.audit();

create function public.order_merch(p_item uuid, p_size text, p_qty int, p_method public.payment_method, p_student uuid, p_buyer text, p_key text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare i public.merch_items; z text := trim(coalesce(p_size, '')); who text := left(trim(coalesce(p_buyer, '')), 120); sid uuid; oid uuid;
begin
  select * into i from public.merch_items where id = p_item for update;
  if i.id is null or not private.merch_ok(i.branch_id) then raise exception 'Нет доступа к товару' using errcode = '42501'; end if;
  select id into oid from public.merch_orders where idempotency_key = p_key;
  if oid is not null then return oid; end if; -- повторное нажатие
  if not i.is_active then raise exception 'Товар убран из продажи'; end if;
  if p_qty is null or p_qty < 1 then raise exception 'Количество — от 1'; end if;
  if who = '' then raise exception 'Укажите, кому предзаказ'; end if;
  if z = '' and not i.stock ? '' then raise exception 'Впишите размер'; end if;
  if p_student is not null and not exists (select 1 from public.students s where s.id = p_student and private.has_branch(s.branch_id)) then
    raise exception 'Нет доступа к ученику' using errcode = '42501';
  end if;
  if p_method is not null then
    insert into public.merch_sales (item_id, branch_id, item_name, size, qty, price, method, student_id, buyer, sold_by)
    values (i.id, i.branch_id, i.name, z, p_qty, i.price, p_method, p_student, who, auth.uid()) returning id into sid;
  end if;
  insert into public.merch_orders (item_id, branch_id, item_name, size, qty, price, student_id, buyer, sale_id, idempotency_key)
  values (i.id, i.branch_id, i.name, z, p_qty, i.price, p_student, who, sid, p_key) returning id into oid;
  return oid;
end $$;

create function public.issue_merch_order(p_order uuid, p_method public.payment_method) returns void
language plpgsql security definer set search_path = '' as $$
declare o public.merch_orders; have int; sid uuid;
begin
  select * into o from public.merch_orders where id = p_order;
  if o.id is null or not private.merch_ok(o.branch_id) then raise exception 'Нет доступа к предзаказу' using errcode = '42501'; end if;
  select coalesce((stock ->> o.size)::int, 0) into have from public.merch_items where id = o.item_id for update;
  select * into o from public.merch_orders where id = p_order for update; -- товар блокируется первым, как в order_merch
  if o.status = 'issued' then return; end if;
  if o.status = 'cancelled' then raise exception 'Предзаказ отменён'; end if;
  if have < o.qty then raise exception 'В наличии % шт. Сначала добавьте остаток в товаре', have; end if;
  sid := o.sale_id;
  if sid is null then
    if p_method is null then raise exception 'Выберите способ оплаты'; end if;
    insert into public.merch_sales (item_id, branch_id, item_name, size, qty, price, method, student_id, buyer, sold_by)
    values (o.item_id, o.branch_id, o.item_name, o.size, o.qty, o.price, p_method, o.student_id, o.buyer, auth.uid()) returning id into sid;
  end if;
  update public.merch_items set stock = jsonb_set(stock, array[o.size], to_jsonb(have - o.qty)) where id = o.item_id;
  update public.merch_orders set status = 'issued', sale_id = sid, closed_by = auth.uid(), closed_at = now() where id = o.id;
end $$;

-- Отмена продажи: невыданный предзаказ отменяется вместе с ней, остаток не меняется — товар ещё не отдавали.
create or replace function public.cancel_merch_sale(p_sale uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare s public.merch_sales; o public.merch_orders;
begin
  select * into s from public.merch_sales where id = p_sale;
  if s.id is null or not private.merch_ok(s.branch_id) then raise exception 'Нет доступа к продаже' using errcode = '42501'; end if;
  perform 1 from public.merch_items where id = s.item_id for update;
  select * into o from public.merch_orders where sale_id = p_sale for update;
  select * into s from public.merch_sales where id = p_sale for update;
  if s.status = 'cancelled' then return; end if;
  update public.merch_sales set status = 'cancelled', cancelled_by = auth.uid(), cancelled_at = now() where id = s.id;
  if o.id is null or o.status = 'issued' then
    update public.merch_items set stock = jsonb_set(stock, array[s.size], to_jsonb(coalesce((stock ->> s.size)::int, 0) + s.qty)) where id = s.item_id;
  end if;
  update public.merch_orders set status = 'cancelled', closed_by = auth.uid(), closed_at = now() where id = o.id;
end $$;

create function public.cancel_merch_order(p_order uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare o public.merch_orders;
begin
  select * into o from public.merch_orders where id = p_order;
  if o.id is null or not private.merch_ok(o.branch_id) then raise exception 'Нет доступа к предзаказу' using errcode = '42501'; end if;
  perform 1 from public.merch_items where id = o.item_id for update;
  select * into o from public.merch_orders where id = p_order for update;
  if o.status = 'cancelled' then return; end if;
  if o.status = 'issued' then raise exception 'Предзаказ уже выдан. Отмените продажу'; end if;
  if o.sale_id is not null then perform public.cancel_merch_sale(o.sale_id); return; end if;
  update public.merch_orders set status = 'cancelled', closed_by = auth.uid(), closed_at = now() where id = o.id;
end $$;

revoke all on function public.set_merch_cost(uuid, numeric), public.order_merch(uuid, text, int, public.payment_method, uuid, text, text),
  public.issue_merch_order(uuid, public.payment_method), public.cancel_merch_order(uuid) from public, anon;
grant execute on function public.set_merch_cost(uuid, numeric), public.order_merch(uuid, text, int, public.payment_method, uuid, text, text),
  public.issue_merch_order(uuid, public.payment_method), public.cancel_merch_order(uuid) to authenticated;
