-- DJIGIT TAU CRM · 0060 · Мерч: вес товара, цена в предзаказе, поставка из предзаказов (31.12).
alter table public.merch_items add column weight_g numeric(10,2) check (weight_g >= 0); -- граммов за штуку
alter table public.merch_orders add column shipment_id uuid references public.merch_shipments(id) on delete set null;
create index merch_orders_shipment_idx on public.merch_orders (shipment_id);

-- p_price: цена этого предзаказа; пусто — цена товара.
drop function public.order_merch(uuid, text, int, public.payment_method, uuid, text, text);
create function public.order_merch(p_item uuid, p_size text, p_qty int, p_method public.payment_method, p_student uuid, p_buyer text, p_key text, p_price numeric default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare i public.merch_items; z text := trim(coalesce(p_size, '')); who text := left(trim(coalesce(p_buyer, '')), 120); sid uuid; oid uuid; pr numeric;
begin
  select * into i from public.merch_items where id = p_item for update;
  if i.id is null or not private.merch_ok(i.branch_id) then raise exception 'Нет доступа к товару' using errcode = '42501'; end if;
  select id into oid from public.merch_orders where idempotency_key = p_key;
  if oid is not null then return oid; end if; -- повторное нажатие
  if not i.is_active then raise exception 'Товар убран из продажи'; end if;
  if p_qty is null or p_qty < 1 then raise exception 'Количество — от 1'; end if;
  if who = '' then raise exception 'Укажите, кому предзаказ'; end if;
  if z = '' and not i.stock ? '' then raise exception 'Впишите размер'; end if;
  pr := coalesce(p_price, i.price);
  if pr <= 0 then raise exception 'Укажите цену'; end if;
  if p_student is not null and not exists (select 1 from public.students s where s.id = p_student and private.has_branch(s.branch_id)) then
    raise exception 'Нет доступа к ученику' using errcode = '42501';
  end if;
  if p_method is not null then
    insert into public.merch_sales (item_id, branch_id, item_name, size, qty, price, method, student_id, buyer, sold_by)
    values (i.id, i.branch_id, i.name, z, p_qty, pr, p_method, p_student, who, auth.uid()) returning id into sid;
  end if;
  insert into public.merch_orders (item_id, branch_id, item_name, size, qty, price, student_id, buyer, sale_id, idempotency_key)
  values (i.id, i.branch_id, i.name, z, p_qty, pr, p_student, who, sid, p_key) returning id into oid;
  return oid;
end $$;

-- Поставка из предзаказов филиала: остаток достаётся тем, кто заказал раньше, остальным — везём.
create function public.ship_merch_orders(p_id uuid, p_branch uuid, p_name text) returns void
language plpgsql security definer set search_path = '' as $$
declare ids uuid[]; res jsonb;
begin
  if not private.merch_ok(p_branch) then raise exception 'Нет доступа к филиалу' using errcode = '42501'; end if;
  if exists (select 1 from public.merch_shipments where id = p_id) then return; end if; -- повторное нажатие
  perform 1 from public.merch_orders where branch_id = p_branch and status = 'waiting' for update;
  with w as (
    select o.id, o.qty, coalesce((i.stock ->> o.size)::int, 0) as have, sum(o.qty) over (partition by o.item_id, o.size order by o.created_at, o.id) as upto
    from public.merch_orders o join public.merch_items i on i.id = o.item_id left join public.merch_shipments s on s.id = o.shipment_id
    where o.branch_id = p_branch and o.status = 'waiting' and (s.id is null or s.status in ('arrived', 'cancelled'))
  ) select array_agg(id) into ids from w where upto > have;
  if ids is null then raise exception 'Везти нечего: предзаказы уже в поставке или есть в остатке'; end if;
  select jsonb_agg(jsonb_build_object('id', gen_random_uuid(), 'item_id', g.item_id, 'kind', i.kind, 'name', i.name, 'size', g.size, 'qty', g.n, 'w', coalesce(i.weight_g, 0), 'got', null) order by i.name, g.size)
  into res from (select item_id, size, sum(qty)::int as n from public.merch_orders where id = any(ids) group by item_id, size) g join public.merch_items i on i.id = g.item_id;
  insert into public.merch_shipments (id, branch_id, name, lines) values (p_id, p_branch, trim(p_name), res);
  update public.merch_orders set shipment_id = p_id where id = any(ids);
end $$;

-- Приёмка (0059) теперь ещё запоминает вес товара.
create or replace function public.receive_merch_shipment(p_id uuid, p_got jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare s public.merch_shipments; x jsonb; i public.merch_items; res jsonb := '[]'; g numeric; z text; pr numeric; wt numeric; ids uuid[] := '{}';
begin
  select * into s from public.merch_shipments where id = p_id for update;
  if s.id is null or not private.merch_ok(s.branch_id) then raise exception 'Нет доступа к поставке' using errcode = '42501'; end if;
  if s.status = 'arrived' then return; end if; -- повторное нажатие
  if s.status = 'cancelled' then raise exception 'Поставка отменена'; end if;
  for x in select value from jsonb_array_elements(s.lines) loop
    g := (p_got ->> (x ->> 'id'))::numeric; z := x ->> 'size'; wt := nullif((x ->> 'w')::numeric, 0);
    if g is null or g < 0 or g > 100000 or g <> trunc(g) then raise exception '«%»: сколько приехало?', x ->> 'name'; end if;
    i := null;
    if x ->> 'item_id' is not null then
      select * into i from public.merch_items where id = (x ->> 'item_id')::uuid for update;
    else
      select * into i from public.merch_items where branch_id = s.branch_id and is_active and kind = x ->> 'kind' and lower(trim(name)) = lower(x ->> 'name') order by created_at limit 1 for update;
    end if;
    if i.id is null then
      select (m.lines -> (x ->> 'id') ->> 'price')::numeric into pr from public.merch_shipment_money m where m.id = p_id;
      if pr is null then raise exception '«%» — новый товар: сначала директор указывает цену продажи', x ->> 'name'; end if;
      insert into public.merch_items (branch_id, kind, name, price, stock, weight_g) values (s.branch_id, x ->> 'kind', x ->> 'name', pr, jsonb_build_object(z, g::int), wt) returning * into i;
    else
      if z = '' and exists (select 1 from jsonb_object_keys(i.stock) k where k <> '') then raise exception '«%»: впишите размер', i.name; end if;
      if z <> '' and coalesce((i.stock ->> '')::int, 0) > 0 then raise exception '«%» хранится без размеров: уберите размер в поставке', i.name; end if;
      update public.merch_items set is_active = true, weight_g = coalesce(wt, weight_g),
        stock = (case when z <> '' then stock - '' else stock end) || jsonb_build_object(z, coalesce((stock ->> z)::int, 0) + g::int) where id = i.id;
    end if;
    ids := ids || i.id;
    res := res || (x || jsonb_build_object('item_id', i.id, 'got', g::int));
  end loop;
  update public.merch_shipments set status = 'arrived', arrived_at = now(), lines = res where id = p_id;
  perform private.merch_apply_costs(ids);
end $$;

revoke all on function public.order_merch(uuid, text, int, public.payment_method, uuid, text, text, numeric), public.ship_merch_orders(uuid, uuid, text) from public, anon;
grant execute on function public.order_merch(uuid, text, int, public.payment_method, uuid, text, text, numeric), public.ship_merch_orders(uuid, uuid, text) to authenticated;
