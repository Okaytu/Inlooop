# Inlooop

A simple task manager for a company with three levels (Top Management, managers, employees): assign work down the chain, track it, and talk about each task in its own chat, with files.

Next.js on Vercel, Supabase for the database, sign-in, files and live updates.

## Set up and run locally

You need Node 22 or later, a [Supabase](https://supabase.com) account and, for invite and password-reset emails, a [Resend](https://resend.com) account with a verified domain.

### 1. Create the database

1. Create a Supabase project. Pick the region closest to your team (Mumbai, `ap-south-1`, for India).
2. With the [Supabase CLI](https://supabase.com/docs/guides/cli), signed in (`supabase login`):

   ```sh
   supabase link --project-ref <ref>
   supabase db push
   ```

   This runs the files in `supabase/migrations/` in order: the tables, the access rules, the automatic actions, the private `attachments` file bucket and the daily reminder job. (Without the CLI, paste each file into **SQL Editor** in order.)
3. Optional: check the access rules. Copy a connection string from **Connect** (Session pooler), then run:

   ```sh
   psql "<connection string>" -f supabase/tests/rls.sql
   ```

   It acts as six test people, prints `All checks passed`, and rolls everything back, so nothing is left in your database.

### 2. Set up sign-in

1. **Email for "Forgot password" (Resend).** Supabase sends the reset email itself, and it won't accept custom email templates without it. In the dashboard, **Authentication → Emails → SMTP Settings**: turn on custom SMTP with host `smtp.resend.com`, port `465`, username `resend`, password a Resend API key, and a sender address on your verified domain. New custom SMTP starts at 30 emails an hour; raise it under **Rate Limits** before inviting a lot of people at once.
2. Apply `supabase/config.toml`. It turns sign-up off (people join by invite only), requires passwords of at least 8 characters, sets the Site URL that email links are built from, and installs the invite and reset emails from `supabase/templates/`:

   ```sh
   supabase config push
   ```

   The Site URL in `config.toml` is the live address (`https://app.inlooop.com`; the old `https://inloop-beta.vercel.app` sends pages there when `APP_ORIGIN` is set on Vercel); change it if yours differs. Links last 24 hours.
3. **Invite emails: Inlooop sends these itself** (`lib/mail.ts`, design C3 in `lib/inviteEmail.ts`). Set these in `.env.local` and in Vercel's environment variables, then redeploy:
   - **Gmail, for now:** `SMTP_HOST=smtp.gmail.com`, `SMTP_PORT=465`, `SMTP_USER` and `MAIL_FROM` = the Gmail address, `SMTP_PASS` = an app password (myaccount.google.com/apppasswords; it needs 2-Step Verification). Gmail sends up to 500 a day.
   - **On your own domain, later:** Resend (`smtp.resend.com`, `465`, user `resend`, password an API key) or Amazon SES's SMTP settings. Only these values change.
   - Optional `COMPANY_NAME`, shown on the invite ("Team pass · Acme").

   Until they're set, the Team page gives Top Management a one-time invite link to send themselves (WhatsApp works fine). Several people can be invited at once from a pasted list or a CSV (Team › Invite people › Several people).

### 3. Create the first Top Management account

1. **Authentication → Users → Add user → Create new user:** your email and a password, with **Auto Confirm User** on.
2. In **SQL Editor**, make that account Top Management:

   ```sql
   update public.profiles set role = 'top_management', full_name = 'Your Name'
   where email = 'you@yourcompany.com';
   ```

Everyone else gets an invite from the Team page (a link to send yourself, until email is set up).

### 4. Run the app

```sh
cp .env.example .env.local   # fill in the values: Project Settings → API Keys, and the project URL
npm install
npm run dev
```

Open http://localhost:3000 and sign in. Chrome on a computer offers **Install Inlooop** in the address bar. Phones need the live HTTPS address to install it.

After changing `.env.local`, restart `npm run dev`. A dev server still holding pages built with the old values can get stuck reloading.

### 5. The bin's daily clean-up (Vercel)

Deleted tasks wait in the bin for 30 days. A Vercel Cron job (`vercel.json`) then removes them and their files every night. Set `CRON_SECRET` in Vercel's environment variables to a long random string (for example `openssl rand -hex 32`); Vercel sends it with each call, and the route refuses calls without it.

### 6. Notifications on devices (web push)

Everything that lands in someone's bell can also pop up on their computer or phone, even with Inlooop in the background. Each person turns it on per device: in Profile, or from the ask in the bell. It needs:

1. **Keys.** Set `NEXT_PUBLIC_VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` and `PUSH_SECRET` in `.env.local` and in Vercel's environment variables. `.env.example` has a one-line command that makes the key pair. Changing the keys later means everyone turns notifications on again.
2. **Where the database sends new bell rows.** Run this once per database (Supabase's SQL editor, or `psql`), with your live address and the same `PUSH_SECRET`:

   ```sql
   insert into private.push_settings (url, secret) values ('https://your-app.example/api/push/send', '<PUSH_SECRET>')
   on conflict (id) do update set url = excluded.url, secret = excluded.secret;
   ```

   Without this row nothing is sent. The database can't reach `localhost`, so on your own computer the pop-ups stay quiet unless you call `/api/push/send` yourself.

The pieces: `supabase/migrations/*_push.sql` (devices, the trigger, what gets sent), `app/api/push/` (sending, and marking a clicked pop-up read), `lib/webpush.ts` (encryption and signing, checked by `node design/push/webpush-check.ts`), `public/sw.js` (shows them), `lib/push.ts` (turning them on and off).

## Where things are

- `supabase/migrations/`: the database. Every rule about who sees and does what is enforced here (row level security), not only in the UI. `supabase/tests/rls.sql` checks those rules.
- `lib/data/`: the only code that talks to Supabase. Moving to AWS later means replacing this folder and the Supabase-specific parts of the migration, which are marked "(Supabase)".
- `app/`: pages. `components/`: the interface.
