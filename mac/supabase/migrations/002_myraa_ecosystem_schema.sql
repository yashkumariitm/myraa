-- Myraa Ecosystem unified schema (strict RLS, per-user isolation, zero secrets stored).

create or replace function public.set_updated_at()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  new.updated_at = timezone('utc', now());
  return new;
end;
$$;

create table if not exists public.user_settings (
  user_id uuid primary key references auth.users(id) on delete cascade,
  calibrated boolean not null default false,
  active_mode text not null default 'normal' check (active_mode in ('normal', 'gf')),
  default_editor text not null default 'vscode' check (default_editor in ('vscode', 'antigravity')),
  focus_locked_until timestamptz null,
  groq_model text not null default 'openai/gpt-oss-120b',
  groq_vision_model text not null default 'qwen/qwen3.8-27b',
  always_on_android boolean not null default true,
  updated_at timestamptz not null default timezone('utc', now())
);

alter table public.user_settings enable row level security;
revoke all on table public.user_settings from anon, public;
grant select, insert, update, delete on table public.user_settings to authenticated;

drop policy if exists "user_settings_select_own" on public.user_settings;
create policy "user_settings_select_own" on public.user_settings for select to authenticated using ((select auth.uid()) = user_id);
drop policy if exists "user_settings_insert_own" on public.user_settings;
create policy "user_settings_insert_own" on public.user_settings for insert to authenticated with check ((select auth.uid()) = user_id);
drop policy if exists "user_settings_update_own" on public.user_settings;
create policy "user_settings_update_own" on public.user_settings for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
drop policy if exists "user_settings_delete_own" on public.user_settings;
create policy "user_settings_delete_own" on public.user_settings for delete to authenticated using ((select auth.uid()) = user_id);

drop trigger if exists trg_user_settings_updated_at on public.user_settings;
create trigger trg_user_settings_updated_at before update on public.user_settings for each row execute function public.set_updated_at();

create table if not exists public.devices (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  device_id text not null,
  name text not null,
  role text not null check (role in ('mac', 'windows', 'android')),
  capabilities text[] not null default '{}',
  last_seen_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now()),
  unique (user_id, device_id)
);

create index if not exists idx_devices_user_id on public.devices (user_id);
alter table public.devices enable row level security;
revoke all on table public.devices from anon, public;
grant select, insert, update, delete on table public.devices to authenticated;

drop policy if exists "devices_select_own" on public.devices;
create policy "devices_select_own" on public.devices for select to authenticated using ((select auth.uid()) = user_id);
drop policy if exists "devices_insert_own" on public.devices;
create policy "devices_insert_own" on public.devices for insert to authenticated with check ((select auth.uid()) = user_id);
drop policy if exists "devices_update_own" on public.devices;
create policy "devices_update_own" on public.devices for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
drop policy if exists "devices_delete_own" on public.devices;
create policy "devices_delete_own" on public.devices for delete to authenticated using ((select auth.uid()) = user_id);

drop trigger if exists trg_devices_updated_at on public.devices;
create trigger trg_devices_updated_at before update on public.devices for each row execute function public.set_updated_at();

create table if not exists public.memory_facts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  fact_key text not null,
  fact text not null,
  category text not null default 'preference',
  tags text[] not null default '{}',
  updated_at timestamptz not null default timezone('utc', now()),
  unique (user_id, fact_key)
);

create index if not exists idx_memory_facts_user_id on public.memory_facts (user_id);
alter table public.memory_facts enable row level security;
revoke all on table public.memory_facts from anon, public;
grant select, insert, update, delete on table public.memory_facts to authenticated;

drop policy if exists "memory_facts_select_own" on public.memory_facts;
create policy "memory_facts_select_own" on public.memory_facts for select to authenticated using ((select auth.uid()) = user_id);
drop policy if exists "memory_facts_insert_own" on public.memory_facts;
create policy "memory_facts_insert_own" on public.memory_facts for insert to authenticated with check ((select auth.uid()) = user_id);
drop policy if exists "memory_facts_update_own" on public.memory_facts;
create policy "memory_facts_update_own" on public.memory_facts for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
drop policy if exists "memory_facts_delete_own" on public.memory_facts;
create policy "memory_facts_delete_own" on public.memory_facts for delete to authenticated using ((select auth.uid()) = user_id);

drop trigger if exists trg_memory_facts_updated_at on public.memory_facts;
create trigger trg_memory_facts_updated_at before update on public.memory_facts for each row execute function public.set_updated_at();

create table if not exists public.ecosystem_commands (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  from_device text not null,
  target_role text not null check (target_role in ('mac', 'windows', 'android')),
  tool text not null,
  params jsonb not null default '{}'::jsonb,
  confirmed boolean not null default false,
  status text not null default 'pending' check (status in ('pending', 'executed', 'failed', 'blocked')),
  result jsonb null,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);

create index if not exists idx_ecosystem_commands_queue on public.ecosystem_commands (user_id, target_role, status, created_at desc);
alter table public.ecosystem_commands enable row level security;
revoke all on table public.ecosystem_commands from anon, public;
grant select, insert, update, delete on table public.ecosystem_commands to authenticated;

drop policy if exists "ecosystem_commands_select_own" on public.ecosystem_commands;
create policy "ecosystem_commands_select_own" on public.ecosystem_commands for select to authenticated using ((select auth.uid()) = user_id);
drop policy if exists "ecosystem_commands_insert_own" on public.ecosystem_commands;
create policy "ecosystem_commands_insert_own" on public.ecosystem_commands for insert to authenticated with check ((select auth.uid()) = user_id);
drop policy if exists "ecosystem_commands_update_own" on public.ecosystem_commands;
create policy "ecosystem_commands_update_own" on public.ecosystem_commands for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
drop policy if exists "ecosystem_commands_delete_own" on public.ecosystem_commands;
create policy "ecosystem_commands_delete_own" on public.ecosystem_commands for delete to authenticated using ((select auth.uid()) = user_id);

drop trigger if exists trg_ecosystem_commands_updated_at on public.ecosystem_commands;
create trigger trg_ecosystem_commands_updated_at before update on public.ecosystem_commands for each row execute function public.set_updated_at();
