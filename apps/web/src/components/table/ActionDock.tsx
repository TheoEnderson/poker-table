import { useEffect, useState } from 'react';
import type { CommandInput, GameState, PreAction, RoomState } from '@poker-table/protocol';
import { ConfirmDialog } from '../ConfirmDialog';
import { RaiseControl } from './RaiseControl';
import {
  computePreActionCallAmount,
  getPreActionDescription,
  getPreActionLabel,
} from '../../utils/pre-actions';
import { getCurrentStreetBet } from '../../utils/actions';
import { getPlayerDisplayChips } from '../../utils/pending-chips';

const PHYSICAL_STREET_NOTICE: Record<
  'flop' | 'turn' | 'river',
  { title: string; description: string }
> = {
  flop: {
    title: 'Nova etapa: FLOP',
    description: 'Confirme que as 3 cartas do Flop já foram viradas na mesa física antes de agir.',
  },
  turn: {
    title: 'Nova etapa: TURN',
    description: 'Confirme que a 4ª carta (Turn) já foi virada na mesa física antes de agir.',
  },
  river: {
    title: 'Nova etapa: RIVER',
    description: 'Confirme que a 5ª carta (River) já foi virada na mesa física antes de agir.',
  },
};

export function ActionDock({
  game,
  room,
  selfId,
  command,
  pending,
  disabled,
}: {
  game: GameState;
  room: RoomState;
  selfId: string;
  status?: 'connecting' | 'connected' | 'disconnected' | 'ended';
  command: (input: CommandInput) => Promise<boolean>;
  pending: boolean;
  disabled: boolean;
}) {
  const [showRaise, setShowRaise] = useState(false);
  const [confirmFold, setConfirmFold] = useState(false);
  const [confirmAllIn, setConfirmAllIn] = useState(false);
  const [allInIntent, setAllInIntent] = useState<
    | { type: 'button' }
    | { type: 'raise'; amount: number }
    | { type: 'call' }
    | null
  >(null);

  const streetAckStorageKey = `poker-table.street-ack.v1.${room.id}`;
  const [ackedStreet, setAckedStreet] = useState<string | null>(() => {
    if (typeof window === 'undefined') return null;
    try {
      return window.sessionStorage.getItem(streetAckStorageKey);
    } catch {
      return null;
    }
  });

  useEffect(() => {
    if (
      game.status !== 'hand-active' ||
      game.hand.status !== 'in_progress' ||
      game.hand.street === 'preflop'
    ) {
      setAckedStreet(null);
      try {
        window.sessionStorage.removeItem(streetAckStorageKey);
      } catch {
        // Ignora restrições de armazenamento do navegador
      }
    }
  }, [game.status, game.hand.status, game.hand.street, streetAckStorageKey]);

  // Pré-ação autoritativa sincronizada pelo servidor para o jogador atual
  const preAction: PreAction | null = game.status === 'hand-active'
    ? (game.preActions?.[selfId] ?? null)
    : null;

  const meInRoom = room.players.find(p => p.id === selfId);
  const meInHand = game.hand.players.find(p => p.id === selfId);

  const isSpectator = !meInRoom || meInRoom.seat === null;
  const isSettled = game.status === 'hand-settled' || game.status === 'game-complete';
  const settledPlayer = isSettled && meInHand
    ? game.settlement.players.find(p => p.id === selfId)
    : null;

  const isAdmitted = game.admittedPlayerIds?.includes(selfId) ?? (meInHand !== undefined);
  const isWaitingForNextHand = !isSpectator && !meInHand && !isAdmitted;

  const currentChips = getPlayerDisplayChips(game, room, selfId);
  const isEliminated = !isSpectator && !isWaitingForNextHand && (isSettled ? currentChips === 0 : !meInHand);
  const isFolded = settledPlayer ? settledPlayer.folded : (meInHand?.folded ?? false);
  const isAllIn = settledPlayer ? settledPlayer.isAllIn : (meInHand?.isAllIn ?? false);

  const isMyTurn =
    !isSpectator &&
    !isWaitingForNextHand &&
    !isFolded &&
    !isAllIn &&
    !isEliminated &&
    game.hand.status === 'in_progress' &&
    game.hand.currentActorId === selfId;

  const allowed = game.hand.allowedActions;
  const isActionDisabled = disabled || pending;

  // Limpeza de estado transitório quando a oportunidade de ação não for mais válida
  useEffect(() => {
    setShowRaise(false);
    setConfirmFold(false);
    setConfirmAllIn(false);
    setAllInIntent(null);
  }, [
    game.hand.street,
    game.hand.currentActorId,
    game.hand.dealerSeat,
    room.revision,
    isMyTurn,
  ]);

  const handleSelectPreAction = (nextPreAction: PreAction) => {
    const isSameSelection =
      preAction?.type === nextPreAction.type &&
      (nextPreAction.type !== 'call' ||
        (preAction.type === 'call' && preAction.amount === nextPreAction.amount));
    if (isSameSelection) {
      void command({ type: 'clear-pre-action' });
    } else {
      void command({ type: 'set-pre-action', preAction: nextPreAction });
    }
  };

  // Handlers
  const handleFold = async () => {
    const success = await command({ type: 'game-action', action: 'fold' });
    if (success) setConfirmFold(false);
  };

  const handleCheck = async () => {
    await command({ type: 'game-action', action: 'check' });
  };

  const handleCall = async () => {
    await command({ type: 'game-action', action: 'call' });
  };

  const handleRaiseSubmit = async (amount: number) => {
    const isMaxAllIn =
      allowed != null && allowed.maxRaiseAmount !== null && amount === allowed.maxRaiseAmount;
    const commitsEntireStack = (amount - (meInHand?.roundCommitted ?? 0)) >= currentChips;

    if (isMaxAllIn || commitsEntireStack) {
      setAllInIntent({ type: 'raise', amount });
      setConfirmAllIn(true);
      return;
    }

    const success = await command({ type: 'game-action', action: 'raise', amount });
    if (success) setShowRaise(false);
  };

  const handleAllInConfirm = async () => {
    if (!allInIntent) return;

    let success = false;
    if (allInIntent.type === 'raise') {
      success = await command({ type: 'game-action', action: 'raise', amount: allInIntent.amount });
    } else if (allInIntent.type === 'call') {
      success = await command({ type: 'game-action', action: 'call' });
    } else {
      success = await command({ type: 'game-action', action: 'all-in' });
    }

    if (success) {
      setConfirmAllIn(false);
      setAllInIntent(null);
      setShowRaise(false);
    }
  };

  // Se não for a vez do jogador, renderiza dock informativo
  if (!isMyTurn) {
    const isHost = meInRoom?.isHost ?? false;

    // Se o jogador for anfitrião e já possuir um painel administrativo ativo e funcional
    // (Avanço de Street, Apuração de Showdown, Liquidação de Fold ou Início da Próxima Mão),
    // não renderiza uma mensagem inferior redundante que apenas repita a instrução do painel.
    const hasHostStreetControl =
      isHost &&
      game.status === 'hand-active' &&
      game.hand.status === 'in_progress' &&
      game.hand.canAdvanceStreet === true;

    const hasHostSettlementControl =
      isHost &&
      ((game.status === 'hand-active' &&
        (game.hand.status === 'showdown' || game.hand.status === 'hand_ended_by_fold')) ||
        game.status === 'hand-settled');

    if (hasHostStreetControl || hasHostSettlementControl) {
      return null;
    }

    const canSelectPreActions =
      !isSpectator &&
      !isWaitingForNextHand &&
      !isFolded &&
      !isAllIn &&
      !isEliminated &&
      (meInHand?.chips ?? 0) > 0 &&
      game.status === 'hand-active' &&
      game.hand.status === 'in_progress' &&
      game.hand.currentActorId !== null;

    if (canSelectPreActions) {
      const actor = room.players.find(p => p.id === game.hand.currentActorId);
      const actorName = actor?.name ?? 'outro jogador';
      const currentStreetBet = getCurrentStreetBet(game.hand);
      const playerRoundCommitted = meInHand?.roundCommitted ?? 0;
      const myChips = meInHand?.chips ?? 0;
      const toCall = Math.max(0, currentStreetBet - playerRoundCommitted);
      const callAmount = computePreActionCallAmount(toCall, myChips);
      const isFacingBet = toCall > 0 && callAmount > 0;
      const isCallAllIn = isFacingBet && myChips <= toCall;

      return (
        <footer
          className="future-action-dock pre-actions-dock"
          aria-label="Painel de ações antecipadas"
          data-testid="pre-actions-dock"
        >
          <div className="pre-actions-header">
            <div className="pre-actions-actor">
              <span className="pre-actions-pulse" aria-hidden="true" />
              <span className="pre-actions-waiting-text">
                Aguardando <strong>{actorName}</strong> agir…
              </span>
            </div>
            {preAction && (
              <button
                type="button"
                className="pre-action-cancel-btn"
                disabled={disabled || pending}
                onClick={() => void command({ type: 'clear-pre-action' })}
                aria-label="Cancelar ação antecipada agendada"
                data-testid="cancel-pre-action"
              >
                Cancelar
              </button>
            )}
          </div>

          <div className="pre-actions-grid" role="group" aria-label="Ações antecipadas">
            {/* 1. Check (quando toCall === 0) ou Call <valor> (quando toCall > 0) */}
            {isFacingBet ? (
              <button
                type="button"
                className={`pre-action-btn pre-action-call ${preAction?.type === 'call' ? 'active' : ''}`}
                disabled={disabled || pending}
                onClick={() => handleSelectPreAction({ type: 'call', amount: callAmount })}
                aria-pressed={preAction?.type === 'call'}
                title={
                  isCallAllIn
                    ? `Pagar ${callAmount} (All-in) quando chegar sua vez`
                    : `Pagar ${callAmount} (Call) se a aposta continuar a mesma`
                }
                data-testid="pre-action-call"
              >
                <span className="pre-action-checkbox" aria-hidden="true">
                  {preAction?.type === 'call' ? '✓' : ''}
                </span>
                <span className="pre-action-label tabular-nums">{getPreActionLabel('call', callAmount)}</span>
              </button>
            ) : (
              <button
                type="button"
                className={`pre-action-btn pre-action-check ${preAction?.type === 'check' ? 'active' : ''}`}
                disabled={disabled || pending}
                onClick={() => handleSelectPreAction({ type: 'check' })}
                aria-pressed={preAction?.type === 'check'}
                title="Passar a vez quando chegar sua vez se ninguém apostar"
                data-testid="pre-action-check"
              >
                <span className="pre-action-checkbox" aria-hidden="true">
                  {preAction?.type === 'check' ? '✓' : ''}
                </span>
                <span className="pre-action-label">{getPreActionLabel('check')}</span>
              </button>
            )}

            {/* 2. Check / Fold */}
            <button
              type="button"
              className={`pre-action-btn pre-action-checkfold ${preAction?.type === 'check-fold' ? 'active' : ''}`}
              disabled={disabled || pending}
              onClick={() => handleSelectPreAction({ type: 'check-fold' })}
              aria-pressed={preAction?.type === 'check-fold'}
              title="Passar se gratuito; desistir se houver aposta"
              data-testid="pre-action-check-fold"
            >
              <span className="pre-action-checkbox" aria-hidden="true">
                {preAction?.type === 'check-fold' ? '✓' : ''}
              </span>
              <span className="pre-action-label">{getPreActionLabel('check-fold')}</span>
            </button>

            {/* 3. Fold */}
            <button
              type="button"
              className={`pre-action-btn pre-action-fold ${preAction?.type === 'fold' ? 'active' : ''}`}
              disabled={disabled || pending}
              onClick={() => handleSelectPreAction({ type: 'fold' })}
              aria-pressed={preAction?.type === 'fold'}
              title="Desistir quando chegar sua vez"
              data-testid="pre-action-fold"
            >
              <span className="pre-action-checkbox" aria-hidden="true">
                {preAction?.type === 'fold' ? '✓' : ''}
              </span>
              <span className="pre-action-label">{getPreActionLabel('fold')}</span>
            </button>
          </div>

          {preAction && (
            <div className="pre-action-scheduled-banner" data-testid="pre-action-indicator">
              <span className="banner-icon" aria-hidden="true">⏱</span>
              <span>
                {preAction.type === 'check-fold' ? (
                  <>
                    Agendado: <strong>Passar se possível; caso contrário, desistir.</strong>
                  </>
                ) : (
                  <>
                    Agendado:{' '}
                    <strong>
                      {getPreActionDescription(
                        preAction.type,
                        preAction.type === 'call'
                          ? { amount: preAction.amount, isAllIn: myChips <= preAction.amount }
                          : undefined,
                      )}
                    </strong>{' '}
                    na sua vez
                  </>
                )}
              </span>
            </div>
          )}
        </footer>
      );
    }

    let message = 'Aguardando o andamento da mão…';
    let badgeType: 'info' | 'turn' | 'wait' | 'alert' = 'info';
    let icon = '⏳';

    if (isSpectator) {
      message = 'Acompanhando a partida como espectador.';
      badgeType = 'info';
      icon = '👁';
    } else if (game.status === 'game-complete') {
      message = isWaitingForNextHand
        ? 'Partida concluída. Aguarde o anfitrião iniciar uma nova partida para entrar com suas fichas.'
        : 'Partida concluída. O torneio chegou ao fim.';
      badgeType = 'info';
      icon = '🏆';
    } else if (isWaitingForNextHand) {
      message = 'Aguardando a próxima mão para entrar na partida.';
      badgeType = 'wait';
      icon = '⏳';
    } else if (game.status === 'hand-settled') {
      message = 'Mão liquidada. Aguardando o anfitrião iniciar a próxima mão.';
      badgeType = 'wait';
      icon = '⏳';
    } else if (isEliminated) {
      message = 'Você foi eliminado desta partida.';
      badgeType = 'alert';
      icon = '✕';
    } else if (isFolded) {
      message = 'Você desistiu desta mão (Fold). Aguardando próxima rodada.';
      badgeType = 'info';
      icon = '🏳';
    } else if (isAllIn) {
      message = 'Você está em All-in. Aguardando o desfecho da mão.';
      badgeType = 'info';
      icon = '⚡';
    } else if (game.hand.status === 'showdown') {
      message = 'Showdown: cartas na mesa. Aguardando a distribuição dos prêmios.';
      badgeType = 'wait';
      icon = '🃏';
    } else if (game.hand.status === 'hand_ended_by_fold') {
      message = 'Mão encerrada por desistência. Aguardando a confirmação do vencedor.';
      badgeType = 'wait';
      icon = '🏳';
    } else if (game.hand.currentActorId === null) {
      if (game.hand.street === 'preflop') {
        message = 'Aguardando o anfitrião iniciar o Flop.';
      } else if (game.hand.street === 'flop') {
        message = 'Aguardando o anfitrião iniciar o Turn.';
      } else if (game.hand.street === 'turn') {
        message = 'Aguardando o anfitrião iniciar o River.';
      } else {
        message = 'Rodada de apostas encerrada. Aguardando Showdown.';
      }
      badgeType = 'wait';
      icon = '⏳';
    } else {
      const actor = room.players.find(p => p.id === game.hand.currentActorId);
      message = `Aguardando ${actor?.name ?? 'outro jogador'} agir…`;
      badgeType = 'wait';
      icon = '⏳';
    }

    return (
      <footer className={`future-action-dock dock-${badgeType}`} aria-label="Painel de ações">
        <div className="dock-content">
          <span className="dock-icon" aria-hidden="true">
            {icon}
          </span>
          <p className="dock-message">{message}</p>
        </div>
      </footer>
    );
  }

  // É a vez do jogador: Console Funcional de Apostas
  const isBet = (allowed?.currentBet ?? 0) === 0;

  // Se o jogador estiver enfrentando uma aposta e o valor necessário para pagar
  // consumir todo o seu stack disponível (ou allInType for 'call'), o Call já é um All-in.
  const isCallAllIn =
    allowed?.canCall === true &&
    (allowed.allInType === 'call' || currentChips <= allowed.callAmount);

  // Distinção entre All-in total (que iguala o valor da aposta) e All-in parcial (insuficiente para igualar)
  const isPartialCallAllIn =
    isCallAllIn &&
    (meInHand?.roundCommitted ?? 0) + currentChips < (allowed?.currentBet ?? 0);

  // O botão dedicado "All-in" só deve ser exibido quando representar um Aumento (Raise)
  // ou quando o jogador não estiver em uma situação onde o Call já seja o seu único All-in.
  // Evita a redundância de exibir "Pagar X (All-in)" e "All-in (X)" lado a lado.
  const showDedicatedAllInButton =
    allowed?.canAllIn === true && !isCallAllIn;

  const isPhysicalPostFlopStreet =
    room.config.deckMode !== 'virtual' &&
    game.status === 'hand-active' &&
    game.hand.status === 'in_progress' &&
    game.hand.street !== 'preflop';
  const hasActionsOnCurrentStreet = (game.hand.actions ?? []).some(
    act => act.street === game.hand.street,
  );
  const needsStreetTransitionAck =
    isPhysicalPostFlopStreet &&
    !hasActionsOnCurrentStreet &&
    ackedStreet !== game.hand.street;

  const handleAcknowledgeStreet = () => {
    const currentStreet = game.hand.street;
    setAckedStreet(currentStreet);
    try {
      window.sessionStorage.setItem(streetAckStorageKey, currentStreet);
    } catch {
      // Ignora restrições de armazenamento do navegador
    }
  };

  if (needsStreetTransitionAck && game.hand.street !== 'preflop') {
    const notice = PHYSICAL_STREET_NOTICE[game.hand.street];
    return (
      <footer
        className="action-dock action-dock-active action-dock-street-gate"
        aria-label="Confirmação de mudança de etapa"
      >
        <div
          className="street-change-notice"
          role="status"
          data-testid="street-change-notice"
        >
          <div className="street-change-notice-text">
            <strong className="street-change-notice-title">{notice.title}</strong>
            <p className="street-change-notice-desc">{notice.description}</p>
          </div>
          <button
            type="button"
            className="action-btn action-btn-ack-street"
            disabled={disabled}
            onClick={handleAcknowledgeStreet}
            data-testid="ack-street-change-btn"
          >
            OK, cartas na mesa
          </button>
        </div>
      </footer>
    );
  }

  return (
    <footer className="action-dock action-dock-active" aria-label="Painel de ações de aposta">
      {showRaise && allowed?.canRaise && allowed.minRaiseAmount !== null && allowed.maxRaiseAmount !== null ? (
        <RaiseControl
          minRaiseAmount={allowed.minRaiseAmount}
          maxRaiseAmount={allowed.maxRaiseAmount}
          minRaiseIncrement={allowed.minRaiseIncrement ?? game.hand.bigBlind}
          playerRoundCommitted={meInHand?.roundCommitted ?? 0}
          playerChips={currentChips}
          pot={game.hand.pot}
          currentBet={allowed.currentBet ?? 0}
          isBet={isBet}
          disabled={isActionDisabled}
          onConfirm={amount => void handleRaiseSubmit(amount)}
          onCancel={() => setShowRaise(false)}
        />
      ) : (
        <div className="action-dock-content">
          {allowed?.actionNotReopened && (
            <p className="action-dock-note" role="status">
              A aposta anterior não reabriu o aumento. Você só pode pagar ou desistir.
            </p>
          )}

          <div className="action-buttons-grid">
            {/* 1. Fold */}
            <button
              type="button"
              className="action-btn action-btn-fold"
              disabled={isActionDisabled}
              onClick={() => setConfirmFold(true)}
              aria-label="Desistir desta mão"
            >
              Desistir (Fold)
            </button>

            {/* 2. Check ou Call */}
            {allowed?.canCheck ? (
              <button
                type="button"
                className="action-btn action-btn-check"
                disabled={isActionDisabled}
                onClick={() => void handleCheck()}
                aria-label="Passar a vez (Check)"
              >
                Passar (Check)
              </button>
            ) : allowed?.canCall ? (
              <button
                type="button"
                className="action-btn action-btn-call"
                disabled={isActionDisabled}
                onClick={() => {
                  if (isCallAllIn) {
                    setAllInIntent({ type: 'call' });
                    setConfirmAllIn(true);
                  } else {
                    void handleCall();
                  }
                }}
                aria-label={
                  isPartialCallAllIn
                    ? `Pagar ${allowed.callAmount.toLocaleString('pt-BR')} fichas (All-in parcial)`
                    : isCallAllIn
                      ? `Pagar ${allowed.callAmount.toLocaleString('pt-BR')} fichas (All-in)`
                      : `Pagar ${allowed.callAmount.toLocaleString('pt-BR')} fichas`
                }
              >
                Pagar {allowed.callAmount.toLocaleString('pt-BR')}
                {isCallAllIn ? ' (All-in)' : ''}
              </button>
            ) : null}

            {/* 3. Raise ou Bet */}
            {allowed?.canRaise && (
              <button
                type="button"
                className="action-btn action-btn-raise"
                disabled={isActionDisabled}
                onClick={() => setShowRaise(true)}
                aria-label={isBet ? 'Abrir opções de aposta' : 'Abrir opções de aumento de aposta'}
              >
                {isBet ? 'Apostar' : 'Aumentar (Raise)'}
              </button>
            )}

            {/* 4. All-in (apenas quando for ação distinta do call) */}
            {showDedicatedAllInButton && (
              <button
                type="button"
                className="action-btn action-btn-allin"
                disabled={isActionDisabled}
                onClick={() => {
                  setAllInIntent({ type: 'button' });
                  setConfirmAllIn(true);
                }}
                aria-label={`Apostar tudo: ${allowed.allInAmount} fichas`}
              >
                All-in ({allowed.allInAmount?.toLocaleString('pt-BR')})
              </button>
            )}
          </div>
        </div>
      )}

      {/* Confirmação de Fold */}
      <ConfirmDialog
        open={confirmFold}
        title="Confirmar desistência?"
        description="Você sairá desta mão e abrirá mão de disputar as fichas do pote atual."
        confirmLabel="Desistir da mão"
        pending={pending}
        onCancel={() => setConfirmFold(false)}
        onConfirm={() => void handleFold()}
      />

      {/* Confirmação de All-in */}
      <ConfirmDialog
        open={confirmAllIn}
        title="Confirmar All-in?"
        description={
          allInIntent?.type === 'raise'
            ? `Você apostará todas as suas ${currentChips.toLocaleString('pt-BR')} fichas restantes na mesa (aumento total de ${allInIntent.amount.toLocaleString('pt-BR')} fichas na rodada).`
            : allInIntent?.type === 'call'
              ? isPartialCallAllIn
                ? `Você pagará com todas as suas ${currentChips.toLocaleString('pt-BR')} fichas restantes na mesa (All-in parcial insuficiente para cobrir o total da aposta).`
                : `Você pagará com todas as suas ${currentChips.toLocaleString('pt-BR')} fichas restantes na mesa (All-in).`
              : `Você apostará todas as suas ${currentChips.toLocaleString('pt-BR')} fichas restantes na mesa.`
        }
        confirmLabel="Confirmar All-in"
        pending={pending}
        onCancel={() => {
          setConfirmAllIn(false);
          setAllInIntent(null);
        }}
        onConfirm={() => void handleAllInConfirm()}
      />
    </footer>
  );
}
