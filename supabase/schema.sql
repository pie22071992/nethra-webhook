-- Chendure Dental Care: clinic records (EMR) schema
-- Run once in Supabase: SQL Editor -> New query -> paste all -> Run.
-- Only the server (with the service_role key) talks to these tables.

create sequence if not exists patient_no_seq start 1;
create sequence if not exists invoice_no_seq start 1;

create table if not exists staff (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  username text not null unique,
  role text not null check (role in ('admin','doctor','reception')),
  pin_hash text not null,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists patients (
  id uuid primary key default gen_random_uuid(),
  patient_no text not null unique default ('CDC-' || lpad(nextval('patient_no_seq')::text, 4, '0')),
  name text not null,
  phone text not null unique,            -- 10 digits
  gender text,
  age int,
  address text,
  medical_history text,                  -- allergies, BP, sugar, medicines
  notes text,
  lang text not null default 'ta',
  portal_token text not null unique default (replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '')),
  created_at timestamptz not null default now()
);

create table if not exists appointments (
  id uuid primary key default gen_random_uuid(),
  patient_id uuid not null references patients(id) on delete cascade,
  date date,                             -- null when the caller's date could not be read
  date_text text,                        -- what the caller said
  time text,
  doctor text,
  reason text,
  status text not null default 'booked'
    check (status in ('booked','confirmed','arrived','done','cancelled','no_show')),
  source text not null default 'reception',  -- nethra, website, patient_app, reception
  external_id text unique,               -- Bolna call id / website id
  reminder_sent_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists appointments_date_idx on appointments(date);

create table if not exists visits (
  id uuid primary key default gen_random_uuid(),
  patient_id uuid not null references patients(id) on delete cascade,
  appointment_id uuid references appointments(id) on delete set null,
  visit_date date not null default ((now() at time zone 'Asia/Kolkata')::date),
  doctor text,
  complaint text,
  findings text,
  diagnosis text,
  treatment_done text,
  teeth int[] not null default '{}',
  prescription text,
  advice text,
  next_visit date,
  followup_sent_at timestamptz,
  review_reminder_sent_at timestamptz,
  created_by uuid references staff(id),
  created_at timestamptz not null default now()
);
create index if not exists visits_patient_idx on visits(patient_id);

create table if not exists tooth_records (
  patient_id uuid not null references patients(id) on delete cascade,
  tooth int not null,                    -- FDI number, e.g. 11..48, 51..85
  condition text not null,
  note text,
  updated_at timestamptz not null default now(),
  primary key (patient_id, tooth)
);

create table if not exists treatments (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  price numeric(10,2) not null default 0,
  active boolean not null default true
);

create table if not exists invoices (
  id uuid primary key default gen_random_uuid(),
  invoice_no text not null unique default ('INV-' || lpad(nextval('invoice_no_seq')::text, 5, '0')),
  patient_id uuid not null references patients(id) on delete cascade,
  visit_id uuid references visits(id) on delete set null,
  date date not null default ((now() at time zone 'Asia/Kolkata')::date),
  items jsonb not null default '[]',     -- [{name, qty, price}]
  discount numeric(10,2) not null default 0,
  total numeric(10,2) not null default 0,
  paid numeric(10,2) not null default 0,
  status text not null default 'unpaid' check (status in ('unpaid','partial','paid')),
  token text not null unique default (replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '')),
  sent_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists invoices_patient_idx on invoices(patient_id);

create table if not exists payments (
  id uuid primary key default gen_random_uuid(),
  invoice_id uuid not null references invoices(id) on delete cascade,
  amount numeric(10,2) not null,
  method text not null default 'cash',   -- cash, upi, card
  paid_at timestamptz not null default now()
);

create table if not exists messages (
  id uuid primary key default gen_random_uuid(),
  patient_id uuid references patients(id) on delete set null,
  kind text not null,                    -- booking, reminder, followup, review, bill, portal
  template text,
  status text not null,                  -- sent, failed, skipped
  detail text,
  created_at timestamptz not null default now()
);

-- Lock the tables: nothing is readable with the public anon key.
alter table staff enable row level security;
alter table patients enable row level security;
alter table appointments enable row level security;
alter table visits enable row level security;
alter table tooth_records enable row level security;
alter table treatments enable row level security;
alter table invoices enable row level security;
alter table payments enable row level security;
alter table messages enable row level security;

-- Price list: names only, prices start at 0 for the clinic to fill in.
insert into treatments (name) values
  ('Consultation'), ('Scaling & Cleaning'), ('Ultrasonic Scaling'), ('Tooth Filling'),
  ('Root Canal Treatment'), ('Crown'), ('Bridge (FPD)'), ('Tooth Extraction'),
  ('Wisdom Tooth Removal'), ('Dental Implant'), ('Bleaching'), ('Braces'),
  ('Denture'), ('X-ray (IOPA)'), ('Kids Filling'), ('Kids Root Canal'),
  ('Gum Treatment'), ('Oral Cancer Screening')
on conflict (name) do nothing;

-- Only the server's service_role key may use these tables (public and logged-in API keys get nothing).
revoke all on all tables in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;
grant usage on schema public to service_role;
grant all on all tables in schema public to service_role;
grant all on all sequences in schema public to service_role;
