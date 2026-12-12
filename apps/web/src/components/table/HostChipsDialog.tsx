import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import {
  MAX_PLAYER_CHIPS,
  type CommandInput,
  type GameState,
  type RoomState,
} from '@poker-table/protocol';
import { ChipAmount } from '../common/ChipAmount';
import {
  formatPendingChipNotice,
  getPlayerBaseNextHandChips,
  getPlayerDisplayChips,
  getPlayerPendingAdjustment,
} from '../../utils/pending-chips';

function PlayerChipsRow({
  player,
  game,
  room,
  command,
  pending,
  disabled,
}: {
  player: RoomState['players'][number];
  game: GameState;
  room: RoomState;
  command: (input: CommandInput) => Promise<boolean>;
  pending: boolean;
  disabled: boolean;
}) {
  const rowId = useId();
  const [mode, setMode] = useState<'add' | 'set'>('add');
  const [rawAmount, setRawAmount] = useState('');
  const [touched, setTouched] = useState(false);
  const [validationError, setValidationError] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  const isSettled = game.status === 'hand-settled' || game.status === 'game-complete';
  const inHand = game.hand.players.find(p => p.id === player.id);
  const isAdmitted = game.admittedPlayerIds?.includes(player.id) ?? inHand !== undefined;
  const isWaiting = !inHand && !isAdmitted;
  const pendingAdj = getPlayerPendingAdjustment(game, player.id);
  const displayChips = getPlayerDisplayChips(game, room, player.id);
  const baseChips = getPlayerBaseNextHandChips(game, room, player.id);

  const halfStack = Math.max(1, Math.floor(room.config.startingChips / 2));
  const fullStack = room.config.startingChips;
  const controlsDisabled = disabled || pending;

  const validateValue = (text: string, currentMode: 'add' | 'set'): number | null => {
    const trimmed = text.trim();
    if (!trimmed || !/^\d+$/.test(trimmed)) {
      setValidationError('Informe um número inteiro de fichas.');
      return null;
    }
    const parsed = Number(trimmed);
    const minAllowed = currentMode === 'add' || !isAdmitted ? 1 : 0;
    if (!Number.isSafeInteger(parsed) || parsed < minAllowed || parsed > MAX_PLAYER_CHIPS) {
      setValidationError(
        minAllowed === 1
          ? `Informe um valor entre 1 e ${MAX_PLAYER_CHIPS.toLocaleString('pt-BR')}.`
          : `Informe um valor entre 0 e ${MAX_PLAYER_CHIPS.toLocaleString('pt-BR')}.`,
      );
      return null;
    }
    setValidationError('');
    return parsed;
  };

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setTouched(true);
    const amount = validateValue(rawAmount, mode);
    if (amount === null) {
      inputRef.current?.focus();
      return;
    }
    const ok = await command({
      type: 'adjust-chips',
      playerId: player.id,
      mode,
      amount,
    });
    if (ok) {
      setRawAmount('');
      setTouched(false);
      setValidationError('');
    }
  };

  const statusText = isWaiting
    ? 'Aguardando próxima mão'
    : isSettled
      ? displayChips === 0
        ? 'Sem fichas (Eliminado)'
        : 'Ativo para próxima mão'
      : inHand
        ? 'Em jogo na mão atual'
        : 'Eliminado em mão anterior';

  const inputId = `${rowId}-amount`;
  const errorId = `${rowId}-error`;
  const addRadioId = `${rowId}-mode-add`;
  const setRadioId = `${rowId}-mode-set`;

  return (
    <li className="host-chips-item" data-testid={`host-chips-row-${player.id}`}>
      <div className="host-chips-item-top">
        <div className="host-chips-identity">
          <span className="host-chips-name">
            <span className="host-chips-seat">#{player.seat}</span>{' '}
            <strong>{player.name}</strong>
            {player.isHost && <span className="host-badge"> · Host</span>}
          </span>
          <span className="host-chips-status">{statusText}</span>
        </div>
        <div className="host-chips-balance">
          <ChipAmount value={displayChips} size="md" />
          {isSettled && pendingAdj && (
            <small className="host-chips-base tabular-nums">
              base: {baseChips.toLocaleString('pt-BR')}
            </small>
          )}
        </div>
      </div>

      {pendingAdj && (
        <div className="host-chips-pending-row" role="status">
          <span className="host-chips-pending-pill" data-testid={`pending-chips-info-${player.id}`}>
            {formatPendingChipNotice(pendingAdj, isSettled)}
          </span>
          <button
            type="button"
            className="text-button host-chips-clear-btn"
            disabled={controlsDisabled}
            onClick={() =>
              void command({
                type: 'adjust-chips',
                playerId: player.id,
                mode: 'clear',
              })
            }
            data-testid={`clear-chips-${player.id}`}
          >
            Desfazer
          </button>
        </div>
      )}

      <div className="host-chips-quick-row">
        <button
          type="button"
          className="secondary host-chips-quick-btn tabular-nums"
          disabled={controlsDisabled}
          onClick={() =>
            void command({
              type: 'adjust-chips',
              playerId: player.id,
              mode: 'add',
              amount: halfStack,
            })
          }
          data-testid={`quick-add-half-${player.id}`}
        >
          +{halfStack.toLocaleString('pt-BR')}
        </button>
        <button
          type="button"
          className="secondary host-chips-quick-btn tabular-nums"
          disabled={controlsDisabled}
          onClick={() =>
            void command({
              type: 'adjust-chips',
              playerId: player.id,
              mode: 'add',
              amount: fullStack,
            })
          }
          data-testid={`quick-add-full-${player.id}`}
        >
          +{fullStack.toLocaleString('pt-BR')}
        </button>
      </div>

      <form
        className="host-chips-form"
        method="post"
        action="#adjust-chips"
        onSubmit={e => void handleSubmit(e)}
        aria-label={`Ajuste específico para ${player.name}`}
        noValidate
      >
        <fieldset className="host-chips-mode-fieldset">
          <legend className="sr-only">Tipo de ajuste para {player.name}</legend>
          <div className="host-chips-radio-option">
            <input
              id={addRadioId}
              type="radio"
              name={`mode-${player.id}`}
              value="add"
              checked={mode === 'add'}
              disabled={controlsDisabled}
              onChange={() => {
                setMode('add');
                if (validationError) validateValue(rawAmount, 'add');
              }}
            />
            <label htmlFor={addRadioId}>Adicionar (+)</label>
          </div>
          <div className="host-chips-radio-option">
            <input
              id={setRadioId}
              type="radio"
              name={`mode-${player.id}`}
              value="set"
              checked={mode === 'set'}
              disabled={controlsDisabled}
              onChange={() => {
                setMode('set');
                if (validationError) validateValue(rawAmount, 'set');
              }}
            />
            <label htmlFor={setRadioId}>Definir saldo (=)</label>
          </div>
        </fieldset>

        <div className="host-chips-input-row">
          <div className="host-chips-input-field">
            <label htmlFor={inputId}>Quantidade específica</label>
            <input
              ref={inputRef}
              id={inputId}
              name="amount"
              type="text"
              inputMode="numeric"
              pattern="[0-9]*"
              enterKeyHint="done"
              autoComplete="off"
              value={rawAmount}
              disabled={controlsDisabled}
              aria-invalid={validationError ? 'true' : undefined}
              aria-describedby={validationError ? errorId : undefined}
              onChange={e => {
                const next = e.target.value;
                setRawAmount(next);
                if (validationError) {
                  validateValue(next, mode);
                }
              }}
              onBlur={() => {
                if (touched && rawAmount.trim().length > 0) {
                  validateValue(rawAmount, mode);
                }
              }}
              onInput={() => setTouched(true)}
              data-testid={`custom-chips-input-${player.id}`}
            />
          </div>
          <button
            type="submit"
            className="primary host-chips-apply-btn"
            disabled={controlsDisabled}
            data-testid={`apply-chips-btn-${player.id}`}
          >
            Aplicar
          </button>
        </div>

        {validationError && (
          <p id={errorId} className="host-chips-error" role="alert">
            {validationError}
          </p>
        )}
      </form>
    </li>
  );
}

