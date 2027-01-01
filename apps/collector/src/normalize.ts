import type { RawSnapshot } from "./raw-snapshots.js";

export interface SeasonRecord {
  clanTag: string;
  seasonId: string;
  warSize: 15 | 30;
  targetCoreSize: number;
  rotationPositions: number;
  priorityMode: "balanced" | "standings_first";
  eightStarRotationEnabled: boolean;
}

/** A season's CWL format and the lineup split that follows from it (ADR 0007). */
export type SeasonSizeRecord = Pick<
  SeasonRecord,
  "clanTag" | "seasonId" | "warSize" | "targetCoreSize" | "rotationPositions"
>;

export interface MemberRecord {
  clanTag: string;
  seasonId: string;
  playerTag: string;
  name: string;
  townHallLevel: number;
}

export interface WarRecord {
  warTag: string;
  clanTag: string;
  seasonId: string;
  warDay: number;
  state: string;
  preparationStartTime?: string;
  startTime?: string;
  endTime?: string;
  opponentTag?: string;
  attacksPerMember: number;
}

export interface WarMemberRecord {
  warTag: string;
  playerTag: string;
  mapPosition: number;
  townHallLevel?: number;
  assignedAttacks: number;
}

export interface AttackRecord {
  warTag: string;
  attackerTag: string;
  attackOrder: number;
  defenderTag?: string;
  stars: number;
  destruction: number;
  durationSeconds?: number;
  recordedAt: string;
}

export interface WarUnit {
  war: WarRecord;
  members: WarMemberRecord[];
  attacks: AttackRecord[];
}

export type RegularWarFinalizationStatus =
  | "pending"
  | "complete_war_ended"
  | "complete_at_transition"
  | "incomplete";

export interface RegularWarRecord {
  warKey: string;
  clanTag: string;
  state: string;
  preparationStartTime?: string;
  startTime?: string;
  endTime?: string;
  teamSize?: number;
  attacksPerMember: number;
  lastObservedAt?: string;
  finalizationStatus?: RegularWarFinalizationStatus;
  finalizationObservedAt?: string;
}

export interface RegularWarMemberRecord {
  warKey: string;
  playerTag: string;
  name: string;
  townHallLevel?: number;
  assignedAttacks: number;
  attacksMade: number;
  stars: number;
}

export interface RegularWarUnit { war: RegularWarRecord; members: RegularWarMemberRecord[] }

export interface DailyRosterMemberRecord {
  playerTag: string;
  name: string;
  role?: string;
  clanRank?: number;
  previousClanRank?: number;
  townHallLevel: number;
  trophies?: number;
  leagueId?: number;
  leagueName?: string;
  donations?: number;
  donationsReceived?: number;
}

export interface DailyRosterObservation {
  clanTag: string;
  observedOn: string;
  rosterObservedAt: string;
  collectionRunId: string;
  members: DailyRosterMemberRecord[];
}

export interface DailyMemberProfile {
  clanTag: string;
  observedOn: string;
  playerTag: string;
  profileObservedAt: string;
  collectionRunId: string;
  warPreference?: string;
  warStars?: number;
  attackWins?: number;
  defenseWins?: number;
  clanCapitalContributions?: number;
  clanGamesPoints?: number;
}

export interface NormalizationContext {
  clanTag: string;
  collectionRunId: string;
  seasonId?: string;
  warDay?: number;
}

export interface CanonicalRepository {
  /** Creates the season when it is missing; an existing row keeps its settings. */
  ensureSeason(record: SeasonRecord): Promise<void>;
  /** Replaces the size settings only when the stored war size differs. */
  correctSeasonSize(record: SeasonSizeRecord): Promise<void>;
  upsertMember(record: MemberRecord): Promise<void>;
  upsertWar(record: WarRecord): Promise<void>;
  upsertWarMember(record: WarMemberRecord): Promise<void>;
  upsertAttack(record: AttackRecord): Promise<void>;
  applyWarUnit(unit: WarUnit): Promise<void>;
  applyRegularWarUnit(unit: RegularWarUnit): Promise<void>;
  finalizeRegularWarAtTransition(input: {
    clanTag: string;
    observedAt: string;
    currentWarKey?: string;
  }): Promise<RegularWarFinalizationStatus | null>;
  applyMemberRosterDaily(observation: DailyRosterObservation): Promise<number>;
  applyMemberProfileDaily(profile: DailyMemberProfile): Promise<boolean>;
  findWarContext(warTag: string): Promise<{ clanTag: string; seasonId: string; warDay: number } | undefined>;
  markSnapshotNormalized(snapshotId: string, normalizedAt: string): Promise<void>;
}

