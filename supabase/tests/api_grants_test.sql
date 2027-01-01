BEGIN;

CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;

SELECT plan(7);

-- Exact lists, so a new function or table fails here until someone decides who
-- may reach it. Revoking from PUBLIC alone is not enough on hosted Supabase
-- (202701010001_lock_hosted_default_grants.sql).
SELECT is_empty(
    $$
    SELECT procedure.oid::regprocedure::text
    FROM pg_proc AS procedure
    WHERE procedure.pronamespace = 'public'::regnamespace
      AND has_function_privilege('anon', procedure.oid, 'EXECUTE')
    $$,
    'a signed-out caller can execute no function'
);

SELECT set_eq(
    $$
    SELECT procedure.proname::text
    FROM pg_proc AS procedure
    WHERE procedure.pronamespace = 'public'::regnamespace
      AND has_function_privilege('authenticated', procedure.oid, 'EXECUTE')
    $$,
    ARRAY[
        'has_app_role', 'is_leader', 'redeem_invitation', 'create_invitation',
        'revoke_invitation', 'reissue_invitation', 'promote_to_admin', 'demote_to_leader',
        'revoke_user_access', 'get_access_management_snapshot', 'claim_player',
        'decline_player_link', 'link_player', 'unlink_player', 'list_linkable_players',
        'ensure_cwl_daily_lineup_plan', 'save_cwl_daily_lineup_plan',
        'set_cwl_daily_lineup_plan_lock', 'reinherit_cwl_daily_lineup_plan',
        'ensure_cwl_applied_lineup', 'record_cwl_applied_lineup_change',
        'undo_cwl_applied_lineup_change', 'clear_cwl_applied_lineup_changes',
        'seed_cwl_roll_call', 'set_cwl_bonuses_administered',
        'regular_war_member_activity_window', 'regular_war_member_activity_between',
        'cwl_season_month'
    ],
    'a signed-in caller can execute only the functions the browser uses'
);

SELECT is_empty(
    $$
    SELECT relation.relname::text
    FROM pg_class AS relation
    WHERE relation.relnamespace = 'public'::regnamespace
      AND relation.relkind IN ('r', 'p', 'v', 'm')
      AND has_table_privilege('anon', relation.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE')
    $$,
    'a signed-out caller has no table or view privilege'
);

SELECT set_eq(
    $$
    SELECT relation.relname::text
    FROM pg_class AS relation
    WHERE relation.relnamespace = 'public'::regnamespace
      AND relation.relkind IN ('r', 'p', 'v', 'm')
      AND has_table_privilege('authenticated', relation.oid, 'INSERT, UPDATE, DELETE, TRUNCATE')
    $$,
    ARRAY['member_availability', 'cwl_roll_call'],
    'a signed-in caller writes directly to two tables only'
);

SELECT is_empty(
    $$
    SELECT relation.relname::text
    FROM pg_class AS relation
    WHERE relation.relnamespace = 'public'::regnamespace
      AND relation.relkind IN ('r', 'p')
      AND NOT relation.relrowsecurity
    $$,
    'every table has row level security'
);

SELECT is_empty(
    $$
    SELECT defaults.defaclobjtype::text
    FROM pg_default_acl AS defaults
    CROSS JOIN LATERAL aclexplode(defaults.defaclacl) AS entry
    WHERE defaults.defaclnamespace = 'public'::regnamespace
      AND defaults.defaclrole = 'postgres'::regrole
      AND defaults.defaclobjtype IN ('f', 'r')
      AND entry.grantee IN ('anon'::regrole, 'authenticated'::regrole)
    $$,
    'new functions and tables are not granted to browser roles by default'
);

SELECT ok(
    (
        SELECT bool_and(has_function_privilege('service_role', procedure.oid, 'EXECUTE'))
        FROM pg_proc AS procedure
        WHERE procedure.pronamespace = 'public'::regnamespace
          AND procedure.proname IN (
              'acquire_collector_lease', 'renew_collector_lease', 'release_collector_lease',
              'apply_cwl_war_unit', 'apply_regular_war_unit', 'finalize_regular_war_at_transition',
              'apply_member_roster_daily', 'apply_member_profile_daily',
              'applied_migration_versions', 'purge_expired_raw_snapshots'
          )
    ),
    'the collector keeps every function it calls'
);

SELECT * FROM finish();
ROLLBACK;
