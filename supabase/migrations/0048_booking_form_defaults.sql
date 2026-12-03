-- The shipper / consignee / notify-party text last used on an air booking form, remembered per client
-- so the next booking for the same client starts from it.
create table if not exists booking_form_defaults (
  org_id uuid primary key references organizations(id) on delete cascade,
  shipper text,
  consignee text,
  notify text,
  updated_at timestamptz not null default now()
);
alter table booking_form_defaults enable row level security;
