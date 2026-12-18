create table if not exists public.inquiries (
  id uuid primary key default gen_random_uuid(),
  submission_id uuid not null unique,
  created_at timestamptz not null default now(),
  customer_name text not null,
  customer_email text not null,
  message text not null default '',
  selected_varieties text not null,
  payload jsonb not null default '{}'::jsonb,
  email_status text not null default 'pending' check (email_status in ('pending','sent','failed')),
  email_error text,
  resend_id text,
  notified_at timestamptz
);
alter table public.inquiries enable row level security;
revoke all on table public.inquiries from anon, authenticated;
grant all on table public.inquiries to service_role;
create index if not exists inquiries_created_at_idx on public.inquiries (created_at desc);
