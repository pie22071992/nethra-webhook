-- Chendure Dental Care: handwritten digital prescriptions (prescription pad).
-- Run once AFTER schema.sql and 002: Supabase -> SQL Editor -> New query -> paste all -> Run.
-- Safe to run again.

create table if not exists prescriptions (
  id uuid primary key default gen_random_uuid(),
  patient_id uuid not null references patients(id) on delete cascade,
  visit_id uuid references visits(id) on delete set null,
  image text not null,                 -- PNG of the written page (data URL)
  doctor text,
  token text not null unique default (replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '')),
  sent_at timestamptz,
  created_by uuid,
  created_at timestamptz not null default now()
);
create index if not exists prescriptions_patient_idx on prescriptions(patient_id);

-- Locked like the other tables: only the server key may use it.
alter table prescriptions enable row level security;
revoke all on prescriptions from anon, authenticated;
grant all on prescriptions to service_role;
