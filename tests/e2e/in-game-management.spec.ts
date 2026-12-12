import { expect, test } from '@playwright/test';

test.describe('Convite em Partida, Gestão de Fichas pelo Anfitrião e Aviso de Mudança de Etapa', () => {
  test('exibe QR/convite durante a partida para entrada tardia, bloqueia 1º jogador pós-flop com OK e permite ao anfitrião distribuir/ajustar fichas', async ({
    page,
    browser,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });

    // 1. Anfitrião cria mesa física com 1000 fichas iniciais
    await page.goto('/create');
    await page.getByLabel('Seu nome').fill('Anfitriao');
    await page.getByLabel('Nome da mesa').fill('Mesa Amigos');
    await page.getByRole('button', { name: 'Criar mesa' }).click();
    await expect(page.locator('.table-heading h1')).toHaveText('Mesa Amigos');

    const codeMatch = page.url().match(/\/room\/([A-Z0-9]+)/);
    expect(codeMatch).not.toBeNull();
    const code = codeMatch![1]!;
    await page.locator('.seat.empty').first().click();
    await expect(page.locator('.seat.mine')).toBeVisible();

    // 2. Jogador 2 entra no lobby
    const ctx2 = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page2 = await ctx2.newPage();
    const ctx3 = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page3 = await ctx3.newPage();

    try {
      await page2.goto(`/join/${code}`);
      await page2.getByLabel('Seu nome', { exact: true }).fill('Bruno');
      await page2.getByRole('button', { name: 'Entrar na mesa' }).click();
      await page2.locator('.seat.empty').first().click();
      await expect(page2.locator('.seat.mine')).toBeVisible();

      // Inicia a partida
      await page.locator('.lobby-start-btn').click();
      await expect(page.getByLabel('Mesa de jogo ativa')).toBeVisible();
      await expect(page2.getByLabel('Mesa de jogo ativa')).toBeVisible();

      // Apenas o anfitrião vê o botão de gestão de fichas; ambos veem o botão QR / Convite
      await expect(page.getByTestId('active-manage-chips-btn')).toBeVisible();
      await expect(page2.getByTestId('active-manage-chips-btn')).toHaveCount(0);
      await expect(page.getByTestId('active-invite-btn')).toBeVisible();
      await expect(page2.getByTestId('active-invite-btn')).toBeVisible();

      // 3. Abrir QR / Convite durante a mão ativa sem reiniciar fichas
      await page.getByTestId('active-invite-btn').click();
      const inviteDialog = page.getByTestId('active-invite-dialog');
      await expect(inviteDialog).toBeVisible();
      await expect(inviteDialog.locator('img.qr')).toBeVisible();
      const inviteLink = await inviteDialog.getByLabel('Link de convite').inputValue();
      expect(inviteLink).toContain(`/join/${code}`);
      await page.getByTestId('close-invite-dialog-btn').click();
      await expect(inviteDialog).not.toBeVisible();

      // 4. Jogador 3 entra durante a partida usando a rota de convite e escolhe um assento livre
      await page3.goto(`/join/${code}`);
      await page3.getByLabel('Seu nome', { exact: true }).fill('Carla');
      await page3.getByRole('button', { name: 'Entrar na mesa' }).click();
      await expect(page3.getByLabel('Mesa de jogo ativa')).toBeVisible();
      await page3.locator('details.table-secondary-panel summary').click();
      await expect(page3.locator('details.table-secondary-panel .panel.invite')).toBeVisible();
      await page3.locator('details.table-secondary-panel .seat.empty').first().click();
      await expect(page3.getByTestId('waiting-next-hand')).toBeVisible();

      // 5. Durante a mão ativa, anfitrião agenda +500 fichas para Bruno sem alterar o pote atual (30)
      await page.getByTestId('active-manage-chips-btn').click();
      const chipsDialog = page.getByTestId('host-chips-dialog');
      await expect(chipsDialog).toBeVisible();
      const brunoRow = chipsDialog.locator('.host-chips-item').filter({ hasText: 'Bruno' });
      await brunoRow.locator('button', { hasText: '+500' }).click();
      await expect(brunoRow.locator('.host-chips-pending-pill')).toContainText('Próxima mão: +500 fichas');
      await page.getByTestId('close-chips-dialog-btn').click();
      await expect(page2.getByTestId('my-pending-chips-badge')).toContainText('Próxima mão: +500 fichas');
      await expect(page.locator('.table-pot .pot-value')).toContainText('30');

      // 6. Pré-flop encerra -> avança automaticamente ao Flop
      await page.locator('.action-btn-call').click();
      await page2.locator('.action-btn-check').click();
      await expect(page.getByText('FLOP', { exact: true })).toBeVisible();

      // 7. Aviso de mudança de etapa aparece SOMENTE para o 1º jogador pós-flop (Bruno, BB), bloqueando botões de aposta
      await expect(page2.getByTestId('street-change-notice')).toContainText('Nova etapa: FLOP');
      await expect(page2.locator('.action-buttons-grid')).toHaveCount(0);
      await expect(page.getByTestId('street-change-notice')).toHaveCount(0);
      await expect(page3.getByTestId('street-change-notice')).toHaveCount(0);

      // Verifica responsividade em 320px com o aviso aberto (sem overflow horizontal)
      await page2.setViewportSize({ width: 320, height: 640 });
      const overflow320 = await page2.evaluate(() => document.documentElement.scrollWidth);
      expect(overflow320).toBeLessThanOrEqual(320);
      await page2.setViewportSize({ width: 390, height: 844 });

      // Bruno toca em "OK, cartas na mesa" -> libera os botões de aposta
      await page2.getByTestId('ack-street-change-btn').click();
      await expect(page2.getByTestId('street-change-notice')).toHaveCount(0);
      await expect(page2.locator('.action-btn-check')).toBeVisible();
      await page2.locator('.action-btn-check').click();

      // Agora é a vez do Anfitrião (2º jogador no mesmo Flop): NÃO exibe aviso repetido!
      await expect(page.getByText('Sua vez', { exact: true })).toBeVisible();
      await expect(page.getByTestId('street-change-notice')).toHaveCount(0);
      await expect(page.locator('.action-btn-fold')).toBeVisible();

      // Anfitrião desiste no Flop -> liquida a mão (Anfitrião=980, Bruno=1020 + 500 agendados = 1520, Carla entra na próxima mão)
      await page.locator('.action-btn-fold').click();
      await page.locator('dialog[open]').getByRole('button', { name: 'Desistir da mão' }).click();
      await page.locator('.settle-fold-btn').click();
      await page.locator('dialog[open]').getByRole('button', { name: 'Confirmar Distribuição' }).click();

      // Com a mão liquidada, Bruno já visualiza 1.520 e Anfitrião personaliza o stack inicial de Carla para 750
      await expect(page2.locator('.my-stack-amount')).toContainText('1.520');
      await page.getByTestId('settlement-manage-chips-btn').click();
      const carlaRow = chipsDialog.locator('.host-chips-item').filter({ hasText: 'Carla' });
      await carlaRow.getByLabel('Definir saldo (=)').check();
      await carlaRow.getByLabel('Quantidade específica').fill('750');
      await carlaRow.getByRole('button', { name: 'Aplicar' }).click();
      await expect(carlaRow.locator('.host-chips-pending-pill')).toContainText('750');
      await page.getByTestId('close-chips-dialog-btn').click();

      await expect(page3.locator('.my-stack-amount')).toContainText('750');

      // 8. Inicia a Mão 2 com os 3 jogadores sem reiniciar as fichas da sala!
      await page.locator('.next-hand-btn').click();
      await expect(page3.getByTestId('waiting-next-hand')).toHaveCount(0);
      await expect(page.locator('.seat-pod')).toHaveCount(3);
    } finally {
      await ctx2.close();
      await ctx3.close();
    }
  });

  test('permite ao anfitrião reativar jogador zerado após game-complete sem resetar o stack do vencedor', async ({
    page,
    browser,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/create');
    await page.getByLabel('Seu nome').fill('HostVencedor');
    await page.getByLabel('Nome da mesa').fill('Mesa Recarga');
    await page.getByRole('button', { name: 'Criar mesa' }).click();
    await expect(page.locator('.table-heading h1')).toHaveText('Mesa Recarga');

    const code = page.url().match(/\/room\/([A-Z0-9]+)/)![1]!;
    await page.locator('.seat.empty').first().click();

    const ctx2 = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page2 = await ctx2.newPage();

    try {
      await page2.goto(`/join/${code}`);
      await page2.getByLabel('Seu nome', { exact: true }).fill('AmigoZerado');
      await page2.getByRole('button', { name: 'Entrar na mesa' }).click();
      await page2.locator('.seat.empty').first().click();

      await page.locator('.lobby-start-btn').click();

      // Pré-flop All-in: Host vai All-in, AmigoZerado paga All-in -> Showdown imediato
      await page.locator('.action-btn-allin').click();
      await page.locator('dialog[open]').getByRole('button', { name: 'Confirmar All-in' }).click();
      await page2.locator('.action-btn-call').click();
      await page2.locator('dialog[open]').getByRole('button', { name: 'Confirmar All-in' }).click();

      // Host declara a si mesmo vencedor -> AmigoZerado fica com 0 -> Partida Concluída
      const showdownPanel = page.locator('.host-settlement-controls.host-showdown-panel');
      await showdownPanel.locator('.candidate-winner-btn', { hasText: 'HostVencedor' }).click();
      await showdownPanel.locator('.settle-showdown-btn').click();
      await page.locator('dialog[open]').getByRole('button', { name: 'Confirmar Liquidação' }).click();

      await expect(page.locator('.host-game-complete-panel')).toBeVisible();
      await expect(page2.locator('.my-stack-amount')).toContainText('0');

      // Anfitrião abre Distribuir / Ajustar Fichas direto do painel de fim de partida e dá +1.000 ao AmigoZerado
      await page.getByTestId('settlement-manage-chips-btn').click();
      const chipsDialog = page.getByTestId('host-chips-dialog');
      const amigoRow = chipsDialog.locator('.host-chips-item').filter({ hasText: 'AmigoZerado' });
      await amigoRow.locator('button', { hasText: '+1.000' }).click();
      await page.getByTestId('close-chips-dialog-btn').click();

      // Partida sai de game-complete para hand-settled preservando as 2.000 fichas do HostVencedor!
      await expect(page.locator('.host-next-hand-panel')).toBeVisible();
      await expect(page.locator('.my-stack-amount')).toContainText('2.000');
      await expect(page2.locator('.my-stack-amount')).toContainText('1.000');

      await page.locator('.next-hand-btn').click();
      await expect(page.getByText('PRÉ-FLOP', { exact: true })).toBeVisible();
    } finally {
      await ctx2.close();
    }
  });
});
