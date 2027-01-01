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

export interface RawSnapshot {
  id: string;
  endpoint: string;
  requestIdentity: string;
  collectedAt: string;
  responseBody: unknown;
}

export interface CanonicalCounts { seasons: number; wars: number; warMembers: number; attacks: number }
export interface WarUnit { war: WarRecord; members: WarMemberRecord[]; attacks: AttackRecord[] }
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

export type RegularWarFinalizationStatus =
  | "pending"
  | "complete_war_ended"
  | "complete_at_transition"
  | "incomplete";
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
