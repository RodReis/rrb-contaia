import { randomInt } from 'node:crypto';
import { criarPool, criarPoolDaAplicacao } from '@contaia/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PoolDoBanco } from '../banco/pool.provider';
import { PlanoReferencialService } from './plano-referencial.service';

const admin = criarPool();
const app = criarPoolDaAplicacao();
const service = new PlanoReferencialService({ instancia: app } as PoolDoBanco);
const suffix = `${Date.now().toString().slice(-9)}${randomInt(1000, 9999)}`;
const packageId = 'ecf-12-2026-09-24-lp-pj-geral';
let tenantId = '';
let companyId = '';
let userId = '';

const insertId = async (sql: string, params: unknown[]) =>
  (await admin.query<{ id: string }>(sql, params)).rows[0]!.id;

beforeAll(async () => {
  tenantId = await insertId(`insert into app.tenant(razao_social,cnpj) values($1,$2) returning id`,
    [`F47 CSV ${suffix}`, suffix.padStart(14, '0')]);
  userId = await insertId(`insert into app.usuario(tenant_id,sub_oidc,email,nome,estado)
    values($1,$2,$3,'Teste F47','ATIVO') returning id`,
  [tenantId, `f47-csv-${suffix}`, `f47-csv-${suffix}@local.test`]);
  companyId = await insertId(`insert into app.empresa(tenant_id,cnpj,razao_social,status,situacao)
    values($1,$2,'Empresa F47 CSV','ATIVA','ativo') returning id`, [tenantId, `9${suffix}`.padEnd(14, '0')]);
  await admin.query(`insert into app.usuario_papel(tenant_id,usuario_id,papel)
    values($1,$2,'admin_escritorio')`, [tenantId, userId]);
  await admin.query(`insert into app.carteira_vinculo(tenant_id,usuario_id,empresa_id)
    values($1,$2,$3)`, [tenantId, userId, companyId]);
  await admin.query(`insert into app.conta_contabil
    (tenant_id,empresa_id,codigo,nome,tipo,natureza,classe_contabil,politica_centro_custo)
    values($1,$2,'1.1','Caixa','analitica','devedora','ASSET','OPTIONAL')`, [tenantId, companyId]);
  await admin.query(`insert into app.centro_custo(tenant_id,empresa_id,codigo,nome,tipo)
    values($1,$2,'NORTE','Centro Norte','analitica')`, [tenantId, companyId]);
});

afterAll(async () => { await app.end(); await admin.end(); });

