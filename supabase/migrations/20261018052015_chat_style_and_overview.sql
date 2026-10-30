-- Chat style and the team overview (Phase 9).
--
-- Chat style: each person picks one of 12 chat themes and a background for their chats in Profile:
-- none, one of the four photos that ship with the app (public/), or a photo of their own. It changes
-- only their own view, and it is kept on their profile, so it follows them to every device. Nobody
-- else reads or changes it: the three new columns are kept out of what people can read of each
-- other's profiles, and set_my_chat_style and my_chat_style only ever touch your own row.
--
-- Team overview: one card per person you oversee (everyone for Top Management, their reports for a
-- manager) with their open, in-review, recently done and overdue work, the hours they logged this
-- week, whether their timer runs and whether they're on leave. Counted only over the tasks you can
-- see, and never the bin.

-- Chat style -------------------------------------------------------------------------------------

-- The keys are CHAT_THEMES and CHAT_BGS in lib/types.ts. An own photo sits in your folder of the
-- public "avatars" bucket as {your id}/chat-bg-{random id}.jpg: a name no profile photo has (so
-- neither can stand in for the other), in your own folder, and of a shape that can't break out of
-- the CSS url() it is shown with. It is there exactly when the background is your own.
alter table public.profiles
  add column chat_theme text not null default 'inloop' check (chat_theme in ('inloop', 'indigo', 'thread', 'midnight',
    'aubergine', 'notebook', 'monsoon', 'marigold', 'graphite', 'sky', 'forest', 'dusk')),
  add column chat_bg text not null default 'none' check (chat_bg in ('none', 'lotus', 'himalaya', 'hills', 'sea', 'own')),
  add column chat_bg_path text,
  add constraint profiles_chat_bg_path_shape check (
    split_part(chat_bg_path, '/', 1) = id::text and chat_bg_path ~ '^[0-9a-f-]{36}/chat-bg-[0-9a-f-]{36}\.jpg$'),
  add constraint profiles_chat_bg_own check ((chat_bg = 'own') = (chat_bg_path is not null));

-- People read each other's profiles column by column from now on, so the chat style stays private:
-- a photo in the public bucket is only as private as its address. A column added to profiles later
-- is hidden too, until it is added here.
revoke select on public.profiles from authenticated;
grant select (id, full_name, email, role, manager_id, joined_at, deactivated_at, created_at, avatar_path, away_until)
  on public.profiles to authenticated;

-- Your own chat style, for the app to dress your chats with (getMe in lib/data/auth.ts).
create function public.my_chat_style()
returns table (chat_theme text, chat_bg text, chat_bg_path text)
language sql stable security definer set search_path = '' as $$
  select p.chat_theme, p.chat_bg, p.chat_bg_path from public.profiles p
  where p.id = (select auth.uid()) and p.deactivated_at is null
$$;

-- Your own chat style: a theme and a background, and for your own background (own) the photo you
-- stored for it. Returns the photo it replaced, if any, for the app to remove: the storage rules let
-- only you remove files from your folder. Saving the same style again replaces nothing.
create function public.set_my_chat_style(p_theme text, p_bg text, p_path text default null) returns text
language plpgsql security definer set search_path = '' as $$
declare
  v_old text;
begin
  if (select private.my_role()) is null then
    raise exception using errcode = '42501', message = 'You can only change your own chat.';
  elsif p_theme is null or p_theme not in ('inloop', 'indigo', 'thread', 'midnight', 'aubergine', 'notebook', 'monsoon',
    'marigold', 'graphite', 'sky', 'forest', 'dusk') then
    raise exception using errcode = '22023', message = 'Choose one of the chat themes.';
  elsif p_bg is null or p_bg not in ('none', 'lotus', 'himalaya', 'hills', 'sea', 'own') then
    raise exception using errcode = '22023', message = 'Choose one of the chat backgrounds.';
  elsif p_bg = 'own' and p_path is null then
    raise exception using errcode = '22023', message = 'Add a photo to use your own background.';
  elsif p_bg <> 'own' and p_path is not null then
    raise exception using errcode = '22023', message = 'Only your own background takes a photo.';
  elsif split_part(p_path, '/', 1) <> (select auth.uid())::text then
    raise exception using errcode = '42501', message = 'You can only use a photo from your own folder.';
  elsif p_path !~ '^[0-9a-f-]{36}/chat-bg-[0-9a-f-]{36}\.jpg$' then
    raise exception using errcode = '22023', message = 'That photo can’t be used. Add it again.';
  end if;
  select chat_bg_path into v_old from public.profiles where id = (select auth.uid()) for update;
  update public.profiles set chat_theme = p_theme, chat_bg = p_bg, chat_bg_path = p_path where id = (select auth.uid());
  return nullif(v_old, p_path);