export interface NormalizationSummary {
  snapshotId: string;
  seasons: number;
  members: number;
  wars: number;
  warMembers: number;
  attacks: number;
  rosterMembers: number;
  profiles: number;
}

type Json = Record<string, any>;

export async function normalizeSnapshot(
  repository: CanonicalRepository,
  snapshot: RawSnapshot,
  context?: NormalizationContext,
): Promise<NormalizationSummary> {
  const summary: NormalizationSummary = {
    snapshotId: snapshot.id, seasons: 0, members: 0, wars: 0,
    warMembers: 0, attacks: 0, rosterMembers: 0, profiles: 0,
  };
  if (snapshot.endpoint === "league_group") await normalizeGroup(repository, snapshot, summary);
  else if (snapshot.endpoint === "league_war") await normalizeWar(repository, snapshot, requiredContext(context), summary);
  else if (snapshot.endpoint === "members") await normalizeRoster(repository, snapshot, requiredContext(context), summary);
  else if (snapshot.endpoint === "player") await normalizeProfile(repository, snapshot, requiredContext(context), summary);
  else if (snapshot.endpoint === "current_war") await normalizeCurrentWar(repository, snapshot, requiredContext(context));
  else return summary;
  await repository.markSnapshotNormalized(snapshot.id, new Date().toISOString());
  return summary;
}

async function normalizeCurrentWar(
  repository: CanonicalRepository,
  snapshot: RawSnapshot,
  context: NormalizationContext,
) {
  const payload = object(snapshot.responseBody, "current war");
  const state = text(payload.state, "current war state");
  const clan = payload.clan === undefined ? undefined : object(payload.clan, "current war clan");
  const currentWarKey = optionalText(payload.tag);
  if (!clan || !Array.isArray(clan.members)) {
    await repository.finalizeRegularWarAtTransition({
      clanTag: context.clanTag,
      observedAt: snapshot.collectedAt,
    });
    return;
  }
  const startIdentity = optionalText(payload.startTime) ?? optionalText(payload.preparationStartTime) ?? snapshot.collectedAt.slice(0, 10);
  const warKey = currentWarKey ?? `regular:${context.clanTag}:${startIdentity}`;
  const attacksPerMember = optionalInteger(payload.attacksPerMember) ?? 1;
  await repository.finalizeRegularWarAtTransition({
    clanTag: context.clanTag,
    observedAt: snapshot.collectedAt,
    currentWarKey: warKey,
  });
  const members = array(clan.members).map(value => object(value, "regular war member"));
  await repository.applyRegularWarUnit({
    war: {
      warKey,
      clanTag: context.clanTag,
      state,
      attacksPerMember,
      ...optional("teamSize", optionalInteger(payload.teamSize)),
      ...optional("preparationStartTime", clashTime(payload.preparationStartTime)),
      ...optional("startTime", clashTime(payload.startTime)),
      ...optional("endTime", clashTime(payload.endTime)),
      lastObservedAt: snapshot.collectedAt,
      ...(state === "warEnded" ? {
        finalizationStatus: "complete_war_ended" as const,
        finalizationObservedAt: snapshot.collectedAt,
      } : {}),
    },
    members: members.map((member) => {
      const attacks = array(member.attacks).map(value => object(value, "regular war attack"));
      return {
        warKey,
        playerTag: text(member.tag, "regular war player tag"),
        name: text(member.name, "regular war player name"),
        ...optional("townHallLevel", optionalInteger(member.townHallLevel)),
        assignedAttacks: attacksPerMember,
        attacksMade: attacks.length,
        stars: attacks.reduce((total, attack) => total + (optionalInteger(attack.stars) ?? 0), 0),
      };
    }),
  });
}

