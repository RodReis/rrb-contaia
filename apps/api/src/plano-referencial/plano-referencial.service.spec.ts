import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ contextoHumano: vi.fn(), query: vi.fn() }));

vi.mock('@contaia/db', async () => {
  const real = await vi.importActual<typeof import('@contaia/db')>('@contaia/db');
  return { ...real, comContextoHumano: mocks.contextoHumano };
});

import { comContextoHumano } from '@contaia/db';
import { PlanoReferencialService } from './plano-referencial.service';

describe('PlanoReferencialService', () => {
  it('consulta versão histórica com decisões, centros fotografados e auditoria', async () => {
    mocks.query
      .mockResolvedValueOnce({ rows: [{ id: 'mapping-1', status: 'SUPERSEDED', packageId: 'pkg-2025', version: 1 }] })
      .mockResolvedValueOnce({ rows: [{ accountCode: '1.01', centerCode: 'NORTE', kind: 'MAPPED', referenceCode: '1.01.01' }] })
      .mockResolvedValueOnce({ rows: [{ action: 'PUBLISHED', result: 'SUCESSO' }] });
    const service = new PlanoReferencialService({ instancia: {} } as never);
    const result = await service.consultarVersao({ tenantId: 'tenant-1', usuarioId: 'user-1' }, 'company-1', 'mapping-1');
    expect(result).toMatchObject({ mapping: { status: 'SUPERSEDED', version: 1 },
      decisions: [{ centerCode: 'NORTE' }], events: [{ action: 'PUBLISHED' }] });
    expect(mocks.query.mock.calls[0]?.[1]).toEqual(['mapping-1', 'company-1']);
    expect(mocks.query.mock.calls[1]?.[0]).toContain('company_reference_mapping_center_snapshot');
  });

  it('descarta rascunho com revisão esperada e mantém evento auditável', async () => {
    mocks.query.mockResolvedValueOnce({ rows: [{ id: 'company-1' }] })
      .mockResolvedValueOnce({ rows: [{ revision: 3, status: 'DRAFT', discardedAt: null }] })
      .mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [] });
    const service = new PlanoReferencialService({ instancia: {} } as never);
    await expect(service.descartar({ tenantId: 'tenant-1', usuarioId: 'user-1' }, 'company-1', 'mapping-1', 3, 'corr-1'))
      .resolves.toEqual({ mappingId: 'mapping-1', revision: 4, discarded: true });
    expect(mocks.query.mock.calls[2]?.[0]).toContain('discarded_at=now()');
    expect(mocks.query.mock.calls[3]?.[0]).toContain('DRAFT_DISCARDED');
  });
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(comContextoHumano).mockImplementation(async (_pool, _contexto, executar) => executar({ query: mocks.query } as never));
  });

  it('prévia CSV válida informa cobertura e não altera decisões do rascunho', async () => {
    mocks.query.mockImplementation(async (sql: string) => {
      if (sql === 'select id from app.empresa where id=$1 for update') return { rows: [{ id: 'company-1' }] };
      if (/from app\.company_reference_mapping\s+where id=\$1 and company_id=\$2 for update/u.test(sql)) {
        return { rows: [{ packageId: 'pkg-2025', calendarYear: 2025, revision: 2, status: 'DRAFT', discardedAt: null }] };
      }
      if (sql.includes('from app.company_reference_mapping_entry e')) return { rows: [] };
      if (sql.includes('select id,codigo,classe_contabil')) return { rows: [{ id: 'account-1', codigo: '1.1', classe_contabil: 'ASSET', politica_centro_custo: 'FORBIDDEN', tipo: 'analitica', arquivada: false }] };
      if (sql.includes('select id,codigo,tipo,arquivada')) return { rows: [] };
      if (sql.includes('from app.list_reference_accounting_accounts($1) order by code')) return { rows: [{ code: '1.01', source_nature: '1', account_type: 'A', status: 'ACTIVE', valid_from: null, valid_to: null }] };
      if (sql.includes('from app.list_reference_accounting_packages()')) return { rows: [{ id: 'pkg-2025', status: 'AVAILABLE', canonicalSha256: 'a'.repeat(64) }] };
      if (sql.includes('select id,codigo as code,classe_contabil')) return { rows: [{ id: 'account-1', code: '1.1', accountClass: 'ASSET', eligible: true, complete: true }] };
      if (sql.includes('select id,codigo as code,(tipo=')) return { rows: [] };
      if (sql.includes('select codigo as code,classe_contabil')) return { rows: [{ code: '1.1', accountClass: 'ASSET', eligible: true, complete: true }] };
      if (sql.includes('select codigo as code,(tipo=')) return { rows: [] };
      if (sql.includes('classe_contabil as "accountClass"')) return { rows: [{ id: 'account-1', code: '1.1', active: true, analytical: true, complete: true, accountClass: 'ASSET' }] };
      if (sql.includes('from app.centro_custo where empresa_id=$1')) return { rows: [] };
      if (sql.includes('select package_id as "packageId",code,')) return { rows: [{ packageId: 'pkg-2025', code: '1.01', active: true, sourceNature: '1' }] };
      if (sql.includes('cross join app.company_reference_mapping')) return { rows: [{ code: '1.01', sourceNature: '1', accountType: 'A', status: 'ACTIVE', valid: true }] };
      if (sql.includes('from app.list_reference_accounting_accounts($1)')) return { rows: [{ code: '1.01', sourceNature: '1', active: true }] };
      if (sql.includes('select codigo as code from app.conta_contabil')) return { rows: [{ code: '1.1' }] };
      if (sql.includes('insert into app.company_reference_mapping_import')) return { rows: [{ id: 'preview-1' }] };
      return { rows: [] };
    });
    const service = new PlanoReferencialService({ instancia: {} } as never);
    const csv = Buffer.from('codigo_conta;codigo_centro_custo;decisao;codigo_referencial;justificativa\n1.1;;MAPPED;1.01;\n');
    const result = await service.previsualizarCsv({ tenantId: 'tenant-1', usuarioId: 'user-1' },
      'company-1', 'mapping-1', 2, csv, 'corr-1');
    expect(result).toMatchObject({ status: 'PREVIEW', created: 1,
      coverage: { total: 1, mapped: 1, pending: 0 }, errors: [] });
    expect(mocks.query.mock.calls.some(([sql]) => String(sql).startsWith('update app.company_reference_mapping_entry'))).toBe(false);
  });

  it('confirmação CSV recusa revisão alterada antes de gravar decisões', async () => {
    mocks.query.mockResolvedValueOnce({ rows: [{ id: 'company-1' }] })
      .mockResolvedValueOnce({ rows: [{ fileHash: 'a'.repeat(64), expectedRevision: 2,
      status: 'PREVIEW', summary: { fingerprint: 'fingerprint', created: 1, changed: 0, unchanged: 0 }, rows: [] }] })
      .mockResolvedValueOnce({ rows: [{ packageId: 'pkg-2025', revision: 3, status: 'DRAFT', discardedAt: null }] });
    const service = new PlanoReferencialService({ instancia: {} } as never);
    await expect(service.confirmarCsv({ tenantId: 'tenant-1', usuarioId: 'user-1' }, 'company-1', 'mapping-1',
      'preview-1', 'a'.repeat(64), 2, 'corr-1')).rejects.toMatchObject({ codigo: 'REFERENCE_MAPPING_VERSION_CONFLICT' });
    expect(mocks.query).toHaveBeenCalledTimes(3);
  });

  it('retorna INDETERMINATE quando o catálogo oficial está vazio', async () => {
    mocks.query.mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [{ id: 'company-1', name: 'Empresa', cnpj: '123' }] })
      .mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ count: 0 }] });
    const service = new PlanoReferencialService({ instancia: {} } as never);
    const result = await service.consultar({ tenantId: 'tenant-1', usuarioId: 'user-1' }, 'company-1', 2025, 'LUCRO_PRESUMIDO', null);
    expect(result).toMatchObject({ applicability: 'INDETERMINATE', selectedPackageId: null, packages: [] });
  });

  it('não cria rascunho sem pacote oficial curado e coberto', async () => {
    mocks.query.mockResolvedValueOnce({ rows: [{ id: 'company-1' }] }).mockResolvedValueOnce({ rows: [] });
    const service = new PlanoReferencialService({ instancia: {} } as never);
    await expect(service.criarRascunho(
      { tenantId: 'tenant-1', usuarioId: 'user-1' }, 'company-1',
      { calendarYear: 2025, taxRegime: 'LUCRO_PRESUMIDO', specialSituation: null, packageId: 'missing' }, 'corr-1',
    )).rejects.toMatchObject({ codigo: 'REFERENCE_PACKAGE_NOT_FOUND' });
    expect(mocks.query).toHaveBeenCalledTimes(2);
  });

  it('não aceita um pacote disponível que não cobre o exercício solicitado', async () => {
    mocks.query.mockResolvedValueOnce({ rows: [{ id: 'company-1' }] }).mockResolvedValueOnce({ rows: [
      { id: 'pkg-2025', status: 'AVAILABLE', coveredCalendarYears: [2025], coveredSpecialSituations: [], canonicalSha256: 'a'.repeat(64) },
    ] });
    const service = new PlanoReferencialService({ instancia: {} } as never);
    await expect(service.criarRascunho(
      { tenantId: 'tenant-1', usuarioId: 'user-1' }, 'company-1',
      { calendarYear: 2026, taxRegime: 'LUCRO_PRESUMIDO', specialSituation: null, packageId: 'pkg-2025' }, 'corr-1',
    )).rejects.toMatchObject({ codigo: 'REFERENCE_MAPPING_INDETERMINATE' });
    expect(mocks.query).toHaveBeenCalledTimes(2);
  });

  it('atualiza decisões do rascunho com revisão otimista e trilha append-only', async () => {
    mocks.query
      .mockResolvedValueOnce({ rows: [{ id: 'company-1' }] })
      .mockResolvedValueOnce({ rows: [{ id: 'mapping-1', packageId: 'pkg-2025', revision: 2, status: 'DRAFT', discardedAt: null }] })
      .mockResolvedValueOnce({ rows: [{ id: 'account-1', code: '1.1', accountClass: 'ASSET', eligible: true, complete: true }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ code: '1.01', sourceNature: '1', status: 'ACTIVE' }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] });
    const service = new PlanoReferencialService({ instancia: {} } as never);
    const result = await service.atualizarDecisoes({ tenantId: 'tenant-1', usuarioId: 'user-1' }, 'company-1', 'mapping-1', 2,
      [{ accountCode: '1.1', centerCode: null, kind: 'MAPPED', referenceCode: '1.01', reason: null }], 'corr-1');
    expect(result).toMatchObject({ mappingId: 'mapping-1', revision: 3, decisions: 1, status: 'DRAFT' });
    expect(mocks.query).toHaveBeenCalledTimes(9);
    expect(mocks.query.mock.calls[5]?.[0]).toContain('set active=false');
    expect(mocks.query.mock.calls[8]?.[0]).toContain('DRAFT_DECISIONS_UPDATED');
  });

  it('não altera decisões quando a natureza referencial diverge', async () => {
    mocks.query
      .mockResolvedValueOnce({ rows: [{ id: 'company-1' }] })
      .mockResolvedValueOnce({ rows: [{ id: 'mapping-1', packageId: 'pkg-2025', revision: 0, status: 'DRAFT', discardedAt: null }] })
      .mockResolvedValueOnce({ rows: [{ id: 'account-1', code: '1.1', accountClass: 'ASSET', eligible: true, complete: true }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ code: '2.01', sourceNature: '2', status: 'ACTIVE' }] });
    const service = new PlanoReferencialService({ instancia: {} } as never);
    await expect(service.atualizarDecisoes({ tenantId: 'tenant-1', usuarioId: 'user-1' }, 'company-1', 'mapping-1', 0,
      [{ accountCode: '1.1', centerCode: null, kind: 'MAPPED', referenceCode: '2.01', reason: null }], 'corr-1'))
      .rejects.toMatchObject({ codigo: 'REFERENCE_ACCOUNT_NATURE_MISMATCH' });
    expect(mocks.query).toHaveBeenCalledTimes(5);
  });

  it('bloqueia publicação quando o pacote perdeu cobertura do exercício', async () => {
    mocks.query
      .mockResolvedValueOnce({ rows: [{ id: 'company-1' }] })
      .mockResolvedValueOnce({ rows: [{ id: 'mapping-1', packageId: 'pkg-2025', packageSha256: 'a'.repeat(64), calendarYear: 2026,
        taxRegime: 'LUCRO_PRESUMIDO', specialSituation: null, revision: 1, status: 'DRAFT', discardedAt: null }] })
      .mockResolvedValueOnce({ rows: [{ id: 'pkg-2025', status: 'AVAILABLE', coveredCalendarYears: [2025], coveredSpecialSituations: [], canonicalSha256: 'a'.repeat(64) }] })
      .mockResolvedValueOnce({ rows: [] });
    const service = new PlanoReferencialService({ instancia: {} } as never);
    await expect(service.publicar({ tenantId: 'tenant-1', usuarioId: 'user-1' }, 'company-1', 'mapping-1', 1, 'corr-1'))
      .rejects.toMatchObject({ codigo: 'REFERENCE_PACKAGE_NOT_APPLICABLE' });
    expect(mocks.query).toHaveBeenCalledTimes(4);
    expect(mocks.query.mock.calls[3]?.[0]).toContain('PUBLISH_DENIED');
  });

  it('publica com cobertura integral, hash canônico e versão monotônica', async () => {
    mocks.query
      .mockResolvedValueOnce({ rows: [{ id: 'company-1' }] })
      .mockResolvedValueOnce({ rows: [{ id: 'mapping-1', packageId: 'pkg-2025', packageSha256: 'a'.repeat(64), calendarYear: 2025,
        taxRegime: 'LUCRO_PRESUMIDO', specialSituation: null, revision: 1, status: 'DRAFT', discardedAt: null }] })
      .mockResolvedValueOnce({ rows: [{ id: 'pkg-2025', authority: 'RFB', sourceDocument: 'ECF leiaute 12', sourceUrl: 'https://example.test',
        layout: '12', revision: '2026-09-07', coveredCalendarYears: [2025], coveredSpecialSituations: [], downloadedAt: new Date(),
        sourceSha256: 'b'.repeat(64), canonicalSha256: 'a'.repeat(64), status: 'AVAILABLE' }] })
      .mockResolvedValueOnce({ rows: [{ id: 'account-1', active: true, analytical: true, complete: true, accountClass: 'ASSET' }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ packageId: 'pkg-2025', code: '1.01', active: true, sourceNature: '1' }] })
      .mockResolvedValueOnce({ rows: [{ accountId: 'account-1', centerId: null, kind: 'MAPPED', referenceCode: '1.01', reason: null, authorId: 'user-1', reviewedBy: null }] })
      .mockResolvedValueOnce({ rows: [{ canonicalSha256: 'a'.repeat(64) }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ version: 1 }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] });
    const service = new PlanoReferencialService({ instancia: {} } as never);
    const result = await service.publicar({ tenantId: 'tenant-1', usuarioId: 'user-1' }, 'company-1', 'mapping-1', 1, 'corr-1');
    expect(result).toMatchObject({ mappingId: 'mapping-1', version: 1, revision: 2, status: 'PUBLISHED' });
    expect(result.canonicalSha256).toMatch(/^[0-9a-f]{64}$/u);
    expect(mocks.query.mock.calls[10]?.[0]).toContain("status='SUPERSEDED'");
    expect(mocks.query.mock.calls[11]?.[0]).toContain("status='PUBLISHED'");
  });
});
