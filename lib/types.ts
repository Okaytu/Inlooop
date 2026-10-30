export type Role = "top_management" | "manager" | "employee";
export type Status = "todo" | "in_progress" | "in_review" | "done";
// Low · Medium · High · Critical: a priority, not a difficulty. The database holds the same keys
// (supabase/migrations/*_critical_priority.sql). Both server actions check against this one list.
export const PRIORITIES = ["low", "medium", "high", "critical"] as const;
export type Priority = (typeof PRIORITIES)[number];

// away_until: on leave until this day (YYYY-MM-DD), included, where the list carries it (search, the task panel).
export type Person = { id: string; full_name: string; avatar_url?: string | null; away_until?: string | null };
export type Me = Person & {
  email: string;
  role: Role;
  is_owner: boolean; // the owner: sees and chats on every task, and gives work to anyone active
  // The owner, outside the chain: in everyone's search, and named in full with "Owner" (the owner, 27 Oct 2026).
  owner: Person | null;
  features: { home_deadlines: boolean }; // Profile › Accessibility, on their account
};
// planned_min: the time the person who gave the task planned for this assignee (null: not planned);
// spent_min: their finished minutes on it (a running timer counts once it's stopped).
export type Assignee = Person & { acknowledged_at: string | null; planned_min: number | null; spent_min: number };

// A person as the Team page and the assignee picker see them.
export type Member = Person & {
  email: string;
  role: Role;
  manager_id: string | null;
  status: "active" | "invited" | "deactivated";
  open_assigned: number; // open tasks assigned to them
  open_created: number; // open tasks they created
  late: number; // open tasks assigned to them that are past due
  away_until: string | null; // on leave until this day (YYYY-MM-DD)
};

// The org chart (Team › Org chart, design/orgchart/PLAN.md). A layer is a ring of the orbit: position
// 0 is the centre (Top management); tier is what its people may do (the role they get).
export type Level = { id: string; name: string; position: number; tier: Role; count: number };
export type Department = { id: string; name: string };
// level_id null: not placed yet (the tray). orbit_angle: where their face was dropped, in degrees
// (null: the automatic team-by-team layout).
export type OrgPerson = Person & {
  role: Role;
  level_id: string | null;
  manager_id: string | null;
  orbit_angle: number | null;
  is_owner: boolean;
  status: "active" | "invited";
  departments: { id: string; is_lead: boolean }[];
};
export type OrgChart = { levels: Level[]; people: OrgPerson[]; departments: Department[] };
// One person's new place: layer (null: back to the tray), manager, and where their face goes.
export type OrgMove = { user: string; level: string | null; manager: string | null; angle: number | null };
export type DepartmentState = "out" | "member" | "lead";

// One person on the team overview: everyone for Top Management, their reports for a manager.
// Counted only over the tasks you can see, never the bin; "7d" is today and the six days before
// (company time). Their work is what their KPI page counts: given to them by someone else.
export type TeamCard = {
  id: string;
  full_name: string;
  avatar_url: string | null;
  role: Role;
  manager_id: string | null;
  away_until: string | null; // on leave until this day (YYYY-MM-DD), included; a past day means back
  joined_at: string | null; // null: invited, hasn't joined yet
  open_assigned: number; // open tasks given to them (not done, so in review too)
  in_review: number; // of those, waiting for their creator's approval
  done_7d: number; // approved in the chosen period (the last 7 days by default), after it was given to them
  overdue: number; // open and due before today
  minutes_7d: number; // finished time logged on days in the period; a timer still running counts for nothing
  running: boolean; // their timer is running on one of these tasks, whatever the period
  planned_open_min: number; // time planned for them across their open tasks
  spent_open_min: number; // their finished minutes on those same tasks
};

// One device signed in to your account (public.my_sessions). active_at: its token's latest refresh, so
// within the hour. current: this device.
// name: what its owner calls it ("Office laptop"), else null and the browser names it (lib/device.ts).
export type SignIn = { id: string; created_at: string; active_at: string; user_agent: string | null; current: boolean; name: string | null };

// What a server action returns: its data, or an error written for people.
export type Result<T = object> = ({ ok: true } & T) | { ok: false; error: string };

// A checklist line inside a task: optional note, person and date; struck through when done.
export type ChecklistItem = {
  id: string;
  title: string;
  note: string;
  assignee: Person | null;
  due_date: string | null;
  done: boolean;
};

