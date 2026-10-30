# Phase 10c: expected time per person, and a better export

Owner's answers, 18 Oct 2026, 17:20.
- **Expected time is per assignee.** The person who gave the task (the creator) sets each assignee's planned time, for example Ravi 4h and Priya 2h.
- **Going over:** a red "Over by 2h 1m" on the task panel and on the task card.
- **One bell notification to the creator** when a person first goes over.
- **Team overview:** planned versus spent.
- **Export:** a real **PDF report** (the jspdf library, approved), and the conversation text file as a **formal record** (sample below).

## Database (one migration)
**`task_assignees` gains**
- `planned_min int null check (planned_min between 1 and 100000)`.
- `over_notified_at timestamptz null`: when that person's going over was announced.

**`public.set_planned_time(p_task uuid, p_user uuid, p_minutes int) returns void`**
- Security definer, with an active-caller check.
- Only the task's creator may call it, and the task must not be binned. `p_user` must be an assignee.
- `p_minutes` null clears it. Each change resets `over_notified_at` to null.
- Errors: 42501 "Only the person who gave this task can plan its time.", 22023 "Choose between 1 minute and 100,000 minutes."

**Over-time check:** a trigger on `time_entries`, after insert, update of minutes, or delete.
- For that (task, person), finished minutes = the sum of `minutes` that are not null.
- If `planned_min` is set and finished minutes go above it while `over_notified_at` is null:
  - insert a notification of kind **`over_time`** for the task's creator (unless the creator is that person);
  - `actor_id` = the person;
  - `preview` = e.g. "6h 1m of 4h planned";
  - set `over_notified_at = now()`.
- If finished minutes drop back to the plan or below, reset `over_notified_at` to null, so going over again announces again.
- Running timers count when they're stopped. The app shows a running timer's over-time live.

**Notifications:** add `'over_time'` to `notifications_kind_check`. The bell sentence is "{Ravi} went over the planned time on {title}", and it opens the task.

**`task_list` assignees** each gain:
- `planned_min` (int or null);
- `spent_min`: that person's finished minutes on the task.

Keep every existing field.

**`team_overview()`** cards gain:
- `planned_open_min`: the sum of the person's `planned_min` over their open tasks;
- `spent_open_min`: their finished minutes on those same tasks.

**Tests:** extend `supabase/tests/rls.sql`. Cover:
- who may plan time;
- the bounds;
- the notification firing exactly once, and again after dropping below the plan;
- no notification when the creator is the person;
- the new fields in `task_list` and `team_overview`.

Checks must not assume only test people exist, because the live database has real people. Every UPDATE or DELETE in a function needs a WHERE: Supabase's API refuses one without (`pg_safeupdate`).

## App
- `lib/types.ts`:
  - `Assignee` gains `planned_min: number | null` and `spent_min: number`;
  - `Notification.kind` gains `"over_time"`;
  - `TeamCard` gains `planned_open_min` and `spent_open_min`.
- Data and actions: `setPlannedTime(taskId, userId, minutes | null)`.
- Task panel:
  - each assignee row shows "2h 10m of 4h". It goes red "Over by 1h 5m" when over, and the current person's running timer counts live;
  - the planned time is set only when the task is created (New task's "Time needed"); the panel shows it but can't change it (owner, 18 Oct 18:37);
  - the Time row's total shows "6h 1m of 6h planned".
- Task card: a small red "Over" mark next to the time pill when any assignee is over.
- New task form: an optional "Time needed" for each assignee, saved with `set_planned_time` after the task is created.
- Bell: the `over_time` sentence. Team overview: planned versus spent on open tasks.

## Export (lib/export.ts)
**Report.pdf**, built in the browser with jspdf (loaded only when exporting), in Urbanist (static TTF files in `public/fonts/`, OFL licence included):
1. A cover: the task's title, status, priority, dates, who gave it, and the assignees with when they tapped Got it.
2. A summary: time spent against planned for each person (over in red), the checklist done, and the number of files.
3. Description and tags.
4. The checklist.
5. The activity timeline.
6. The conversation by day, with replies, edits, deleted messages, voice notes and file references.
7. A files list with the paths in the zip.

It uses the app's ink and greys and a subtle accent, A4 pages, and page numbers in the footer.

**Conversation.txt** (UTF-8 with a BOM, CRLF line endings), a formal record:
```
TASK      Q4 vendor report
STATUS    Done · approved 21 Oct 2026
ASSIGNED  Nit Gami → Ravi Kumar, Priya Nair
DATES     17 Oct – 21 Oct 2026
TIME      Ravi Kumar 4h 10m of 4h (over by 10m) · Priya Nair 1h 51m of 2h
CHECKLIST 5 of 5 done

================ Monday 20 October 2026 ================

10:42  Ravi Kumar
       Draft is ready. Adding the freight numbers tonight.

10:58  Priya Nair  (replying to Ravi: "Draft is ready…")
       @Nit Gami the budget sheet is in.
       [file] Files/Documents/20 Oct – Priya – q4-budget.pdf

11:05  Ravi Kumar changed the status to In review
```

Report.html is replaced by Report.pdf. Conversation.txt and the `Files/` folders stay.