async function normalizeRoster(
  repository: CanonicalRepository,
  snapshot: RawSnapshot,
  context: NormalizationContext,
  summary: NormalizationSummary,
) {
  const payload = object(snapshot.responseBody, "member list");
  const members = array(payload.items).map((value) => object(value, "member"));
  const records = members.map((member): DailyRosterMemberRecord => {
    const league = member.league === undefined ? undefined : object(member.league, "league");
    return {
      playerTag: text(member.tag, "member tag"),
      name: text(member.name, "member name"),
      ...optional("role", optionalText(member.role)),
      ...optional("clanRank", optionalRank(member.clanRank)),
      ...optional("previousClanRank", optionalRank(member.previousClanRank)),
      townHallLevel: integer(member.townHallLevel, "town hall"),
      ...optional("trophies", optionalInteger(member.trophies)),
      ...optional("leagueId", league ? optionalInteger(league.id) : undefined),
      ...optional("leagueName", league ? optionalText(league.name) : undefined),
      ...optional("donations", optionalInteger(member.donations)),
      ...optional("donationsReceived", optionalInteger(member.donationsReceived)),
    };
  });
  await repository.applyMemberRosterDaily({
    clanTag: context.clanTag,
    observedOn: observedOn(snapshot.collectedAt),
    rosterObservedAt: snapshot.collectedAt,
    collectionRunId: context.collectionRunId,
    members: records,
  });
  summary.rosterMembers = records.length;
}

async function normalizeProfile(
  repository: CanonicalRepository,
  snapshot: RawSnapshot,
  context: NormalizationContext,
  summary: NormalizationSummary,
) {
  const profile = object(snapshot.responseBody, "player profile");
  const playerTag = text(profile.tag, "player tag");
  if (playerTag !== snapshot.requestIdentity) throw new Error(`Player profile tag does not match ${snapshot.requestIdentity}`);
  const clanGames = array(profile.achievements)
    .map((value) => object(value, "achievement"))
    .find((achievement) => achievement.name === "Games Champion");
  const applied = await repository.applyMemberProfileDaily({
    clanTag: context.clanTag,
    observedOn: observedOn(snapshot.collectedAt),
    playerTag,
    profileObservedAt: snapshot.collectedAt,
    collectionRunId: context.collectionRunId,
    ...optional("warPreference", optionalText(profile.warPreference)),
    ...optional("warStars", optionalInteger(profile.warStars)),
    ...optional("attackWins", optionalInteger(profile.attackWins)),
    ...optional("defenseWins", optionalInteger(profile.defenseWins)),
    ...optional("clanCapitalContributions", optionalInteger(profile.clanCapitalContributions)),
    ...optional("clanGamesPoints", clanGames ? optionalInteger(clanGames.value) : undefined),
  });
  summary.profiles = applied ? 1 : 0;
}

function sizeSettings(warSize: 15 | 30): Pick<SeasonRecord, "warSize" | "targetCoreSize" | "rotationPositions"> {
  return warSize === 15
    ? { warSize, targetCoreSize: 10, rotationPositions: 5 }
    : { warSize, targetCoreSize: 20, rotationPositions: 10 };
}

async function normalizeGroup(repository: CanonicalRepository, snapshot: RawSnapshot, summary: NormalizationSummary) {
  const group = object(snapshot.responseBody, "league group");
  const seasonId = text(group.season, "season");
  const clan = array(group.clans).map(value => object(value, "clan")).find(value => value.tag === snapshot.requestIdentity);
  if (!clan) throw new Error(`CWL group does not contain clan ${snapshot.requestIdentity}`);
  const members = array(clan.members).map(value => object(value, "member"));
  // The group does not say which format was entered, and a 15-player clan can register up
  // to 50 members. This is a placeholder until the clan's first war reports its size.
  const warSize = members.length >= 30 ? 30 : 15;
  const season: SeasonRecord = {
    clanTag: snapshot.requestIdentity, seasonId, ...sizeSettings(warSize),
    priorityMode: "balanced", eightStarRotationEnabled: true,
  };
  await repository.ensureSeason(season); summary.seasons++;
  for (const member of members) {
    await repository.upsertMember({ clanTag: season.clanTag, seasonId, playerTag: text(member.tag, "member tag"), name: text(member.name, "member name"), townHallLevel: integer(member.townHallLevel, "town hall") });
    summary.members++;
  }
}

