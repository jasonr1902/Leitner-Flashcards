-- Leitner Flashcards: run this once in Supabase → SQL Editor → New query.
-- One table holds every record (sets, cards, progress, study logs) as JSON.

create table if not exists public.items (
  user_id           uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  id                text        not null,
  kind              text        not null,
  data              jsonb       not null default '{}'::jsonb,
  updated_at        bigint      not null,              -- client time (ms) of the last edit
  deleted           boolean     not null default false,
  server_updated_at timestamptz not null default clock_timestamp(),
  primary key (user_id, id)
);

create index if not exists items_user_server_updated on public.items (user_id, server_updated_at);

-- Expose the table to signed-in users through the Data API (RLS below still applies).
grant select, insert, update, delete on public.items to authenticated;
revoke all on public.items from anon;

-- Row-level security: each user sees and writes only their own rows.
alter table public.items enable row level security;

drop policy if exists "own rows" on public.items;
create policy "own rows" on public.items
  for all
  to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

-- Last write wins: ignore an update that carries an older edit time,
-- and stamp server_updated_at so other devices can pull the change.
create or replace function public.items_lww()
returns trigger
language plpgsql
as $$
begin
  if new.updated_at < old.updated_at then
    return null;  -- keep the newer row already stored
  end if;
  new.server_updated_at := clock_timestamp();
  return new;
end;
$$;

drop trigger if exists items_lww on public.items;
create trigger items_lww
  before update on public.items
  for each row execute function public.items_lww();
