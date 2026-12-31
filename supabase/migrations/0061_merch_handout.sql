-- DJIGIT TAU CRM · 0061 · Мерч: раздача прямо из поставки (31.12).
-- Приехало → товар лежит в поставке, предзаказы (merch_orders.shipment_id) в ней забронированы → раздали → лишнее уходит в остаток (stocked_at).
-- Порядок блокировок во всех функциях: поставка → товар → предзаказ → продажа.
alter table public.merch_shipments add column stocked_at timestamptz;
update public.merch_shipments set stocked_at = arrived_at where status = 'arrived'; -- раньше товар попадал в остаток сразу

-- Свободное в поставке = приехало − забронировано и выдано по предзаказам этой поставки.
create function private.merch_stock_rest(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare r record;
begin
  for r in
    select g.item, g.size, g.got - coalesce((select sum(o.qty) from public.merch_orders o where o.shipment_id = p_id and o.item_id = g.item and o.size = g.size and o.status <> 'cancelled'), 0) as n
    from (select (x ->> 'item_id')::uuid as item, x ->> 'size' as size, sum((x ->> 'got')::int) as got
          from public.merch_shipments s cross join lateral jsonb_array_elements(s.lines) x where s.id = p_id group by 1, 2) g
    order by g.item
  loop
    if r.n > 0 then
      update public.merch_items set stock = stock || jsonb_build_object(r.size, coalesce((stock ->> r.size)::int, 0) + r.n::int) where id = r.item;
    end if;
  end loop;
  update public.merch_shipments set stocked_at = now() where id = p_id;
end $$;
-- Ждать больше некого — лишнее уходит в остаток само.
create function private.merch_stock_if_done(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.merch_shipments where id = p_id and status = 'arrived' and stocked_at is null)
     and not exists (select 1 from public.merch_orders where shipment_id = p_id and status = 'waiting') then
    perform private.merch_stock_rest(p_id);
  end if;
end $$;

create or replace function public.receive_merch_shipment(p_id uuid, p_got jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare s public.merch_shipments; x jsonb; i public.merch_items; res jsonb := '[]'; g numeric; z text; pr numeric; wt numeric; ids uuid[] := '{}'; o record; room jsonb := '{}'; k text;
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
      insert into public.merch_items (branch_id, kind, name, price, stock, weight_g) values (s.branch_id, x ->> 'kind', x ->> 'name', pr, jsonb_build_object(z, 0), wt) returning * into i;
    else
      if z = '' and exists (select 1 from jsonb_object_keys(i.stock) e where e <> '') then raise exception '«%»: впишите размер', i.name; end if;
      if z <> '' and coalesce((i.stock ->> '')::int, 0) > 0 then raise exception '«%» хранится без размеров: уберите размер в поставке', i.name; end if;
      update public.merch_items set is_active = true, weight_g = coalesce(wt, weight_g),
        stock = (case when z <> '' then stock - '' else stock end) || jsonb_build_object(z, coalesce((stock ->> z)::int, 0)) where id = i.id;
    end if;
    ids := ids || i.id;
    k := i.id || '|' || z;
    room := room || jsonb_build_object(k, coalesce((room ->> k)::int, 0) + g::int);
    res := res || (x || jsonb_build_object('item_id', i.id, 'got', g::int));
  end loop;
  -- Бронь: сначала предзаказы этой поставки, потом остальные ждущие; кому не хватило — снова «нужно заказать».
  for o in
    select w.id, w.qty, w.shipment_id, w.item_id || '|' || w.size as k from public.merch_orders w left join public.merch_shipments t on t.id = w.shipment_id
    where w.status = 'waiting' and w.item_id = any(ids) and (w.shipment_id = p_id or t.id is null or t.status = 'cancelled')
    order by (w.shipment_id = p_id) desc nulls last, w.created_at, w.id for update of w
  loop
    if o.qty <= coalesce((room ->> o.k)::int, 0) then
      room := room || jsonb_build_object(o.k, (room ->> o.k)::int - o.qty);
      update public.merch_orders set shipment_id = p_id where id = o.id;
    elsif o.shipment_id = p_id then
      update public.merch_orders set shipment_id = null where id = o.id;
    end if;
  end loop;
  update public.merch_shipments set status = 'arrived', arrived_at = now(), stocked_at = null, lines = res where id = p_id;
  perform private.merch_apply_costs(ids);
  perform private.merch_stock_if_done(p_id);
end $$;

-- «Перенести лишнее сейчас»: предзаказы остаются отложенными в поставке.
create function public.stock_merch_shipment(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare s public.merch_shipments;
begin
  select * into s from public.merch_shipments where id = p_id for update;
  if s.id is null or not private.merch_ok(s.branch_id) then raise exception 'Нет доступа к поставке' using errcode = '42501'; end if;
  if s.status <> 'arrived' then raise exception 'Поставка ещё не приехала'; end if;
  if s.stocked_at is null then perform private.merch_stock_rest(p_id); end if;
end $$;

create or replace function public.unreceive_merch_shipment(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare s public.merch_shipments; r record;
begin
  select * into s from public.merch_shipments where id = p_id for update;
  if s.id is null or not private.merch_ok(s.branch_id) then raise exception 'Нет доступа к поставке' using errcode = '42501'; end if;
  if s.status <> 'arrived' then return; end if;
  if exists (select 1 from public.merch_orders where shipment_id = p_id and status = 'issued') then raise exception 'Вернуть нельзя: из этой поставки уже выдавали'; end if;
  if s.stocked_at is not null then
    for r in
      select i.id, i.name, g.size, coalesce((i.stock ->> g.size)::int, 0) as have,
             g.got - coalesce((select sum(o.qty) from public.merch_orders o where o.shipment_id = p_id and o.item_id = i.id and o.size = g.size and o.status <> 'cancelled'), 0) as n
      from (select (x ->> 'item_id')::uuid as item, x ->> 'size' as size, sum((x ->> 'got')::int) as got from jsonb_array_elements(s.lines) x group by 1, 2) g
      join public.merch_items i on i.id = g.item order by i.id for update of i
    loop
      if r.have < r.n then raise exception 'Вернуть нельзя: «%» уже продан или остаток изменён', r.name; end if;
      update public.merch_items set stock = stock || jsonb_build_object(r.size, r.have - r.n::int) where id = r.id;
    end loop;
  end if;
  update public.merch_shipments set status = 'transit', arrived_at = null, stocked_at = null where id = p_id;
  perform private.merch_apply_costs(array(select (e ->> 'item_id')::uuid from jsonb_array_elements(s.lines) e));
end $$;

create or replace function public.issue_merch_order(p_order uuid, p_method public.payment_method) returns void
language plpgsql security definer set search_path = '' as $$
declare o public.merch_orders; ship uuid; here boolean; have int; sid uuid;
begin
  select * into o from public.merch_orders where id = p_order;
  if o.id is null or not private.merch_ok(o.branch_id) then raise exception 'Нет доступа к предзаказу' using errcode = '42501'; end if;
  ship := o.shipment_id;
  select coalesce((select status = 'arrived' from public.merch_shipments where id = ship for update), false) into here; -- отложен в приехавшей поставке
  select coalesce((stock ->> o.size)::int, 0) into have from public.merch_items where id = o.item_id for update;
  select * into o from public.merch_orders where id = p_order for update;
  if o.status = 'issued' then return; end if;
  if o.status = 'cancelled' then raise exception 'Предзаказ отменён'; end if;
  if o.shipment_id is distinct from ship then raise exception 'Поставка изменилась. Обновите страницу'; end if;
  if not here and have < o.qty then raise exception 'В наличии % шт. Сначала примите поставку или добавьте остаток', have; end if;
  sid := o.sale_id;
  if sid is null then
    if p_method is null then raise exception 'Выберите способ оплаты'; end if;
    insert into public.merch_sales (item_id, branch_id, item_name, size, qty, price, method, student_id, buyer, sold_by)
    values (o.item_id, o.branch_id, o.item_name, o.size, o.qty, o.price, p_method, o.student_id, o.buyer, auth.uid()) returning id into sid;
  end if;
  if not here then
    update public.merch_items set stock = jsonb_set(stock, array[o.size], to_jsonb(have - o.qty)) where id = o.item_id;
  end if;
  update public.merch_orders set status = 'issued', sale_id = sid, shipment_id = case when here then ship end, closed_by = auth.uid(), closed_at = now() where id = o.id;
  if here then perform private.merch_stock_if_done(ship); end if;
end $$;

-- Отмена продажи и предзаказа. Товар из ещё не разобранной поставки вернётся в неё сам (уйдёт в остаток с лишним),
-- из разобранной — сразу в остаток.
create or replace function public.cancel_merch_sale(p_sale uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare s public.merch_sales; o public.merch_orders; t public.merch_shipments; back boolean;
begin
  select * into s from public.merch_sales where id = p_sale;
  if s.id is null or not private.merch_ok(s.branch_id) then raise exception 'Нет доступа к продаже' using errcode = '42501'; end if;
  select h.* into t from public.merch_shipments h join public.merch_orders w on w.shipment_id = h.id where w.sale_id = p_sale for update of h;
  perform 1 from public.merch_items where id = s.item_id for update;
  select * into o from public.merch_orders where sale_id = p_sale for update;
  select * into s from public.merch_sales where id = p_sale for update;
  if s.status = 'cancelled' then return; end if;
  if o.shipment_id is distinct from t.id then raise exception 'Поставка изменилась. Обновите страницу'; end if;
  back := case when o.id is null then true when t.status = 'arrived' then t.stocked_at is not null else o.status = 'issued' end;
  update public.merch_sales set status = 'cancelled', cancelled_by = auth.uid(), cancelled_at = now() where id = s.id;
  if back then
    update public.merch_items set stock = jsonb_set(stock, array[s.size], to_jsonb(coalesce((stock ->> s.size)::int, 0) + s.qty)) where id = s.item_id;
  end if;
  update public.merch_orders set status = 'cancelled', closed_by = auth.uid(), closed_at = now() where id = o.id;
  if t.id is not null then perform private.merch_stock_if_done(t.id); end if;
end $$;

create or replace function public.cancel_merch_order(p_order uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare o public.merch_orders; t public.merch_shipments;
begin
  select * into o from public.merch_orders where id = p_order;
  if o.id is null or not private.merch_ok(o.branch_id) then raise exception 'Нет доступа к предзаказу' using errcode = '42501'; end if;
  if o.status = 'waiting' and o.sale_id is not null then perform public.cancel_merch_sale(o.sale_id); return; end if;
  select * into t from public.merch_shipments where id = o.shipment_id for update;
  perform 1 from public.merch_items where id = o.item_id for update;
  select * into o from public.merch_orders where id = p_order for update;
  if o.status = 'cancelled' then return; end if;
  if o.status = 'issued' then raise exception 'Предзаказ уже выдан. Отмените продажу'; end if;
  if o.shipment_id is distinct from t.id then raise exception 'Поставка изменилась. Обновите страницу'; end if;
  if t.status = 'arrived' and t.stocked_at is not null then
    update public.merch_items set stock = stock || jsonb_build_object(o.size, coalesce((stock ->> o.size)::int, 0) + o.qty) where id = o.item_id;
  end if;
  update public.merch_orders set status = 'cancelled', closed_by = auth.uid(), closed_at = now() where id = o.id;
  if t.id is not null then perform private.merch_stock_if_done(t.id); end if;
end $$;

-- Предзаказ, отложенный в приехавшей поставке, второй раз не везём.
create or replace function public.ship_merch_orders(p_id uuid, p_branch uuid, p_name text) returns void
language plpgsql security definer set search_path = '' as $$
declare ids uuid[]; res jsonb;
begin
  if not private.merch_ok(p_branch) then raise exception 'Нет доступа к филиалу' using errcode = '42501'; end if;
  if exists (select 1 from public.merch_shipments where id = p_id) then return; end if; -- повторное нажатие
  perform 1 from public.merch_orders where branch_id = p_branch and status = 'waiting' for update;
  with w as (
    select o.id, o.qty, coalesce((i.stock ->> o.size)::int, 0) as have, sum(o.qty) over (partition by o.item_id, o.size order by o.created_at, o.id) as upto
    from public.merch_orders o join public.merch_items i on i.id = o.item_id left join public.merch_shipments s on s.id = o.shipment_id
    where o.branch_id = p_branch and o.status = 'waiting' and (s.id is null or s.status = 'cancelled')
  ) select array_agg(id) into ids from w where upto > have;
  if ids is null then raise exception 'Везти нечего: предзаказы уже в поставке или есть в остатке'; end if;
  select jsonb_agg(jsonb_build_object('id', gen_random_uuid(), 'item_id', g.item_id, 'kind', i.kind, 'name', i.name, 'size', g.size, 'qty', g.n, 'w', coalesce(i.weight_g, 0), 'got', null) order by i.name, g.size)
  into res from (select item_id, size, sum(qty)::int as n from public.merch_orders where id = any(ids) group by item_id, size) g join public.merch_items i on i.id = g.item_id;
  insert into public.merch_shipments (id, branch_id, name, lines) values (p_id, p_branch, trim(p_name), res);
  update public.merch_orders set shipment_id = p_id where id = any(ids);
end $$;

revoke all on function public.stock_merch_shipment(uuid) from public, anon;
grant execute on function public.stock_merch_shipment(uuid) to authenticated;