export function HostChipsDialog({
  open,
  room,
  game,
  command,
  pending,
  disabled,
  onClose,
}: {
  open: boolean;
  room: RoomState;
  game: GameState;
  command: (input: CommandInput) => Promise<boolean>;
  pending: boolean;
  disabled: boolean;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    if (open) {
      if (!el.open) {
        el.showModal();
      }
    } else if (el.open) {
      el.close();
    }
  }, [open]);

  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;

    const handleClose = () => {
      el.returnValue = '';
      onClose();
    };
    el.addEventListener('close', handleClose);

    let removeLightDismiss: (() => void) | undefined;
    if (!('closedBy' in HTMLDialogElement.prototype)) {
      const handleBackdropClick = (event: MouseEvent) => {
        if (event.target !== el) return;
        const rect = el.getBoundingClientRect();
        const isInsideDialog =
          rect.top <= event.clientY &&
          event.clientY <= rect.top + rect.height &&
          rect.left <= event.clientX &&
          event.clientX <= rect.left + rect.width;
        if (!isInsideDialog) {
          el.close();
        }
      };
      el.addEventListener('click', handleBackdropClick);
      removeLightDismiss = () => el.removeEventListener('click', handleBackdropClick);
    }

    return () => {
      el.removeEventListener('close', handleClose);
      removeLightDismiss?.();
    };
  }, [onClose]);

  const seatedPlayers = room.players
    .filter(p => p.seat !== null)
    .sort((a, b) => a.seat! - b.seat!);
  const unseatedCount = room.players.length - seatedPlayers.length;
  const isHandActive = game.status === 'hand-active';

  return (
    <dialog
      ref={dialogRef}
      className="active-modal-dialog host-chips-dialog"
      aria-labelledby={titleId}
      data-testid="host-chips-dialog"
      {...({ closedby: 'any' } as Record<string, unknown>)}
    >
      <div className="modal-dialog-header">
        <h2 id={titleId} className="modal-dialog-title">
          Distribuir e ajustar fichas
        </h2>
        <button
          type="button"
          className="secondary modal-close-btn"
          onClick={() => dialogRef.current?.close()}
          data-testid="close-chips-dialog-btn"
          autoFocus
        >
          Fechar
        </button>
      </div>

      <p className="modal-dialog-hint">
        {isHandActive
          ? 'Mão em andamento: os valores distribuídos ficam agendados e entram automaticamente no início da próxima mão sem alterar o pote atual.'
          : 'Mão encerrada: os ajustes atualizam imediatamente o stack para a próxima mão (inclusive reativando jogadores sem fichas).'}
      </p>

      <ul className="host-chips-list" aria-label="Fichas dos jogadores sentados">
        {seatedPlayers.map(player => (
          <PlayerChipsRow
            key={player.id}
            player={player}
            game={game}
            room={room}
            command={command}
            pending={pending}
            disabled={disabled}
          />
        ))}
      </ul>

      {unseatedCount > 0 && (
        <p className="modal-dialog-footnote">
          Há {unseatedCount} participante(s) sem assento. Eles poderão receber ajustes assim que escolherem um lugar livre.
        </p>
      )}
    </dialog>
  );
}