describe('F47 CSV no PostgreSQL real', () => {
  it('prévia preserva rascunho, confirmação aplica base e centro, repetição é idempotente', async () => {
    const actor = { tenantId, usuarioId: userId };
    const draft = await service.criarRascunho(actor, companyId,
      { calendarYear: 2025, taxRegime: 'LUCRO_PRESUMIDO', specialSituation: null, packageId }, 'f47-csv-draft');
    await expect(service.publicar(actor, companyId, draft.mappingId, draft.revision, 'f47-publish-incomplete'))
      .rejects.toMatchObject({ codigo: 'REFERENCE_MAPPING_INCOMPLETE' });
    const denied = await admin.query<{ action: string; result: string; correlationId: string }>(
      `select action,result,correlation_id as "correlationId" from app.company_reference_mapping_event
        where mapping_id=$1 and action='PUBLISH_DENIED'`, [draft.mappingId]);
    expect(denied.rows).toEqual([{ action: 'PUBLISH_DENIED', result: 'RECUSADO', correlationId: 'f47-publish-incomplete' }]);
    const csv = Buffer.from('codigo_conta;codigo_centro_custo;decisao;codigo_referencial;justificativa\n'
      + '1.1;;MAPPED;1.01.01.01.01;\n1.1;NORTE;MAPPED;1.01.01.01.02;\n');
    const preview = await service.previsualizarCsv(actor, companyId, draft.mappingId, draft.revision, csv, 'f47-csv-preview');
    expect(preview).toMatchObject({ status: 'PREVIEW', created: 2,
      coverage: { total: 1, mapped: 1, pending: 0, exceptions: 1 }, errors: [] });
    const untouched = await service.consultar(actor, companyId, 2025, 'LUCRO_PRESUMIDO', null);
    expect(untouched.draftDecisions).toEqual([]);
    const applied = await service.confirmarCsv(actor, companyId, draft.mappingId, preview.previewId,
      preview.fileHash, draft.revision, 'f47-csv-confirm');
    expect(applied).toMatchObject({ revision: draft.revision + 1, created: 2 });
    const repeated = await service.confirmarCsv(actor, companyId, draft.mappingId, preview.previewId,
      preview.fileHash, draft.revision, 'f47-csv-confirm-retry');
    expect(repeated).toEqual(applied);
    const result = await service.consultar(actor, companyId, 2025, 'LUCRO_PRESUMIDO', null);
    expect(result.draftDecisions).toEqual(expect.arrayContaining([
      expect.objectContaining({ accountCode: '1.1', centerCode: null, referenceCode: '1.01.01.01.01' }),
      expect.objectContaining({ accountCode: '1.1', centerCode: 'NORTE', referenceCode: '1.01.01.01.02' }),
    ]));
    const duplicate = Buffer.from('codigo_conta;codigo_centro_custo;decisao;codigo_referencial;justificativa\n'
      + '1.1;;MAPPED;1.01.01.01.01;\n1.1;;MAPPED;1.01.01.01.02;\n');
    const rejected = await service.previsualizarCsv(actor, companyId, draft.mappingId, applied.revision,
      duplicate, 'f47-csv-duplicate');
    expect(rejected).toMatchObject({ status: 'REJECTED', errors: [
      { line: 3, code: 'REFERENCE_MAPPING_DUPLICATE_PAIR' },
    ] });
    const invalidReference = Buffer.from('codigo_conta;codigo_centro_custo;decisao;codigo_referencial;justificativa\n'
      + '1.1;;MAPPED;9.99;\n');
    const invalidPreview = await service.previsualizarCsv(actor, companyId, draft.mappingId, applied.revision,
      invalidReference, 'f47-csv-invalid-reference');
    expect(invalidPreview).toMatchObject({ status: 'REJECTED', errors: [
      { line: 2, code: 'REFERENCE_ACCOUNT_NOT_FOUND' },
    ] });
    await expect(service.confirmarCsv(actor, companyId, draft.mappingId, rejected.previewId,
      rejected.fileHash, applied.revision, 'f47-csv-rejected-confirm'))
      .rejects.toMatchObject({ codigo: 'REFERENCE_MAPPING_CSV_INVALID' });
    const pending = await service.previsualizarCsv(actor, companyId, draft.mappingId, applied.revision,
      csv, 'f47-csv-drift-preview');
    expect(pending.status).toBe('PREVIEW');
    await admin.query(`update app.conta_contabil set politica_centro_custo='REQUIRED'
      where tenant_id=$1 and empresa_id=$2 and codigo='1.1'`, [tenantId, companyId]);
    await expect(service.confirmarCsv(actor, companyId, draft.mappingId, pending.previewId,
      pending.fileHash, applied.revision, 'f47-csv-drift-confirm'))
      .rejects.toMatchObject({ codigo: 'REFERENCE_MAPPING_VERSION_CONFLICT' });
    const diagnosis = await service.validar(actor, companyId, draft.mappingId, applied.revision, 'f47-validate');
    expect(diagnosis).toMatchObject({ valid: true,
      coverage: { total: 1, mapped: 1, pending: 0, exceptions: 1, blockingErrors: 0 }, errors: [] });
    const published = await service.publicar(actor, companyId, draft.mappingId, applied.revision, 'f47-publish');
    expect(published).toMatchObject({ status: 'PUBLISHED', version: 1,
      canonicalSha256: expect.stringMatching(/^[0-9a-f]{64}$/u) });
  });
});
