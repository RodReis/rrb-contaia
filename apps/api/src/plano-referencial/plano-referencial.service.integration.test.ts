import { randomInt } from 'node:crypto';
import { comContextoHumano, criarPool, criarPoolDaAplicacao } from '@contaia/db';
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

  it('serializa publicações concorrentes, preserva a versão anterior e recusa edição publicada', async () => {
    const actor = { tenantId, usuarioId: userId };
    const input = { calendarYear: 2025, taxRegime: 'LUCRO_PRESUMIDO' as const, specialSituation: null, packageId };
    const first = await service.criarRascunho(actor, companyId, input, 'f47-concurrent-first');
    const second = await service.criarRascunho(actor, companyId, input, 'f47-concurrent-second');
    const entries = [{ accountCode: '1.1', centerCode: null, kind: 'MAPPED' as const,
      referenceCode: '1.01.01.01.01', reason: null }];
    await service.atualizarDecisoes(actor, companyId, first.mappingId, 0, entries, 'f47-first-entries');
    await service.atualizarDecisoes(actor, companyId, second.mappingId, 0, entries, 'f47-second-entries');
    const results = await Promise.all([
      service.publicar(actor, companyId, first.mappingId, 1, 'f47-publish-concurrent-first'),
      service.publicar(actor, companyId, second.mappingId, 1, 'f47-publish-concurrent-second'),
    ]);
    expect(results.map((item) => item.version).sort()).toEqual([2, 3]);
    const versions = await admin.query<{ status: string; version: number; hash: string }>(
      `select status,version,canonical_sha256 as hash from app.company_reference_mapping
        where company_id=$1 and status in ('PUBLISHED','SUPERSEDED') order by version`, [companyId]);
    expect(versions.rows.map(({ status, version }) => ({ status, version }))).toEqual([
      { status: 'SUPERSEDED', version: 1 }, { status: 'SUPERSEDED', version: 2 }, { status: 'PUBLISHED', version: 3 },
    ]);
    expect(versions.rows.every((item) => /^[0-9a-f]{64}$/u.test(item.hash))).toBe(true);
    await expect(service.atualizarDecisoes(actor, companyId, first.mappingId, 2, entries, 'f47-edit-published'))
      .rejects.toMatchObject({ codigo: 'REFERENCE_MAPPING_VERSION_CONFLICT' });
  });

  it('confirma a mesma prévia concorrentemente sem duplicar decisões ou eventos de aplicação', async () => {
    const actor = { tenantId, usuarioId: userId };
    const draft = await service.criarRascunho(actor, companyId,
      { calendarYear: 2025, taxRegime: 'SIMPLES_NACIONAL', specialSituation: null, packageId }, 'f47-csv-concurrent');
    const csv = Buffer.from('codigo_conta;codigo_centro_custo;decisao;codigo_referencial;justificativa\n1.1;;MAPPED;1.01.01.01.01;\n');
    const preview = await service.previsualizarCsv(actor, companyId, draft.mappingId, 0, csv, 'f47-concurrent-preview');
    const [first, second] = await Promise.all([
      service.confirmarCsv(actor, companyId, draft.mappingId, preview.previewId, preview.fileHash, 0, 'f47-confirm-one'),
      service.confirmarCsv(actor, companyId, draft.mappingId, preview.previewId, preview.fileHash, 0, 'f47-confirm-two'),
    ]);
    expect(first).toEqual(second);
    const events = await admin.query(`select id from app.company_reference_mapping_event
      where mapping_id=$1 and action='CSV_APPLIED'`, [draft.mappingId]);
    expect(events.rows).toHaveLength(1);
    const decisions = await admin.query(`select id from app.company_reference_mapping_entry
      where mapping_id=$1 and active`, [draft.mappingId]);
    expect(decisions.rows).toHaveLength(1);
  });

  it('publica período especial comprovado sem habilitar o exercício ordinário de 2026', async () => {
    const actor = { tenantId, usuarioId: userId };
    const specialPackage = `${packageId}-special-2026`;
    const input = { calendarYear: 2026, taxRegime: 'LUCRO_PRESUMIDO' as const, specialSituation: '1',
      packageId: specialPackage, periodStart: '2026-01-01', periodEnd: '2026-06-30', eventDate: '2026-06-30' };
    const draft = await service.criarRascunho(actor, companyId, input, 'f47-special-draft');
    await service.atualizarDecisoes(actor, companyId, draft.mappingId, 0, [
      { accountCode: '1.1', centerCode: null, kind: 'NOT_APPLICABLE', referenceCode: null, reason: 'Revisão humana do recorte.' },
    ], 'f47-special-entries');
    expect(await service.publicar(actor, companyId, draft.mappingId, 1, 'f47-special-publish'))
      .toMatchObject({ status: 'PUBLISHED', version: 1 });
    await expect(service.criarRascunho(actor, companyId, { ...input, periodEnd: '2026-07-01' }, 'f47-invalid-special'))
      .rejects.toMatchObject({ codigo: 'REFERENCE_MAPPING_INDETERMINATE' });
    const ordinary = await service.consultar(actor, companyId, 2026, 'LUCRO_PRESUMIDO', null);
    expect(ordinary.applicability).toBe('INDETERMINATE');
    expect(ordinary.selectedDraftId).toBeNull();
    expect(ordinary.mappings).toContainEqual(expect.objectContaining({ id: draft.mappingId, specialSituation: '1', status: 'PUBLISHED' }));
    await expect(admin.query(`update app.company_reference_mapping set period_end='2026-07-01'
      where id=$1`, [draft.mappingId])).rejects.toMatchObject({ code: '23001' });
  });

  it('impede mover filhos publicados para rascunho e adulterar as linhas da prévia', async () => {
    const actor = { tenantId, usuarioId: userId };
    const input = { calendarYear: 2025, taxRegime: 'LUCRO_PRESUMIDO' as const, specialSituation: null, packageId };
    const draft = await service.criarRascunho(actor, companyId, input, 'f47-parent-target');
    const source = (await admin.query<{ id: string }>(`select id from app.company_reference_mapping
      where company_id=$1 and calendar_year=2025 and version=1`, [companyId])).rows[0]!;
    for (const table of ['company_reference_mapping_entry', 'company_reference_mapping_center_snapshot']) {
      await expect(comContextoHumano(app, actor, (client) => client.query(
        `update app.${table} set mapping_id=$1 where mapping_id=$2`, [draft.mappingId, source.id],
      ))).rejects.toMatchObject({ code: '23001' });
    }
    const csv = Buffer.from('codigo_conta;codigo_centro_custo;decisao;codigo_referencial;justificativa\n1.1;;MAPPED;1.01.01.01.01;\n');
    const preview = await service.previsualizarCsv(actor, companyId, draft.mappingId, 0, csv, 'f47-preview-fixed-rows');
    await expect(comContextoHumano(app, actor, (client) => client.query(
      `update app.company_reference_mapping_import set status='APPLIED',rows='[]'::jsonb where id=$1`,
      [preview.previewId],
    ))).rejects.toMatchObject({ code: '23001' });
    const unchanged = await admin.query<{ status: string; rows: unknown[] }>(
      `select status,rows from app.company_reference_mapping_import where id=$1`, [preview.previewId]);
    expect(unchanged.rows[0]?.status).toBe('PREVIEW');
    expect(unchanged.rows[0]?.rows).toHaveLength(1);
    const original = await service.consultarVersao(actor, companyId, source.id);
    expect(original.decisions).toHaveLength(2);
  });

  it('pagina e filtra no SQL sem perder a contagem global de contas elegíveis', async () => {
    const pagedCompany = await insertId(`insert into app.empresa(tenant_id,cnpj,razao_social,status,situacao)
      values($1,$2,'Empresa F47 paginada','ATIVA','ativo') returning id`,
    [tenantId, `8${suffix}`.padEnd(14, '0')]);
    await admin.query(`insert into app.carteira_vinculo(tenant_id,usuario_id,empresa_id)
      values($1,$2,$3)`, [tenantId, userId, pagedCompany]);
    await admin.query(`insert into app.conta_contabil
      (tenant_id,empresa_id,codigo,nome,tipo,natureza,classe_contabil,politica_centro_custo)
      select $1,$2,'A'||lpad(n::text,3,'0'),'Conta '||n::text,'analitica','devedora','ASSET','OPTIONAL'
      from generate_series(1,101) n`, [tenantId, pagedCompany]);
    const actor = { tenantId, usuarioId: userId };
    const first = await service.consultar(actor, pagedCompany, 2025, 'LUCRO_PRESUMIDO', null);
    expect(first.eligibleCount).toBe(101);
    expect(first.eligibleAccounts).toHaveLength(100);
    expect(first.page).toEqual({ offset: 0, hasNext: true });
    const last = await service.consultar(actor, pagedCompany, 2025, 'LUCRO_PRESUMIDO', null, { offset: 100 });
    expect(last.eligibleAccounts).toHaveLength(1);
    expect(last.page).toEqual({ offset: 100, hasNext: false });
    const filtered = await service.consultar(actor, pagedCompany, 2025, 'LUCRO_PRESUMIDO', null,
      { accountSearch: 'Conta 101', accountClass: 'ASSET', coverage: 'PENDING' });
    expect(filtered.eligibleAccounts).toMatchObject([{ code: 'A101', name: 'Conta 101' }]);
    expect(filtered.eligibleCount).toBe(101);
    expect((await service.consultar(actor, pagedCompany, 2025, 'LUCRO_PRESUMIDO', null,
      { accountClass: 'LIABILITY' })).eligibleAccounts).toEqual([]);
  });
});
