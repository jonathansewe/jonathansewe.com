#!/usr/bin/env bash
# Runs supabase/schema.sql in a throwaway local Postgres that mimics Supabase's roles and auth.uid(),
# then proves each user sees and changes only their own rows. Needs: psql, a server (default: port 5433, socket /tmp).
#   PGPORT=5433 PGHOST=/tmp bash sewe-ai/tests/rls.test.sh
set -u
export PGHOST=${PGHOST:-/tmp} PGPORT=${PGPORT:-5433} PGUSER=${PGUSER:-postgres}
DIR=$(cd "$(dirname "$0")/.." && pwd)
DB=sewe_rls_$$
psql -q -d postgres -c "create database $DB" >/dev/null || exit 2
trap 'psql -q -d postgres -c "drop database $DB" >/dev/null' EXIT
q() { psql -X -q -t -A -v ON_ERROR_STOP=1 -d $DB "$@" 2>&1; }

# Supabase's pieces the schema relies on: roles, auth.users, auth.uid() from the request's JWT.
q <<'SQL' >/dev/null
do $$ begin
  if not exists (select from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
end $$;
create schema auth;
create table auth.users (id uuid primary key, email text);
create function auth.uid() returns uuid language sql stable as
  $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
grant usage on schema auth to anon, authenticated;
grant execute on function auth.uid() to anon, authenticated;
grant usage on schema public to anon, authenticated;
insert into auth.users values ('11111111-1111-1111-1111-111111111111', 'a@example.com'), ('22222222-2222-2222-2222-222222222222', 'b@example.com');
SQL
out=$(q -f "$DIR/supabase/schema.sql") || { echo "FAIL schema.sql runs: $out"; exit 1; }
out2=$(q -f "$DIR/supabase/schema.sql") || { echo "FAIL schema.sql runs twice: $out2"; exit 1; }

A=11111111-1111-1111-1111-111111111111; B=22222222-2222-2222-2222-222222222222
as() { local who=$1; shift; q -c "set role authenticated; set request.jwt.claim.sub = '$who'; $*"; }
pass=0; fail=0
check() { if [ "$2" = "$3" ]; then echo "PASS $1"; pass=$((pass+1)); else echo "FAIL $1 (got: $2, want: $3)"; fail=$((fail+1)); fi; }

as $A "insert into profiles (user_id, first_name, address) values ('$A', 'Ann', '1 Main St')" >/dev/null
as $A "insert into jobs (id, company) values ('j1', 'Acme')" >/dev/null
as $B "insert into jobs (id, company) values ('j1', 'Globex')" >/dev/null
check "user_id defaults to the signed-in user" "$(q -c "select user_id from jobs where company='Acme'")" "$A"
check "same job id allowed for two users" "$(q -c "select count(*) from jobs where id='j1'")" "2"
check "A reads own profile" "$(as $A "select first_name from profiles")" "Ann"
check "B cannot read A's profile" "$(as $B "select count(*) from profiles")" "0"
check "B sees only own jobs" "$(as $B "select string_agg(company, ',') from jobs")" "Globex"
as $B "update jobs set company='Hacked' where user_id='$A'" >/dev/null
as $B "delete from jobs where user_id='$A'" >/dev/null
as $B "update profiles set address='x' where user_id='$A'" >/dev/null
check "B cannot change or delete A's rows" "$(q -c "select company from jobs where user_id='$A'")|$(q -c "select address from profiles where user_id='$A'")" "Acme|1 Main St"
r=$(as $B "insert into jobs (user_id, id, company) values ('$A', 'j9', 'Planted')")
check "B cannot write a row as A" "$(echo "$r" | grep -c 'row-level security')" "1"
r=$(as $B "insert into profiles (user_id, first_name) values ('$A', 'Fake')")
check "B cannot create A's profile" "$(echo "$r" | grep -c -E 'row-level security|duplicate key')" "1"
r=$(as $A "update jobs set user_id='$B' where id='j1'")
check "A cannot hand a row to B" "$(echo "$r" | grep -c -E 'row-level security|duplicate key')$(q -c "select count(*) from jobs where user_id='$A'")" "11"
r=$(q -c "set role anon; select count(*) from jobs")
check "signed-out (anon) gets no access" "$(echo "$r" | grep -c 'permission denied')" "1"
r=$(as $A "update profiles set work_history='{}'::jsonb")
check "work_history must be a list" "$(echo "$r" | grep -c 'check constraint')" "1"
r=$(q -c "set role anon; select public.delete_my_account()")
check "signed-out (anon) cannot call delete_my_account" "$(echo "$r" | grep -c 'permission denied')$(q -c "select count(*) from auth.users")" "12"
as $B "select public.delete_my_account()" >/dev/null
check "B deletes own account: login, profile, jobs gone; A untouched" \
  "$(q -c "select string_agg(email, ',') from auth.users")|$(q -c "select count(*) from jobs where user_id='$B'")|$(q -c "select count(*) from jobs where user_id='$A'")|$(q -c "select count(*) from profiles where user_id='$A'")" \
  "a@example.com|0|1|1"
echo; echo "$pass passed, $fail failed"; [ $fail -eq 0 ]
