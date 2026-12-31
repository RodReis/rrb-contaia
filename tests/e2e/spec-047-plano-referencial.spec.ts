import { randomInt } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Pool } from 'pg';
import { expect, test } from '@playwright/test';
import {
  cnpjValido, criarEmpresa, criarEscritorio, criarIdentidade, criarUsuario, entrarComo,
  limparEscritorios, removerIdentidadesComPrefixo, vincular,
} from './fixtures/ambiente';
import { provarVisualmente, type AchadosVisuais } from './fixtures/plano-contas';

let admin: Pool;
const suffix = `${Date.now().toString().slice(-8)}${randomInt(100, 999)}`;
const prefix = `f47-e2e-${suffix}`;
const user = { usuario: `${prefix}-admin`, senha: `f47-visual-${suffix}-segura`, nome: 'Admin F47' };
const auditor = { usuario: `${prefix}-auditor`, senha: `f47-auditor-${suffix}-segura`, nome: 'Auditor F47' };
const tenantCnpj = cnpjValido(`47${suffix}`.slice(0, 12).padEnd(12, '0'));
const companyCnpj = cnpjValido(`48${suffix}`.slice(0, 12).padEnd(12, '0'));
const evidence = join('test-results', 'SPEC-047', 'e2e', 'provas');
let tenantId = '';
let companyId = '';

test.beforeAll(async () => {
  // O Playwright pode repetir o par beforeAll/afterAll no mesmo worker sob fullyParallel.
  // Cada grupo recebe seu próprio pool; nunca reutiliza um pool encerrado pelo grupo anterior.
  admin = new Pool({ connectionString: process.env['DATABASE_URL']
    ?? 'postgresql://contaia:contaia_local@127.0.0.1:15432/contaia' });
  const sub = await criarIdentidade(user);
  tenantId = await criarEscritorio(admin, tenantCnpj, `Escritório F47 ${suffix}`);
  const userId = await criarUsuario(admin, tenantId, sub, user, 'admin_escritorio');
  companyId = await criarEmpresa(admin, tenantId, companyCnpj, `Empresa F47 ${suffix}`);
  await admin.query(`update app.empresa set regime_tributario='LUCRO_PRESUMIDO',enquadramento_simples=null where id=$1`, [companyId]);
  await vincular(admin, tenantId, userId, companyId);
  const auditorSub = await criarIdentidade(auditor);
  const auditorId = await criarUsuario(admin, tenantId, auditorSub, auditor, 'auditor_readonly');
  await vincular(admin, tenantId, auditorId, companyId);
  await admin.query(`insert into app.conta_contabil
    (tenant_id,empresa_id,codigo,nome,tipo,natureza,classe_contabil,politica_centro_custo)
    values($1,$2,'1.1','Caixa','analitica','devedora','ASSET','OPTIONAL')`, [tenantId, companyId]);
  await admin.query(`insert into app.centro_custo(tenant_id,empresa_id,codigo,nome,tipo)
    values($1,$2,'NORTE','Centro Norte','analitica')`, [tenantId, companyId]);
  await mkdir(evidence, { recursive: true });
});

test.afterAll(async () => {
  try {
    await limparEscritorios(admin, [tenantCnpj]);
    await removerIdentidadesComPrefixo(prefix);
  } finally {
    await admin.end();
  }
});

