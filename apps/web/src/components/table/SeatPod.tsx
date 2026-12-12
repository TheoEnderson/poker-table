import { useEffect, useRef, useState } from 'react';
import { resolveAdjustedChips, type GameState, type RoomState } from '@poker-table/protocol';
import { PlayingCard } from './PlayingCard';
import { ChipAmount } from '../common/ChipAmount';
import { formatActionTag, getPlayerLastActionInStreet } from '../../utils/actions';
import { formatPendingChipShort } from '../../utils/pending-chips';
import type { SeatPosition } from '../../utils/table-geometry';
import { PlayerBet } from './PlayerBet';

export function SeatPod({
  player,
  roomPlayer,
  game,
  isSelf,
  isDealer,
  isSmallBlind,
  isBigBlind,
  isActor,
  position,
  isWaitingForNextHand = false,
  isEliminated = false,
  cardsHidden = false,
  onToggleCardsHidden,
}: {
  player: GameState['hand']['players'][number];
  roomPlayer?: RoomState['players'][number];
  game: GameState;
  isSelf: boolean;
  isDealer: boolean;
  isSmallBlind: boolean;
  isBigBlind: boolean;
  isActor: boolean;
  position: SeatPosition;
  isWaitingForNextHand?: boolean;
  isEliminated?: boolean;
  cardsHidden?: boolean;
  onToggleCardsHidden?: () => void;
}) {
  const isSettled = game.status === 'hand-settled' || game.status === 'game-complete';
  const settledPlayer = isSettled
    ? game.settlement.players.find(p => p.id === player.id)
    : null;

  const baseChips = settledPlayer ? settledPlayer.chips : player.chips;
  const pendingAdj = game.pendingChips?.[player.id];
  const currentChips = isSettled || isWaitingForNextHand
    ? resolveAdjustedChips(baseChips, pendingAdj)
    : player.chips;
  const isFolded = isEliminated || (settledPlayer ? settledPlayer.folded : player.folded);
  const isAllIn = !isEliminated && (settledPlayer ? settledPlayer.isAllIn : player.isAllIn);
  const isConnected = roomPlayer?.connected ?? true;
  const playerName = roomPlayer?.name ?? `Assento ${player.seat}`;

  const playerLastAction = getPlayerLastActionInStreet(game.hand, player.id);

  // Cartas de mão simbólicas (visíveis se o jogador ainda participa da mão ativa)
  const hasHoleCards = !isWaitingForNextHand && !isEliminated && !isFolded && (!isSettled || (settledPlayer && !settledPlayer.folded));

  // Quando a mão encerra (fold geral, showdown ou settlement), as apostas são recolhidas ao pote
  const isHandOver = isSettled || game.hand.status === 'hand_ended_by_fold' || game.hand.status === 'showdown';

  // Animação de recolhimento suave de fichas ao mudar de street ou ao fim da rodada
  const isFirstMount = useRef(true);
  const prevStreet = useRef(game.hand.street);
  const prevStatus = useRef(game.hand.status);
  const prevRoundCommitted = useRef(player.roundCommitted);
  const [sweepingAmount, setSweepingAmount] = useState<number | null>(null);

  useEffect(() => {
    if (isFirstMount.current) {
      isFirstMount.current = false;
      prevStreet.current = game.hand.street;
      prevStatus.current = game.hand.status;
      prevRoundCommitted.current = player.roundCommitted;
      return;
    }

    const streetChanged = game.hand.street !== prevStreet.current;
    const handEnded =
      (game.hand.status === 'hand_ended_by_fold' || game.hand.status === 'showdown' || isSettled) &&
      prevStatus.current === 'in_progress';
    const hadCommitted = prevRoundCommitted.current > 0;
    const committedReset = player.roundCommitted === 0 || isHandOver;

    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if ((streetChanged || handEnded) && hadCommitted && committedReset && !prefersReducedMotion) {
      setSweepingAmount(prevRoundCommitted.current);
      const timer = setTimeout(() => {
        setSweepingAmount(null);
      }, 350);
      prevStreet.current = game.hand.street;
      prevStatus.current = game.hand.status;
      prevRoundCommitted.current = player.roundCommitted;
      return () => clearTimeout(timer);
    }

    prevStreet.current = game.hand.street;
    prevStatus.current = game.hand.status;
    prevRoundCommitted.current = player.roundCommitted;
  }, [game.hand.street, game.hand.status, isSettled, isHandOver, player.roundCommitted]);

  const isVirtualRoom = game.hand.board !== undefined;
  const showVirtualReveal =
    isVirtualRoom && isSettled && game.hand.status === 'showdown' && !isFolded && player.holeCards !== undefined;
  const showSelfVirtualCards =
    isVirtualRoom &&
    isSelf &&
    !showVirtualReveal &&
    game.status === 'hand-active' &&
    !isWaitingForNextHand &&
    !isFolded &&
    player.holeCards !== undefined;
  const showVirtualBacks =
    isVirtualRoom &&
    !showVirtualReveal &&
    !showSelfVirtualCards &&
    game.status === 'hand-active' &&
    !isWaitingForNextHand &&
    !isFolded &&
    (player.hasCards ?? true);

  const podClasses = [
    'player-card',
    'seat-pod',
    `zone-${position.zone}`,
    isSelf ? 'card-self pod-self' : '',
    isActor ? (isSelf ? 'card-turn-self pod-turn-self' : 'card-turn pod-turn') : '',
    isWaitingForNextHand ? 'pod-waiting' : '',
    isEliminated ? 'card-folded pod-folded pod-eliminated' : '',
    !isWaitingForNextHand && isFolded ? 'card-folded pod-folded' : '',
    isAllIn ? 'card-allin pod-allin' : '',
    !isConnected ? 'card-offline pod-offline' : '',
  ]
    .filter(Boolean)
    .join(' ');

  const renderStatusTag = () => {
    if (isWaitingForNextHand) {
      return (
        <span className="action-tag tag-waiting">
          {isConnected ? 'AGUARDANDO' : 'AGUARDANDO · AUSENTE'}
        </span>
      );
    }

    if (isEliminated || (isSettled && currentChips === 0)) {
      return <span className="action-tag tag-eliminated">ELIMINADO</span>;
    }

    if (isFolded) {
      return (
        <span className="action-tag tag-fold">
          {isConnected ? 'FOLD' : 'FOLD · AUSENTE'}
        </span>
      );
    }

    if (showVirtualReveal && player.handEvaluation) {
      return (
        <span className="action-tag tag-eval" data-testid={`seat-eval-${player.id}`}>
          {player.handEvaluation.label}
        </span>
      );
    }

    if (isAllIn) {
      return (
        <span className="action-tag tag-allin">
          {isConnected ? 'ALL-IN' : 'ALL-IN · AUSENTE'}
        </span>
      );
    }

    if (isActor) {
      if (isSelf) {
        return <span className="action-tag tag-turn tag-turn-self">SUA VEZ</span>;
      }
      if (!isConnected) {
        return <span className="action-tag tag-turn tag-turn-offline">VEZ · AUSENTE</span>;
      }
      return <span className="action-tag tag-turn">AGINDO...</span>;
    }

    if (playerLastAction) {
      const formatted = formatActionTag(playerLastAction);
      const titleText = formatted.sub ? `${formatted.label} ${formatted.sub}` : formatted.label;
      return (
        <span className={`action-tag ${formatted.className} tabular-nums`} title={titleText}>
          {formatted.label}
        </span>
      );
    }

    if (!isSettled && player.roundCommitted > 0) {
      return <span className="action-tag tag-bet tabular-nums">+{player.roundCommitted}</span>;
    }

    if (!isConnected) {
      return <span className="action-tag tag-offline">AUSENTE</span>;
    }

    return <span className="action-tag tag-active">NA MÃO</span>;
  };

  const showActiveBet = !isHandOver && player.roundCommitted > 0;
  const isSweeping = sweepingAmount !== null;
  const displayedBetAmount = showActiveBet ? player.roundCommitted : (sweepingAmount ?? 0);

  return (
    <div
      className="seat-pod-wrapper"
      style={{
        left: `${position.xPercent}%`,
        top: `${position.yPercent}%`,
      }}
    >
      <article className={podClasses} aria-label={`Jogador ${playerName}, assento ${player.seat}`}>
        {/* Cartas de mão (virtuais ou simbólicas físicas) */}
        {showVirtualReveal && player.holeCards ? (
          <div
            className={`pod-hole-cards pod-hole-cards-virtual${isSelf ? ' pod-hole-cards-self' : ''}`}
            data-testid={`seat-cards-${player.id}`}
          >
            <PlayingCard
              card={player.holeCards[0]}
              size={isSelf ? 'sm' : 'xs'}
              testId={isSelf ? 'my-hole-card-0' : `seat-card-${player.id}-0`}
            />
            <PlayingCard
              card={player.holeCards[1]}
              size={isSelf ? 'sm' : 'xs'}
              testId={isSelf ? 'my-hole-card-1' : `seat-card-${player.id}-1`}
            />
          </div>
        ) : showSelfVirtualCards && player.holeCards ? (
          <button
            type="button"
            className="pod-hole-cards pod-hole-cards-virtual pod-hole-cards-self"
            aria-pressed={cardsHidden}
            aria-label={cardsHidden ? 'Mostrar suas cartas na mesa' : 'Ocultar suas cartas na mesa'}
            onClick={onToggleCardsHidden}
            data-testid="seat-self-hole-cards"
          >
            <PlayingCard
              card={cardsHidden ? undefined : player.holeCards[0]}
              faceDown={cardsHidden}
              size="sm"
              testId="my-hole-card-0"
            />
            <PlayingCard
              card={cardsHidden ? undefined : player.holeCards[1]}
              faceDown={cardsHidden}
              size="sm"
              testId="my-hole-card-1"
            />
          </button>
        ) : showVirtualBacks ? (
          <div className="pod-hole-cards pod-hole-cards-virtual" data-testid={`seat-backs-${player.id}`}>
            <PlayingCard faceDown size="xs" />
            <PlayingCard faceDown size="xs" />
          </div>
        ) : (!isVirtualRoom && hasHoleCards) && (
          <div className="pod-hole-cards" aria-label="Duas cartas fechadas (físicas)" title="Cartas na mão física">
            <div className="symbolic-hole-card card-left" aria-hidden="true">
              <div className="mini-card-back" />
            </div>
            <div className="symbolic-hole-card card-right" aria-hidden="true">
              <div className="mini-card-back" />
            </div>
          </div>
        )}

        <div className="card-top">
          <span className="card-seat" title={`Assento ${player.seat}`}>
            #{player.seat}
          </span>
          <div className="card-badges">
            {isDealer && <span className="badge badge-dealer" title="Dealer (Botão)">D</span>}
            {isSmallBlind && <span className="badge badge-blind" title="Small Blind">SB</span>}
            {isBigBlind && <span className="badge badge-blind" title="Big Blind">BB</span>}
            {isSelf && <span className="badge badge-self">Você</span>}
          </div>
        </div>

        <div className="card-identity">
          <strong className="card-name" title={playerName}>
            {playerName}
          </strong>
          {!isConnected && <span className="presence-tag offline">Desconectado</span>}
        </div>

        <div className="card-stack">
          <ChipAmount value={currentChips} size="sm" />
          {pendingAdj && (
            <span
              className="pod-pending-chip-tag tabular-nums"
              data-testid={`pod-pending-chips-${player.id}`}
            >
              {formatPendingChipShort(pendingAdj)}
            </span>
          )}
        </div>

        <div className="card-status-bar">
          {renderStatusTag()}
          {showVirtualReveal && (isEliminated || currentChips === 0) && player.handEvaluation && (
            <span className="action-tag tag-eval" data-testid={`seat-eval-${player.id}`}>
              {player.handEvaluation.label}
            </span>
          )}
        </div>
      </article>

      {/* Aposta individual na street (projetada sobre o feltro com fichas gráficas ou recolhimento) */}
      {(showActiveBet || isSweeping) && displayedBetAmount > 0 && (
        <PlayerBet
          amount={displayedBetAmount}
          zone={position.zone}
          isAllIn={isAllIn}
          isFolded={isFolded}
          isSweeping={isSweeping}
          playerName={playerName}
        />
      )}
    </div>
  );
}
