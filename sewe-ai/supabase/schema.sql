-- SEWE AI database. Paste into Supabase: SQL Editor -> New query -> Run. Safe to run again.
--
-- Two tables, both locked with row-level security: a signed-in user can read and change only
-- rows whose user_id is their own id. The anon key in the web app cannot get around this.
-- The Anthropic API key is NOT stored here; it stays in the user's browser.

-- ---------- profiles: one row per user, everything autofill needs ----------
create table if not exists public.profiles (
  user_id          uuid primary key references auth.users (id) on delete cascade,
  first_name       text not null default '',
  last_name        text not null default '',
  preferred_name   text not null default '',
  pronouns         text not null default '',
  email            text not null default '',
  phone            text not null default '',
  address          text not null default '',
  address2         text not null default '',
  city             text not null default '',
  state            text not null default '',
  zip              text not null default '',
  country          text not null default '',
  linkedin         text not null default '',
  github           text not null default '',
  website          text not null default '',
  school           text not null default '',
  degree           text not null default '',
  major            text not null default '',
  grad_date        text not null default '',
  gpa              text not null default '',
  current_company  text not null default '',
  current_title    text not null default '',
  work_auth        text not null default '',   -- "Yes" / "No": authorized to work in the US
  sponsorship      text not null default '',   -- "Yes" / "No": needs visa sponsorship now or later
  work_history     jsonb not null default '[]'::jsonb,  -- [{company, title, location, start, end, current, description}]
  answers          jsonb not null default '[]'::jsonb,  -- saved answers: [{keywords, answer}]
  resume_text      text not null default '',
  preferences      text not null default '',   -- what jobs he wants, in his own words (used for grading)
  models           jsonb not null default '{}'::jsonb,  -- AI model per pipeline step: {"grade": "claude-haiku-5-5", ...}
  updated_at       timestamptz not null default now(),
  constraint profiles_work_history_is_array check (jsonb_typeof(work_history) = 'array'),
  constraint profiles_answers_is_array check (jsonb_typeof(answers) = 'array'),
  constraint profiles_models_is_object check (jsonb_typeof(models) = 'object'),
  constraint profiles_resume_size check (length(resume_text) <= 50000)
);

-- ---------- jobs: the tracker ----------
create table if not exists public.jobs (
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  id          text not null,            -- created in the browser (crypto.randomUUID)
  company     text not null default '',
  title       text not null default '',
  link        text not null default '',
  site        text not null default '',
  location    text not null default '',
  pay         text not null default '',
  date        text not null default '',
  stage       text not null default 'Saved',
  notes       text not null default '',
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  primary key (user_id, id),
  constraint jobs_id_size check (length(id) between 1 and 100),
  constraint jobs_notes_size check (length(notes) <= 20000)
);
create index if not exists jobs_user_updated on public.jobs (user_id, updated_at desc);

-- ---------- row-level security ----------
alter table public.profiles enable row level security;
alter table public.jobs enable row level security;

drop policy if exists "own profile: read" on public.profiles;
drop policy if exists "own profile: insert" on public.profiles;
drop policy if exists "own profile: update" on public.profiles;
drop policy if exists "own profile: delete" on public.profiles;
create policy "own profile: read"   on public.profiles for select to authenticated using ((select auth.uid()) = user_id);
create policy "own profile: insert" on public.profiles for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "own profile: update" on public.profiles for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "own profile: delete" on public.profiles for delete to authenticated using ((select auth.uid()) = user_id);

drop policy if exists "own jobs: read" on public.jobs;
drop policy if exists "own jobs: insert" on public.jobs;
drop policy if exists "own jobs: update" on public.jobs;
drop policy if exists "own jobs: delete" on public.jobs;
create policy "own jobs: read"   on public.jobs for select to authenticated using ((select auth.uid()) = user_id);
create policy "own jobs: insert" on public.jobs for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "own jobs: update" on public.jobs for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "own jobs: delete" on public.jobs for delete to authenticated using ((select auth.uid()) = user_id);

-- Signed-out visitors (the anon role) get nothing at all.
revoke all on public.profiles from anon;
revoke all on public.jobs from anon;
grant select, insert, update, delete on public.profiles to authenticated;
grant select, insert, update, delete on public.jobs to authenticated;

-- ---------- delete my account ----------
-- Lets a signed-in user delete their own login. Their profile and jobs go with it
-- (on delete cascade). It runs with the owner's rights because the auth schema is
-- not writable by users, but it can only ever touch the caller's own row.
create or replace function public.delete_my_account()
returns void
language sql
security definer
set search_path = ''
as $$
  delete from auth.users where id = (select auth.uid());
$$;
revoke all on function public.delete_my_account() from public, anon;
grant execute on function public.delete_my_account() to authenticated;
