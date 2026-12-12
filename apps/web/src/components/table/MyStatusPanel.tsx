import type { GameState, RoomState } from '@poker-table/protocol';
import { ChipAmount } from '../common/ChipAmount';
import { getCurrentStreetBet } from '../../utils/actions';
import {
  formatPendingChipNotice,
  getPlayerDisplayChips,
  getPlayerPendingAdjustment,
} from '../../utils/pending-chips';

export function MyStatusPanel({
  game,
  room,
  selfId,
  cardsHidden = false,
  onToggleCardsHidden,
}: {
  game: GameState;
  room: RoomState;
  selfId: string;
  cardsHidden?: boolean;
  onToggleCardsHidden?: () => void;
}) {
  const meInRoom = room.players.find(p => p.id === selfId);
  const meInHand = game.hand.players.find(p => p.id === selfId);

  const isSpectator = !meInRoom || meInRoom.seat === null;

  const isSettled = game.status === 'hand-settled' || game.status === 'game-complete';
  const settledPlayer = isSettled && meInHand
    ? game.settlement.players.find(p => p.id === selfId)
    : null;

  const isAdmitted = game.admittedPlayerIds?.includes(selfId) ?? (meInHand !== undefined);
  const isWaitingForNextHand = !isSpectator && !meInHand && !isAdmitted;
  const pendingAdj = getPlayerPendingAdjustment(game, selfId);

  const currentChips = getPlayerDisplayChips(game, room, selfId);
  const isEliminated = !isSpectator && !isWaitingForNextHand && (isSettled ? currentChips === 0 : !meInHand);
  const isMyTurn = !isSpectator && !isWaitingForNextHand && game.hand.status === 'in_progress' && game.hand.currentActorId === selfId;
  const isFolded = settledPlayer ? settledPlayer.folded : (meInHand?.folded ?? false);
  const isAllIn = settledPlayer ? settledPlayer.isAllIn : (meInHand?.isAllIn ?? false);

  const currentStreetBet = getCurrentStreetBet(game.hand);
  const myRoundCommitted = meInHand?.roundCommitted ?? 0;
  const callNeeded = !isFolded && !isAllIn && meInHand && game.hand.status === 'in_progress'
    ? Math.max(0, currentStreetBet - myRoundCommitted)
    : 0;

  const currentActor = game.hand.currentActorId
    ? room.players.find(p => p.id === game.hand.currentActorId)
    : null;

  const isVirtualRoom = game.hand.board !== undefined;
  const isShowdown = isSettled && game.hand.status === 'showdown';
  const showVirtualMeta =
    isVirtualRoom &&
    !isSpectator &&
    !isWaitingForNextHand &&
    !isFolded &&
    !isEliminated &&
    meInHand?.holeCards !== undefined &&
    (game.status === 'hand-active' || isShowdown);

  return (
    <section
      className={`my-status-panel ${isMyTurn ? 'panel-my-turn' : ''} ${isSpectator ? 'panel-spectator' : ''}`}
      aria-label="Seu painel pessoal"
    >
      <div className="my-status-header">
        <span className="my-status-title">
          {isSpectator ? 'MODO ESPECTADOR' : isWaitingForNextHand ? 'AGUARDANDO A PRÓXIMA MÃO' : 'SEU STACK'}
        </span>
        <span className="my-seat-badge" title={isSpectator ? 'Você não possui assento na mesa' : `Você está no assento ${meInRoom?.seat}`}>
          {isSpectator ? 'Sem assento' : `Assento #${meInRoom?.seat}${isEliminated ? ' (Eliminado)' : isWaitingForNextHand ? ' · Aguardando' : ''}`}
        </span>
      </div>

      <div className="my-status-content">
        <div className="my-status-body">
          <div className="my-stack-display">
            {isSpectator ? (
              <span className="spectator-desc">
                Você está acompanhando a partida como espectador.
              </span>
            ) : (
              <>
                <ChipAmount value={currentChips} size="lg" className="my-stack-amount" />
                <div className="my-bet-info-row">
                  {isWaitingForNextHand ? (
                    <span className="my-committed-tag tabular-nums">
                      {game.status === 'game-complete'
                        ? `Entrará na nova partida com ${currentChips.toLocaleString('pt-BR')} fichas.`
                        : `Entrará na partida com ${currentChips.toLocaleString('pt-BR')} fichas.`}
                    </span>
                  ) : (
                    <>
                      {meInHand && !isSettled && myRoundCommitted > 0 && (
                        <span className="my-committed-tag tabular-nums">
                          Sua aposta na street: {myRoundCommitted}
                        </span>
                      )}
                      {callNeeded > 0 && (
                        <span className="my-call-needed-tag tabular-nums">
                          Para igualar: {callNeeded}
                        </span>
                      )}
                    </>
                  )}
                  {pendingAdj && (
                    <span className="my-pending-chips-tag tabular-nums" data-testid="my-pending-chips-badge">
                      {formatPendingChipNotice(pendingAdj, isSettled)}
                    </span>
                  )}
                </div>
              </>
            )}
          </div>

          <div className="my-state-message">
            {isSpectator ? (
              <span className="state-pill state-spectator">Apenas observando</span>
            ) : game.status === 'game-complete' ? (
              <span className="state-pill state-complete" data-testid={isWaitingForNextHand ? 'waiting-reset-game' : undefined}>
                {isWaitingForNextHand ? 'Aguardando nova partida' : 'Partida encerrada'}
              </span>
            ) : isWaitingForNextHand ? (
              <span className="state-pill state-waiting state-waiting-next-hand" data-testid="waiting-next-hand">
                Aguardando a próxima mão
              </span>
            ) : isEliminated ? (
              <span className="state-pill state-eliminated">Você foi eliminado desta partida</span>
            ) : game.status === 'hand-settled' ? (
              <span className="state-pill state-settled">Mão encerrada</span>
            ) : isFolded ? (
              <span className="state-pill state-folded">Você desistiu desta mão (Fold)</span>
            ) : isAllIn ? (
              <span className="state-pill state-allin">Você está em All-in</span>
            ) : isMyTurn ? (
              <span className="state-pill state-turn state-turn-self">Sua vez</span>
            ) : game.hand.status === 'showdown' ? (
              <span className="state-pill state-showdown">Showdown · Cartas na mesa</span>
            ) : game.hand.status === 'hand_ended_by_fold' ? (
              <span className="state-pill state-ended">Mão encerrada</span>
            ) : (
              <span className="state-pill state-waiting">
                Aguardando {currentActor ? currentActor.name : 'jogada'}
              </span>
            )}
          </div>
        </div>

        {showVirtualMeta && (
          <div className="my-virtual-hand-bar" data-testid="my-virtual-hand-bar">
            <div className="my-virtual-hand-eval">
              {meInHand?.handEvaluation && (!cardsHidden || isShowdown) ? (
                <span className="hand-eval-pill" data-testid="my-hand-evaluation">
                  {meInHand.handEvaluation.label}
                </span>
              ) : cardsHidden && !isShowdown ? (
                <span className="my-hole-cards-hidden-hint" data-testid="my-hole-cards-hidden">
                  Cartas ocultas
                </span>
              ) : null}
            </div>
            {game.status === 'hand-active' && onToggleCardsHidden && (
              <button
                type="button"
                className="hole-cards-toggle-btn"
                aria-pressed={cardsHidden}
                onClick={onToggleCardsHidden}
                data-testid="toggle-hole-cards"
              >
                {cardsHidden ? 'Mostrar cartas' : 'Ocultar cartas'}
              </button>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
