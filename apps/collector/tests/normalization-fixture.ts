import type { AttackRecord, CanonicalCounts, CanonicalRepository, DailyMemberProfile, DailyRosterObservation, MemberRecord, RawSnapshot, RegularWarFinalizationStatus, RegularWarMemberRecord, RegularWarRecord, RegularWarUnit, SeasonRecord, SeasonSizeRecord, WarMemberRecord, WarRecord, WarUnit } from "../../../packages/database/src/repository.js";

export class MemoryRepository implements CanonicalRepository {
  readonly seasons = new Map<string, SeasonRecord>();
  readonly members = new Map<string, MemberRecord>();
  readonly wars = new Map<string, WarRecord>();
  readonly warMembers = new Map<string, WarMemberRecord>();
  readonly attacks = new Map<string, AttackRecord>();
  readonly normalized = new Set<string>();
  readonly rosterObservations: DailyRosterObservation[] = [];
  readonly profiles: DailyMemberProfile[] = [];
  readonly regularWars = new Map<string, RegularWarRecord>();
  readonly regularWarMembers = new Map<string, RegularWarMemberRecord>();
  failAfterWarMembers = false;
  async ensureSeason(value: SeasonRecord) {
    const key = `${value.clanTag}:${value.seasonId}`;
    if (!this.seasons.has(key)) this.seasons.set(key, value);
  }
  async correctSeasonSize(value: SeasonSizeRecord) {
    const key = `${value.clanTag}:${value.seasonId}`;
    const season = this.seasons.get(key);
    if (season && season.warSize !== value.warSize) this.seasons.set(key, { ...season, ...value });
  }
  async upsertMember(value: MemberRecord) { this.members.set(`${value.clanTag}:${value.seasonId}:${value.playerTag}`, value); }
  async upsertWar(value: WarRecord) { this.wars.set(value.warTag, value); }
  async upsertWarMember(value: WarMemberRecord) { this.warMembers.set(`${value.warTag}:${value.playerTag}`, value); }
  async upsertAttack(value: AttackRecord) { this.attacks.set(`${value.warTag}:${value.attackerTag}:${value.attackOrder}`, value); }
  async findWarContext(warTag: string) { const war = this.wars.get(warTag); return war && { clanTag: war.clanTag, seasonId: war.seasonId, warDay: war.warDay }; }
  async applyWarUnit(unit: WarUnit) {
    const priorWar = this.wars.get(unit.war.warTag);
    const priorMembers = new Map(this.warMembers);
    const priorAttacks = new Map(this.attacks);
    try {
      await this.upsertWar(unit.war);
      for (const member of unit.members) await this.upsertWarMember(member);
      if (this.failAfterWarMembers) { this.failAfterWarMembers = false; throw new Error("injected failure after war-member writes"); }
      for (const attack of unit.attacks) await this.upsertAttack(attack);
      const memberKeys = new Set(unit.members.map(value => `${value.warTag}:${value.playerTag}`));
      const attackKeys = new Set(unit.attacks.map(value => `${value.warTag}:${value.attackerTag}:${value.attackOrder}`));
      for (const key of this.attacks.keys()) if (key.startsWith(`${unit.war.warTag}:`) && !attackKeys.has(key)) this.attacks.delete(key);
      for (const key of this.warMembers.keys()) if (key.startsWith(`${unit.war.warTag}:`) && !memberKeys.has(key)) this.warMembers.delete(key);
    } catch (error) {
      if (priorWar) this.wars.set(unit.war.warTag, priorWar); else this.wars.delete(unit.war.warTag);
      this.warMembers.clear(); priorMembers.forEach((value, key) => this.warMembers.set(key, value));
      this.attacks.clear(); priorAttacks.forEach((value, key) => this.attacks.set(key, value));
      throw error;
    }
  }
  async applyRegularWarUnit(unit: RegularWarUnit) {
    this.regularWars.set(unit.war.warKey, unit.war);
    for (const member of unit.members) this.regularWarMembers.set(`${member.warKey}:${member.playerTag}`, member);
  }
  async finalizeRegularWarAtTransition(input: { clanTag: string; observedAt: string; currentWarKey?: string }): Promise<RegularWarFinalizationStatus | null> {
    const candidate = [...this.regularWars.values()]
      .filter((war) => war.clanTag === input.clanTag
        && (war.finalizationStatus === undefined || war.finalizationStatus === "pending"))
      .filter((war) => war.warKey !== input.currentWarKey)
      .sort((left, right) => (right.endTime ?? "").localeCompare(left.endTime ?? ""))[0];
    if (!candidate) return null;
    const status: RegularWarFinalizationStatus = candidate.lastObservedAt && candidate.endTime
      && Date.parse(candidate.lastObservedAt) >= Date.parse(candidate.endTime)
      ? "complete_at_transition"
      : "incomplete";
    candidate.finalizationStatus = status;
    candidate.finalizationObservedAt = input.observedAt;
    this.regularWars.set(candidate.warKey, candidate);
    return status;
  }
  async applyMemberRosterDaily(value: DailyRosterObservation) { this.rosterObservations.push(value); return value.members.length; }
  async applyMemberProfileDaily(value: DailyMemberProfile) { this.profiles.push(value); return true; }
  async markSnapshotNormalized(snapshotId: string) { this.normalized.add(snapshotId); }
  async counts(): Promise<CanonicalCounts> { return { seasons: this.seasons.size, wars: this.wars.size, warMembers: this.warMembers.size, attacks: this.attacks.size }; }
}

export function fixtures(state = "warEnded"): { group: RawSnapshot; war: RawSnapshot } {
  const members = Array.from({ length: 30 }, (_, index) => ({
    tag: `#P${String(index + 1).padStart(2, "0")}`, name: `Player ${index + 1}`,
    townHallLevel: index < 15 ? 16 : 15, mapPosition: index + 1,
    attacks: index < 27 ? [{ defenderTag: `#D${index + 1}`, stars: index % 4, destructionPercentage: 70 + index, order: index + 1, duration: 120 + index }] : [],
  }));
  return {
    group: { id: "snapshot-group", endpoint: "league_group", requestIdentity: "#CLAN", collectedAt: "2099-01-01T00:00:00.000Z", responseBody: { season: "2099-01", clans: [{ tag: "#CLAN", members }], rounds: [{ warTags: ["#WAR", "#0"] }] } },
    war: { id: `snapshot-war-${state}`, endpoint: "league_war", requestIdentity: "#WAR", collectedAt: "2099-01-02T00:00:00.000Z", responseBody: { tag: "#WAR", state, teamSize: 30, attacksPerMember: 1, preparationStartTime: "20990101T000000.000Z", startTime: "20990102T000000.000Z", endTime: "20990103T000000.000Z", clan: { tag: "#CLAN", members }, opponent: { tag: "#OPP", members: [] } } },
  };
}
