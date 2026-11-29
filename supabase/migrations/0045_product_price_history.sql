-- 0045: price history per product. One row per product line of every supplier PI (price, quantity, date, order / PO it belongs to).
-- Run once in the Supabase SQL editor.
create table if not exists product_price_history (
  id uuid primary key default gen_random_uuid(),
  product_id uuid not null references products(id) on delete cascade,
  pi_id uuid not null references supplier_pis(id) on delete cascade,
  po_id uuid references supplier_pos(id) on delete set null,
  order_id uuid references orders(id) on delete set null,
  supplier_id uuid references suppliers(id) on delete set null,
  line_no int not null,
  unit_price numeric(14,4) not null,
  quantity numeric(14,2) not null default 0,
  currency text not null,
  recorded_on date not null default current_date,       -- the PI date (or the day it was entered)
  created_at timestamptz not null default now(),
  unique (pi_id, line_no)
);
create index if not exists product_price_history_product_idx on product_price_history(product_id, recorded_on desc);

alter table product_price_history enable row level security;
drop policy if exists staff_all_product_price_history on product_price_history;
create policy staff_all_product_price_history on product_price_history for all using (is_staff()) with check (is_staff());
grant all on product_price_history to service_role;

-- fill it from the PIs that already exist
insert into product_price_history (product_id, pi_id, po_id, order_id, supplier_id, line_no, unit_price, quantity, currency, recorded_on)
select pr.id, p.id, p.po_id, sp.order_id, sp.supplier_id, (l.ord - 1)::int, (l.elem->>'unit_price')::numeric, coalesce((l.elem->>'quantity')::numeric, 0), p.currency, coalesce(p.pi_date, p.created_at::date)
from supplier_pis p
join supplier_pos sp on sp.id = p.po_id
cross join lateral jsonb_array_elements(p.lines) with ordinality as l(elem, ord)
join products pr on pr.id::text = l.elem->>'product_id'
where nullif(l.elem->>'unit_price', '') is not null
on conflict (pi_id, line_no) do nothing;

notify pgrst, 'reload schema';