test('F47: CSV, cobertura, publicação e histórico nos dois temas', async ({ page, browser }) => {
  test.setTimeout(240_000);
  const achados: AchadosVisuais[] = [];
  // As screen.png são placeholders inválidos: renderizar os HTMLs concretos, em contexto sem sessão.
  const referenceContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  try {
    const reference = await referenceContext.newPage();
    for (const [folder, name] of [
      ['contaia_onboarding_de_clientes_importa_o_de_legados_rf_01', 'importacao'],
      ['contaia_central_de_escritura_o_sped_ecd_malha_fiscal_preventiva_rf_03', 'escrituracao'],
    ] as const) {
      await reference.goto(pathToFileURL(resolve('docs/telas', folder, 'code.html')).href, { waitUntil: 'load', timeout: 60_000 });
      await reference.evaluate(() => document.fonts.ready);
      await reference.screenshot({ path: join(evidence, `referencia-${name}-1440.png`), fullPage: true });
    }
  } finally {
    await referenceContext.close();
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await entrarComo(page, user, '/contabil/estrutura-contabil');
  await page.getByRole('combobox', { name: 'Empresa da carteira' }).click();
  await page.getByRole('option', { name: new RegExp(`Empresa F47 ${suffix}`) }).click();
  await page.getByRole('tab', { name: 'Plano referencial' }).click();
  await expect(page.getByText('Pacote aplicável')).toBeVisible();
  achados.push(await provarVisualmente(page, evidence, 'pacote', {
    pronto: (p) => p.getByText('Pacote aplicável'), recarregar: false, semToasts: true,
  }));

  await page.getByRole('button', { name: 'Criar rascunho do exercício' }).click();
  await expect(page.getByRole('heading', { name: 'Mapeamento-base' })).toBeVisible();
  const csv = 'codigo_conta;codigo_centro_custo;decisao;codigo_referencial;justificativa\n'
    + '1.1;;MAPPED;1.01.01.01.01;\n1.1;NORTE;MAPPED;1.01.01.01.02;\n';
  await page.getByLabel('Arquivo CSV').setInputFiles({ name: 'referencial-f47.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  await page.getByRole('button', { name: 'Gerar prévia CSV' }).click();
  await expect(page.getByText('Prévia válida')).toBeVisible();
  achados.push(await provarVisualmente(page, evidence, 'previa', {
    pronto: (p) => p.getByText('Prévia válida'), recarregar: false, semToasts: true,
  }));
  await page.getByRole('button', { name: 'Confirmar importação CSV' }).click();
  await expect(page.getByText('Importação CSV aplicada ao rascunho.')).toBeVisible();
  await expect(page.getByText('Rascunho · revisão 1')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Validar cobertura' })).toBeEnabled();
  await page.getByRole('button', { name: 'Validar cobertura' }).click();
  await expect(page.getByText('Pronto para publicação')).toBeVisible();
  await page.getByText('Exceções por centro (1)').click();
  achados.push(await provarVisualmente(page, evidence, 'validado', {
    pronto: (p) => p.getByText('Pronto para publicação'), recarregar: false, semToasts: true,
  }));
  // O axe e a rolagem da página não percebem texto que estoura um botão de altura fixa.
  await page.setViewportSize({ width: 768, height: 900 });
  const exceptionPicker = page.getByRole('button', { name: 'Referência da conta 1.1 no centro NORTE' });
  expect(await exceptionPicker.evaluate((element) => element.scrollHeight <= element.clientHeight + 1)).toBe(true);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole('button', { name: 'Publicar versão' }).click();
  await page.getByRole('button', { name: 'Publicar versão', exact: true }).last().click();
  await expect(page.getByText('Versão referencial publicada.')).toBeVisible();
  await page.getByRole('button', { name: 'Consultar detalhes' }).first().click();
  await expect(page.getByRole('region', { name: 'Detalhes da versão' })).toBeVisible();
  achados.push(await provarVisualmente(page, evidence, 'historico', {
    pronto: (p) => p.getByRole('region', { name: 'Detalhes da versão' }), recarregar: false, semToasts: true,
  }));

  await page.getByRole('button', { name: 'Fechar detalhes' }).click();
  await page.getByRole('button', { name: 'Criar rascunho do exercício' }).click();
  await page.getByRole('combobox', { name: 'Decisão da conta 1.1', exact: true }).click();
  await page.getByRole('option', { name: 'Não aplicável', exact: true }).click();
  await page.getByLabel('Justificativa da conta 1.1', { exact: true }).fill('Revisão humana: sem correspondência neste recorte de teste.');
  await page.getByRole('button', { name: 'Salvar decisões' }).click();
  await expect(page.getByRole('button', { name: 'Validar cobertura' })).toBeEnabled();
  await page.getByRole('button', { name: 'Validar cobertura' }).click();
  await expect(page.getByText('Pronto para publicação')).toBeVisible();
  await page.getByRole('button', { name: 'Publicar versão', exact: true }).click();
  await page.getByRole('button', { name: 'Publicar versão', exact: true }).last().click();
  await expect(page.getByText('Versão 2 · Publicada')).toBeVisible();
  await page.getByRole('button', { name: 'Consultar detalhes' }).first().click();
  await page.getByRole('combobox', { name: 'Comparar com versão' }).click();
  await page.getByRole('option', { name: 'Versão 1 · Substituída' }).click();
  await expect(page.getByRole('region', { name: 'Comparação entre versões' })).toContainText('Antes: Mapeada:');
  await expect(page.getByRole('region', { name: 'Comparação entre versões' })).toContainText('Depois: Não aplicável:');
  achados.push(await provarVisualmente(page, evidence, 'comparacao', {
    pronto: (p) => p.getByRole('region', { name: 'Comparação entre versões' }), recarregar: false, semToasts: true,
  }));

  await page.getByRole('combobox', { name: 'Exercício civil' }).click();
  await page.getByRole('option', { name: '2026', exact: true }).click();
  await expect(page.getByText('Cobertura oficial indeterminada')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Detalhes da versão' })).toHaveCount(0);
  await page.getByRole('combobox', { name: 'Situação do exercício' }).click();
  await page.getByRole('option', { name: 'Extinção', exact: true }).click();
  await page.getByLabel('Início do período', { exact: true }).fill('01012026');
  await page.getByLabel('Fim do período', { exact: true }).fill('30062026');
  await page.getByLabel('Data do evento', { exact: true }).fill('30062026');
  await expect(page.getByText('Pacote aplicável')).toBeVisible();
  await page.getByRole('button', { name: 'Criar rascunho do exercício' }).click();
  await expect(page.getByRole('heading', { name: 'Mapeamento-base' })).toBeVisible();
  achados.push(await provarVisualmente(page, evidence, 'situacao-especial', {
    pronto: (p) => p.getByRole('heading', { name: 'Mapeamento-base' }), recarregar: false, semToasts: true,
  }));
  for (const [index, finding] of achados.entries()) {
    expect(finding.rolagens, `estado ${index}: rolagem horizontal`).toEqual([]);
    for (const [theme, violations] of Object.entries(finding.violacoes)) {
      expect(violations, `estado ${index}, tema ${theme}: acessibilidade`).toEqual([]);
    }
  }
});

test('F47: auditor consulta sem criar rascunho e a API recusa mutação', async ({ page }) => {
  await entrarComo(page, auditor, '/contabil/estrutura-contabil');
  await page.getByRole('combobox', { name: 'Empresa da carteira' }).click();
  await page.getByRole('option', { name: new RegExp(`Empresa F47 ${suffix}`) }).click();
  await page.getByRole('tab', { name: 'Plano referencial' }).click();
  await expect(page.getByText('Pacote aplicável')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Criar rascunho do exercício' })).toHaveCount(0);
  const response = await page.request.post(`/api/proxy/empresas/${companyId}/plano-referencial/rascunhos`, {
    data: { calendarYear: 2025, taxRegime: 'LUCRO_PRESUMIDO', specialSituation: null,
      packageId: 'ecf-12-2026-09-24-lp-pj-geral' },
  });
  expect(response.status()).toBe(403);
});
