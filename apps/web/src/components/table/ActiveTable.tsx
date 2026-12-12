import { useState } from 'react';
import type { CommandInput, RoomState } from '@poker-table/protocol';
import { InviteDialog } from '../InviteDialog';
import { ErrorNotice } from '../Layout';
import { VirtualTable } from './VirtualTable';
import { MyStatusPanel } from './MyStatusPanel';
import { ActionDock } from './ActionDock';
import { SettlementBanner } from './SettlementBanner';
import { HostChipsDialog } from './HostChipsDialog';
import { HostStreetControls } from './HostStreetControls';
import { HostSettlementControls } from './HostSettlementControls';

export function ActiveTable({
  room,
  selfId,
  status,
  sync,
  disabled,
  error,
  command,
  pending,
}: {
  room: RoomState;
  selfId: string;
  status: 'connecting' | 'connected' | 'disconnected' | 'ended';
  sync: () => void;
  disabled: boolean;
  error?: string;
  command: (input: CommandInput) => Promise<boolean>;
  pending: boolean;
}) {
  const [cardsHidden, setCardsHidden] = useState(false);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [chipsOpen, setChipsOpen] = useState(false);

  const game = room.game;
  if (!game) return null;

  const me = room.players.find(p => p.id === selfId);
  const isHost = me?.isHost ?? false;
  const handleToggleCardsHidden = () => setCardsHidden(prev => !prev);

  return (
    <div className="active-table" aria-label="Mesa de jogo ativa">
      {/* 1. Cabeçalho Compacto Mobile */}
      <header className="active-header">
        <div className="header-meta">
          <div className="table-brand">
            <span className="brand-mark" aria-hidden="true">♠</span>
            <span className="room-title">{room.config.name}</span>
            {isHost && <span className="host-pill" title="Você é o anfitrião da mesa">Host</span>}
          </div>
          <div className="header-code">
            <small>MESA</small>
            <strong>{room.code}</strong>
          </div>
        </div>

        <div className="active-connection-row" role="status">
          <span className={status === 'connected' ? 'connected-dot' : 'offline-dot'} />
          <span className="connection-text">
            {status === 'connected'
              ? 'Conectado · sincronizado'
              : status === 'ended'
                ? 'Sessão encerrada'
                : 'Reconectando à rede local…'}
          </span>
          <div className="active-header-actions">
            <button
              type="button"
              className="header-action-pill"
              onClick={() => setInviteOpen(true)}
              data-testid="active-invite-btn"
            >
              QR / Convite
            </button>
            {isHost && (
              <button
                type="button"
                className="header-action-pill header-action-gold"
                onClick={() => setChipsOpen(true)}
                disabled={disabled}
                data-testid="active-manage-chips-btn"
              >
                Fichas
              </button>
            )}
            <button type="button" className="text-button sync-btn" onClick={sync} disabled={disabled}>
              Sincronizar
            </button>
          </div>
        </div>
      </header>

      {/* Notificação de Erro na Área Principal */}
      {error && <ErrorNotice message={error} />}

      {/* 2. Mesa Virtual de Poker (Feltro, Pote Central, Cartas Comunitárias e Assentos) */}
      <VirtualTable
        game={game}
        room={room}
        selfId={selfId}
        cardsHidden={cardsHidden}
        onToggleCardsHidden={handleToggleCardsHidden}
      />

      {/* 4. Resumo de Premiações (se a mão foi liquidada ou partida encerrada) */}
      <SettlementBanner game={game} room={room} />

      {/* 5. Painel Pessoal do Jogador */}
      <MyStatusPanel
        game={game}
        room={room}
        selfId={selfId}
        cardsHidden={cardsHidden}
        onToggleCardsHidden={handleToggleCardsHidden}
      />

      {/* 6. Controles Administrativos de Street (Exclusivo do Anfitrião, Modo Físico) */}
      {room.config.deckMode !== 'virtual' && (
        <HostStreetControls
          game={game}
          room={room}
          selfId={selfId}
          command={command}
          pending={pending}
          disabled={disabled}
        />
      )}

      {/* 6B. Controles de Liquidação e Próxima Mão (Exclusivo do Anfitrião) */}
      <HostSettlementControls
        game={game}
        room={room}
        selfId={selfId}
        command={command}
        pending={pending}
        disabled={disabled}
        onOpenChipsManager={isHost ? () => setChipsOpen(true) : undefined}
      />

      {/* 7. Console de Apostas Mobile-First */}
      <ActionDock
        game={game}
        room={room}
        selfId={selfId}
        status={status}
        command={command}
        pending={pending}
        disabled={disabled}
      />

      <InviteDialog
        open={inviteOpen}
        code={room.code}
        onClose={() => setInviteOpen(false)}
      />

      {isHost && (
        <HostChipsDialog
          open={chipsOpen}
          room={room}
          game={game}
          command={command}
          pending={pending}
          disabled={disabled}
          onClose={() => setChipsOpen(false)}
        />
      )}
    </div>
  );
}
