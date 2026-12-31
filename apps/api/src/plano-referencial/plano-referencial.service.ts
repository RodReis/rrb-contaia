import { createHash } from 'node:crypto';
import { avaliarAplicabilidadeReferencial, CODIGOS_DE_ERRO, ErroDeDominio, hashMapeamentoReferencial, naturezaReferencialDaClasse, validarPublicacaoReferencial, type DecisaoReferencial, type PacoteReferencial, type RegimeReferencial } from '@contaia/domain';
import { comContextoHumano } from '@contaia/db';
import { lerCsv } from '@contaia/shared';
import { Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { PoolDoBanco } from '../banco/pool.provider';

type Ator = Readonly<{ tenantId: string; usuarioId: string }>;
type ReferencePeriod = Readonly<{
  periodStart?: string | null | undefined; periodEnd?: string | null | undefined; eventDate?: string | null | undefined;
}>;
type ReferenceFilters = ReferencePeriod & Readonly<{
  accountSearch?: string | undefined; accountClass?: string | undefined;
  coverage?: string | undefined; centerCode?: string | undefined; offset?: number | undefined;
}>;
type LinhaPacote = Readonly<{
  id: string; authority: string; sourceDocument: string; sourceUrl: string; layout: string; revision: string;
  coveredCalendarYears: number[]; coveredSpecialSituations: PacoteReferencial['specialSituations']; downloadedAt: Date;
  sourceSha256: string; canonicalSha256: string; status: PacoteReferencial['status'];
}>;
type DecisaoEntrada = Readonly<{ accountCode: string; centerCode: string | null; kind: 'MAPPED' | 'NOT_APPLICABLE'; referenceCode: string | null; reason: string | null }>;
type ErroCsv = Readonly<{ line: number | null; code: string; message: string }>;
const hash = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex');

@Injectable()
export class PlanoReferencialService {
  constructor(private readonly pool: PoolDoBanco) {}

  private contexto<T>(ator: Ator, executar: (cliente: PoolClient) => Promise<T>): Promise<T> {
    return comContextoHumano(this.pool.instancia, ator, executar);
  }

  private mutationContext<T>(ator: Ator, companyId: string, execute: (client: PoolClient) => Promise<T>): Promise<T> {
    return this.contexto(ator, async (client) => {
      // Mesma trava e mesma ordem da F39: impede drift do catálogo entre rechecagem e gravação.
      const { rows } = await client.query('select id from app.empresa where id=$1 for update', [companyId]);
      if (rows[0] === undefined) throw new ErroDeDominio(CODIGOS_DE_ERRO.EMPRESA_NAO_ENCONTRADA, 'Empresa não encontrada.');
      return execute(client);
    });
  }

  private async pacotes(cliente: PoolClient): Promise<LinhaPacote[]> {
    const { rows } = await cliente.query<LinhaPacote>(`select id,authority,"source_document" as "sourceDocument",source_url as "sourceUrl",
      layout,revision,covered_calendar_years as "coveredCalendarYears",covered_special_situations as "coveredSpecialSituations",
      downloaded_at as "downloadedAt",source_sha256 as "sourceSha256",canonical_sha256 as "canonicalSha256",status
      from app.list_reference_accounting_packages()`);
    return rows;
  }

  consultar(ator: Ator, empresaId: string, calendarYear: number, taxRegime: RegimeReferencial,
    specialSituation: string | null, period: ReferenceFilters = {}) {
    return this.contexto(ator, async (cliente) => {
      const packages = await this.pacotes(cliente);
      const applicability = avaliarAplicabilidadeReferencial({
        regime: taxRegime, year: calendarYear, situation: specialSituation, ...period,
        packages: packages.map(({ id, status, coveredCalendarYears, coveredSpecialSituations }) => ({
          id, status, calendarYears: coveredCalendarYears,
          specialSituations: coveredSpecialSituations,
        })),
      });
      // O SELECT de catálogo é global e somente leitura. Esta consulta separada aplica empresa e carteira via RLS.
      const { rows: companies } = await cliente.query<{ id: string; name: string; cnpj: string }>(
        `select e.id,e.nome_fantasia as name,e.cnpj from app.empresa e where e.id=$1`, [empresaId]);
      if (companies[0] === undefined) throw new ErroDeDominio(CODIGOS_DE_ERRO.EMPRESA_NAO_ENCONTRADA, 'Empresa não encontrada.');
      const { rows: mappings } = await cliente.query(`select id,calendar_year as "calendarYear",tax_regime as "taxRegime",
        special_situation as "specialSituation",period_start::text as "periodStart",period_end::text as "periodEnd",
        event_date::text as "eventDate",package_id as "packageId",applicability,status,version,revision,
        canonical_sha256 as "canonicalSha256",created_at as "createdAt",published_at as "publishedAt",
        discarded_at as "discardedAt"
        from app.company_reference_mapping where company_id=$1 and calendar_year=$2
          order by version desc nulls first,created_at desc`,
      [empresaId, calendarYear]);
      const draft = mappings.find((item: { status: string; discardedAt: Date | null;
        taxRegime: string; specialSituation: string | null; periodStart: string | null;
        periodEnd: string | null; eventDate: string | null }) =>
        item.status === 'DRAFT' && item.discardedAt === null && item.taxRegime === taxRegime
        && item.specialSituation === specialSituation && item.periodStart === (period.periodStart ?? null)
        && item.periodEnd === (period.periodEnd ?? null) && item.eventDate === (period.eventDate ?? null)) as { id: string } | undefined;
      const offset = period.offset ?? 0;
      const { rows: accounts } = await cliente.query(`select a.id,a.codigo as code,a.nome as name,a.natureza as nature,
        a.conta_pai as "parentCode",a.classe_contabil as "accountClass",a.politica_centro_custo as "costCenterPolicy",
        (a.classe_contabil is not null and a.politica_centro_custo is not null) as complete
        from app.conta_contabil a
        left join app.company_reference_mapping_entry b on b.mapping_id=$2 and b.account_id=a.id and b.center_id is null and b.active
        where a.empresa_id=$1 and a.tipo='analitica' and not a.arquivada
          and ($3::text is null or a.codigo ilike '%'||$3||'%' or a.nome ilike '%'||$3||'%')
          and ($4::text is null or a.classe_contabil=$4)
          and ($5::text is null or ($5='PENDING' and b.id is null) or b.kind=$5)
          and ($6::text is null or exists (
            select 1 from app.company_reference_mapping_entry x join app.centro_custo c on c.id=x.center_id
            where x.mapping_id=$2 and x.account_id=a.id and x.active and c.codigo=$6
          ))
        order by a.codigo limit 101 offset $7`,
      [empresaId, draft?.id ?? null, period.accountSearch || null, period.accountClass ?? null,
        period.coverage ?? null, period.centerCode ?? null, offset]);
      const { rows: centers } = await cliente.query(`select id,codigo as code,nome as name
        from app.centro_custo where empresa_id=$1 and tipo='analitica' and not arquivada order by codigo`, [empresaId]);
      const selectedPackageId = applicability.packageId;
      const referenceAccounts = selectedPackageId === null ? [] : (await cliente.query(`select code,description,source_nature as "sourceNature",
        parent_code as "parentCode",valid_from as "validFrom",valid_to as "validTo",status
        from app.list_reference_accounting_accounts($1) where status='ACTIVE' and account_type='A'
          and (valid_from is null or valid_from<=coalesce($3::date,make_date($2,12,31)))
          and (valid_to is null or valid_to>=coalesce($4::date,make_date($2,1,1))) order by code`,
      [selectedPackageId, calendarYear, period.periodEnd ?? null, period.periodStart ?? null])).rows;
      const decisions = draft === undefined ? [] : (await cliente.query(`select a.codigo as "accountCode",c.codigo as "centerCode",e.kind,
        e.reference_code as "referenceCode",e.reason from app.company_reference_mapping_entry e
        join app.conta_contabil a on a.id=e.account_id left join app.centro_custo c on c.id=e.center_id
        where e.mapping_id=$1 and e.active order by a.codigo,c.codigo`, [draft.id])).rows;
      const { rows: counts } = await cliente.query<{ count: number }>(`select count(*)::integer as count
        from app.conta_contabil where empresa_id=$1 and tipo='analitica' and not arquivada`, [empresaId]);
      return {
        company: companies[0], calendarYear, taxRegime, specialSituation,
        periodStart: period.periodStart ?? null, periodEnd: period.periodEnd ?? null, eventDate: period.eventDate ?? null,
        applicability: applicability.status,
        selectedPackageId: applicability.packageId,
        selectedDraftId: draft?.id ?? null,
        mappings,
        eligibleAccounts: accounts.slice(0, 100),
        eligibleCount: counts[0]?.count ?? 0,
        page: { offset, hasNext: accounts.length > 100 },
        eligibleCenters: centers,
        referenceAccounts,
        draftDecisions: decisions,
        packages: packages.map(({ id, authority, sourceDocument, sourceUrl, layout, revision, coveredCalendarYears,
          coveredSpecialSituations, downloadedAt, sourceSha256, canonicalSha256, status }) => ({
          id, authority, sourceDocument, sourceUrl, layout, revision, coveredCalendarYears, coveredSpecialSituations,
          downloadedAt, sourceSha256, canonicalSha256, status,
        })),
      };
    });
  }

  consultarVersao(ator: Ator, companyId: string, mappingId: string) {
    return this.contexto(ator, async (cliente) => {
      const { rows: mappings } = await cliente.query(`select m.id,m.calendar_year as "calendarYear",
        m.tax_regime as "taxRegime",m.special_situation as "specialSituation",m.package_id as "packageId",
        m.period_start::text as "periodStart",m.period_end::text as "periodEnd",m.event_date::text as "eventDate",
        m.package_sha256 as "packageSha256",m.applicability,m.status,m.version,m.revision,
        m.canonical_sha256 as "canonicalSha256",m.created_at as "createdAt",m.published_at as "publishedAt",
        m.discarded_at as "discardedAt",
        p.authority,p.source_document as "sourceDocument",p.source_url as "sourceUrl",
        p.layout,p.revision as "packageRevision",p.source_sha256 as "sourceSha256",
        p.canonical_sha256 as "packageCanonicalSha256"
        from app.company_reference_mapping m join app.list_reference_accounting_packages() p on p.id=m.package_id
        where m.id=$1 and m.company_id=$2`, [mappingId, companyId]);
      const mapping = mappings[0];
      if (mapping === undefined) throw new ErroDeDominio(CODIGOS_DE_ERRO.REFERENCE_MAPPING_NOT_FOUND, 'Versão referencial não encontrada.');
      const { rows: decisions } = await cliente.query(`select a.codigo as "accountCode",
        coalesce(s.center_code,c.codigo) as "centerCode",e.kind,e.reference_code as "referenceCode",
        e.reason,e.author_id as "authorId",e.reviewed_by as "reviewedBy"
        from app.company_reference_mapping_entry e
        join app.conta_contabil a on a.id=e.account_id
        left join app.centro_custo c on c.id=e.center_id
        left join app.company_reference_mapping_center_snapshot s on s.mapping_id=e.mapping_id and s.center_id=e.center_id
        where e.mapping_id=$1 and e.active order by a.codigo,coalesce(s.center_code,c.codigo) nulls first`, [mappingId]);
      const { rows: events } = await cliente.query(`select action,result,details,correlation_id as "correlationId",
        occurred_at as "occurredAt" from app.company_reference_mapping_event where mapping_id=$1
        order by occurred_at,id`, [mappingId]);
      return { mapping, decisions, events };
    });
  }

  descartar(ator: Ator, companyId: string, mappingId: string, expectedRevision: number, correlationId: string) {
    return this.mutationContext(ator, companyId, async (cliente) => {
      const { rows } = await cliente.query<{ revision: number; status: string; discardedAt: Date | null }>(
        `select revision,status,discarded_at as "discardedAt" from app.company_reference_mapping
         where id=$1 and company_id=$2 for update`, [mappingId, companyId]);
      const mapping = rows[0];
      if (mapping === undefined) throw new ErroDeDominio(CODIGOS_DE_ERRO.REFERENCE_MAPPING_NOT_FOUND, 'Rascunho referencial não encontrado.');
      if (mapping.status !== 'DRAFT' || mapping.discardedAt !== null || mapping.revision !== expectedRevision) {
        throw new ErroDeDominio(CODIGOS_DE_ERRO.REFERENCE_MAPPING_VERSION_CONFLICT, 'O rascunho mudou; atualize antes de descartá-lo.');
      }
      await cliente.query(`update app.company_reference_mapping set discarded_at=now(),revision=revision+1 where id=$1`, [mappingId]);
      await cliente.query(`insert into app.company_reference_mapping_event
        (tenant_id,company_id,mapping_id,actor_id,action,result,details,correlation_id)
        values($1,$2,$3,$4,'DRAFT_DISCARDED','SUCESSO',$5::jsonb,$6)`,
      [ator.tenantId, companyId, mappingId, ator.usuarioId, JSON.stringify({ revision: expectedRevision + 1 }), correlationId]);
      return { mappingId, revision: expectedRevision + 1, discarded: true };
    });
  }

  criarRascunho(ator: Ator, companyId: string, input: Readonly<{
    calendarYear: number; taxRegime: RegimeReferencial; specialSituation: string | null; packageId: string;
    periodStart?: string | null | undefined; periodEnd?: string | null | undefined; eventDate?: string | null | undefined;
  }>, correlationId: string) {
    return this.contexto(ator, async (cliente) => {
      const { rows: companies } = await cliente.query(`select id from app.empresa where id=$1 for update`, [companyId]);
      if (companies[0] === undefined) throw new ErroDeDominio(CODIGOS_DE_ERRO.EMPRESA_NAO_ENCONTRADA, 'Empresa não encontrada.');
      const packages = await this.pacotes(cliente);
      const selected = packages.find((item) => item.id === input.packageId);
      if (selected === undefined) throw new ErroDeDominio(CODIGOS_DE_ERRO.REFERENCE_PACKAGE_NOT_FOUND, 'Pacote referencial não encontrado.');
      if (selected.status === 'REVOKED') throw new ErroDeDominio(CODIGOS_DE_ERRO.REFERENCE_PACKAGE_REVOKED, 'Pacote referencial revogado.');
      const applicability = avaliarAplicabilidadeReferencial({
        regime: input.taxRegime, year: input.calendarYear, situation: input.specialSituation,
        periodStart: input.periodStart, periodEnd: input.periodEnd, eventDate: input.eventDate,
        packages: packages.map(({ id, status, coveredCalendarYears, coveredSpecialSituations }) => ({
          id, status, calendarYears: coveredCalendarYears, specialSituations: coveredSpecialSituations,
        })),
      });
      if (applicability.status === 'INDETERMINATE') {
        throw new ErroDeDominio(CODIGOS_DE_ERRO.REFERENCE_MAPPING_INDETERMINATE, 'Não há pacote oficial aplicável e disponível.');
      }
      if (applicability.packageId !== input.packageId) {
        throw new ErroDeDominio(CODIGOS_DE_ERRO.REFERENCE_PACKAGE_NOT_APPLICABLE, 'O pacote não cobre esta configuração.');
      }
      const { rows } = await cliente.query<{ id: string; revision: number }>(`insert into app.company_reference_mapping
        (tenant_id,company_id,calendar_year,tax_regime,special_situation,package_id,applicability,status,package_sha256,created_by,correlation_id,
         period_start,period_end,event_date)
        values($1,$2,$3,$4,$5,$6,$7,'DRAFT',$8,$9,$10,$11,$12,$13) returning id,revision`,
      [ator.tenantId, companyId, input.calendarYear, input.taxRegime, input.specialSituation, input.packageId,
        applicability.status, selected.canonicalSha256, ator.usuarioId, correlationId,
        input.periodStart ?? null, input.periodEnd ?? null, input.eventDate ?? null]);
      const mapping = rows[0];
      if (mapping === undefined) throw new Error('REFERENCE_MAPPING_DRAFT_INSERT_FAILED');
      await cliente.query(`insert into app.company_reference_mapping_event
        (tenant_id,company_id,mapping_id,actor_id,action,result,details,correlation_id)
        values($1,$2,$3,$4,'DRAFT_CREATED','SUCESSO',$5::jsonb,$6)`,
      [ator.tenantId, companyId, mapping.id, ator.usuarioId, JSON.stringify({ calendarYear: input.calendarYear, packageId: input.packageId }), correlationId]);
      return { mappingId: mapping.id, revision: mapping.revision, status: 'DRAFT' as const };
    });
  }

  atualizarDecisoes(ator: Ator, companyId: string, mappingId: string, expectedRevision: number,
    entradas: readonly DecisaoEntrada[], correlationId: string) {
    return this.mutationContext(ator, companyId, (cliente) => this.atualizarDecisoesDentro(cliente, ator, companyId, mappingId,
      expectedRevision, entradas, correlationId, false));
  }

  private async atualizarDecisoesDentro(cliente: PoolClient, ator: Ator, companyId: string, mappingId: string,
    expectedRevision: number, entradas: readonly DecisaoEntrada[], correlationId: string, apenasValidar: boolean) {
      const { rows: mappings } = await cliente.query<{ id: string; packageId: string; revision: number; status: string; discardedAt: Date | null }>(
        `select id,package_id as "packageId",revision,status,discarded_at as "discardedAt" from app.company_reference_mapping
         where id=$1 and company_id=$2 for update`, [mappingId, companyId]);
      const mapping = mappings[0];
      if (mapping === undefined) throw new ErroDeDominio(CODIGOS_DE_ERRO.REFERENCE_MAPPING_NOT_FOUND, 'Rascunho referencial não encontrado.');
      if (mapping.status !== 'DRAFT' || mapping.discardedAt !== null || mapping.revision !== expectedRevision) {
        throw new ErroDeDominio(CODIGOS_DE_ERRO.REFERENCE_MAPPING_VERSION_CONFLICT, 'O rascunho mudou; atualize antes de salvar.');
      }
      const { rows: accounts } = await cliente.query<{ id: string; code: string; accountClass: string | null; eligible: boolean; complete: boolean }>(
        `select id,codigo as code,classe_contabil as "accountClass",(tipo='analitica' and not arquivada) as eligible,
          (tipo='analitica' and not arquivada and classe_contabil is not null and politica_centro_custo is not null) as complete
         from app.conta_contabil where empresa_id=$1`, [companyId]);
      const { rows: centers } = await cliente.query<{ id: string; code: string; eligible: boolean }>(
        `select id,codigo as code,(tipo='analitica' and not arquivada) as eligible from app.centro_custo where empresa_id=$1`, [companyId]);
      const { rows: references } = await cliente.query<{ code: string; sourceNature: string; status: string; accountType: string; valid: boolean }>(
        `select r.code,r.source_nature as "sourceNature",r.status,r.account_type as "accountType",
          (r.valid_from is null or r.valid_from<=coalesce(m.period_end,make_date(m.calendar_year,12,31)))
          and (r.valid_to is null or r.valid_to>=coalesce(m.period_start,make_date(m.calendar_year,1,1))) as valid
         from app.list_reference_accounting_accounts($1) r
         cross join app.company_reference_mapping m where m.id=$2`, [mapping.packageId, mappingId]);
      const accountsByCode = new Map(accounts.map((item) => [item.code, item]));
      const centersByCode = new Map(centers.map((item) => [item.code, item]));
      const referencesByCode = new Map(references.map((item) => [item.code, item]));
      const seen = new Set<string>();
      const decisions: DecisaoReferencial[] = [];
      for (const item of entradas) {
        const pair = `${item.accountCode}\u0000${item.centerCode ?? ''}`;
        if (seen.has(pair)) throw new ErroDeDominio(CODIGOS_DE_ERRO.REFERENCE_MAPPING_DUPLICATE_PAIR, 'Há mais de uma decisão para a mesma conta e centro.');
        seen.add(pair);
        const account = accountsByCode.get(item.accountCode);
        if (account === undefined || !account.eligible || !account.complete) {
          throw new ErroDeDominio(account?.eligible === true ? CODIGOS_DE_ERRO.REFERENCE_MAPPING_ACCOUNT_INCOMPLETE : CODIGOS_DE_ERRO.REFERENCE_MAPPING_ACCOUNT_INELIGIBLE, 'A conta não está elegível para o mapeamento.');
        }
        const center = item.centerCode === null ? null : centersByCode.get(item.centerCode);
        if (item.centerCode !== null && center?.eligible !== true) {
          throw new ErroDeDominio(CODIGOS_DE_ERRO.REFERENCE_MAPPING_COST_CENTER_INELIGIBLE, 'O centro não está ativo e analítico.');
        }
        if (item.kind === 'NOT_APPLICABLE') {
          if (item.referenceCode !== null) throw new ErroDeDominio(CODIGOS_DE_ERRO.REFERENCE_MAPPING_NOT_APPLICABLE_HAS_REFERENCE, 'Decisão não aplicável não pode indicar conta referencial.');
          if (item.reason === null || item.reason.trim() === '') throw new ErroDeDominio(CODIGOS_DE_ERRO.REFERENCE_MAPPING_NOT_APPLICABLE_REVIEW_REQUIRED, 'Informe justificativa para a decisão não aplicável.');
        } else {
          if (item.reason !== null || item.referenceCode === null) throw new ErroDeDominio(CODIGOS_DE_ERRO.REFERENCE_MAPPING_INVALID_DECISION, 'A decisão mapeada exige somente um código referencial.');
          const reference = referencesByCode.get(item.referenceCode);
          if (reference === undefined || reference.status !== 'ACTIVE' || reference.accountType === 'S' || reference.valid === false) throw new ErroDeDominio(CODIGOS_DE_ERRO.REFERENCE_ACCOUNT_NOT_FOUND, 'Conta referencial inexistente ou inativa no pacote.');
          const nature = naturezaReferencialDaClasse(account.accountClass);
          if (nature === null || nature !== reference.sourceNature) throw new ErroDeDominio(CODIGOS_DE_ERRO.REFERENCE_ACCOUNT_NATURE_MISMATCH, 'A natureza da conta não é compatível com a referência.');
        }
        decisions.push({ accountId: account.id, centerId: center?.id ?? null, kind: item.kind,
          referenceCode: item.referenceCode, reason: item.reason, authorId: ator.usuarioId,
          reviewedBy: item.kind === 'NOT_APPLICABLE' ? ator.usuarioId : null });
      }
      if (apenasValidar) return { mappingId, revision: expectedRevision, decisions: decisions.length, status: 'DRAFT' as const };
      await cliente.query(`update app.company_reference_mapping_entry set active=false where mapping_id=$1 and active`, [mappingId]);
      for (const decision of decisions) {
        await cliente.query(`insert into app.company_reference_mapping_entry
          (tenant_id,company_id,mapping_id,account_id,center_id,kind,reference_package_id,reference_code,reason,author_id,reviewed_by)
          values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`, [ator.tenantId, companyId, mappingId, decision.accountId,
          decision.centerId, decision.kind, decision.kind === 'MAPPED' ? mapping.packageId : null, decision.referenceCode,
          decision.reason, ator.usuarioId, decision.reviewedBy]);
      }
      const revision = expectedRevision + 1;
      await cliente.query(`update app.company_reference_mapping set revision=$2 where id=$1`, [mappingId, revision]);
      await cliente.query(`insert into app.company_reference_mapping_event(tenant_id,company_id,mapping_id,actor_id,action,result,details,correlation_id)
        values($1,$2,$3,$4,'DRAFT_DECISIONS_UPDATED','SUCESSO',$5::jsonb,$6)`,
      [ator.tenantId, companyId, mappingId, ator.usuarioId, JSON.stringify({ count: decisions.length, revision }), correlationId]);
      return { mappingId, revision, decisions: decisions.length, status: 'DRAFT' as const };
  }

  private async fingerprintCsv(cliente: PoolClient, companyId: string, packageId: string) {
    const accounts = await cliente.query(`select id,codigo,classe_contabil,politica_centro_custo,tipo,arquivada
      from app.conta_contabil where empresa_id=$1 order by codigo,id`, [companyId]);
    const centers = await cliente.query(`select id,codigo,tipo,arquivada from app.centro_custo
      where empresa_id=$1 order by codigo,id`, [companyId]);
    const references = await cliente.query(`select code,source_nature,account_type,status,valid_from,valid_to
      from app.list_reference_accounting_accounts($1) order by code`, [packageId]);
    const sourcePackage = (await this.pacotes(cliente)).find((item) => item.id === packageId);
    if (sourcePackage?.status !== 'AVAILABLE') throw new ErroDeDominio(CODIGOS_DE_ERRO.REFERENCE_PACKAGE_REVOKED,
      'O pacote não está disponível para importação.');
    return hash({ accounts: accounts.rows, centers: centers.rows, references: references.rows,
      packageHash: sourcePackage.canonicalSha256 });
  }

  private async estadoCsv(cliente: PoolClient, companyId: string, mappingId: string) {
    const { rows } = await cliente.query<DecisaoEntrada>(`select a.codigo as "accountCode",c.codigo as "centerCode",
      e.kind,e.reference_code as "referenceCode",e.reason
      from app.company_reference_mapping_entry e join app.conta_contabil a on a.id=e.account_id
      left join app.centro_custo c on c.id=e.center_id
      where e.mapping_id=$1 and e.company_id=$2 and e.active order by a.codigo,c.codigo`, [mappingId, companyId]);
    return rows;
  }

  private combinarCsv(anteriores: readonly DecisaoEntrada[], novas: readonly DecisaoEntrada[]) {
    const key = (item: DecisaoEntrada) => `${item.accountCode}\u0000${item.centerCode ?? ''}`;
    const merged = new Map(anteriores.map((item) => [key(item), item]));
    let created = 0; let changed = 0; let unchanged = 0;
    for (const item of novas) {
      const old = merged.get(key(item));
      if (old === undefined) created++;
      else if (old.kind === item.kind && old.referenceCode === item.referenceCode && old.reason === item.reason) unchanged++;
      else changed++;
      merged.set(key(item), item);
    }
    return { decisions: [...merged.values()], created, changed, unchanged };
  }

  previsualizarCsv(ator: Ator, companyId: string, mappingId: string, expectedRevision: number,
    bytes: Uint8Array, correlationId: string) {
    return this.mutationContext(ator, companyId, async (cliente) => {
      const mapping = (await cliente.query<{ packageId: string; calendarYear: number; periodStart: string | null;
        periodEnd: string | null; revision: number; status: string; discardedAt: Date | null }>(
        `select package_id as "packageId",calendar_year as "calendarYear",period_start::text as "periodStart",
         period_end::text as "periodEnd",revision,status,discarded_at as "discardedAt"
         from app.company_reference_mapping where id=$1 and company_id=$2 for update`, [mappingId, companyId])).rows[0];
      if (mapping === undefined) throw new ErroDeDominio(CODIGOS_DE_ERRO.REFERENCE_MAPPING_NOT_FOUND, 'Rascunho não encontrado.');
      if (mapping.status !== 'DRAFT' || mapping.discardedAt !== null || mapping.revision !== expectedRevision) {
        throw new ErroDeDominio(CODIGOS_DE_ERRO.REFERENCE_MAPPING_VERSION_CONFLICT, 'O rascunho mudou; atualize antes da prévia.');
      }
      const fileHash = createHash('sha256').update(bytes).digest('hex');
      const errors: ErroCsv[] = [];
      const rows: DecisaoEntrada[] = [];
      const parsed: { line: number; item: DecisaoEntrada }[] = [];
      let lineCount = 0;
      try {
        const csv = lerCsv(bytes);
        const expected = ['codigo_conta', 'codigo_centro_custo', 'decisao', 'codigo_referencial', 'justificativa'];
        lineCount = csv.registros.length;
        if (csv.cabecalho.length !== expected.length || expected.some((column, index) => csv.cabecalho[index] !== column)) {
          errors.push({ line: 1, code: 'CSV_HEADER_INVALID', message: `Cabeçalho obrigatório: ${expected.join(';')}.` });
        } else {
          const seen = new Set<string>();
          for (const row of csv.registros) {
            const [accountCode = '', centerText = '', kind = '', referenceText = '', reasonText = ''] = row.celulas.map((cell) => cell.trim());
            const centerCode = centerText || null;
            const pair = `${accountCode}\u0000${centerCode ?? ''}`;
            if (row.camposAMais || !accountCode || (kind !== 'MAPPED' && kind !== 'NOT_APPLICABLE')
              || (kind === 'MAPPED' && (!referenceText || reasonText !== ''))
              || (kind === 'NOT_APPLICABLE' && (referenceText !== '' || !reasonText))) {
              errors.push({ line: row.numeroDaLinha, code: 'REFERENCE_MAPPING_CSV_INVALID', message: 'Linha sem conta, decisão ou campos compatíveis.' });
            } else if (seen.has(pair)) {
              errors.push({ line: row.numeroDaLinha, code: 'REFERENCE_MAPPING_DUPLICATE_PAIR', message: 'Conta e centro duplicados no arquivo.' });
            } else {
              seen.add(pair);
              const item: DecisaoEntrada = { accountCode, centerCode,
                kind: kind === 'MAPPED' ? 'MAPPED' : 'NOT_APPLICABLE',
                referenceCode: referenceText || null, reason: reasonText || null };
              rows.push(item);
              parsed.push({ line: row.numeroDaLinha, item });
            }
          }
        }
      } catch (cause) {
        if (!(cause instanceof ErroDeDominio)) throw cause;
        errors.push({ line: null, code: cause.codigo, message: cause.message });
      }
      const current = await this.estadoCsv(cliente, companyId, mappingId);
      const merged = this.combinarCsv(current, rows);
      const fingerprint = await this.fingerprintCsv(cliente, companyId, mapping.packageId);
      if (parsed.length > 0) {
        const { rows: accounts } = await cliente.query<{ code: string; accountClass: string | null; eligible: boolean; complete: boolean }>(
          `select codigo as code,classe_contabil as "accountClass",
            (tipo='analitica' and not arquivada) as eligible,
            (classe_contabil is not null and politica_centro_custo is not null) as complete
            from app.conta_contabil where empresa_id=$1`, [companyId]);
        const { rows: centers } = await cliente.query<{ code: string; eligible: boolean }>(
          `select codigo as code,(tipo='analitica' and not arquivada) as eligible
            from app.centro_custo where empresa_id=$1`, [companyId]);
        const { rows: references } = await cliente.query<{ code: string; sourceNature: string; active: boolean }>(
          `select code,source_nature as "sourceNature",
            (status='ACTIVE' and account_type='A' and (valid_from is null or valid_from<=coalesce($3::date,make_date($2,12,31)))
              and (valid_to is null or valid_to>=coalesce($4::date,make_date($2,1,1)))) as active
            from app.list_reference_accounting_accounts($1)`,
          [mapping.packageId, mapping.calendarYear, mapping.periodEnd ?? null, mapping.periodStart ?? null]);
        const accountByCode = new Map(accounts.map((item) => [item.code, item]));
        const centerByCode = new Map(centers.map((item) => [item.code, item]));
        const referenceByCode = new Map(references.map((item) => [item.code, item]));
        for (const { line, item } of parsed) {
          const account = accountByCode.get(item.accountCode);
          if (account?.eligible !== true || !account.complete) errors.push({ line,
            code: account?.eligible === true ? 'REFERENCE_MAPPING_ACCOUNT_INCOMPLETE' : 'REFERENCE_MAPPING_ACCOUNT_INELIGIBLE',
            message: `Conta ${item.accountCode} inexistente, arquivada, sintética ou incompleta.` });
          if (item.centerCode !== null && centerByCode.get(item.centerCode)?.eligible !== true) errors.push({ line,
            code: 'REFERENCE_MAPPING_COST_CENTER_INELIGIBLE', message: `Centro ${item.centerCode} inexistente, arquivado ou sintético.` });
          if (item.kind === 'MAPPED') {
            const reference = referenceByCode.get(item.referenceCode ?? '');
            if (reference?.active !== true) errors.push({ line, code: 'REFERENCE_ACCOUNT_NOT_FOUND',
              message: `Referência ${item.referenceCode ?? ''} inexistente, inativa ou fora da vigência.` });
            else if (account !== undefined && naturezaReferencialDaClasse(account.accountClass) !== reference.sourceNature) {
              errors.push({ line, code: 'REFERENCE_ACCOUNT_NATURE_MISMATCH',
                message: `Natureza da conta ${item.accountCode} incompatível com a referência ${item.referenceCode ?? ''}.` });
            }
          }
        }
      }
      if (errors.length === 0) {
        try {
          await this.atualizarDecisoesDentro(cliente, ator, companyId, mappingId, expectedRevision,
            merged.decisions, correlationId, true);
        } catch (cause) {
          if (!(cause instanceof ErroDeDominio)) throw cause;
          errors.push({ line: null, code: cause.codigo, message: cause.message });
        }
      }
      const base = new Map(merged.decisions.filter((item) => item.centerCode === null).map((item) => [item.accountCode, item]));
      const eligible = (await cliente.query<{ code: string }>(`select codigo as code from app.conta_contabil
        where empresa_id=$1 and tipo='analitica' and not arquivada order by codigo`, [companyId])).rows;
      const mapped = eligible.filter((item) => base.get(item.code)?.kind === 'MAPPED').length;
      const notApplicable = eligible.filter((item) => base.get(item.code)?.kind === 'NOT_APPLICABLE').length;
      const coverage = { total: eligible.length, mapped, notApplicable,
        pending: eligible.length - mapped - notApplicable,
        exceptions: merged.decisions.filter((item) => item.centerCode !== null).length };
      const status = errors.length === 0 ? 'PREVIEW' : 'REJECTED';
      const summary = { lineCount, created: merged.created, changed: merged.changed, unchanged: merged.unchanged,
        coverage, errors, fingerprint };
      const preview = (await cliente.query<{ id: string }>(`insert into app.company_reference_mapping_import
        (tenant_id,company_id,mapping_id,file_sha256,expected_revision,status,summary,rows,actor_id,correlation_id)
        values($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9,$10) returning id`,
      [ator.tenantId, companyId, mappingId, fileHash, expectedRevision, status,
        JSON.stringify(summary), JSON.stringify(rows), ator.usuarioId, correlationId])).rows[0];
      if (preview === undefined) throw new Error('REFERENCE_CSV_PREVIEW_INSERT_FAILED');
      await cliente.query(`insert into app.company_reference_mapping_event
        (tenant_id,company_id,mapping_id,actor_id,action,result,details,correlation_id)
        values($1,$2,$3,$4,'CSV_PREVIEWED',$5,$6::jsonb,$7)`,
      [ator.tenantId, companyId, mappingId, ator.usuarioId, errors.length ? 'RECUSADO' : 'SUCESSO',
        JSON.stringify({ previewId: preview.id, fileHash, status, lineCount, errors: errors.length }), correlationId]);
      return { previewId: preview.id, fileHash, expectedRevision, status, ...summary };
    });
  }

  confirmarCsv(ator: Ator, companyId: string, mappingId: string, previewId: string,
    fileHash: string, expectedRevision: number, correlationId: string) {
    return this.mutationContext(ator, companyId, async (cliente) => {
      const preview = (await cliente.query<{ fileHash: string; expectedRevision: number; status: string;
        summary: { fingerprint: string; created: number; changed: number; unchanged: number; coverage: unknown };
        rows: DecisaoEntrada[] }>(`select file_sha256 as "fileHash",expected_revision as "expectedRevision",status,summary,rows
        from app.company_reference_mapping_import where id=$1 and mapping_id=$2 and company_id=$3 for update`,
      [previewId, mappingId, companyId])).rows[0];
      if (preview === undefined || preview.fileHash.trim() !== fileHash || preview.expectedRevision !== expectedRevision) {
        throw new ErroDeDominio(CODIGOS_DE_ERRO.REFERENCE_MAPPING_VERSION_CONFLICT, 'Prévia ou arquivo divergente.');
      }
      const response = { mappingId, revision: expectedRevision + 1, previewId, fileHash,
        created: preview.summary.created, changed: preview.summary.changed,
        unchanged: preview.summary.unchanged, coverage: preview.summary.coverage };
      if (preview.status === 'APPLIED') return response;
      if (preview.status !== 'PREVIEW') throw new ErroDeDominio(CODIGOS_DE_ERRO.REFERENCE_MAPPING_CSV_INVALID, 'A prévia contém erros.');
      const mapping = (await cliente.query<{ packageId: string; revision: number; status: string; discardedAt: Date | null }>(
        `select package_id as "packageId",revision,status,discarded_at as "discardedAt"
         from app.company_reference_mapping where id=$1 and company_id=$2 for update`, [mappingId, companyId])).rows[0];
      if (mapping === undefined || mapping.status !== 'DRAFT' || mapping.discardedAt !== null || mapping.revision !== expectedRevision) {
        throw new ErroDeDominio(CODIGOS_DE_ERRO.REFERENCE_MAPPING_VERSION_CONFLICT, 'Rascunho alterado desde a prévia.');
      }
      const fingerprint = await this.fingerprintCsv(cliente, companyId, mapping.packageId);
      if (fingerprint !== preview.summary.fingerprint) {
        throw new ErroDeDominio(CODIGOS_DE_ERRO.REFERENCE_MAPPING_VERSION_CONFLICT, 'Cadastros ou pacote mudaram desde a prévia.');
      }
      const current = await this.estadoCsv(cliente, companyId, mappingId);
      const merged = this.combinarCsv(current, preview.rows);
      await this.atualizarDecisoesDentro(cliente, ator, companyId, mappingId, expectedRevision,
        merged.decisions, correlationId, false);
      await cliente.query(`update app.company_reference_mapping_import set status='APPLIED' where id=$1`, [previewId]);
      await cliente.query(`insert into app.company_reference_mapping_event
        (tenant_id,company_id,mapping_id,actor_id,action,result,details,correlation_id)
        values($1,$2,$3,$4,'CSV_APPLIED','SUCESSO',$5::jsonb,$6)`,
      [ator.tenantId, companyId, mappingId, ator.usuarioId,
        JSON.stringify({ previewId, fileHash, count: preview.rows.length, revision: response.revision }), correlationId]);
      return response;
    });
  }

  private async diagnostico(cliente: PoolClient, companyId: string, mappingId: string,
    packageId: string, calendarYear: number, period: ReferencePeriod = {}) {
    const { rows: accountRows } = await cliente.query<{ id: string; code: string; active: boolean; analytical: boolean; complete: boolean; accountClass: string | null }>(
      `select id,codigo as code,not arquivada as active,tipo='analitica' as analytical,
        (classe_contabil is not null and politica_centro_custo is not null) as complete,
        classe_contabil as "accountClass" from app.conta_contabil where empresa_id=$1`, [companyId]);
    const { rows: centerRows } = await cliente.query<{ id: string; code: string; active: boolean; analytical: boolean }>(
      `select id,codigo as code,not arquivada as active,tipo='analitica' as analytical
        from app.centro_custo where empresa_id=$1`, [companyId]);
    const { rows: references } = await cliente.query<{ packageId: string; code: string; active: boolean; sourceNature: string }>(
      `select package_id as "packageId",code,
        (status='ACTIVE' and account_type='A' and source_nature in ('1','2','3','4')
          and (valid_from is null or valid_from<=coalesce($3::date,make_date($2,12,31)))
          and (valid_to is null or valid_to>=coalesce($4::date,make_date($2,1,1)))) as active,
        source_nature as "sourceNature" from app.list_reference_accounting_accounts($1)`,
      [packageId, calendarYear, period.periodEnd ?? null, period.periodStart ?? null]);
    const { rows: entryRows } = await cliente.query<{ accountId: string; centerId: string | null;
      kind: 'MAPPED' | 'NOT_APPLICABLE'; referenceCode: string | null; reason: string | null;
      authorId: string; reviewedBy: string | null }>(
      `select account_id as "accountId",center_id as "centerId",kind,reference_code as "referenceCode",
        reason,author_id as "authorId",reviewed_by as "reviewedBy"
        from app.company_reference_mapping_entry where mapping_id=$1 and active`, [mappingId]);
    const rawErrors = validarPublicacaoReferencial({ packageId, accounts: accountRows,
      costCenters: centerRows, decisions: entryRows,
      references: references.map((item) => ({ ...item, sourceNature: item.sourceNature as '1' | '2' | '3' | '4' })) });
    const accountCode = new Map(accountRows.map((item) => [item.id, item.code]));
    const centerCode = new Map(centerRows.map((item) => [item.id, item.code]));
    const errors = rawErrors.map((item) => ({ ...item, accountCode: accountCode.get(item.accountId) ?? null,
      centerCode: item.centerId === null ? null : centerCode.get(item.centerId) ?? null }));
    const eligible = accountRows.filter((item) => item.active && item.analytical);
    const base = new Map(entryRows.filter((item) => item.centerId === null).map((item) => [item.accountId, item]));
    const mapped = eligible.filter((item) => base.get(item.id)?.kind === 'MAPPED').length;
    const notApplicable = eligible.filter((item) => base.get(item.id)?.kind === 'NOT_APPLICABLE').length;
    return { accountRows, centerRows, entryRows, errors,
      coverage: { total: eligible.length, mapped, notApplicable, pending: eligible.length - mapped - notApplicable,
        exceptions: entryRows.filter((item) => item.centerId !== null).length, blockingErrors: errors.length } };
  }

  validar(ator: Ator, companyId: string, mappingId: string, expectedRevision: number, correlationId: string) {
    return this.mutationContext(ator, companyId, async (cliente) => {
      const mapping = (await cliente.query<{ packageId: string; packageSha256: string; calendarYear: number;
        taxRegime: RegimeReferencial; specialSituation: string | null; periodStart: string | null; periodEnd: string | null;
        eventDate: string | null; revision: number;
        status: string; discardedAt: Date | null }>(`select package_id as "packageId",package_sha256 as "packageSha256",
        calendar_year as "calendarYear",tax_regime as "taxRegime",special_situation as "specialSituation",
        period_start::text as "periodStart",period_end::text as "periodEnd",event_date::text as "eventDate",
        revision,status,discarded_at as "discardedAt" from app.company_reference_mapping
        where id=$1 and company_id=$2 for update`, [mappingId, companyId])).rows[0];
      if (mapping === undefined) throw new ErroDeDominio(CODIGOS_DE_ERRO.REFERENCE_MAPPING_NOT_FOUND, 'Rascunho não encontrado.');
      if (mapping.status !== 'DRAFT' || mapping.discardedAt !== null || mapping.revision !== expectedRevision) {
        throw new ErroDeDominio(CODIGOS_DE_ERRO.REFERENCE_MAPPING_VERSION_CONFLICT, 'Rascunho alterado desde a última consulta.');
      }
      const packages = await this.pacotes(cliente);
      const selected = packages.find((item) => item.id === mapping.packageId);
      const applicability = avaliarAplicabilidadeReferencial({ regime: mapping.taxRegime, year: mapping.calendarYear,
        situation: mapping.specialSituation, periodStart: mapping.periodStart, periodEnd: mapping.periodEnd,
        eventDate: mapping.eventDate, packages: packages.map(({ id, status, coveredCalendarYears, coveredSpecialSituations }) => ({
          id, status, calendarYears: coveredCalendarYears, specialSituations: coveredSpecialSituations,
        })) });
      const packageError = selected?.status === 'AVAILABLE' && selected.canonicalSha256 === mapping.packageSha256
        && applicability.packageId === mapping.packageId && applicability.status !== 'INDETERMINATE' ? []
        : [{ code: 'REFERENCE_PACKAGE_NOT_APPLICABLE', accountId: null, centerId: null,
          accountCode: null, centerCode: null }];
      const diagnosis = await this.diagnostico(cliente, companyId, mappingId, mapping.packageId, mapping.calendarYear, mapping);
      const errors = [...packageError, ...diagnosis.errors];
      await cliente.query(`insert into app.company_reference_mapping_event
        (tenant_id,company_id,mapping_id,actor_id,action,result,details,correlation_id)
        values($1,$2,$3,$4,'VALIDATED',$5,$6::jsonb,$7)`,
      [ator.tenantId, companyId, mappingId, ator.usuarioId, errors.length ? 'RECUSADO' : 'SUCESSO',
        JSON.stringify({ revision: expectedRevision, errors: errors.length, coverage: diagnosis.coverage }), correlationId]);
      return { mappingId, expectedRevision, valid: errors.length === 0, coverage: { ...diagnosis.coverage,
        blockingErrors: errors.length }, errors };
    });
  }

  publicar(ator: Ator, companyId: string, mappingId: string, expectedRevision: number, correlationId: string) {
    return this.mutationContext(ator, companyId, async (cliente) => {
      const { rows: mappings } = await cliente.query<{ id: string; packageId: string; packageSha256: string; calendarYear: number; taxRegime: RegimeReferencial; specialSituation: string | null;
        periodStart: string | null; periodEnd: string | null; eventDate: string | null; revision: number; status: string; discardedAt: Date | null }>(
        `select id,package_id as "packageId",package_sha256 as "packageSha256",calendar_year as "calendarYear",tax_regime as "taxRegime",
         special_situation as "specialSituation",period_start::text as "periodStart",period_end::text as "periodEnd",
         event_date::text as "eventDate",revision,status,discarded_at as "discardedAt"
         from app.company_reference_mapping where id=$1 and company_id=$2 for update`, [mappingId, companyId]);
      const mapping = mappings[0];
      if (mapping === undefined) throw new ErroDeDominio(CODIGOS_DE_ERRO.REFERENCE_MAPPING_NOT_FOUND, 'Rascunho referencial não encontrado.');
      if (mapping.status !== 'DRAFT' || mapping.discardedAt !== null || mapping.revision !== expectedRevision) {
        throw new ErroDeDominio(CODIGOS_DE_ERRO.REFERENCE_MAPPING_VERSION_CONFLICT, 'O rascunho mudou; atualize antes de publicar.');
      }
      const packages = await this.pacotes(cliente);
      const sourcePackage = packages.find((item) => item.id === mapping.packageId);
      if (sourcePackage === undefined) throw new ErroDeDominio(CODIGOS_DE_ERRO.REFERENCE_PACKAGE_NOT_FOUND, 'Pacote referencial não encontrado.');
      if (sourcePackage.status !== 'AVAILABLE') throw new ErroDeDominio(CODIGOS_DE_ERRO.REFERENCE_PACKAGE_REVOKED, 'Pacote sem disponibilidade para nova publicação.');
      if (sourcePackage.canonicalSha256 !== mapping.packageSha256) throw new ErroDeDominio(CODIGOS_DE_ERRO.REFERENCE_PACKAGE_NOT_APPLICABLE, 'O hash do pacote diverge do rascunho.');
      const applicability = avaliarAplicabilidadeReferencial({ regime: mapping.taxRegime, year: mapping.calendarYear,
        situation: mapping.specialSituation, periodStart: mapping.periodStart, periodEnd: mapping.periodEnd,
        eventDate: mapping.eventDate, packages: packages.map(({ id, status, coveredCalendarYears, coveredSpecialSituations }) => ({
          id, status, calendarYears: coveredCalendarYears, specialSituations: coveredSpecialSituations,
        })) });
      if (applicability.status === 'INDETERMINATE' || applicability.packageId !== mapping.packageId) {
        throw new ErroDeDominio(CODIGOS_DE_ERRO.REFERENCE_PACKAGE_NOT_APPLICABLE, 'O pacote não cobre o exercício ou a situação do rascunho.');
      }
      const { centerRows, entryRows, errors } = await this.diagnostico(cliente, companyId, mappingId,
        mapping.packageId, mapping.calendarYear, mapping);
      if (errors.length > 0) throw new ErroDeDominio(CODIGOS_DE_ERRO.REFERENCE_MAPPING_INCOMPLETE,
        'A publicação foi bloqueada por pendências de cobertura ou compatibilidade.', [], { errors });
      const packageAccounts = await cliente.query<{ canonicalSha256: string }>(`select canonical_sha256 as "canonicalSha256" from app.list_reference_accounting_packages() where id=$1`, [mapping.packageId]);
      const packageCanonicalSha256 = packageAccounts.rows[0]?.canonicalSha256;
      if (packageCanonicalSha256 === undefined) throw new ErroDeDominio(CODIGOS_DE_ERRO.REFERENCE_PACKAGE_NOT_FOUND, 'Hash canônico do pacote indisponível.');
      const centerIds = [...new Set(entryRows.flatMap((item) => item.centerId === null ? [] : [item.centerId]))];
      const centerCodes = centerRows.filter((item) => centerIds.includes(item.id)).map((item) => ({ id: item.id, code: item.code }));
      const canonicalSha256 = hashMapeamentoReferencial({ packageId: mapping.packageId, packageCanonicalSha256,
        calendarYear: mapping.calendarYear, taxRegime: mapping.taxRegime, specialSituation: mapping.specialSituation,
        periodStart: mapping.periodStart, periodEnd: mapping.periodEnd, eventDate: mapping.eventDate,
        decisions: entryRows, centerCodes });
      await cliente.query(`select pg_advisory_xact_lock(hashtextextended($1,0))`,
        [`${ator.tenantId}/${companyId}/${mapping.calendarYear}`]);
      const { rows: versions } = await cliente.query<{ version: number }>(`select coalesce(max(version),0)+1 as version from app.company_reference_mapping
        where tenant_id=$1 and company_id=$2 and calendar_year=$3`, [ator.tenantId, companyId, mapping.calendarYear]);
      const version = versions[0]?.version;
      if (version === undefined) throw new Error('REFERENCE_MAPPING_VERSION_ALLOCATION_FAILED');
      for (const center of centerCodes) await cliente.query(`insert into app.company_reference_mapping_center_snapshot(tenant_id,company_id,mapping_id,center_id,center_code)
        values($1,$2,$3,$4,$5)`, [ator.tenantId, companyId, mappingId, center.id, center.code]);
      await cliente.query(`update app.company_reference_mapping set status='SUPERSEDED' where tenant_id=$1 and company_id=$2 and calendar_year=$3 and status='PUBLISHED'`,
        [ator.tenantId, companyId, mapping.calendarYear]);
      await cliente.query(`update app.company_reference_mapping set status='PUBLISHED',version=$2,revision=revision+1,canonical_sha256=$3,published_by=$4,published_at=now()
        where id=$1`, [mappingId, version, canonicalSha256, ator.usuarioId]);
      await cliente.query(`insert into app.company_reference_mapping_event(tenant_id,company_id,mapping_id,actor_id,action,result,details,correlation_id)
        values($1,$2,$3,$4,'PUBLISHED','SUCESSO',$5::jsonb,$6)`,
      [ator.tenantId, companyId, mappingId, ator.usuarioId, JSON.stringify({ version, canonicalSha256, packageSha256: mapping.packageSha256 }), correlationId]);
      return { mappingId, version, revision: expectedRevision + 1, status: 'PUBLISHED' as const, canonicalSha256 };
    }).catch(async (cause: unknown) => {
      if (cause instanceof ErroDeDominio) {
        try {
          await this.contexto(ator, async (cliente) => {
            await cliente.query(`insert into app.company_reference_mapping_event
              (tenant_id,company_id,mapping_id,actor_id,action,result,details,correlation_id)
              select m.tenant_id,m.company_id,m.id,$3,'PUBLISH_DENIED','RECUSADO',
                jsonb_build_object('code',$4::text,'revision',$5::integer,'calendarYear',m.calendar_year,
                  'packageId',m.package_id),$6
              from app.company_reference_mapping m where m.id=$1 and m.company_id=$2`,
            [mappingId, companyId, ator.usuarioId, cause.codigo, expectedRevision, correlationId]);
          });
        } catch {
          // A negação original prevalece mesmo se a trilha não estiver disponível.
        }
      }
      throw cause;
    });
  }
}
