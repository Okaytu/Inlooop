-- Deleting a task removes its messages and notifications. Without these, each removed
-- message scans the whole chat table for replies to it, and the task scans every
-- notification. (Found by the Supabase advisor on the live project.)
create index on public.messages (reply_to_id);
create index on public.notifications (task_id);
