# Phase 10: the real notifications bell (design, verified 18 Oct 2026)

Files here: `bell-migration-draft.sql` (verified migration: new kinds, read rule, status_notify trigger, ask_for_update + reopen_task changes, my_notifications()), `rls-bell-checks.sql` (checks to insert before the final `\echo All checks passed` in supabase/tests/rls.sql), `pg-harness/` (throwaway local Postgres runner: `PROJECT=<project copy> zsh run.sh`).

## Database
- New kinds: `update_asked` (to assignees, from ask_for_update), `reopened` (to assignees, from reopen_task; the reason is read live from its chat message, so edits/deletes follow), `review` (to the creator when an assignee's Done goes to In review, any path), `approved` (to assignees on In review → Done; optional).
- Duplicate rule: in the bell, a `message` row is hidden while the newest event in its chat has its own row (same `created_at`, one transaction). "Ravi mentioned you" shows once.
- Read rule: the select policy also requires the task is visible and not binned (covers Data API, my_notifications, task_list unread and Realtime). Titles come from tasks under the reader's rules.
- reopen_task becomes security definer with its own checks (active person, creator, not binned).
- Already in place: own-row read_at grant ("Mark all read" passes `upTo` = newest shown created_at as a STRING, never via JS Date), mark_task_read clears every kind for the task, removal deletes rows, pg_cron jobs (tidy read rows > 90 days; due reminders) — check pg_cron on live: `select extname from pg_extension where extname='pg_cron'; select jobname, schedule, active from cron.job;`.

## Data layer
- lib/types.ts: Notification.kind += "update_asked" | "reopened" | "review" | "approved"; `type Bell = { items: Notification[]; unread: number }`.
- lib/data/tasks.ts: `listNotifications(): Promise<Bell>` (my_notifications RPC, actor via person()); `markNotificationsRead(which: { id } | { upTo })`.
- app/(app)/actions.ts: `loadBell()`, `readNotifications(which)` (validate id with isId; upTo with a timestamp regex, passed through unchanged).
- lib/data/realtime.ts: factor subscribeTask's body into a private `listen(name, changes[], onChange)` (keep setAuth, fresh topic, wait:true, 300 ms debounce, CLOSED backoff, reload on SUBSCRIBED/visibility); add `subscribeNotifications(meId, onChange)` on INSERT/UPDATE of notifications filtered user_id=eq.<me>. (On AWS: swap for a 10–15 s poll behind the same function.)

## UI (components/TopBar.tsx, tokens only, Day + Night)
- TopBar takes `bell: Bell` (+ `onLive?`); all six pages (/, /team, /bin, /profile, /tasks/new, /overview) load listNotifications() and pass it; MainScreen's onLive = 1 s debounced router.refresh() (card badges, latest line, newly assigned tasks).
- Live: subscribeNotifications → reload (request counter so a late reply never wins); also reload when the bell opens.
- Sentences: "{Ravi} assigned you {title}", "{n} new messages in {title}", "{Ravi} mentioned you in {title}", "{title} is due tomorrow", "{Meera} asked for an update on {title}", "{Priya} reopened {title}" (+ quoted reason), "{Ravi} sent {title} for review", "{Meera} approved {title}". Preview line-clamp-2; Today / Earlier groups (company time zone); unread dot + sr-only "Unread."; rows min-h-11 buttons.
- Tap: mark read optimistically, focus back on the bell, open the task — chat for message, mention, update_asked, reopened; the task for the rest (other pages: /?task=…(&chat=1)).
- "Mark all read" (only when unread): optimistic, then readNotifications({ upTo: items[0].created_at }), focus to the heading; failure → error line + reload. Empty: "You're all caught up." Load failure: "Couldn't load notifications." + Try again.
- Badge red, 9+, aria-hidden; bell label "Notifications, N unread"; polite live line when the count goes up.
- Desktop: the existing 360 px Popover, list max-h-[min(60vh,480px)]. Phone (<640 px): full-screen opaque bg-frosted native <dialog> (showModal, scroll lock, safe areas, "Mark all read" + "Done"); a tap closes it first.
- Remove lib/fake-data.ts notifications once wired.

## Test plan (two browsers, throwaway qa.*@inloop-qa-7f3a.dev accounts)
assign → live badge; 3 messages → one "3 new messages" row; mention → one row, chat clears all; ask for update; send for review → creator; reopen with reason, edit, delete → bell follows; approve; Mark all read across two tabs; bin/restore; removed from task; private task invisible to the manager; bell live on Team/Bin/Profile/New task/Overview; phone sheet; keyboard/VoiceOver; tab hidden 2 min then catch-up; due tomorrow via `select private.send_due_reminders();`; 10+ rows → 9+.
