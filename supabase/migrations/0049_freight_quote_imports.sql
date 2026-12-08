-- Freight quotes brought in from outside the request flow (a screenshot, PDF or pasted text), read by AI and
-- assigned to a planned shipment — now or later.
create table if not exists freight_quote_imports (
  id uuid primary key default gen_random_uuid(),
  forwarder_id uuid references forwarders(id) on delete set null,
  forwarder_name text,
  shipment_id uuid references shipments(id) on delete set null,
  amount numeric(12,2),
  currency text,
  mode text,
  origin text,
  destination text,
  transit_days int,
  valid_until date,
  etd date,
  notes text,
  extracted jsonb,
  created_by uuid references profiles(id),
  created_at timestamptz not null default now()
);
create index if not exists freight_quote_imports_ship_idx on freight_quote_imports(shipment_id);
alter table freight_quote_imports enable row level security;
drop policy if exists staff_all_freight_quote_imports on freight_quote_imports;
create policy staff_all_freight_quote_imports on freight_quote_imports for all using (is_staff()) with check (is_staff());
grant all on freight_quote_imports to service_role;

-- the original file (screenshot / PDF) is kept with the imported quote
alter table documents drop constraint if exists documents_entity_type_check;
alter table documents add constraint documents_entity_type_check check (entity_type in ('request','quote','order','shipment','product','supplier','rfq','freight_cost','freight_quote'));
