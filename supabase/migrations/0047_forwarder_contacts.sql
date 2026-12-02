-- 0047: forwarders (3PL) get several contact people and more company info (warehouse, hours, routes…).
-- Existing forwarders keep their single contact: it becomes the first person (default).
-- Run once in the Supabase SQL editor.
alter table forwarders add column if not exists warehouse_address text;
alter table forwarders add column if not exists receiving_hours text;
alter table forwarders add column if not exists office_address text;
alter table forwarders add column if not exists website text;
alter table forwarders add column if not exists routes text;

create table if not exists forwarder_contacts (
  id uuid primary key default gen_random_uuid(),
  forwarder_id uuid not null references forwarders(id) on delete cascade,
  name text not null,
  title text,
  role text,
  email text,
  phone text,
  wechat text,
  is_default boolean not null default false,
  created_by uuid references profiles(id),
  created_at timestamptz not null default now()
);
create index if not exists forwarder_contacts_fw_idx on forwarder_contacts(forwarder_id, created_at);
create unique index if not exists forwarder_contacts_one_default on forwarder_contacts(forwarder_id) where is_default;

alter table forwarder_contacts enable row level security;
drop policy if exists staff_all_forwarder_contacts on forwarder_contacts;
create policy staff_all_forwarder_contacts on forwarder_contacts for all using (is_staff()) with check (is_staff());
grant all on forwarder_contacts to service_role;

-- the single contact that was already on each forwarder becomes its first (default) person
insert into forwarder_contacts (forwarder_id, name, email, phone, wechat, is_default)
select f.id, coalesce(nullif(trim(f.contact_name), ''), f.name), nullif(trim(f.email), ''), nullif(trim(f.phone), ''), nullif(trim(f.wechat), ''), true
from forwarders f
where (coalesce(trim(f.contact_name), '') <> '' or coalesce(trim(f.email), '') <> '' or coalesce(trim(f.phone), '') <> '' or coalesce(trim(f.wechat), '') <> '')
  and not exists (select 1 from forwarder_contacts c where c.forwarder_id = f.id);

notify pgrst, 'reload schema';
