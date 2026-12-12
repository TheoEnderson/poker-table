import {
  resolveAdjustedChips,
  type ChipAdjustment,
  type GameState,
  type RoomState,
} from '@poker-table/protocol';

export function getPlayerPendingAdjustment(
  game: GameState,
  playerId: string,
): ChipAdjustment | undefined {
  return game.pendingChips?.[playerId];
}

export function getPlayerBaseNextHandChips(
  game: GameState,
  room: RoomState,
  playerId: string,
): number {
  const inHand = game.hand.players.find(p => p.id === playerId);
  const isAdmitted = game.admittedPlayerIds?.includes(playerId) ?? inHand !== undefined;
  if (!isAdmitted) {
    return room.config.startingChips;
  }
  if (game.status === 'hand-settled' || game.status === 'game-complete') {
    return game.settlement.players.find(p => p.id === playerId)?.chips ?? 0;
  }
  return inHand?.chips ?? 0;
}

export function getPlayerDisplayChips(
  game: GameState,
  room: RoomState,
  playerId: string,
): number {
  const inHand = game.hand.players.find(p => p.id === playerId);
  const isAdmitted = game.admittedPlayerIds?.includes(playerId) ?? inHand !== undefined;
  const isWaitingForNextHand = !inHand && !isAdmitted;
  const isSettled = game.status === 'hand-settled' || game.status === 'game-complete';
  const pending = game.pendingChips?.[playerId];

  if (isWaitingForNextHand) {
    return resolveAdjustedChips(room.config.startingChips, pending);
  }
  if (isSettled) {
    const base = game.settlement.players.find(p => p.id === playerId)?.chips ?? 0;
    return resolveAdjustedChips(base, pending);
  }
  return inHand?.chips ?? 0;
}

export function formatPendingChipShort(adj: ChipAdjustment): string {
  if (adj.mode === 'add') {
    return `+${adj.amount.toLocaleString('pt-BR')}`;
  }
  return `= ${adj.amount.toLocaleString('pt-BR')}`;
}

export function formatPendingChipNotice(adj: ChipAdjustment, isSettled: boolean): string {
  if (isSettled) {
    return adj.mode === 'add'
      ? `Recarga p/ próxima mão: +${adj.amount.toLocaleString('pt-BR')} fichas`
      : `Saldo ajustado p/ próxima mão: ${adj.amount.toLocaleString('pt-BR')} fichas`;
  }
  return adj.mode === 'add'
    ? `Próxima mão: +${adj.amount.toLocaleString('pt-BR')} fichas`
    : `Próxima mão: saldo ${adj.amount.toLocaleString('pt-BR')} fichas`;
}
