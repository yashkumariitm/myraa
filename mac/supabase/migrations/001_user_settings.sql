-- Myraa user_settings schema with strict Row Level Security (RLS).
-- Persists calibrated: true, 2-mode preference (normal | gf), default editor, and focus lock timestamp.

create table if not exists public.user_settings (
  user_id uuid primary key references auth.users(id) on delete cascade,
  calibrated boolean not null default false,
  active_mode text not null default 'normal' check (active_mode in ('normal', 'gf')),
  default_editor text not null default 'vscode' check (default_editor in ('vscode', 'antigravity')),
  focus_locked_until timestamptz null,
  updated_at timestamptz not null default timezone('utc', now())
);

alter table public.user_settings enable row level security;

drop policy if exists "Users read own settings" on public.user_settings;
create policy "Users read own settings"
  on public.user_settings
  for select
  using (auth.uid() = user_id);

drop policy if exists "Users insert own settings" on public.user_settings;
create policy "Users insert own settings"
  on public.user_settings
  for insert
  with check (auth.uid() = user_id);

drop policy if exists "Users update own settings" on public.user_settings;
create policy "Users update own settings"
  on public.user_settings
  for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "Users delete own settings" on public.user_settings;
create policy "Users delete own settings"
  on public.user_settings
  for delete
  using (auth.uid() = user_id);

create or replace function public.set_user_settings_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = timezone('utc', now());
  return new;
end;
$$;

drop trigger if exists trg_user_settings_updated_at on public.user_settings;
create trigger trg_user_settings_updated_at
  before update on public.user_settings
  for each row
  execute function public.set_user_settings_updated_at();
