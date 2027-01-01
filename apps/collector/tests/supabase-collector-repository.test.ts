import { afterEach, describe, expect, it, vi } from "vitest";
import { SupabaseCollectorRepository } from "../src/supabase-collector-repository.js";
import type { SaveSnapshotInput } from "../src/raw-snapshots.js";

const snapshotInput: SaveSnapshotInput = {
  collectionAttemptId: "attempt-1",
  endpoint: "league_group",
  requestIdentity: "#CLAN",
  collectedAt: "2099-01-01T00:00:00.000Z",
  httpStatus: 200,
  contentSha256: "a".repeat(64),
  responseBody: { season: "2099-01" },
};

const persistedSnapshot = {
  id: "snapshot-stable",
  endpoint: "league_group",
  request_identity: "#CLAN",
  collected_at: "2099-01-01T00:00:00.000Z",
  response_body: { season: "2099-01" },
};

afterEach(() => vi.unstubAllGlobals());

describe("SupabaseCollectorRepository", () => {
  it("returns one stable raw snapshot identity when duplicate content is retried", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse([persistedSnapshot], 201))
      .mockResolvedValueOnce(jsonResponse([], 201))
      .mockResolvedValueOnce(jsonResponse([persistedSnapshot]));
    vi.stubGlobal("fetch", fetchMock);
    const repository = new SupabaseCollectorRepository("https://example.supabase.co", "sb_secret_test");

    const first = await repository.saveSnapshot(snapshotInput);
    const retried = await repository.saveSnapshot({ ...snapshotInput, collectionAttemptId: "attempt-2" });

    expect(first).toBeDefined();
    expect(first?.id).toBe("snapshot-stable");
    expect(retried).toEqual(first);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls[0]?.[0]).toContain(
      "raw_snapshots?on_conflict=endpoint,request_identity,content_sha256",
    );
    expect(fetchMock.mock.calls[2]?.[0]).toContain("request_identity=eq.%23CLAN");
    for (const [, options] of fetchMock.mock.calls) {
      expect(options.headers.authorization).toBeUndefined();
    }
  });

  it("records which try an attempt is, defaulting to the first", async () => {
    const fetchMock = vi.fn().mockImplementation(async () => jsonResponse([{ id: "attempt-1" }], 201));
    vi.stubGlobal("fetch", fetchMock);
    const repository = new SupabaseCollectorRepository("https://example.supabase.co", "sb_secret_test");
    const base = { runId: "run-1", endpoint: "player", requestIdentity: "#ONE", startedAt: "2099-01-01T00:00:00.000Z" };

    await repository.createAttempt(base);
    await repository.createAttempt({ ...base, attemptNumber: 2 });

    const bodies = fetchMock.mock.calls.map(([, options]) => JSON.parse(options.body));
    expect(bodies.map((body) => body.attempt_number)).toEqual([1, 2]);
  });

  it("creates a season once and corrects its size only when the size is wrong", async () => {
    const fetchMock = vi.fn().mockImplementation(async () => jsonResponse(undefined, 204));
    vi.stubGlobal("fetch", fetchMock);
    const repository = new SupabaseCollectorRepository("https://example.supabase.co", "sb_secret_test");
    const size = { clanTag: "#CLAN", seasonId: "2099-01-01", warSize: 15 as const, targetCoreSize: 10, rotationPositions: 5 };

    await repository.ensureSeason({ ...size, priorityMode: "balanced", eightStarRotationEnabled: true });
    await repository.correctSeasonSize(size);

    const [[, create], [url, correct]] = fetchMock.mock.calls as [[string, any], [string, any]];
    // An existing row keeps its settings: the group snapshot only ever guesses at them.
    expect(create.headers.prefer).toContain("resolution=ignore-duplicates");
    expect(correct.method).toBe("PATCH");
    expect(url).toContain("cwl_seasons?clan_tag=eq.%23CLAN&season_id=eq.2099-01-01&war_size=neq.15");
    expect(JSON.parse(correct.body)).toEqual({ war_size: 15, target_core_size: 10, rotation_positions: 5 });
  });

  it("provides canonical operations and applies each war unit through the atomic RPC", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(undefined, 204));
    vi.stubGlobal("fetch", fetchMock);
    const repository = new SupabaseCollectorRepository("https://example.supabase.co", "sb_secret_test");

    expect(repository).toEqual(expect.objectContaining({
      ensureSeason: expect.any(Function),
      correctSeasonSize: expect.any(Function),
      upsertMember: expect.any(Function),
      upsertWar: expect.any(Function),
      applyWarUnit: expect.any(Function),
      applyMemberRosterDaily: expect.any(Function),
      applyMemberProfileDaily: expect.any(Function),
      findWarContext: expect.any(Function),
      markSnapshotNormalized: expect.any(Function),
    }));
    await repository.applyWarUnit({
      war: {
        warTag: "#WAR", clanTag: "#CLAN", seasonId: "2099-01", warDay: 1,
        state: "inWar", attacksPerMember: 1,
      },
      members: [{ warTag: "#WAR", playerTag: "#ONE", mapPosition: 1, assignedAttacks: 1 }],
      attacks: [{
        warTag: "#WAR", attackerTag: "#ONE", attackOrder: 1,
        stars: 3, destruction: 100, recordedAt: "2099-01-02T00:00:00.000Z",
      }],
    });

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      "https://example.supabase.co/rest/v1/rpc/apply_cwl_war_unit",
    );
    expect(JSON.parse(fetchMock.mock.calls[0]?.[1].body)).toEqual(expect.objectContaining({
      p_war: expect.objectContaining({ war_tag: "#WAR", clan_tag: "#CLAN" }),
      p_members: [expect.objectContaining({ player_tag: "#ONE" })],
      p_attacks: [expect.objectContaining({ attacker_tag: "#ONE" })],
    }));
    expect(fetchMock.mock.calls[0]?.[1].headers.authorization).toBeUndefined();
  });

  it("writes daily roster and profile facts through protected normalization RPCs", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse(1))
      .mockResolvedValueOnce(jsonResponse(true));
    vi.stubGlobal("fetch", fetchMock);
    const repository = new SupabaseCollectorRepository("https://example.supabase.co", "sb_secret_test");

    await repository.applyMemberRosterDaily({
      clanTag: "#CLAN", observedOn: "2099-01-02", rosterObservedAt: "2099-01-02T12:00:00.000Z",
      collectionRunId: "run-1",
      members: [{ playerTag: "#ONE", name: "One", townHallLevel: 17, donationsReceived: 25 }],
    });
    await repository.applyMemberProfileDaily({
      clanTag: "#CLAN", observedOn: "2099-01-02", playerTag: "#ONE",
      profileObservedAt: "2099-01-02T12:00:30.000Z", collectionRunId: "run-1",
      attackWins: 12, clanGamesPoints: 3456,
    });

    expect(fetchMock.mock.calls[0]?.[0]).toBe("https://example.supabase.co/rest/v1/rpc/apply_member_roster_daily");
    expect(JSON.parse(fetchMock.mock.calls[0]?.[1].body)).toEqual(expect.objectContaining({
      p_clan_tag: "#CLAN",
      p_members: [expect.objectContaining({ player_tag: "#ONE", donations_received: 25 })],
    }));
    expect(fetchMock.mock.calls[1]?.[0]).toBe("https://example.supabase.co/rest/v1/rpc/apply_member_profile_daily");
    expect(JSON.parse(fetchMock.mock.calls[1]?.[1].body).p_profile).toEqual({
      attack_wins: 12,
      clan_games_points: 3456,
    });
  });

  it("reads CWL activity from the run's own observation, not from an old snapshot", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse([
      { status: "partial", last_fresh_at: "2026-08-30T04:58:34.912Z", active_cwl: false },
    ]));
    vi.stubGlobal("fetch", fetchMock);
    const repository = new SupabaseCollectorRepository("https://example.supabase.co", "sb_secret_test");

    const input = await repository.healthInput(new Date("2026-08-30T17:46:31.000Z"));

    expect(input.activeCwl).toBe(false);
    expect(input.latestStatus).toBe("partial");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toContain("active_cwl");
    expect(fetchMock.mock.calls[0]?.[0]).not.toContain("raw_snapshots");
  });

  it("falls back to the idle cadence when the run could not tell", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse([
      { status: "partial", last_fresh_at: "2026-08-30T04:58:34.912Z", active_cwl: null },
    ]));
    vi.stubGlobal("fetch", fetchMock);
    const repository = new SupabaseCollectorRepository("https://example.supabase.co", "sb_secret_test");

    expect((await repository.healthInput(new Date("2026-08-30T17:46:31.000Z"))).activeCwl).toBe(false);
  });

  it("patches next_run_at onto the finished run row (#117)", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse([]));
    vi.stubGlobal("fetch", fetchMock);
    const repository = new SupabaseCollectorRepository("https://example.supabase.co", "sb_secret_test");

    await repository.recordNextRun("run-1", new Date("2026-07-12T12:00:00.000Z"));

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://example.supabase.co/rest/v1/collection_runs?id=eq.run-1");
    expect(init.method).toBe("PATCH");
    expect(JSON.parse(String(init.body))).toEqual({ next_run_at: "2026-07-12T12:00:00.000Z" });
  });
});

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}
