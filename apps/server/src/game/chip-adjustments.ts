import {
  MAX_PLAYER_CHIPS,
  resolveAdjustedChips,
  type ChipAdjustment,
  type PendingChipsMap,
  type RoomConfig,
} from '@poker-table/protocol';

export function normalizePendingChips(
  pending?: Readonly<Record<string, ChipAdjustment>>,
): PendingChipsMap | undefined {
  if (!pending) return undefined;
  const entries = Object.entries(pending);
  if (entries.length === 0) return undefined;
  const normalized: Record<string, ChipAdjustment> = {};
  for (const [playerId, adj] of entries) {
    normalized[playerId] = { ...adj };
  }
  return normalized;
}

export function verifyPersistedPendingChips(
  pending: Readonly<Record<string, ChipAdjustment>> | undefined,
  participants: readonly { id: string; seat: number | null }[],
  config: RoomConfig,
  admittedPlayerIds: readonly string[] | undefined,
  settlement?: { readonly players: readonly { id: string; chips: number }[] },
): boolean {
  if (!pending) return true;
  const admitted = admittedPlayerIds ? new Set(admittedPlayerIds) : undefined;
  for (const [playerId, adj] of Object.entries(pending)) {
    const part = participants.find(p => p.id === playerId);
    if (!part || part.seat === null) return false;
    if (!Number.isSafeInteger(adj.amount) || adj.amount < 0 || adj.amount > MAX_PLAYER_CHIPS) {
      return false;
    }
    if (adj.mode === 'add' && adj.amount < 1) return false;

    const isAdmitted = admitted ? admitted.has(playerId) : true;
    if (!isAdmitted) {
      const projected = resolveAdjustedChips(config.startingChips, adj);
      if (!Number.isSafeInteger(projected) || projected < 1 || projected > MAX_PLAYER_CHIPS) {
        return false;
      }
    } else if (settlement) {
      const baseChips = settlement.players.find(sp => sp.id === playerId)?.chips ?? 0;
      const projected = resolveAdjustedChips(baseChips, adj);
      if (!Number.isSafeInteger(projected) || projected < 0 || projected > MAX_PLAYER_CHIPS) {
        return false;
      }
    }
  }
  return true;
}

export function countEffectiveNextHandPlayers(
  settlement: { readonly players: readonly { id: string; chips: number }[] },
  admittedPlayerIds: readonly string[] | undefined,
  participants: readonly { id: string; seat: number | null }[],
  pendingChips: Readonly<Record<string, ChipAdjustment>> | undefined,
  startingChips: number,
): number {
  const admitted = new Set(admittedPlayerIds ?? settlement.players.map(p => p.id));
  let count = 0;
  for (const part of participants) {
    if (part.seat === null) continue;
    if (admitted.has(part.id)) {
      const baseChips = settlement.players.find(sp => sp.id === part.id)?.chips ?? 0;
      const effective = resolveAdjustedChips(baseChips, pendingChips?.[part.id]);
      if (effective > 0) count += 1;
    } else if (pendingChips?.[part.id] !== undefined) {
      const effective = resolveAdjustedChips(startingChips, pendingChips[part.id]);
      if (effective > 0) count += 1;
    }
  }
  return count;
}

export function resolveSettledGameStatus(
  settlement: { readonly players: readonly { id: string; chips: number }[] },
  admittedPlayerIds: readonly string[] | undefined,
  participants: readonly { id: string; seat: number | null }[],
  pendingChips: Readonly<Record<string, ChipAdjustment>> | undefined,
  startingChips: number,
): { status: 'game-complete'; winnerId: string } | { status: 'hand-settled' } {
  const naturalSurvivors = settlement.players.filter(p => p.chips > 0);
  const effectiveCount = countEffectiveNextHandPlayers(
    settlement,
    admittedPlayerIds,
    participants,
    pendingChips,
    startingChips,
  );
  if (naturalSurvivors.length <= 1 && effectiveCount <= 1) {
    return {
      status: 'game-complete',
      winnerId: naturalSurvivors[0]?.id ?? settlement.players[0]!.id,
    };
  }
  return { status: 'hand-settled' };
}
