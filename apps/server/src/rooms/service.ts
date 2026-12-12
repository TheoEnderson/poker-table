import { createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import { commandSchema, configSchema, createRoomSchema, credentialsSchema, joinRoomSchema, roomCode, advanceBlindsOnNextHand, adjustTrackerForServerDowntime, MAX_PLAYER_CHIPS, mergeChipAdjustment, resolveAdjustedChips, type Admission, type Credentials, type RoomState, type BlindsTracker, type PreAction, type ChipAdjustment } from '@poker-table/protocol';
import { EngineError, startNextHand, type HandFlowState, type SettlementResult } from '@poker-table/engine';
import { Store } from '../persistence/database.js';
import { RoomError } from '../errors.js';
import { normalizePendingChips, resolveSettledGameStatus } from '../game/chip-adjustments.js';
import { initializeHand, publicGame } from '../game/initial-hand.js';
import { resolvePhysicalProgression } from '../game/physical-hand.js';
import { advanceVirtualNextHand, resolveVirtualProgression, startVirtualGame } from '../game/virtual-hand.js';
import { decodeGame, encodeGame, encodeHand, type StoredGame } from '../persistence/hand.js';
import { applyActionAndPreActions, normalizePreActions, removePlayerPreAction, validateSetPreAction } from '../game/pre-actions.js';
import { settleGameHand } from '../game/settlement.js';

function withUpdatedActiveGame(
  stored: Extract<StoredGame, { status: 'hand-active' }>,
  hand: HandFlowState,
  preActions: Record<string, PreAction> | undefined,
  blindsTracker: BlindsTracker | undefined,
  upgradeV1ToV2: boolean,
  pendingChips: Readonly<Record<string, ChipAdjustment>> | undefined = stored.pendingChips,
): StoredGame {
  const cleanPreActions = normalizePreActions(preActions);
  const cleanPendingChips = normalizePendingChips(pendingChips);
  if (stored.version === 3) {
    return {
      version: 3,
      status: 'hand-active',
      hand,
      handNumber: stored.handNumber,
      tableBudget: stored.tableBudget,
      ...(stored.chipAdjustmentsTotal !== undefined ? { chipAdjustmentsTotal: stored.chipAdjustmentsTotal } : {}),
      previousSettlement: stored.previousSettlement,
      admittedPlayerIds: stored.admittedPlayerIds,
      blindsTracker,
      ...(stored.virtual !== undefined ? { virtual: stored.virtual } : {}),
      ...(cleanPreActions !== undefined ? { preActions: cleanPreActions } : {}),
      ...(cleanPendingChips !== undefined ? { pendingChips: cleanPendingChips } : {}),
    };
  }
  return {
    version: upgradeV1ToV2 ? 2 : stored.version,
    status: 'hand-active',
    hand,
    handNumber: 1,
    tableBudget: stored.tableBudget,
    admittedPlayerIds: stored.admittedPlayerIds,
    blindsTracker,
    ...(cleanPreActions !== undefined ? { preActions: cleanPreActions } : {}),
    ...(cleanPendingChips !== undefined ? { pendingChips: cleanPendingChips } : {}),
  };
}

type RoomRow = { id: string; code: string; config: string; host_id: string; admin_hash: string; revision: number; closed: number; game: string | null };
type PlayerRow = { id: string; room_id: string; name: string; seat: number | null; session_hash: string };
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const token = () => randomBytes(32).toString('hex');
const matches = (value: string, digest: string) => timingSafeEqual(Buffer.from(hash(value), 'hex'), Buffer.from(digest, 'hex'));
const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export class RoomService {
  private readonly connections = new Map<string, Set<string>>();
  readonly serverBootAt = Date.now();
  private heartbeatTimer?: NodeJS.Timeout;
  private closing = false;

  constructor(readonly store: Store) {
    this.heartbeatTimer = setInterval(() => this.flushHeartbeat(), 20_000);
    if (typeof this.heartbeatTimer?.unref === 'function') {
      this.heartbeatTimer.unref();
    }
  }

  flushHeartbeat(nowMs = Date.now()): void {
    try {
      const rows = this.store.db
        .prepare('SELECT * FROM rooms WHERE closed=0 AND game IS NOT NULL')
        .all() as RoomRow[];
      for (const row of rows) {
        const config = this.config(row);
        if (config.blindsStructure?.type !== 'time') continue;
        const players = this.players(row.id);
        const stored = decodeGame(row.game!, config, players);
        if (!stored || stored.status === 'game-complete' || !stored.blindsTracker) continue;

        if (stored.blindsTracker.lastSavedAt) {
          const currentSavedMs = new Date(stored.blindsTracker.lastSavedAt).getTime();
          if (nowMs < currentSavedMs) continue;
        }

        const updatedTracker: BlindsTracker = {
          ...stored.blindsTracker,
          lastSavedAt: new Date(nowMs).toISOString(),
        };
        const updatedGame: StoredGame = {
          ...stored,
          blindsTracker: updatedTracker,
        };
        this.store.db
          .prepare('UPDATE rooms SET game=? WHERE id=?')
          .run(encodeGame(updatedGame, config, players), row.id);
      }
    } catch {
      // Ignora falhas em caso de encerramento do banco de dados
    }
  }

  close(): void {
    this.closing = true;
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = undefined;
    }
    this.flushHeartbeat();
  }
  private row(id: string): RoomRow {
    const row = this.store.db.prepare('SELECT * FROM rooms WHERE id=?').get(id) as RoomRow | undefined;
    if (!row) throw new RoomError('NOT_FOUND', 'Mesa não encontrada. Confira o código.');
    return row;
  }
  private players(id: string) {
    return this.store.db.prepare('SELECT * FROM participants WHERE room_id=? ORDER BY joined_at, id').all(id) as PlayerRow[];
  }
  private open(row: RoomRow) { if (row.closed) throw new RoomError('ROOM_CLOSED', 'Esta mesa foi encerrada.'); }
  private preparing(row: RoomRow) { if (row.game !== null) throw new RoomError('GAME_IN_PROGRESS', 'A partida já começou. Os participantes e assentos da mão estão reservados.'); }
  private admin(c: Credentials, row: RoomRow) {
    if (c.playerId !== row.host_id || !c.adminToken || !matches(c.adminToken, row.admin_hash)) throw new RoomError('FORBIDDEN', 'Somente o anfitrião com sua credencial administrativa pode executar esta operação.');
  }
  private bump(id: string) { this.store.db.prepare('UPDATE rooms SET revision=revision+1 WHERE id=?').run(id); }
  private config(row: RoomRow) {
    try { return configSchema.parse(JSON.parse(row.config)); }
    catch { throw new RoomError('STORAGE_ERROR', 'Configuração persistida da mesa inválida. Verifique o banco do servidor.'); }
  }
  private getGame(row: RoomRow, config: ReturnType<typeof this.config>, players: PlayerRow[]): StoredGame | null {
    if (row.game === null) return null;
    let stored = decodeGame(row.game, config, players);
    if (stored.blindsTracker?.lastSavedAt) {
      const lastSavedMs = new Date(stored.blindsTracker.lastSavedAt).getTime();
      if (lastSavedMs < this.serverBootAt) {
        const adjusted = adjustTrackerForServerDowntime(stored.blindsTracker, this.serverBootAt);
        if (
          adjusted.levelStartedAt !== stored.blindsTracker.levelStartedAt ||
          adjusted.lastSavedAt !== stored.blindsTracker.lastSavedAt
        ) {
          stored = { ...stored, blindsTracker: adjusted };
          this.store.db.prepare('UPDATE rooms SET game=? WHERE id=?').run(encodeGame(stored, config, players), row.id);
        }
      }
    }
    return stored;
  }
  state(id: string, viewerId?: string): RoomState {
    const row = this.row(id);
    const config = this.config(row), players = this.players(id);
    const game = this.getGame(row, config, players);
    return {
      id: row.id, code: row.code, config, revision: row.revision, closed: !!row.closed,
      players: players.map(p => ({ id: p.id, name: p.name, seat: p.seat, connected: !!this.connections.get(p.id)?.size, isHost: p.id === row.host_id })),
      game: game === null ? null : publicGame(game, config, viewerId),
    };
  }

  find(code: unknown): RoomState {
    const parsed = roomCode.parse(code);
    const row = this.store.db.prepare('SELECT id FROM rooms WHERE code=?').get(parsed) as { id: string } | undefined;
    if (!row) throw new RoomError('NOT_FOUND', 'Mesa não encontrada. Confira o código.');
    return this.state(row.id);
  }
  create(input: unknown): Admission {
    const data = createRoomSchema.parse(input);
    const id = randomUUID(), playerId = randomUUID(), sessionToken = token(), adminToken = token();
    let code: string;
    do { code = Array.from({ length: 6 }, () => alphabet[randomInt(alphabet.length)]).join(''); }
    while (this.store.db.prepare('SELECT id FROM rooms WHERE code=?').get(code));
    this.store.transaction(() => {
      this.store.db.prepare('INSERT INTO rooms(id,code,config,host_id,admin_hash,created_at) VALUES(?,?,?,?,?,?)')
        .run(id, code, JSON.stringify(data.config), playerId, hash(adminToken), new Date().toISOString());
      this.store.db.prepare('INSERT INTO participants(id,room_id,name,session_hash,joined_at) VALUES(?,?,?,?,?)')
        .run(playerId, id, data.hostName, hash(sessionToken), new Date().toISOString());
    });
    return { credentials: { roomId: id, playerId, sessionToken, adminToken }, room: this.state(id, playerId) };
  }
  join(code: unknown, input: unknown): Admission {
    const data = joinRoomSchema.parse(input), room = this.find(code);
    const playerId = randomUUID(), sessionToken = token();
    this.store.transaction(() => {
      const row = this.row(room.id);
      this.open(row);
      if (this.players(room.id).length >= room.config.maxPlayers) throw new RoomError('ROOM_FULL', 'A mesa está cheia. Jogadores desconectados mantêm sua vaga.');
      this.available(room.id, data.seat ?? null);
      this.store.db.prepare('INSERT INTO participants(id,room_id,name,seat,session_hash,joined_at) VALUES(?,?,?,?,?,?)')
        .run(playerId, room.id, data.name, data.seat ?? null, hash(sessionToken), new Date().toISOString());
      this.bump(room.id);
    });
    return { credentials: { roomId: room.id, playerId, sessionToken }, room: this.state(room.id, playerId) };
  }
  authenticate(input: unknown): Credentials {
    const c = credentialsSchema.parse(input);
    const p = this.store.db.prepare('SELECT * FROM participants WHERE id=? AND room_id=?').get(c.playerId, c.roomId) as PlayerRow | undefined;
    if (!p || !matches(c.sessionToken, p.session_hash)) throw new RoomError('UNAUTHORIZED', 'Sessão inválida. Entre novamente ou retome neste navegador.');
    return c;
  }
  connect(c: Credentials, connectionId: string) {
    this.authenticate(c);
    this.open(this.row(c.roomId));
    const connections = this.connections.get(c.playerId) ?? new Set<string>();
    if (connections.size === 0) this.store.transaction(() => this.bump(c.roomId));
    connections.add(connectionId);
    this.connections.set(c.playerId, connections);
    return this.state(c.roomId, c.playerId);
  }
  disconnect(c: Credentials, connectionId: string) {
    const connections = this.connections.get(c.playerId);
    if (!connections?.has(connectionId)) return;
    if (connections.size === 1) {
      this.store.transaction(() => {
        this.bump(c.roomId);
        if (!this.closing) {
          try {
            const row = this.store.db.prepare('SELECT * FROM rooms WHERE id=?').get(c.roomId) as RoomRow | undefined;
            if (row && !row.closed && row.game !== null) {
              const config = this.config(row), players = this.players(c.roomId);
              const stored = this.getGame(row, config, players);
              if (stored?.status === 'hand-active' && stored.preActions?.[c.playerId] !== undefined) {
                const nextPreActions = removePlayerPreAction(stored.preActions, c.playerId);
                const nextGame = withUpdatedActiveGame(stored, stored.hand, nextPreActions, stored.blindsTracker, false);
                this.store.db.prepare('UPDATE rooms SET game=? WHERE id=?').run(encodeGame(nextGame, config, players), c.roomId);
              }
            }
          } catch {
            // Nunca falha desconexão se o estado persistido estiver corrompido.
          }
        }
      });
    }
    connections.delete(connectionId);
    if (!connections.size) this.connections.delete(c.playerId);
  }
  private available(roomId: string, seat: number | null, playerId?: string) {
    if (seat === null) return;
    if (seat > this.state(roomId).config.maxPlayers) throw new RoomError('INVALID_INPUT', 'Posição fora dos limites desta mesa.');
    if (this.players(roomId).some(p => p.seat === seat && p.id !== playerId)) throw new RoomError('SEAT_TAKEN', 'Esta posição já foi ocupada. Escolha outra.');
  }
  command(credentials: Credentials, input: unknown): RoomState {
    const c = this.authenticate(credentials), command = commandSchema.parse(input);
    const { commandId, expectedRevision, ...payload } = command;
    const fingerprint = hash(JSON.stringify(payload));
    this.store.transaction(() => {
      const row = this.row(c.roomId);
      const old = this.store.db.prepare('SELECT fingerprint FROM commands WHERE room_id=? AND player_id=? AND command_id=?')
        .get(c.roomId, c.playerId, commandId) as { fingerprint: string } | undefined;
      if (old) {
        if (old.fingerprint !== fingerprint) throw new RoomError('COMMAND_CONFLICT', 'Identificador de comando já utilizado.');
        return; // Retry after a lost ACK must not apply the mutation again.
      }
      this.open(row);
      if (expectedRevision !== row.revision) throw new RoomError('STALE_STATE', 'A mesa mudou. O estado foi atualizado; confira e tente novamente.');
      switch (command.type) {
        case 'select-seat': {
          if (row.game !== null) {
            const config = this.config(row), players = this.players(c.roomId);
            const stored = this.getGame(row, config, players)!;
            const admitted = stored.admittedPlayerIds ?? stored.hand.players.map(p => p.id);
            if (admitted.includes(c.playerId) || stored.hand.players.some(p => p.id === c.playerId)) {
              this.preparing(row);
            }
          }
          this.available(c.roomId, command.seat, c.playerId);
          this.store.db.prepare('UPDATE participants SET seat=? WHERE id=?').run(command.seat, c.playerId);
          break;
        }
        case 'rename':
          this.store.db.prepare('UPDATE participants SET name=? WHERE id=?').run(command.name, c.playerId);
          break;
        case 'leave': {
          if (row.game !== null && this.state(c.roomId).game!.hand.players.some(p => p.id === c.playerId)) this.preparing(row);
          if (c.playerId === row.host_id) throw new RoomError('HOST_MUST_CLOSE', 'O anfitrião pode fechar o navegador ou encerrar a mesa para todos.');
          const previousGame = row.game !== null
            ? this.getGame(row, this.config(row), this.players(c.roomId))
            : null;
          this.store.db.prepare('DELETE FROM participants WHERE id=?').run(c.playerId);
          if (previousGame?.pendingChips?.[c.playerId] !== undefined) {
            const config = this.config(row);
            const remainingPlayers = this.players(c.roomId);
            const restPending = { ...previousGame.pendingChips };
            delete restPending[c.playerId];
            const cleanPending = normalizePendingChips(restPending);
            let updatedGame: StoredGame;
            if (previousGame.status === 'hand-active') {
              updatedGame = withUpdatedActiveGame(
                previousGame,
                previousGame.hand,
                previousGame.preActions ? { ...previousGame.preActions } : undefined,
                previousGame.blindsTracker,
                false,
                cleanPending,
              );
            } else {
              const resolvedStatus = resolveSettledGameStatus(
                previousGame.settlement,
                previousGame.admittedPlayerIds,
                remainingPlayers,
                cleanPending,
                config.startingChips,
              );
              const baseSettled = {
                version: 3 as const,
                hand: previousGame.hand,
                settlement: previousGame.settlement,
                decisions: previousGame.decisions,
                handNumber: previousGame.handNumber,
                tableBudget: previousGame.tableBudget,
                ...(previousGame.chipAdjustmentsTotal !== undefined
                  ? { chipAdjustmentsTotal: previousGame.chipAdjustmentsTotal }
                  : {}),
                ...(previousGame.admittedPlayerIds ? { admittedPlayerIds: previousGame.admittedPlayerIds } : {}),
                ...(previousGame.blindsTracker ? { blindsTracker: previousGame.blindsTracker } : {}),
                ...(previousGame.virtual ? { virtual: previousGame.virtual } : {}),
                ...(cleanPending !== undefined ? { pendingChips: cleanPending } : {}),
              };
              updatedGame = resolvedStatus.status === 'game-complete'
                ? {
                    ...baseSettled,
                    status: 'game-complete',
                    winnerId: resolvedStatus.winnerId,
                  }
                : {
                    ...baseSettled,
                    status: 'hand-settled',
                  };
            }
            this.store.db.prepare('UPDATE rooms SET game=? WHERE id=?').run(encodeGame(updatedGame, config, remainingPlayers), c.roomId);
          }
          break;
        }
        case 'close-room':
          this.admin(c, row);
          this.store.db.prepare('UPDATE rooms SET closed=1 WHERE id=?').run(c.roomId);
          break;
        case 'start-game': {
          this.admin(c, row);
          if (row.game !== null) throw new RoomError('GAME_ALREADY_STARTED', 'Esta sala já possui uma partida iniciada.');
          const state = this.state(c.roomId);
          const hand = initializeHand(state.players, state.config);
          const initialTracker: BlindsTracker | undefined = state.config.blindsStructure && state.config.blindsStructure.type !== 'fixed'
            ? {
                levelIndex: 0,
                handsInCurrentLevel: 1,
                levelStartedAt: new Date().toISOString(),
                lastSavedAt: new Date().toISOString(),
              }
            : undefined;
          const serializedGame = state.config.deckMode === 'virtual'
            ? encodeGame(
                startVirtualGame(
                  hand,
                  state.config.startingChips * hand.players.length,
                  hand.players.map(p => p.id),
                  initialTracker,
                ),
                state.config,
                state.players,
              )
            : encodeHand(hand, state.config, state.players, 1, initialTracker);
          this.store.db.prepare('UPDATE rooms SET game=? WHERE id=?').run(serializedGame, c.roomId);
          break;
        }
        case 'set-pre-action': {
          if (row.game === null) throw new RoomError('GAME_NOT_STARTED', 'A partida ainda não foi iniciada.');
          const config = this.config(row), players = this.players(c.roomId);
          const stored = this.getGame(row, config, players)!;
          if (stored.status !== 'hand-active') throw new RoomError('HAND_ALREADY_COMPLETED', 'Esta mão não aceita mais pré-ações.');
          validateSetPreAction(stored.hand, c.playerId, command.preAction);
          const nextPreActions = { ...(stored.preActions ?? {}), [c.playerId]: command.preAction };
          const nextGame = withUpdatedActiveGame(stored, stored.hand, nextPreActions, stored.blindsTracker, false);
          this.store.db.prepare('UPDATE rooms SET game=? WHERE id=?').run(encodeGame(nextGame, config, players), c.roomId);
          break;
        }
        case 'clear-pre-action': {
          if (row.game !== null) {
            const config = this.config(row), players = this.players(c.roomId);
            const stored = this.getGame(row, config, players)!;
            if (stored.status === 'hand-active' && stored.preActions?.[c.playerId] !== undefined) {
              const nextPreActions = removePlayerPreAction(stored.preActions, c.playerId);
              const nextGame = withUpdatedActiveGame(stored, stored.hand, nextPreActions, stored.blindsTracker, false);
              this.store.db.prepare('UPDATE rooms SET game=? WHERE id=?').run(encodeGame(nextGame, config, players), c.roomId);
            }
          }
          break;
        }
        case 'game-action':
        case 'advance-street': {
          if (command.type === 'advance-street') this.admin(c, row);
          if (row.game === null) throw new RoomError('GAME_NOT_STARTED', 'A partida ainda não foi iniciada.');
          const config = this.config(row), players = this.players(c.roomId);
          if (command.type === 'advance-street' && config.deckMode === 'virtual') {
            throw new RoomError('INVALID_ACTION', 'No modo de cartas virtuais, as streets avançam automaticamente.');
          }
          const stored = this.getGame(row, config, players)!;
          if (stored.status !== 'hand-active') throw new RoomError('HAND_ALREADY_COMPLETED', 'Esta mão não aceita mais apostas ou avanços.');
          const { hand: next, preActions: nextPreActions } = applyActionAndPreActions(
            stored.hand,
            c.playerId,
            command,
            stored.preActions,
          );
          const currentTracker: BlindsTracker | undefined = stored.blindsTracker
            ? { ...stored.blindsTracker, lastSavedAt: new Date().toISOString() }
            : undefined;
          const nextGame = withUpdatedActiveGame(stored, next, nextPreActions, currentTracker, true);
          const resolvedGame = config.deckMode === 'virtual'
            ? resolveVirtualProgression(nextGame as Extract<StoredGame, { version: 3; status: 'hand-active' }>, {
                participants: players,
                startingChips: config.startingChips,
              })
            : resolvePhysicalProgression(nextGame as Extract<StoredGame, { status: 'hand-active' }>);
          this.store.db.prepare('UPDATE rooms SET game=? WHERE id=?').run(encodeGame(resolvedGame, config, players), c.roomId);
          break;
        }
        case 'settle-hand': {
          this.admin(c, row);
          if (row.game === null) throw new RoomError('GAME_NOT_STARTED', 'A partida ainda não foi iniciada.');
          const config = this.config(row), players = this.players(c.roomId);
          if (config.deckMode === 'virtual') {
            throw new RoomError('INVALID_ACTION', 'No modo de cartas virtuais, a liquidação ocorre automaticamente.');
          }
          const stored = this.getGame(row, config, players)!;
          if (stored.status !== 'hand-active') throw new RoomError('ALREADY_SETTLED', 'Esta mão já foi liquidada.');
          const settlement = settleGameHand(stored.hand, command.decisions);
          const decisions = command.decisions.map(d => ({ potId: d.potId, winners: [...d.winners] }));
          const admittedPlayerIds = stored.admittedPlayerIds ?? stored.hand.players.map(p => p.id);
          const currentTracker: BlindsTracker | undefined = stored.blindsTracker
            ? { ...stored.blindsTracker, lastSavedAt: new Date().toISOString() }
            : undefined;
          const pendingChips = normalizePendingChips(stored.pendingChips);
          const chipAdjustmentsTotal = stored.version === 3 ? stored.chipAdjustmentsTotal : undefined;
          const resolvedStatus = resolveSettledGameStatus(
            settlement,
            admittedPlayerIds,
            players,
            pendingChips,
            config.startingChips,
          );
          let settledGame: StoredGame;
          if (resolvedStatus.status === 'game-complete') {
            settledGame = {
              version: 3,
              status: 'game-complete',
              hand: stored.hand,
              settlement,
              winnerId: resolvedStatus.winnerId,
              decisions,
              handNumber: stored.handNumber,
              tableBudget: stored.tableBudget,
              ...(chipAdjustmentsTotal !== undefined ? { chipAdjustmentsTotal } : {}),
              admittedPlayerIds,
              blindsTracker: currentTracker,
              ...(pendingChips !== undefined ? { pendingChips } : {}),
            };
          } else {
            settledGame = {
              version: 3,
              status: 'hand-settled',
              hand: stored.hand,
              settlement,
              decisions,
              handNumber: stored.handNumber,
              tableBudget: stored.tableBudget,
              ...(chipAdjustmentsTotal !== undefined ? { chipAdjustmentsTotal } : {}),
              admittedPlayerIds,
              blindsTracker: currentTracker,
              ...(pendingChips !== undefined ? { pendingChips } : {}),
            };
          }
          this.store.db.prepare('UPDATE rooms SET game=? WHERE id=?').run(encodeGame(settledGame, config, players), c.roomId);
          break;
        }
        case 'next-hand': {
          this.admin(c, row);
          if (row.game === null) throw new RoomError('GAME_NOT_STARTED', 'A partida ainda não foi iniciada.');
          const config = this.config(row), players = this.players(c.roomId);
          const stored = this.getGame(row, config, players)!;
          if (stored.status === 'game-complete') throw new RoomError('GAME_OVER', 'A partida já foi concluída com um vencedor final.');
          if (stored.status === 'hand-active') throw new RoomError('INVALID_ACTION', 'A mão atual ainda não foi liquidada.');

          const previouslyAdmittedList = stored.admittedPlayerIds
            ? [...stored.admittedPlayerIds]
            : stored.settlement.players.map(p => p.id);
          const previouslyAdmitted = new Set(previouslyAdmittedList);
          const pending = stored.pendingChips ?? {};

          const adjustedSettlementPlayers = stored.settlement.players.map(p => {
            const nextChips = resolveAdjustedChips(p.chips, pending[p.id]);
            if (!Number.isSafeInteger(nextChips) || nextChips < 0 || nextChips > MAX_PLAYER_CHIPS) {
              throw new RoomError('INVALID_INPUT', 'O saldo ajustado de fichas excede o limite permitido.');
            }
            return { ...p, chips: nextChips };
          });
          const adjustedSettlement: SettlementResult = {
            ...stored.settlement,
            players: adjustedSettlementPlayers,
          };

          const reenteringAdmitted = players
            .filter(p =>
              previouslyAdmitted.has(p.id) &&
              !stored.settlement.players.some(sp => sp.id === p.id) &&
              p.seat !== null
            )
            .map(p => {
              const chips = resolveAdjustedChips(0, pending[p.id]);
              if (!Number.isSafeInteger(chips) || chips < 0 || chips > MAX_PLAYER_CHIPS) {
                throw new RoomError('INVALID_INPUT', 'O saldo ajustado de fichas excede o limite permitido.');
              }
              return { id: p.id, seat: p.seat!, chips };
            })
            .filter(p => p.chips > 0);

          const newEligible = players.filter(p =>
            !previouslyAdmitted.has(p.id) &&
            p.seat !== null &&
            (this.connections.get(p.id)?.size ?? 0) > 0
          );
          const newLatecomersInput = newEligible.map(p => {
            const chips = resolveAdjustedChips(config.startingChips, pending[p.id]);
            if (!Number.isSafeInteger(chips) || chips < 1 || chips > MAX_PLAYER_CHIPS) {
              throw new RoomError('INVALID_INPUT', 'O saldo inicial ajustado do novo jogador é inválido.');
            }
            return {
              id: p.id,
              seat: p.seat!,
              chips,
            };
          });
          const newPlayersInput = [...reenteringAdmitted, ...newLatecomersInput];

          const { tracker: nextTracker, blinds: nextBlinds } = advanceBlindsOnNextHand(
            config.blindsStructure,
            stored.blindsTracker,
            { smallBlind: config.smallBlind, bigBlind: config.bigBlind },
          );

          let nextHandState: HandFlowState;
          try {
            nextHandState = startNextHand(adjustedSettlement, {
              blinds: nextBlinds,
              newPlayers: newPlayersInput.length > 0 ? newPlayersInput : undefined,
            });
          } catch (error) {
            if (error instanceof EngineError) {
              if (error.code === 'INSUFFICIENT_PLAYERS') throw new RoomError('GAME_OVER', 'Não há jogadores suficientes com fichas para iniciar uma nova mão.');
              throw new RoomError('INVALID_INPUT', error.message);
            }
            throw error;
          }
          const nextAdmittedIds = [
            ...previouslyAdmittedList,
            ...newEligible.map(p => p.id),
          ];
          const nextAdmittedSet = new Set(nextAdmittedIds);
          const remainingPendingObj: Record<string, ChipAdjustment> = {};
          for (const [pid, adj] of Object.entries(pending)) {
            if (!nextAdmittedSet.has(pid) && players.some(p => p.id === pid && p.seat !== null)) {
              remainingPendingObj[pid] = { ...adj };
            }
          }
          const remainingPending = normalizePendingChips(remainingPendingObj);

          const nextTableBudget =
            adjustedSettlementPlayers.reduce((sum, p) => sum + p.chips, 0) +
            newPlayersInput.reduce((sum, p) => sum + p.chips, 0);
          const netDelta = nextTableBudget - (nextAdmittedIds.length * config.startingChips);
          const hasEverAdjusted =
            stored.chipAdjustmentsTotal !== undefined ||
            Object.keys(pending).length > 0 ||
            netDelta !== 0;
          const nextChipAdjustmentsTotal = hasEverAdjusted ? netDelta : undefined;

          const nextActiveGame: StoredGame = config.deckMode === 'virtual'
            ? advanceVirtualNextHand(
                nextHandState,
                stored.handNumber + 1,
                nextTableBudget,
                nextAdmittedIds,
                adjustedSettlement,
                nextTracker,
                {
                  chipAdjustmentsTotal: nextChipAdjustmentsTotal,
                  pendingChips: remainingPending,
                  participants: players,
                  startingChips: config.startingChips,
                },
              )
            : resolvePhysicalProgression({
                version: 3,
                status: 'hand-active',
                hand: nextHandState,
                handNumber: stored.handNumber + 1,
                tableBudget: nextTableBudget,
                ...(nextChipAdjustmentsTotal !== undefined ? { chipAdjustmentsTotal: nextChipAdjustmentsTotal } : {}),
                previousSettlement: adjustedSettlement,
                admittedPlayerIds: nextAdmittedIds,
                blindsTracker: nextTracker,
                ...(remainingPending !== undefined ? { pendingChips: remainingPending } : {}),
              });
          this.store.db.prepare('UPDATE rooms SET game=? WHERE id=?').run(encodeGame(nextActiveGame, config, players), c.roomId);
          break;
        }
        case 'adjust-chips': {
          this.admin(c, row);
          if (row.game === null) throw new RoomError('GAME_NOT_STARTED', 'A partida ainda não foi iniciada.');
          const config = this.config(row), players = this.players(c.roomId);
          const target = players.find(p => p.id === command.playerId);
          if (!target) {
            throw new RoomError('NOT_FOUND', 'Participante não encontrado nesta mesa.');
          }
          if (target.seat === null) {
            throw new RoomError('INVALID_INPUT', 'O participante precisa escolher um assento antes de receber fichas.');
          }

          const stored = this.getGame(row, config, players)!;
          const admittedSet = new Set(
            stored.admittedPlayerIds ??
              (stored.status === 'hand-active'
                ? stored.hand.players.map(p => p.id)
                : stored.settlement.players.map(p => p.id)),
          );
          const isAdmittedTarget = admittedSet.has(target.id);

          const nextPendingObj: Record<string, ChipAdjustment> = {
            ...(stored.pendingChips ?? {}),
          };

          if (command.mode === 'clear') {
            delete nextPendingObj[target.id];
          } else {
            const merged = mergeChipAdjustment(nextPendingObj[target.id], {
              mode: command.mode,
              amount: command.amount,
            });
            if (!Number.isSafeInteger(merged.amount) || merged.amount < 0 || merged.amount > MAX_PLAYER_CHIPS) {
              throw new RoomError('INVALID_INPUT', 'O valor do ajuste excede o limite máximo de fichas.');
            }

            let knownBaseChips: number | null = null;
            if (!isAdmittedTarget) {
              knownBaseChips = config.startingChips;
            } else if (stored.status === 'hand-settled' || stored.status === 'game-complete') {
              knownBaseChips = stored.settlement.players.find(sp => sp.id === target.id)?.chips ?? 0;
            } else if (!stored.hand.players.some(hp => hp.id === target.id)) {
              knownBaseChips = 0;
            }

            if (knownBaseChips !== null) {
              const projected = resolveAdjustedChips(knownBaseChips, merged);
              if (!Number.isSafeInteger(projected) || projected < 0 || projected > MAX_PLAYER_CHIPS) {
                throw new RoomError('INVALID_INPUT', 'O saldo resultante de fichas excede o limite permitido.');
              }
              if (!isAdmittedTarget && projected < 1) {
                throw new RoomError('INVALID_INPUT', 'Novos jogadores aguardando a próxima mão precisam ter ao menos 1 ficha.');
              }
            }

            nextPendingObj[target.id] = merged;
          }

          const cleanPending = normalizePendingChips(nextPendingObj);
          const currentTracker: BlindsTracker | undefined = stored.blindsTracker
            ? { ...stored.blindsTracker, lastSavedAt: new Date().toISOString() }
            : undefined;

          let updatedGame: StoredGame;
          if (stored.status === 'hand-active') {
            updatedGame = withUpdatedActiveGame(
              stored,
              stored.hand,
              stored.preActions ? { ...stored.preActions } : undefined,
              currentTracker,
              false,
              cleanPending,
            );
          } else {
            const resolvedStatus = resolveSettledGameStatus(
              stored.settlement,
              stored.admittedPlayerIds,
              players,
              cleanPending,
              config.startingChips,
            );
            const baseSettled = {
              version: 3 as const,
              hand: stored.hand,
              settlement: stored.settlement,
              decisions: stored.decisions,
              handNumber: stored.handNumber,
              tableBudget: stored.tableBudget,
              ...(stored.chipAdjustmentsTotal !== undefined
                ? { chipAdjustmentsTotal: stored.chipAdjustmentsTotal }
                : {}),
              ...(stored.admittedPlayerIds ? { admittedPlayerIds: stored.admittedPlayerIds } : {}),
              ...(currentTracker ? { blindsTracker: currentTracker } : {}),
              ...(stored.virtual ? { virtual: stored.virtual } : {}),
              ...(cleanPending !== undefined ? { pendingChips: cleanPending } : {}),
            };
            updatedGame = resolvedStatus.status === 'game-complete'
              ? {
                  ...baseSettled,
                  status: 'game-complete',
                  winnerId: resolvedStatus.winnerId,
                }
              : {
                  ...baseSettled,
                  status: 'hand-settled',
                };
          }

          this.store.db.prepare('UPDATE rooms SET game=? WHERE id=?').run(encodeGame(updatedGame, config, players), c.roomId);
          break;
        }
        case 'reset-game': {
          this.admin(c, row);
          if (row.game === null) throw new RoomError('GAME_NOT_STARTED', 'A partida ainda não foi iniciada.');
          const config = this.config(row), players = this.players(c.roomId);
          const stored = this.getGame(row, config, players)!;
          if (stored.status === 'hand-active') {
            throw new RoomError('GAME_IN_PROGRESS', 'Não é possível reiniciar a partida durante uma mão em andamento. Conclua ou liquide a mão antes de reiniciar.');
          }
          if (command.config) {
            const nextConfig = configSchema.parse({
              ...command.config,
              name: config.name,
              maxPlayers: config.maxPlayers,
            });
            this.store.db.prepare('UPDATE rooms SET config=?, game=NULL WHERE id=?').run(JSON.stringify(nextConfig), c.roomId);
          } else {
            this.store.db.prepare('UPDATE rooms SET game=NULL WHERE id=?').run(c.roomId);
          }
          break;
        }
        case 'remove-player': {
          this.admin(c, row);
          this.preparing(row);
          if (command.playerId === row.host_id) {
            throw new RoomError('INVALID_INPUT', 'O anfitrião não pode remover a si mesmo da sala.');
          }
          const target = this.store.db.prepare('SELECT id FROM participants WHERE id=? AND room_id=?')
            .get(command.playerId, c.roomId) as { id: string } | undefined;
          if (!target) {
            throw new RoomError('NOT_FOUND', 'Participante não encontrado nesta mesa.');
          }
          this.store.db.prepare('DELETE FROM participants WHERE id=? AND room_id=?').run(command.playerId, c.roomId);
          this.connections.delete(command.playerId);
          break;
        }

      }
      this.store.db.prepare('INSERT INTO commands(room_id,player_id,command_id,fingerprint) VALUES(?,?,?,?)').run(c.roomId, c.playerId, commandId, fingerprint);
      this.bump(c.roomId);
    });
    return this.state(c.roomId, c.playerId);
  }
}
