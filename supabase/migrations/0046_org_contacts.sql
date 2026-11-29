-- 0046: contact people of a client company (name, title, email, phone, WeChat). One can be the default recipient.
-- Run once in the Supabase SQL editor.
create table if not exists org_contacts (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations(id) on delete cascade,
  name text not null,
  title text,
  email text,
  phone text,
  wechat text,
  is_default boolean not null default false,
  created_by uuid references profiles(id),
  created_at timestamptz not null default now()
);
create index if not exists org_contacts_org_idx on org_contacts(org_id, created_at);
create unique index if not exists org_contacts_one_default on org_contacts(org_id) where is_default;

alter table org_contacts enable row level security;
drop policy if exists staff_all_org_contacts on org_contacts;
create policy staff_all_org_contacts on org_contacts for all using (is_staff()) with check (is_staff());
grant all on org_contacts to service_role;

notify pgrst, 'reload schema';