async function normalizeWar(repository: CanonicalRepository, snapshot: RawSnapshot, context: NormalizationContext, summary: NormalizationSummary) {
  const payload = object(snapshot.responseBody, "league war");
  const warTag = text(payload.tag ?? snapshot.requestIdentity, "war tag");
  if (!context.seasonId || !context.warDay) throw new Error(`No CWL season context exists for war ${warTag}`);
  const first = object(payload.clan, "war clan");
  const second = object(payload.opponent, "war opponent");
  const clan = first.tag === context.clanTag ? first : second.tag === context.clanTag ? second : undefined;
  if (!clan) return;
  const opponent = clan === first ? second : first;
  if (payload.teamSize === 15 || payload.teamSize === 30) {
    await repository.correctSeasonSize({
      clanTag: context.clanTag, seasonId: context.seasonId, ...sizeSettings(payload.teamSize),
    });
  }
  const attacksPerMember = optionalInteger(payload.attacksPerMember) ?? 1;
  const war: WarRecord = {
    warTag, clanTag: context.clanTag, seasonId: context.seasonId, warDay: context.warDay,
    state: text(payload.state, "war state"), attacksPerMember,
    ...optional("preparationStartTime", clashTime(payload.preparationStartTime)),
    ...optional("startTime", clashTime(payload.startTime)),
    ...optional("endTime", clashTime(payload.endTime)),
    ...optional("opponentTag", optionalText(opponent.tag)),
  };
  const members = array(clan.members).map(value => object(value, "war member"));
  const memberRecords: WarMemberRecord[] = [];
  const attackRecords: AttackRecord[] = [];
  for (const member of members) {
    memberRecords.push({ warTag, playerTag: text(member.tag, "player tag"), mapPosition: integer(member.mapPosition, "map position"), ...optional("townHallLevel", optionalInteger(member.townHallLevel)), assignedAttacks: attacksPerMember });
    summary.warMembers++;
    for (const attackValue of array(member.attacks)) {
      const attack = object(attackValue, "attack");
      attackRecords.push({ warTag, attackerTag: text(member.tag, "attacker tag"), attackOrder: integer(attack.order, "attack order"), ...optional("defenderTag", optionalText(attack.defenderTag)), stars: integer(attack.stars, "stars"), destruction: numberValue(attack.destructionPercentage, "destruction"), ...optional("durationSeconds", optionalInteger(attack.duration)), recordedAt: snapshot.collectedAt });
      summary.attacks++;
    }
  }
  await repository.applyWarUnit({ war, members: memberRecords, attacks: attackRecords });
  summary.wars++;
}

function object(value: unknown, label: string): Json { if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`Invalid ${label}`); return value as Json; }
function array(value: unknown): unknown[] { return Array.isArray(value) ? value : []; }
function text(value: unknown, label: string): string { if (typeof value !== "string" || !value.trim()) throw new Error(`Invalid ${label}`); return value; }
function optionalText(value: unknown): string | undefined { return typeof value === "string" && value.trim() ? value : undefined; }
function numberValue(value: unknown, label: string): number { if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`Invalid ${label}`); return value; }
function integer(value: unknown, label: string): number { const result = numberValue(value, label); if (!Number.isInteger(result)) throw new Error(`Invalid ${label}`); return result; }
function optionalInteger(value: unknown): number | undefined { return typeof value === "number" && Number.isInteger(value) ? value : undefined; }
// Clash reports an unranked position as 0. The canonical rank columns accept null or a
// positive rank, so an unranked member is absent evidence rather than a zero-valued rank.
function optionalRank(value: unknown): number | undefined { const result = optionalInteger(value); return result !== undefined && result > 0 ? result : undefined; }
function optional<Key extends string, Value>(key: Key, value: Value | undefined): { [Property in Key]?: Value } { return value === undefined ? {} : { [key]: value } as { [Property in Key]?: Value }; }
function clashTime(value: unknown): string | undefined { const raw = optionalText(value); if (!raw) return undefined; const match = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})\.\d{3}Z$/.exec(raw); return match ? `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6]}.000Z` : raw; }
function observedOn(collectedAt: string): string { return collectedAt.slice(0, 10); }
function requiredContext(context: NormalizationContext | undefined): NormalizationContext {
  if (!context) throw new Error("Member history normalization requires collection context");
  return context;
}
