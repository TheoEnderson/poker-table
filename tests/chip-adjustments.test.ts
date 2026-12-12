import { describe, expect, it } from 'vitest';
import { ok, useLanGame } from './support/lan-game.js';

describe('Host Chip Distribution & Stack Adjustments (adjust-chips)', () => {
  const g = useLanGame();

  it('enforces host-only authorization, started-game check, seated check, and amount bounds', async () => {
    await g.setup(2, false);
    const hostId = g.admissions[0]!.credentials.playerId;
    const p1Id = g.admissions[1]!.credentials.playerId;

    // Antes de iniciar a partida -> GAME_NOT_STARTED
    expect(
      await g.command(0, { type: 'adjust-chips', playerId: p1Id, mode: 'add', amount: 500 }),
    ).toMatchObject({
      ok: false,
      error: { code: 'GAME_NOT_STARTED' },
    });

    ok(await g.command(0, { type: 'start-game' }));

    // Convidado comum não pode ajustar fichas -> FORBIDDEN
    expect(
      await g.command(1, { type: 'adjust-chips', playerId: p1Id, mode: 'add', amount: 500 }),
    ).toMatchObject({
      ok: false,
      error: { code: 'FORBIDDEN' },
    });

    // Host sem adminToken não pode ajustar fichas -> FORBIDDEN
    const noAdminSocket = await g.connect({ ...g.host.credentials, adminToken: undefined });
    expect(
      await g.send(
        noAdminSocket,
        await g.envelope({ type: 'adjust-chips', playerId: p1Id, mode: 'add', amount: 500 }, noAdminSocket),
      ),
    ).toMatchObject({
      ok: false,
      error: { code: 'FORBIDDEN' },
    });

    // Participante sem assento não pode receber ajuste -> INVALID_INPUT
    const spectator = g.app.rooms.join(g.host.room.code, { name: 'Espectador' });
    g.admissions.push(spectator);
    g.sockets.push(await g.connect(spectator.credentials));

    expect(
      await g.command(0, {
        type: 'adjust-chips',
        playerId: spectator.credentials.playerId,
        mode: 'add',
        amount: 500,
      }),
    ).toMatchObject({
      ok: false,
      error: { code: 'INVALID_INPUT' },
    });

    // Novo jogador aguardando próxima mão (com assento) não pode ter stack inicial zerado
    ok(await g.command(2, { type: 'select-seat', seat: 4 }));
    expect(
      await g.command(0, {
        type: 'adjust-chips',
        playerId: spectator.credentials.playerId,
        mode: 'set',
        amount: 0,
      }),
    ).toMatchObject({
      ok: false,
      error: { code: 'INVALID_INPUT' },
    });

    // Payloads inválidos (0 em add, negativo, decimal) rejeitados pelo protocolo
    for (const invalid of [
      { type: 'adjust-chips', playerId: hostId, mode: 'add', amount: 0 },
      { type: 'adjust-chips', playerId: hostId, mode: 'add', amount: -100 },
      { type: 'adjust-chips', playerId: hostId, mode: 'set', amount: -1 },
      { type: 'adjust-chips', playerId: hostId, mode: 'add', amount: 12.5 },
    ]) {
      expect(
        await g.send(g.sockets[0]!, {
          ...(await g.envelope({ type: 'clear-pre-action' })),
          ...invalid,
        } as never),
      ).toMatchObject({
        ok: false,
        error: { code: 'INVALID_INPUT' },
      });
    }
  });

  it('accumulates, overrides, clears, and persists between-hand adjustments into next-hand', async () => {
    await g.setup(2);
    const hostId = g.admissions[0]!.credentials.playerId;
    const p1Id = g.admissions[1]!.credentials.playerId;

    // Hand 1 termina por fold de P0 -> P1 vence SB (10), ficando Host=990, P1=1010
    await g.act('fold');
    await g.settle();
    expect(g.state().game?.status).toBe('hand-settled');

    // Host adiciona +200 e depois +300 para si (+500 acumulado)
    ok(await g.command(0, { type: 'adjust-chips', playerId: hostId, mode: 'add', amount: 200 }));
    const afterSecondAdd = ok(
      await g.command(0, { type: 'adjust-chips', playerId: hostId, mode: 'add', amount: 300 }),
    );
    expect(afterSecondAdd.game?.pendingChips?.[hostId]).toEqual({ mode: 'add', amount: 500 });

    // Host define stack de P1 como 800 e depois soma +50 -> set 850
    ok(await g.command(0, { type: 'adjust-chips', playerId: p1Id, mode: 'set', amount: 800 }));
    const afterSetPlusAdd = ok(
      await g.command(0, { type: 'adjust-chips', playerId: p1Id, mode: 'add', amount: 50 }),
    );
    expect(afterSetPlusAdd.game?.pendingChips?.[p1Id]).toEqual({ mode: 'set', amount: 850 });

    // Limpar e reaplicar
    ok(await g.command(0, { type: 'adjust-chips', playerId: p1Id, mode: 'clear' }));
    expect(g.state().game?.pendingChips?.[p1Id]).toBeUndefined();
    ok(await g.command(0, { type: 'adjust-chips', playerId: p1Id, mode: 'set', amount: 850 }));

    // Sobrevive a restart do servidor antes de iniciar a próxima mão
    const recoveredSettled = await g.restart();
    expect(recoveredSettled.game?.pendingChips).toEqual({
      [hostId]: { mode: 'add', amount: 500 },
      [p1Id]: { mode: 'set', amount: 850 },
    });

    // Inicia Hand 2: Host entra com 990 + 500 = 1490; P1 entra com 850 (total = 2340)
    const hand2State = await g.nextHand();
    expect(hand2State.game?.status).toBe('hand-active');
    expect(hand2State.game?.pendingChips).toBeUndefined();

    const hand2 = hand2State.game!.hand;
    const totalInPlay = hand2.players.reduce((sum, p) => sum + p.chips, hand2.pot);
    expect(totalInPlay).toBe(2340);

    const hostInHand2 = hand2.players.find(p => p.id === hostId)!;
    const p1InHand2 = hand2.players.find(p => p.id === p1Id)!;
    expect(hostInHand2.chips + hostInHand2.totalCommitted).toBe(1490);
    expect(p1InHand2.chips + p1InHand2.totalCommitted).toBe(850);

    // Sobrevive a restart no meio da Hand 2 e após nova liquidação
    await g.restart();
    await g.act('fold');
    const settled2 = await g.settle();
    expect(settled2.game?.status).toBe('hand-settled');
    if (settled2.game?.status === 'hand-settled') {
      expect(settled2.game.settlement.players.reduce((s, p) => s + p.chips, 0)).toBe(2340);
    }
  });

  it('reactivates eliminated players from game-complete and from earlier hands without resetting stacks', async () => {
    await g.setup(3);
    const p0Id = g.admissions[0]!.credentials.playerId;
    const p1Id = g.admissions[1]!.credentials.playerId;
    const p2Id = g.admissions[2]!.credentials.playerId;

    // Hand 1: todos all-in, P0 vence tudo (3000), P1=0, P2=0 -> game-complete!
    await g.act('all-in');
    await g.act('all-in');
    await g.act('call');
    const completeState = await g.settle([{ potId: 'main', winners: [p0Id] }]);
    expect(completeState.game?.status).toBe('game-complete');

    // Host dá +1000 para P1 -> partida volta para hand-settled imediatamente!
    const revivedP1 = ok(
      await g.command(0, { type: 'adjust-chips', playerId: p1Id, mode: 'add', amount: 1000 }),
    );
    expect(revivedP1.game?.status).toBe('hand-settled');

    // Se desfizer o ajuste antes de iniciar a próxima mão, volta para game-complete
    const revertedComplete = ok(
      await g.command(0, { type: 'adjust-chips', playerId: p1Id, mode: 'clear' }),
    );
    expect(revertedComplete.game?.status).toBe('game-complete');

    // Host confirma +1000 para P1 (P2 permanece eliminado com 0 na Hand 2)
    ok(await g.command(0, { type: 'adjust-chips', playerId: p1Id, mode: 'add', amount: 1000 }));
    const hand2 = await g.nextHand();
    expect(hand2.game?.hand.players.map(p => p.id)).toEqual([p0Id, p1Id]);

    // Conclui Hand 2 por fold (P2 não estava em settlement.players da Hand 2!)
    await g.act('fold');
    await g.settle();
    expect(g.state().game?.status).toBe('hand-settled');

    // Agora após Hand 2, Host dá +600 para P2 (eliminado desde a Hand 1!)
    ok(await g.command(0, { type: 'adjust-chips', playerId: p2Id, mode: 'add', amount: 600 }));
    const hand3 = await g.nextHand();
    expect(hand3.game?.hand.players).toHaveLength(3);
    const p2InHand3 = hand3.game!.hand.players.find(p => p.id === p2Id)!;
    expect(p2InHand3.chips + p2InHand3.totalCommitted).toBe(600);

    const totalHand3 = hand3.game!.hand.players.reduce(
      (sum, p) => sum + p.chips,
      hand3.game!.hand.pot,
    );
    expect(totalHand3).toBe(4600); // 3000 iniciais + 1000 (P1) + 600 (P2)
  });

  it('schedules mid-hand chip distributions without mutating current pot, including virtual mode and latecomers', async () => {
    // Testa também no modo de cartas virtuais
    const host = g.app.rooms.create({
      hostName: 'Host Virtual',
      config: {
        name: 'Mesa Virtual Rebuy',
        maxPlayers: 6,
        startingChips: 1000,
        smallBlind: 10,
        bigBlind: 20,
        deckMode: 'virtual',
      },
    });
    g.admissions = [host];
    const hostSocket = await g.connect(host.credentials);
    g.sockets = [hostSocket];
    ok(await g.command(0, { type: 'select-seat', seat: 1 }));

    const p1 = g.app.rooms.join(host.room.code, { name: 'P1', seat: 2 });
    g.admissions.push(p1);
    g.sockets.push(await g.connect(p1.credentials));

    ok(await g.command(0, { type: 'start-game' }));

    const beforePot = g.hand().pot;
    const beforeP1Chips = g.hand().players[1]!.chips;

    // Durante a mão ativa, Host agenda +500 para Host e +500 para P1: não altera o pote nem os stacks da mão em curso!
    ok(
      await g.command(0, {
        type: 'adjust-chips',
        playerId: host.credentials.playerId,
        mode: 'add',
        amount: 500,
      }),
    );
    const scheduled = ok(
      await g.command(0, {
        type: 'adjust-chips',
        playerId: p1.credentials.playerId,
        mode: 'add',
        amount: 500,
      }),
    );
    expect(scheduled.game?.hand.pot).toBe(beforePot);
    expect(scheduled.game?.hand.players[1]!.chips).toBe(beforeP1Chips);
    expect(scheduled.game?.pendingChips?.[p1.credentials.playerId]).toEqual({
      mode: 'add',
      amount: 500,
    });

    // Novo jogador P2 entra tardiamente no assento 3 e Host define stack inicial personalizado de 600
    const p2 = g.app.rooms.join(host.room.code, { name: 'P2 Tarde', seat: 3 });
    g.admissions.push(p2);
    g.sockets.push(await g.connect(p2.credentials));
    ok(
      await g.command(0, {
        type: 'adjust-chips',
        playerId: p2.credentials.playerId,
        mode: 'set',
        amount: 600,
      }),
    );

    // Outro novato P3 entra no assento 4, recebe ajuste e sai (leave) antes da próxima mão -> limpa pendingChips[P3]
    const p3 = g.app.rooms.join(host.room.code, { name: 'P3 Saiu', seat: 4 });
    g.admissions.push(p3);
    g.sockets.push(await g.connect(p3.credentials));
    ok(
      await g.command(0, {
        type: 'adjust-chips',
        playerId: p3.credentials.playerId,
        mode: 'add',
        amount: 250,
      }),
    );
    ok(await g.command(3, { type: 'leave' }));
    g.sockets.pop()?.disconnect();
    g.admissions.pop();
    expect(g.state().game?.pendingChips?.[p3.credentials.playerId]).toBeUndefined();

    // Mesmo se ocorrer all-in no pré-flop e alguém zerar na mão virtual, P1 já tem +500 agendado!
    await g.act('all-in');
    const afterAllIn = await g.act('call');
    expect(afterAllIn.game?.status).toBe('hand-settled');

    const nextVirtual = await g.nextHand();
    expect(nextVirtual.game?.status).toBe('hand-active');
    expect(nextVirtual.game?.hand.players).toHaveLength(3);

    const p2InNext = nextVirtual.game!.hand.players.find(p => p.id === p2.credentials.playerId)!;
    expect(p2InNext.chips + p2InNext.totalCommitted).toBe(600);

    const totalVirtual = nextVirtual.game!.hand.players.reduce(
      (sum, p) => sum + p.chips,
      nextVirtual.game!.hand.pot,
    );
    expect(totalVirtual).toBe(3600); // 2000 iniciais + 500 (Host) + 500 (P1) + 600 (P2)

    // Verifica persistência SQLite intacta após restart
    const restarted = await g.restart();
    expect(restarted.game?.status).toBe('hand-active');
  });
});
