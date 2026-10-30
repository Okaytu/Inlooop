export const APP_NAME = "Inlooop";

// ponytail: one company timezone decides "today" and "overdue"; store per-user zones if teams span regions.
// The database's reminder job uses the same zone (supabase/migrations/*_init.sql).
export const TIMEZONE = "Asia/Kolkata";

// Also the storage bucket's limit and a check on attachments in the migration.
export const MAX_FILES = 20; // per save; the upload actions check it too
export const MAX_UPLOAD_MB = 25;

// Chat. Each is also a rule in the database (supabase/migrations/*_live_chat.sql).
export const EDIT_MINUTES = 15; // your own messages can be edited or deleted this long after sending
export const MAX_VOICE_SECONDS = 120; // a voice note's longest length

// How long an invite or set-password link works: Supabase's otp_expiry (supabase/config.toml).
export const INVITE_HOURS = 24;

// A reviewer decides on work handed in within this many working days (Monday to Saturday, the
// holidays in lib/holidays.ts skipped); the KPI page holds them to it (owner, D3, 23 Oct 2026).
export const REVIEW_TARGET_DAYS = 2;
