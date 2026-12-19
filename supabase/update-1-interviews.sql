-- Run once, after schema.sql was already run in its first version. Adds interview counting. Deletes nothing.
begin;

alter table public.usage
  add column interviews int not null default 0,
  add column reviews int not null default 0,
  add column refunds int not null default 0;

create or replace function public.reserve_usage(p_user uuid, p_kind text, p_limit int, p_total int) returns text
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

create or replace function public.release_usage(p_user uuid, p_kind text, p_also_total boolean default true) returns void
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

create function public.refund_interview(p_user uuid) returns void
language sql security definer set search_path = '' as $$
  update public.usage set interviews = interviews - 1, refunds = refunds + 1
  where user_id = p_user and day = current_date and interviews > 0 and refunds < 3;
$$;

revoke all on function public.refund_interview(uuid) from public, anon, authenticated;
grant execute on function public.refund_interview(uuid) to service_role;

commit;