export type Task = {
  id: string;
  title: string;
  description: string;
  priority: Priority;
  status: Status;
  start_date: string | null; // YYYY-MM-DD, optional; shown as a range up to the due date
  due_date: string | null; // YYYY-MM-DD
  tags: string[];
  starred: boolean; // by the signed-in person
  private: boolean; // Top Management only; hidden from the assignees' managers
  checklist: ChecklistItem[]; // its items, for the people on the task; [] for everyone else
  progress: { done: number; total: number }; // the checklist's progress, for everyone who can see the task
  // Finished minutes, in all and by you, and when your own timer on this task started (null when it isn't running).
  time: { total_min: number; mine_min: number; running_since: string | null };
  created_by: Person;
  assignees: Assignee[];
  unread: number;
  latest: { sender: string; body: string; at: string; voice: boolean } | null; // newest chat message, for members; no text for a file or voice note
  update_asked_at: string | null; // when someone last asked for an update
  // You asked for an update on this task, so you may read its chat, files and activity, though
  // you're not on it (supabase/migrations/*_update_asker_reads_chat.sql). Reading only: nothing you
  // can write follows from it. Optional, like deleted_at: every task_list row carries it, a made-up
  // task (the chat preview in Profile) doesn't.
  asked_by_me?: boolean;
  created_at: string;
  completed_at: string | null;
  deleted_at?: string | null; // in the bin since
};

export type Attachment = {
  id: string;
  file_name: string;
  mime_type: string;
  size: number;
  duration_ms: number | null; // a voice note's length (up to MAX_VOICE_SECONDS); null for any other file
  uploaded_by: Person;
  created_at: string;
  url?: string; // opens it: inline for photos, videos and audio (voice notes), a download for anything else
  download?: string; // always downloads (for "Download all")
};

export type Message = {
  id: string;
  sender: Person;
  kind: "text" | "activity";
  body: string; // "" for a file or voice note sent alone, and once deleted
  reply_to: { id: string; sender_name: string; body: string; deleted: boolean } | null; // body: the text, or the file's name
  attachments: Attachment[]; // none once deleted
  created_at: string;
  edited_at: string | null; // "Edited"
  deleted_at: string | null; // "This message was deleted"
  locked?: boolean; // the reason for sending work back, reopening or extending: it stays as written
  // This browser only, until the server has it: "Sending…", or "Not sent · Tap to retry" (error: why).
  status?: "sending" | "failed";
  error?: string;
};

export type Thread = {
  messages: Message[];
  attachments: Attachment[]; // everything shared on the task: feeds Media and Files
  reads: Read[]; // each other member's, for your own messages' ticks (none for an update's asker)
  my_read_at: string | null; // when you last read the chat: "N new messages" goes above the first message after it
  time: TimeEntry[]; // every entry on the task, oldest first, for anyone who can see it: hours per person, your own to correct
  made_by?: Person | null; // who made the task, once it has moved on to someone else (a leaver's handover)
};

// Someone else on the task: when they last read its chat, and when the app last reached them (a page,
// the bell or a pop-up). Null: never.
export type Read = { id: string; read_at: string | null; received_at: string | null };

// One stretch of time logged on a task: its day (company time) and length; minutes is null while its timer runs.
export type TimeEntry = { id: string; person: Person; day: string; minutes: number | null };

export type Notification = {
  id: string;
  kind:
    | "assigned" | "message" | "mention" | "due_soon" | "update_asked" | "reopened" | "review" | "approved" | "over_time"
    | "due_in_2_days" | "overdue" | "extended" | "handed_over" | "timer_capped" | "finished" | "team_task" | "binned";
  task: { id: string; title: string };
  actor: Person | null;
  preview: string | null;
  count: number;
  read_at: string | null;
  created_at: string;
  back?: boolean; // reopened: sent back from review, not reopened after approval
};

// The bell: your unread rows and your latest ones, newest first, and how many of all your rows are unread.
export type Bell = { items: Notification[]; unread: number };