end $$;

-- Team overview --------------------------------------------------------------------------------

-- One card per person you oversee: everyone active except you for Top Management; a manager's
-- reports (the rank rule keeps a manager's reporting chain to their direct reports); nobody for an
-- employee. Runs as the caller, so the usual rules pick the tasks that count (a private task stays
-- out of a manager's numbers, as it stays out of their list), and the bin never counts. Days are
-- company days (Asia/Kolkata, as TIMEZONE in lib/config.ts); "the last 7 days" is today and the six
-- before it.
--   open_assigned  open tasks assigned to them (not done, so in review too), as the Team page counts
--   in_review      of those, the ones waiting for their creator's approval
--   done_7d        tasks of theirs approved in the last 7 days
--   overdue        open tasks of theirs due before today, as the task list marks them
--   minutes_7d     the time they logged on days in the last 7. A running timer counts up to now, at
--                  most a day, as private.timer_minutes counts it when it stops.
--   running        their timer runs on one of these tasks right now
create function public.team_overview()
returns table (
  id uuid, full_name text, avatar_path text, role text, manager_id uuid, away_until date,
  open_assigned int, in_review int, done_7d int, overdue int, minutes_7d int, running boolean
)
language sql stable set search_path = '' as $$
  with today as (
    select (now() at time zone 'Asia/Kolkata')::date as d
  ), work as (
    select a.user_id,
      count(*) filter (where t.status <> 'done') as open_assigned,
      count(*) filter (where t.status = 'in_review') as in_review,
      count(*) filter (where t.status = 'done' and (t.completed_at at time zone 'Asia/Kolkata')::date >= today.d - 6) as done_7d,
      count(*) filter (where t.status <> 'done' and t.due_date < today.d) as overdue
    from public.task_assignees a join public.tasks t on t.id = a.task_id cross join today
    where t.deleted_at is null
    group by a.user_id
  ), logged as (
    select e.user_id,
      sum(coalesce(e.minutes, least(greatest(round(extract(epoch from now() - e.started_at) / 60), 1), 1440)))
        filter (where (e.started_at at time zone 'Asia/Kolkata')::date >= today.d - 6) as minutes_7d,
      bool_or(e.minutes is null) as running
    from public.time_entries e join public.tasks t on t.id = e.task_id cross join today
    where t.deleted_at is null
    group by e.user_id
  )
  select p.id, p.full_name, p.avatar_path, p.role, p.manager_id, p.away_until,
    coalesce(w.open_assigned, 0)::int, coalesce(w.in_review, 0)::int, coalesce(w.done_7d, 0)::int,
    coalesce(w.overdue, 0)::int, coalesce(l.minutes_7d, 0)::int, coalesce(l.running, false)
  from public.profiles p
  left join work w on w.user_id = p.id
  left join logged l on l.user_id = p.id
  where p.deactivated_at is null and p.id <> (select auth.uid())
    and case (select private.my_role())
      when 'top_management' then true
      when 'manager' then p.manager_id = (select auth.uid())
      else false
    end
  order by p.full_name
$$;

-- Access ---------------------------------------------------------------------------------------
-- New functions start out executable by everyone; only signed-in people get these.

revoke all on function public.my_chat_style(), public.set_my_chat_style(text, text, text), public.team_overview()
  from public, anon, authenticated;
grant execute on function public.my_chat_style(), public.set_my_chat_style(text, text, text), public.team_overview()
  to authenticated;
