-- Run once in Supabase: SQL Editor > New query > paste > Run.
-- Every table is locked, so a signed-in person can only reach their own rows (Row Level Security).

begin;

create table public.profiles (
  id uuid primary key references auth.users on delete cascade,
  plan text not null default 'free' check (plan in ('free', 'pro')),   -- only the server can change this
  created_at timestamptz not null default now()
);

create table public.user_data (
  id uuid primary key references auth.users on delete cascade,
  cv text not null default '' check (length(cv) <= 60000),
  notes text not null default '' check (length(notes) <= 60000),
  settings jsonb not null default '{}'::jsonb check (length(settings::text) <= 4000),
  updated_at timestamptz not null default now()
);

create table public.history (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users on delete cascade,
  question text not null check (length(question) <= 4000),
  answer jsonb not null check (length(answer::text) <= 20000),
  tone text check (length(tone) <= 40),
  pinned boolean not null default false,
  created_at timestamptz not null default now()
);
create index history_owner on public.history (user_id, created_at desc);

-- What each person used today. "helpers" are small background jobs, such as fixing misheard words.
create table public.usage (
  user_id uuid not null references auth.users on delete cascade,
  day date not null default current_date,
  answers int not null default 0,
  transcriptions int not null default 0,
  helpers int not null default 0,
  audio_seconds int not null default 0,
  interviews int not null default 0,
  reviews int not null default 0,
  refunds int not null default 0,   -- interviews given back because they never connected
  primary key (user_id, day)
);

-- What everybody used today, so one bad day can never run up a big bill.
create table public.usage_total (
  day date primary key default current_date,
  calls int not null default 0
);

-- ---------- locks ----------
alter table public.profiles    enable row level security;
alter table public.user_data   enable row level security;
alter table public.history     enable row level security;
alter table public.usage       enable row level security;
alter table public.usage_total enable row level security;   -- no policy: nobody but the server can read it

revoke all on public.profiles, public.user_data, public.history, public.usage, public.usage_total from public, anon, authenticated;
grant select on public.profiles, public.usage to authenticated;
grant select on public.user_data to authenticated;
grant update (cv, notes, settings, updated_at) on public.user_data to authenticated;
grant select, delete on public.history to authenticated;
grant insert (user_id, question, answer, tone, pinned, created_at) on public.history to authenticated;
grant update (answer, pinned) on public.history to authenticated;
grant all on public.profiles, public.user_data, public.history, public.usage, public.usage_total to service_role;

create policy "read own profile" on public.profiles  for select to authenticated using ((select auth.uid()) = id);
create policy "read own usage"   on public.usage     for select to authenticated using ((select auth.uid()) = user_id);
create policy "read own data"    on public.user_data for select to authenticated using ((select auth.uid()) = id);
create policy "change own data"  on public.user_data for update to authenticated using ((select auth.uid()) = id) with check ((select auth.uid()) = id);
create policy "own history"      on public.history   for all    to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
-- Nobody can change their own plan or reset their own usage: there is no permission for it.

-- ---------- a new person signs up ----------
create function public.handle_new_user() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id) values (new.id);
  insert into public.user_data (id) values (new.id);
  return new;
end $$;
create trigger on_auth_user_created after insert on auth.users for each row execute function public.handle_new_user();

-- ---------- keep at most 500 saved answers each; the oldest unpinned ones go first ----------
create function public.trim_history() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform pg_advisory_xact_lock(hashtextextended(new.user_id::text, 0));
  delete from public.history where id in (
    select h.id from public.history h where h.user_id = new.user_id
    order by h.pinned desc, h.created_at desc, h.id desc offset 500);
  return null;
end $$;
create trigger history_trim after insert on public.history for each row execute function public.trim_history();

-- ---------- daily limits ----------
-- Checks and counts in one step, so pressing a button many times at once cannot get past the limit.
-- Returns 'ok', 'limit' (this person is done for today) or 'busy' (the whole app is done for today).
create function public.reserve_usage(p_user uuid, p_kind text, p_limit int, p_total int) returns text
language plpgsql security definer set search_path = '' as $$
declare got boolean;
begin
  insert into public.usage (user_id, day) values (p_user, current_date) on conflict do nothing;
  insert into public.usage_total (day) values (current_date) on conflict do nothing;
  if p_kind = 'answer' then
    update public.usage set answers = answers + 1 where user_id = p_user and day = current_date and answers < p_limit;
  elsif p_kind = 'voice' then
    update public.usage set transcriptions = transcriptions + 1 where user_id = p_user and day = current_date and transcriptions < p_limit;
  elsif p_kind = 'helper' then
    update public.usage set helpers = helpers + 1 where user_id = p_user and day = current_date and helpers < p_limit;
  elsif p_kind = 'interview' then
    update public.usage set interviews = interviews + 1 where user_id = p_user and day = current_date and interviews < p_limit;
  elsif p_kind = 'review' then
    update public.usage set reviews = reviews + 1 where user_id = p_user and day = current_date and reviews < p_limit;
  else
    raise exception 'unknown kind';
  end if;
  got := found;
  if not got then return 'limit'; end if;
  update public.usage_total set calls = calls + 1 where day = current_date and calls < p_total;
  if not found then
    perform public.release_usage(p_user, p_kind, false);
    return 'busy';
  end if;
  return 'ok';
end $$;

-- Gives the turn back when the AI service failed, so people are not charged for errors.
create function public.release_usage(p_user uuid, p_kind text, p_also_total boolean default true) returns void
language sql security definer set search_path = '' as $$
  update public.usage set
    answers        = greatest(0, answers        - (p_kind = 'answer')::int),
    transcriptions = greatest(0, transcriptions - (p_kind = 'voice')::int),
    helpers        = greatest(0, helpers        - (p_kind = 'helper')::int),
    interviews     = greatest(0, interviews     - (p_kind = 'interview')::int),
    reviews        = greatest(0, reviews        - (p_kind = 'review')::int)
  where user_id = p_user and day = current_date;
  update public.usage_total set calls = greatest(0, calls - 1) where p_also_total and day = current_date;
$$;

create function public.add_audio(p_user uuid, p_seconds int) returns void
language sql security definer set search_path = '' as $$
  update public.usage set audio_seconds = audio_seconds + greatest(0, p_seconds) where user_id = p_user and day = current_date;
$$;

-- An interview that never connected does not count. At most three a day, so this cannot be used to get around the limit.
create function public.refund_interview(p_user uuid) returns void
language sql security definer set search_path = '' as $$
  update public.usage set interviews = interviews - 1, refunds = refunds + 1
  where user_id = p_user and day = current_date and interviews > 0 and refunds < 3;
$$;

-- Only the server may call these.
revoke all on function public.handle_new_user(), public.trim_history(), public.reserve_usage(uuid, text, int, int),
  public.release_usage(uuid, text, boolean), public.add_audio(uuid, int), public.refund_interview(uuid) from public, anon, authenticated;
grant execute on function public.reserve_usage(uuid, text, int, int), public.release_usage(uuid, text, boolean), public.add_audio(uuid, int), public.refund_interview(uuid) to service_role;

commit;