// One person's KPI page (/kpi/[id]): the facts person_kpis returns (supabase/migrations/
// *_person_kpis.sql, where the shape is written out); lib/kpi.ts works every number out of them.
// Times are ISO timestamps, days YYYY-MM-DD (company time). A task's events are its whole history,
// oldest first; a reason comes only with a send-back, a reopen or a due-date change.
export type KpiEvent = {
  kind: "started" | "to_do" | "submitted" | "taken_back" | "returned" | "approved" | "closed" | "reopened" | "due" | "update_asked" | "binned" | "restored";
  at: string;
  actor_id?: string; // missing: nobody signed in (a job, a script)
  old_due?: string; // due only; missing: none
  new_due?: string;
  reason?: string;
};
type KpiTaskBase = {
  id: string;
  title: string;
  priority: Priority;
  status: Status;
  private: boolean;
  created_by: string;
  created_at: string;
  due_date: string | null;
  completed_at: string | null;
  deleted_at?: string | null; // in the bin, and still counted: real work was done on it (done work always counts)
  events: KpiEvent[];
  msgs: { at: string; reply: boolean }[]; // the person's own text messages on it; never their text
};
// One of the person's assignments: when it was given to them, their Got it, the time planned for
// them and their finished minutes on it.
export type KpiTask = KpiTaskBase & {
  assigned_at: string;
  acknowledged_at: string | null;
  planned_min: number | null;
  minutes: number;
  solo: boolean; // nobody else is on it (now): their leave doesn't make it late
};
// A task the person gave someone else.
export type KpiGiven = KpiTaskBase & {
  assignees: { id: string; assigned_at: string; acknowledged_at: string | null; planned_min: number | null }[];
};
export type KpiData = {
  period: { from: string; to: string; since: string; today: string }; // since: where the tasks and time start (the trend's 12 weeks may reach back further than from)
  person: Person & {
    role: Role;
    layer: string | null;
    manager: { id: string; full_name: string } | null;
    departments: { name: string; is_lead: boolean }[];
    joined_at: string | null;
    created_at: string;
    deactivated_at: string | null; // left
    away_until: string | null;
  };
  tasks: KpiTask[];
  given: KpiGiven[];
  time: { day: string; minutes: number }[];
  leave: { from: string; until: string; self?: boolean; set?: string }[]; // their leave, both days included, recorded from 27 Oct 2026; self: set by them, on day set
  people: (Person & { flagged: boolean })[]; // everyone named in the history; flagged: sends work back far more than other reviewers (#25)
  reviews_baseline: number | null; // the typical send-back rate of reviewers with 5 or more reviews in the period, company-wide (0–1)
};

// The team dashboard on /deadlines: what team_dashboard returns (supabase/migrations/*_team_dashboard.sql,
// where the shape is written out). Counted over the tasks you can see, never the bin; days are
// YYYY-MM-DD in company time.
export type DashTask = {
  id: string;
  title: string;
  priority: Priority;
  status: Exclude<Status, "done">;
  due_date: string; // on the runway, everything has one
  first_due: string; // the date it had first; the same as due_date when it never moved
  mine: boolean; // you gave it
  update_asked_at: string | null;
  handed_in_at: string | null; // in review: when it was last handed in
  created_at: string;
  created_by: Person;
  assignees: (Person & { acknowledged_at: string | null })[];
  // Its latest change; actor is a first name, null when nobody signed in (a job, a script).
  last_event: {
    kind: "started" | "to_do" | "submitted" | "taken_back" | "returned" | "approved" | "closed" | "reopened" | "due" | "update_asked" | "binned" | "restored";
    at: string;
    actor: string | null;
    new_due: string | null;
  } | null;
  // Its latest chat message: the text only for the people on the task (null for anyone else).
  last_message: { sender: string; at: string; body: string | null; voice: boolean } | null;
};
// A reviewer on your team who sends work back far more often than others (KPI #25, last 90 days).
export type ReviewFlag = { person_id: string; sent_back_pct: number; typical_pct: number };
export type Dashboard = {
  today: string;
  counts: {
    overdue: number; // open and due before today, in review too
    in_review: number;
    finished_7d: number; // done today or in the 6 days before
    minutes_today: number; // the team's time today and yours; a running timer up to now, at most 24 h
    running_now: number; // the team's timers on now, and yours
    open_no_due: number; // open, no due date: not on the runway
    due_later: number; // open, due after the runway's 7 days
    columns: number[]; // how many tasks each runway column holds in all (it carries at most 40 of each)
  };
  runway: DashTask[]; // open work due within 7 days or overdue: by date, then priority, then title
  review_flags: ReviewFlag[];
};
