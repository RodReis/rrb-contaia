import { randomInt } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { Pool } from 'pg';
import { expect, test } from '@playwright/test';
import {
  cnpjValido, criarEmpresa, criarEscritorio, criarIdentidade, criarUsuario, entrarComo,
  limparEscritorios, removerIdentidadesComPrefixo, vincular,
} from './fixtures/ambiente';
import { provarVisualmente, type AchadosVisuais } from './fixtures/plano-contas';

const admin = new Pool({ connectionString: process.env['DATABASE_URL']
  ?? 'postgresql://contaia:contaia_local@127.0.0.1:15432/contaia' });
const suffix = `${Date.now().toString().slice(-8)}${randomInt(100, 999)}`;
const prefix = `f47-e2e-${suffix}`;
const user = { usuario: `${prefix}-admin`, senha: `f47-visual-${suffix}-segura`, nome: 'Admin F47' };
const tenantCnpj = cnpjValido(`47${suffix}`.slice(0, 12).padEnd(12, '0'));
const companyCnpj = cnpjValido(`48${suffix}`.slice(0, 12).padEnd(12, '0'));
const evidence = join('test-results', 'SPEC-047', 'e2e', 'provas');
let tenantId = '';
let companyId = '';

test.beforeAll(async () => {
  const sub = await criarIdentidade(user);
  tenantId = await criarEscritorio(admin, tenantCnpj, `Escritório F47 ${suffix}`);
  const userId = await criarUsuario(admin, tenantId, sub, user, 'admin_escritorio');
  companyId = await criarEmpresa(admin, tenantId, companyCnpj, `Empresa F47 ${suffix}`);
  await admin.query(`update app.empresa set regime_tributario='LUCRO_PRESUMIDO',enquadramento_simples=null where id=$1`, [companyId]);
  await vincular(admin, tenantId, userId, companyId);
  await admin.query(`insert into app.conta_contabil
    (tenant_id,empresa_id,codigo,nome,tipo,natureza,classe_contabil,politica_centro_custo)
    values($1,$2,'1.1','Caixa','analitica','devedora','ASSET','OPTIONAL')`, [tenantId, companyId]);
  await admin.query(`insert into app.centro_custo(tenant_id,empresa_id,codigo,nome,tipo)
    values($1,$2,'NORTE','Centro Norte','analitica')`, [tenantId, companyId]);
  await mkdir(evidence, { recursive: true });
});

test.afterAll(async () => {
  await limparEscritorios(admin, [tenantCnpj]);
  await removerIdentidadesComPrefixo(prefix);
  await admin.end();
});

test('F47: CSV, cobertura, publicação e histórico nos dois temas', async ({ page }) => {
  test.setTimeout(120_000);
  const achados: AchadosVisuais[] = [];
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
  await page.getByRole('button', { name: 'Publicar versão' }).click();
  await page.getByRole('button', { name: 'Publicar versão', exact: true }).last().click();
  await expect(page.getByText('Versão referencial publicada.')).toBeVisible();
  await page.getByRole('button', { name: 'Consultar detalhes' }).first().click();
  await expect(page.getByRole('region', { name: 'Detalhes da versão' })).toBeVisible();
  achados.push(await provarVisualmente(page, evidence, 'historico', {
    pronto: (p) => p.getByRole('region', { name: 'Detalhes da versão' }), recarregar: false, semToasts: true,
  }));
  for (const [index, finding] of achados.entries()) {
    expect(finding.rolagens, `estado ${index}: rolagem horizontal`).toEqual([]);
    for (const [theme, violations] of Object.entries(finding.violacoes)) {
      expect(violations, `estado ${index}, tema ${theme}: acessibilidade`).toEqual([]);
    }
  }
});
