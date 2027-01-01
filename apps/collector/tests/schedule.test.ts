import { describe, expect, it, vi } from "vitest";
import { ClashClient } from "../src/clash-client.js";
import { collectOnce } from "../src/collect.js";
import type { RawSnapshot, RawSnapshotStore } from "../src/raw-snapshots.js";
import { CollectionScheduler, nextCollectionAt } from "../src/schedule.js";

describe("collector scheduling", () => {
  it("schedules hourly while CWL is active and daily otherwise", () => {
    const now = new Date("2026-07-11T12:00:00.000Z");
    expect(nextCollectionAt(now, true).toISOString()).toBe("2026-07-11T13:00:00.000Z");
    expect(nextCollectionAt(now, false).toISOString()).toBe("2026-07-12T12:00:00.000Z");
    expect(nextCollectionAt(now, null).toISOString()).toBe("2026-07-11T13:00:00.000Z");
  });

  it("uses configured active and idle collection cadences", () => {
    const now = new Date("2026-07-11T12:00:00.000Z");
    const cadence = {
      activeCwlIntervalMs: 15 * 60 * 1_000,
      idleIntervalMs: 6 * 60 * 60 * 1_000,
    };

    expect(nextCollectionAt(now, true, cadence).toISOString()).toBe("2026-07-11T12:15:00.000Z");
    expect(nextCollectionAt(now, false, cadence).toISOString()).toBe("2026-07-11T18:00:00.000Z");
  });

  it("polls regular wars every six hours and schedules the end transition", () => {
    const now = new Date("2026-07-11T12:00:00.000Z");
    const regularWar = {
      state: "inWar",
      endTime: "2026-07-11T20:00:00.000Z",
      warKey: "#REGULAR",
    };

    expect(nextCollectionAt(now, false, undefined, regularWar).toISOString())
      .toBe("2026-07-11T18:00:00.000Z");
    expect(nextCollectionAt(new Date("2026-07-11T19:55:00.000Z"), false, undefined, regularWar).toISOString())
      .toBe("2026-07-11T20:00:00.000Z");
    expect(nextCollectionAt(new Date("2026-07-11T20:01:00.000Z"), false, undefined, regularWar).toISOString())
      .toBe("2026-07-11T20:06:00.000Z");
  });

  it("leaves regular-war cadence disengaged while CWL activity is unknown", () => {
    const now = new Date("2026-07-11T12:00:00.000Z");
    const regularWar = {
      state: "inWar",
      endTime: "2026-07-11T20:00:00.000Z",
      warKey: "#REGULAR",
    };

    // Unknown activity must not target the war end: an unconfirmed CWL state is not evidence
    // that a regular war owns the cadence.
    expect(nextCollectionAt(now, null, undefined, regularWar).toISOString())
      .toBe("2026-07-11T13:00:00.000Z");
  });

  it("polls hourly during the sign-up window until the current month's season is collected", () => {
    // CWL 2026-09 opened on the 1st but the idle tick did not land until the evening (#104).
    const signup = new Date("2026-09-01T00:30:00.000Z");
    const hourLater = "2026-09-01T01:30:00.000Z";
    const dayLater = "2026-09-02T00:30:00.000Z";

    // Last collected season is behind the calendar: poll at the active cadence.
    expect(nextCollectionAt(signup, false, undefined, null, "2026-08").toISOString()).toBe(hourLater);
    // Unknown latest season (fresh process) is treated the same way: absence of evidence is not a reason to wait.
    expect(nextCollectionAt(signup, false, undefined, null, null).toISOString()).toBe(hourLater);
    expect(nextCollectionAt(signup, false).toISOString()).toBe(hourLater);
    // The current month is already collected: back to the idle cadence.
    expect(nextCollectionAt(signup, false, undefined, null, "2026-09").toISOString()).toBe(dayLater);
    // Only confirmed inactivity engages the window; unknown activity already polls hourly.
    expect(nextCollectionAt(signup, null, undefined, null, "2026-08").toISOString()).toBe(hourLater);
  });

  it("stops polling hourly for a skipped season once the sign-up window closes", () => {
    const lastWindowDay = new Date("2026-09-10T23:00:00.000Z");
    const afterWindow = new Date("2026-09-11T00:00:00.000Z");

    expect(nextCollectionAt(lastWindowDay, false, undefined, null, "2026-08").toISOString())
      .toBe("2026-09-11T00:00:00.000Z");
    expect(nextCollectionAt(afterWindow, false, undefined, null, "2026-08").toISOString())
      .toBe("2026-09-12T00:00:00.000Z");
  });

  it("does not sleep past the start of the next month, when sign-up opens", () => {
    // CWL 2027-01 opened on the 1st while the idle tick set on the 31st ran to the evening.
    const lastDay = new Date("2026-12-31T18:38:04.000Z");

    expect(nextCollectionAt(lastDay, false, undefined, null, "2026-12-01").toISOString())
      .toBe("2027-01-01T00:00:00.000Z");
    expect(nextCollectionAt(lastDay, false).toISOString()).toBe("2027-01-01T00:00:00.000Z");
    // An idle tick that lands before the boundary is unaffected.
    expect(nextCollectionAt(new Date("2026-12-30T18:00:00.000Z"), false).toISOString())
      .toBe("2026-12-31T18:00:00.000Z");
    // A sooner cadence still wins.
    expect(nextCollectionAt(lastDay, true).toISOString()).toBe("2026-12-31T19:38:04.000Z");
    // From the boundary on, the sign-up window owns the cadence.
    expect(nextCollectionAt(new Date("2027-01-01T00:00:00.000Z"), false, undefined, null, "2026-12-01").toISOString())
      .toBe("2027-01-01T01:00:00.000Z");
  });

  it("keeps the regular-war cadence when it is sooner than the sign-up poll", () => {
    const now = new Date("2026-09-03T12:00:00.000Z");
    const regularWar = { state: "inWar", endTime: "2026-09-03T12:03:00.000Z", warKey: "#REGULAR" };
    const cadence = { activeCwlIntervalMs: 60 * 60 * 1_000, idleIntervalMs: 24 * 60 * 60 * 1_000 };

    expect(nextCollectionAt(now, false, cadence, regularWar, "2026-08").toISOString())
      .toBe("2026-09-03T12:03:00.000Z");
  });

  it("renews ownership throughout a collection longer than the initial lease", async () => {
    let now = new Date("2026-07-11T12:00:00.000Z");
    let heartbeat!: () => void;
    let owner: string | undefined;
    let expiresAt = 0;
    const lease = {
      acquire: vi.fn(async (candidate: string, expiry: Date) => {
        if (owner && expiresAt > now.getTime() && owner !== candidate) return false;
        owner = candidate;
        expiresAt = expiry.getTime();
        return true;
      }),
      renew: vi.fn(async (candidate: string, expiry: Date) => {
        if (owner !== candidate || expiresAt <= now.getTime()) return false;
        expiresAt = expiry.getTime();
        return true;
      }),
      release: vi.fn(async (candidate: string) => { if (owner === candidate) owner = undefined; }),
    };
    let finish!: () => void;
    const scheduler = new CollectionScheduler({
      ownerId: "00000000-0000-4000-8000-000000000001",
      now: () => now,
      lease,
      collect: () => new Promise((resolve) => { finish = () => resolve({ activeCwl: true }); }),
      setHeartbeat: (callback) => { heartbeat = callback; return 2; },
      clearHeartbeat: vi.fn(),
      setTimer: () => 1,
      clearTimer: vi.fn(),
    });

    const run = scheduler.runNow();
    await vi.waitFor(() => expect(lease.acquire).toHaveBeenCalledOnce());
    now = new Date("2026-07-11T12:40:00.000Z");
    heartbeat();
    await vi.waitFor(() => expect(lease.renew).toHaveBeenCalledOnce());
    now = new Date("2026-07-11T13:01:00.000Z");
    expect(await lease.acquire("00000000-0000-4000-8000-000000000002", new Date("2026-07-11T14:01:00.000Z"))).toBe(false);
    finish();
    await run;
  });

  it("aborts and reports when lease renewal loses ownership", async () => {
    let heartbeat!: () => void;
    const onError = vi.fn();
    const lease = {
      acquire: vi.fn().mockResolvedValue(true),
      renew: vi.fn().mockResolvedValue(false),
      release: vi.fn().mockResolvedValue(undefined),
    };
    const scheduler = new CollectionScheduler({
      lease,
      collect: (signal) => new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      }),
      setHeartbeat: (callback) => { heartbeat = callback; return 2; },
      clearHeartbeat: vi.fn(),
      setTimer: () => 1,
      clearTimer: vi.fn(),
      onError,
    });

    const run = scheduler.runNow();
    await vi.waitFor(() => expect(lease.acquire).toHaveBeenCalledOnce());
    heartbeat();
    await run;

    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: "Collection lease ownership lost" }));
    expect(lease.release).toHaveBeenCalledOnce();
  });

  it("aborts before lease expiry when renewal never settles", async () => {
    let watchdog!: () => void;
    let watchdogDelay = 0;
    let protectedWorkContinued = false;
    const onError = vi.fn();
    const lease = {
      acquire: vi.fn().mockResolvedValue(true),
      renew: vi.fn(() => new Promise<boolean>(() => undefined)),
      release: vi.fn().mockResolvedValue(undefined),
    };
    const scheduler = new CollectionScheduler({
      lease,
      collect: (signal) => new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => {
          protectedWorkContinued = false;
          reject(signal.reason);
        }, { once: true });
      }),
      setHeartbeat: (callback) => { callback(); return 2; },
      clearHeartbeat: vi.fn(),
      setWatchdog: (callback, delay) => { watchdog = callback; watchdogDelay = delay; return 3; },
      clearWatchdog: vi.fn(),
      setTimer: () => 1,
      clearTimer: vi.fn(),
      onError,
    });

    const run = scheduler.runNow();
    await vi.waitFor(() => expect(lease.renew).toHaveBeenCalledOnce());
    expect(watchdogDelay).toBeLessThan(60 * 60 * 1_000);
    watchdog();
    await run;

    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: "Collection lease safety deadline exceeded" }));
    expect(lease.release).toHaveBeenCalledOnce();
    expect(protectedWorkContinued).toBe(false);
  });

  it("cancels an in-flight Clash request when the lease watchdog fires", async () => {
    let watchdog!: () => void;
    let fetchObservedAbort = false;
    const fetch = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => {
        fetchObservedAbort = true;
        reject(init.signal?.reason);
      }, { once: true });
    }));
    const store: RawSnapshotStore = {
      createRun: vi.fn().mockResolvedValue("run-1"),
      createAttempt: vi.fn().mockResolvedValue("attempt-1"),
      saveSnapshot: vi.fn().mockResolvedValue({} as RawSnapshot),
      finishAttempt: vi.fn().mockResolvedValue(undefined),
      finishRun: vi.fn().mockResolvedValue(undefined),
    };
    const client = new ClashClient({ token: "fake-token", fetch });
    const scheduler = new CollectionScheduler({
      lease: {
        acquire: vi.fn().mockResolvedValue(true),
        renew: vi.fn().mockResolvedValue(true),
        release: vi.fn().mockResolvedValue(undefined),
      },
      collect: (signal) => collectOnce({ client, store, clanTag: "#FAKE", signal }),
      setHeartbeat: () => 2,
      clearHeartbeat: vi.fn(),
      setWatchdog: (callback) => { watchdog = callback; return 3; },
      clearWatchdog: vi.fn(),
      setTimer: () => 1,
      clearTimer: vi.fn(),
    });

    const run = scheduler.runNow();
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
    watchdog();
    await run;

    expect(fetchObservedAbort).toBe(true);
    expect(store.finishAttempt).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("collects immediately and schedules from the current CWL state", async () => {
    const scheduled: Array<{ delay: number; callback: () => void }> = [];
    const collect = vi.fn().mockResolvedValue({ activeCwl: true });
    const scheduler = new CollectionScheduler({
      collect,
      lease: {
        acquire: vi.fn().mockResolvedValue(true),
        renew: vi.fn().mockResolvedValue(true),
        release: vi.fn().mockResolvedValue(undefined),
      },
      now: () => new Date("2026-07-11T12:00:00.000Z"),
      setTimer: (callback, delay) => {
        scheduled.push({ callback, delay });
        return 1;
      },
      clearTimer: vi.fn(),
    });

    await scheduler.start();

    expect(collect).toHaveBeenCalledTimes(1);
    expect(scheduled[0]?.delay).toBe(60 * 60 * 1_000);
  });

  /* #117: the instant the timer is armed for is the instant the run row records,
     computed once, so the Admin board's "Next run" and the process cannot drift. */
  it("records the scheduled next run on the finished run row from the same instant it arms", async () => {
    const scheduled: number[] = [];
    const recordNextRun = vi.fn().mockResolvedValue(undefined);
    const scheduler = new CollectionScheduler({
      collect: vi.fn().mockResolvedValue({ runId: "run-1", activeCwl: false }),
      recordNextRun,
      lease: {
        acquire: vi.fn().mockResolvedValue(true),
        renew: vi.fn().mockResolvedValue(true),
        release: vi.fn().mockResolvedValue(undefined),
      },
      now: () => new Date("2026-07-11T12:00:00.000Z"),
      setTimer: (_callback, delay) => { scheduled.push(delay); return 1; },
      clearTimer: vi.fn(),
    });

    await scheduler.start();

    expect(scheduled).toEqual([24 * 60 * 60 * 1_000]);
    expect(recordNextRun).toHaveBeenCalledWith("run-1", new Date("2026-07-12T12:00:00.000Z"));
  });

  it("leaves next_run_at unwritten when the run throws, and still schedules the retry", async () => {
    const scheduled: number[] = [];
    const recordNextRun = vi.fn().mockResolvedValue(undefined);
    const onError = vi.fn();
    const scheduler = new CollectionScheduler({
      collect: vi.fn().mockRejectedValue(new Error("Clash unavailable")),
      recordNextRun,
      onError,
      lease: {
        acquire: vi.fn().mockResolvedValue(true),
        renew: vi.fn().mockResolvedValue(true),
        release: vi.fn().mockResolvedValue(undefined),
      },
      now: () => new Date("2026-07-11T12:00:00.000Z"),
      setTimer: (_callback, delay) => { scheduled.push(delay); return 1; },
      clearTimer: vi.fn(),
    });

    await scheduler.start();

    expect(recordNextRun).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledTimes(1);
    expect(scheduled).toEqual([60 * 60 * 1_000]);
  });

  it("reports a failed next-run write without losing the timer", async () => {
    const scheduled: number[] = [];
    const onError = vi.fn();
    const scheduler = new CollectionScheduler({
      collect: vi.fn().mockResolvedValue({ runId: "run-1", activeCwl: true }),
      recordNextRun: vi.fn().mockRejectedValue(new Error("PATCH failed")),
      onError,
      lease: {
        acquire: vi.fn().mockResolvedValue(true),
        renew: vi.fn().mockResolvedValue(true),
        release: vi.fn().mockResolvedValue(undefined),
      },
      now: () => new Date("2026-07-11T12:00:00.000Z"),
      setTimer: (_callback, delay) => { scheduled.push(delay); return 1; },
      clearTimer: vi.fn(),
    });

    await scheduler.start();

    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: "PATCH failed" }));
    expect(scheduled).toEqual([60 * 60 * 1_000]);
  });

  it("retries hourly when league-group activity is unknown", async () => {
    const scheduled: number[] = [];
    const scheduler = new CollectionScheduler({
      collect: vi.fn().mockResolvedValue({ activeCwl: null }),
      lease: {
        acquire: vi.fn().mockResolvedValue(true),
        renew: vi.fn().mockResolvedValue(true),
        release: vi.fn().mockResolvedValue(undefined),
      },
      now: () => new Date("2026-07-11T12:00:00.000Z"),
      setTimer: (_callback, delay) => { scheduled.push(delay); return 1; },
      clearTimer: vi.fn(),
    });

    await scheduler.start();

    expect(scheduled).toEqual([60 * 60 * 1_000]);
  });

  it("remembers the collected season across runs when choosing the sign-up cadence", async () => {
    const scheduled: number[] = [];
    let now = new Date("2026-08-05T12:00:00.000Z");
    const collect = vi.fn()
      .mockResolvedValueOnce({ activeCwl: true, seasonId: "2026-08" })
      .mockResolvedValueOnce({ activeCwl: false, seasonId: null })
      .mockResolvedValueOnce({ activeCwl: false, seasonId: null })
      .mockResolvedValueOnce({ activeCwl: true, seasonId: "2026-09" })
      .mockResolvedValueOnce({ activeCwl: false, seasonId: null });
    const scheduler = new CollectionScheduler({
      collect,
      lease: {
        acquire: vi.fn().mockResolvedValue(true),
        renew: vi.fn().mockResolvedValue(true),
        release: vi.fn().mockResolvedValue(undefined),
      },
      now: () => now,
      setTimer: (_callback, delay) => { scheduled.push(delay); return 1; },
      clearTimer: vi.fn(),
    });
    const hour = 60 * 60 * 1_000;
    const day = 24 * hour;

    await scheduler.start();               // August season active: hourly
    now = new Date("2026-08-20T12:00:00.000Z");
    await scheduler.runNow();              // August done, mid-month: idle
    now = new Date("2026-09-01T12:00:00.000Z");
    await scheduler.runNow();              // September not yet collected, in window: hourly
    await scheduler.runNow();              // September collected and active: hourly
    now = new Date("2026-09-02T12:00:00.000Z");
    await scheduler.runNow();              // September collected, group gone: idle again

    expect(scheduled).toEqual([hour, day, hour, hour, day]);
  });

  it("prevents overlap in-process and with a database lease", async () => {
    let finish!: () => void;
    const collect = vi.fn(() => new Promise<{ activeCwl: boolean }>((resolve) => {
      finish = () => resolve({ activeCwl: false });
    }));
    const lease = {
      acquire: vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false),
      renew: vi.fn().mockResolvedValue(true),
      release: vi.fn().mockResolvedValue(undefined),
    };
    const scheduler = new CollectionScheduler({
      collect,
      lease,
      setTimer: () => 1,
      clearTimer: vi.fn(),
    });

    const first = scheduler.runNow();
    await scheduler.runNow();
    expect(collect).toHaveBeenCalledTimes(1);
    expect(lease.acquire).toHaveBeenCalledTimes(1);
    finish();
    await first;
    await scheduler.runNow();
    expect(collect).toHaveBeenCalledTimes(1);
    expect(lease.acquire).toHaveBeenCalledTimes(2);
  });
});
