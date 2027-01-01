-- Hosted Supabase grants EXECUTE on every new function in `public`, and ALL on
-- every new table, directly to anon and authenticated through default
-- privileges. Earlier migrations ran `revoke ... from public`, which removes
-- only the PUBLIC grant, so the direct ones survived. Confirmed in production on
-- 2027-01-01: a signed-out request could call applied_migration_versions().
-- The local stack does not grant these by default, so its tests passed.
--
-- The functions that check is_leader() or has_app_role() refused such callers
-- anyway. The internal ones have no check because they were never meant to be
-- reachable: anon could take the collector lease with a far-future expiry and
-- stop collection, or read a saved lineup plan.

-- Objects created from here on. PUBLIC still gets EXECUTE on new functions (a
-- per-schema default cannot remove that), so new functions keep their own
-- `revoke ... from public`.
alter default privileges for role postgres in schema public
  revoke all on functions from anon, authenticated;
alter default privileges for role postgres in schema public
  revoke all on tables from anon, authenticated;

-- Close every function this project owns, then open only what the browser uses.
-- service_role's own grants are untouched.
do $$
declare
  owned_function regprocedure;
begin
  for owned_function in
    select procedure.oid::regprocedure
    from pg_catalog.pg_proc as procedure
    where procedure.pronamespace = 'public'::regnamespace
      and procedure.proowner = current_user::regrole
      and procedure.prokind = 'f'
  loop
    execute format('revoke all on function %s from public, anon, authenticated', owned_function);
  end loop;
end;
$$;

-- Each of these checks the caller's role itself, or runs with the caller's own
-- rights. supabase/tests/api_grants_test.sql holds the same list.
grant execute on function
  public.has_app_role(public.app_role),
  public.is_leader(),
  public.redeem_invitation(text),
  public.create_invitation(timestamptz),
  public.revoke_invitation(uuid),
  public.reissue_invitation(uuid, timestamptz),
  public.promote_to_admin(uuid),
  public.demote_to_leader(uuid),
  public.revoke_user_access(uuid),
  public.get_access_management_snapshot(integer),
  public.claim_player(text),
  public.decline_player_link(),
  public.link_player(uuid, text),
  public.unlink_player(uuid, text),
  public.list_linkable_players(text),
  public.ensure_cwl_daily_lineup_plan(text, text, smallint),
  public.save_cwl_daily_lineup_plan(text, text, smallint, integer, jsonb),
  public.set_cwl_daily_lineup_plan_lock(text, text, smallint, integer, boolean),
  public.reinherit_cwl_daily_lineup_plan(text, text, smallint, integer),
  public.ensure_cwl_applied_lineup(text, text, smallint),
  public.record_cwl_applied_lineup_change(text, text, smallint, text, text),
  public.undo_cwl_applied_lineup_change(text, text, smallint, integer),
  public.clear_cwl_applied_lineup_changes(text, text, smallint),
  public.seed_cwl_roll_call(text, text),
  public.set_cwl_bonuses_administered(text, text, boolean),
  public.regular_war_member_activity_window(text, integer),
  public.regular_war_member_activity_between(text, timestamptz, timestamptz),
  public.cwl_season_month(text)
to authenticated;

-- Previously reached service_role through PUBLIC.
grant execute on function public.cwl_season_month(text) to service_role;

-- RLS already denies these rows; this removes the reliance on RLS alone. Reads
-- by authenticated stay as they are, and only two tables are written directly
-- by the browser, both behind leader-only policies.
revoke all on all tables in schema public from anon;
revoke insert, update, delete, truncate, references, trigger
  on all tables in schema public from authenticated;
grant insert, update, delete on public.member_availability, public.cwl_roll_call to authenticated;
