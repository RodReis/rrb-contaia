'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useMemo, useState } from 'react';
import { z } from 'zod';
import { toast } from 'sonner';
import { naturezaReferencialDaClasse } from '@contaia/domain';
import { useSearchParams } from 'next/navigation';

import { Select } from '@/components/ui/select';
import { Campo } from '@/components/ui/campo';
import { Button } from '@/components/ui/button';
import { ConfirmacaoDeAcao } from '@/components/ui/confirmacao-de-acao';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { ErroDeTela, Skeleton } from '@/components/ui/estados';
import { ErroDaApi } from '@/lib/http';
import { ler } from '../importacao/api';
import { compareReferenceDecisions, formatReferenceInstant } from './presentation';

const PacoteSchema = z.object({
  id: z.string(), authority: z.string(), sourceDocument: z.string(), sourceUrl: z.string(), layout: z.string(), revision: z.string(),
  coveredCalendarYears: z.array(z.number()),
  coveredSpecialSituations: z.array(z.object({ year: z.number(), code: z.string(),
    validFrom: z.string().optional(), validTo: z.string().optional(), periodEndRule: z.string().optional() })),
  downloadedAt: z.string(), sourceSha256: z.string(), canonicalSha256: z.string(),
  status: z.enum(['AVAILABLE', 'SUPERSEDED', 'REVOKED', 'UNAVAILABLE']),
});
const ConsultaSchema = z.object({
  company: z.object({ id: z.string(), name: z.string().nullable(), cnpj: z.string() }),
  calendarYear: z.number(), taxRegime: z.enum(['LUCRO_PRESUMIDO', 'SIMPLES_NACIONAL']),
  specialSituation: z.string().nullable(), applicability: z.enum(['APPLICABLE', 'OPTIONAL', 'INDETERMINATE']),
  selectedPackageId: z.string().nullable(), packages: z.array(PacoteSchema),
  selectedDraftId: z.string().nullable().optional(),
  mappings: z.array(z.object({ id: z.string(), calendarYear: z.number(), taxRegime: z.enum(['LUCRO_PRESUMIDO', 'SIMPLES_NACIONAL']),
    specialSituation: z.string().nullable(), packageId: z.string(), applicability: z.enum(['APPLICABLE', 'OPTIONAL']),
    periodStart: z.string().nullable().optional(), periodEnd: z.string().nullable().optional(),
    eventDate: z.string().nullable().optional(),
    status: z.enum(['DRAFT', 'PUBLISHED', 'SUPERSEDED']), version: z.number().nullable(), revision: z.number(),
    canonicalSha256: z.string().nullable(), createdAt: z.string(), publishedAt: z.string().nullable(),
    discardedAt: z.string().nullable().optional() })),
  eligibleAccounts: z.array(z.object({ id: z.string(), code: z.string(), name: z.string(), nature: z.string(),
    parentCode: z.string().nullable().optional(),
    accountClass: z.string().nullable(), costCenterPolicy: z.string().nullable(), complete: z.boolean() })),
  eligibleCount: z.number().optional(),
  page: z.object({ offset: z.number(), hasNext: z.boolean() }).optional(),
  eligibleCenters: z.array(z.object({ id: z.string(), code: z.string(), name: z.string() })).default([]),
  referenceAccounts: z.array(z.object({ code: z.string(), description: z.string(), sourceNature: z.string(),
    parentCode: z.string().nullable(), validFrom: z.string().nullable(), validTo: z.string().nullable(), status: z.string() })),
  draftDecisions: z.array(z.object({ accountCode: z.string(), centerCode: z.string().nullable(), kind: z.enum(['MAPPED', 'NOT_APPLICABLE']),
    referenceCode: z.string().nullable(), reason: z.string().nullable() })),
});

type DecisaoRascunho = { kind: 'MAPPED' | 'NOT_APPLICABLE' | ''; referenceCode: string; reason: string };

const VersaoSchema = z.object({
  mapping: z.object({ id: z.string(), status: z.enum(['DRAFT', 'PUBLISHED', 'SUPERSEDED']),
    version: z.number().nullable(), canonicalSha256: z.string().nullable(), sourceDocument: z.string(),
    sourceUrl: z.string(), packageRevision: z.string(), packageSha256: z.string(), sourceSha256: z.string(),
    calendarYear: z.number().optional(), taxRegime: z.string().optional(), specialSituation: z.string().nullable().optional(),
    periodStart: z.string().nullable().optional(), periodEnd: z.string().nullable().optional(), eventDate: z.string().nullable().optional(),
    packageCanonicalSha256: z.string(), discardedAt: z.string().nullable() }),
  decisions: z.array(z.object({ accountCode: z.string(), centerCode: z.string().nullable(),
    kind: z.enum(['MAPPED', 'NOT_APPLICABLE']), referenceCode: z.string().nullable(), reason: z.string().nullable() })),
  events: z.array(z.object({ action: z.string(), result: z.string(), occurredAt: z.string() })),
});

const PreviaCsvSchema = z.object({
  previewId: z.string(), fileHash: z.string(), expectedRevision: z.number(), status: z.enum(['PREVIEW', 'REJECTED']),
  lineCount: z.number(), created: z.number(), changed: z.number(), unchanged: z.number(),
  coverage: z.object({ total: z.number(), mapped: z.number(), notApplicable: z.number(),
    pending: z.number(), exceptions: z.number() }),
  errors: z.array(z.object({ line: z.number().nullable(), code: z.string(), message: z.string() })),
});
const ValidacaoSchema = z.object({
  mappingId: z.string(), expectedRevision: z.number(), valid: z.boolean(),
  coverage: z.object({ total: z.number(), mapped: z.number(), notApplicable: z.number(),
    pending: z.number(), exceptions: z.number(), blockingErrors: z.number() }),
  errors: z.array(z.object({ code: z.string(), accountCode: z.string().nullable(), centerCode: z.string().nullable() })),
});

const ReferenciaPicker = ({ label, value, options, disabled, onChange }: {
  label: string; value: string; options: readonly { code: string; description: string; parentCode: string | null;
    sourceNature: string; validFrom: string | null; validTo: string | null }[];
  disabled: boolean; onChange: (value: string) => void;
}) => {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const matches = options.filter((option) => `${option.code} ${option.description}`.toLocaleLowerCase('pt-BR')
    .includes(search.trim().toLocaleLowerCase('pt-BR'))).slice(0, 40);
  const selected = options.find((option) => option.code === value);
  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger asChild><Button type="button" variante="contorno" disabled={disabled}
      className="h-auto min-h-11 w-full justify-start whitespace-normal text-left tablet:h-auto tablet:min-h-10"
      aria-label={label} aria-expanded={open}>{selected ? `${selected.code} · ${selected.description}` : 'Selecionar referência'}</Button></PopoverTrigger>
    <PopoverContent align="start" className="w-[min(28rem,calc(100vw-2rem))] p-sm">
      <label className="grid gap-xs text-label-sm">Pesquisar conta referencial
        <input value={search} onChange={(event) => setSearch(event.target.value)}
          className="h-10 rounded-md border border-input bg-background px-sm text-body-sm" />
      </label>
      <ul className="mt-sm max-h-64 overflow-y-auto" aria-label="Resultados referenciais">
        {matches.map((option) => <li key={option.code}><button type="button" onClick={() => { onChange(option.code); setOpen(false); }}
          className="w-full rounded-sm p-sm text-left text-body-sm hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <span className="font-mono">{option.code}</span> · {option.description}
          <span className="block text-label-sm text-muted-foreground">Natureza {option.sourceNature} · pai {option.parentCode ?? 'raiz'} · vigência {option.validFrom ?? 'sem início'} a {option.validTo ?? 'aberta'}</span>
        </button></li>)}
      </ul>
      {matches.length === 0 ? <p role="status" className="p-sm text-body-sm">Nenhuma referência encontrada.</p> : null}
      {matches.length === 40 ? <p className="p-sm text-label-sm text-muted-foreground">Mostrando 40 resultados. Refine a busca.</p> : null}
    </PopoverContent>
  </Popover>;
};

const CentroPicker = ({ label, centers, disabled, onSelect }: {
  label: string; centers: readonly { code: string; name: string }[]; disabled: boolean; onSelect: (code: string) => void;
}) => {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const matches = centers.filter((center) => `${center.code} ${center.name}`.toLocaleLowerCase('pt-BR')
    .includes(search.trim().toLocaleLowerCase('pt-BR'))).slice(0, 40);
  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger asChild><Button type="button" variante="contorno" disabled={disabled} aria-label={label}>Adicionar exceção por centro</Button></PopoverTrigger>
    <PopoverContent align="start" className="w-[min(25rem,calc(100vw-2rem))] p-sm">
      <label className="grid gap-xs text-label-sm">Pesquisar centro
        <input value={search} onChange={(event) => setSearch(event.target.value)} className="h-10 rounded-md border border-input bg-background px-sm text-body-sm" />
      </label>
      <ul className="mt-sm max-h-64 overflow-y-auto">{matches.map((center) => <li key={center.code}>
        <button type="button" onClick={() => { onSelect(center.code); setOpen(false); }}
          className="w-full rounded-sm p-sm text-left text-body-sm hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <span className="font-mono">{center.code}</span> · {center.name}
        </button></li>)}</ul>
      {matches.length === 0 ? <p role="status" className="p-sm text-body-sm">Nenhum centro disponível.</p> : null}
      {matches.length === 40 ? <p className="p-sm text-label-sm text-muted-foreground">Mostrando 40 resultados. Refine a busca.</p> : null}
    </PopoverContent>
  </Popover>;
};

const formatarHash = (hash: string): string => `${hash.slice(0, 8)}…${hash.slice(-4)}`;
const rotuloStatus = (status: string): string => ({ DRAFT: 'Rascunho', PUBLISHED: 'Publicada',
  SUPERSEDED: 'Substituída', AVAILABLE: 'Disponível', REVOKED: 'Revogado',
  UNAVAILABLE: 'Indisponível' })[status] ?? status;
const rotuloEvento = (action: string): string => ({ DRAFT_CREATED: 'Rascunho criado',
  DRAFT_DECISIONS_UPDATED: 'Decisões atualizadas', DRAFT_DISCARDED: 'Rascunho descartado',
  CSV_PREVIEWED: 'CSV analisado', CSV_APPLIED: 'CSV aplicado', VALIDATED: 'Cobertura validada',
  PUBLISHED: 'Versão publicada', PUBLISH_DENIED: 'Publicação recusada' })[action] ?? action;
const rotuloErro = (code: string): string => ({
  REFERENCE_MAPPING_INCOMPLETE: 'Falta decisão-base para a conta.',
  REFERENCE_MAPPING_ACCOUNT_INCOMPLETE: 'Cadastro da conta incompleto.',
  REFERENCE_MAPPING_ACCOUNT_INELIGIBLE: 'Conta arquivada, sintética ou inelegível.',
  REFERENCE_MAPPING_COST_CENTER_INELIGIBLE: 'Centro de custo inativo ou sintético.',
  REFERENCE_MAPPING_DUPLICATE_PAIR: 'Conta e centro possuem mais de uma decisão.',
  REFERENCE_MAPPING_NOT_APPLICABLE_REVIEW_REQUIRED: 'Decisão não aplicável exige justificativa e revisão.',
  REFERENCE_MAPPING_NOT_APPLICABLE_HAS_REFERENCE: 'Decisão não aplicável não pode ter referência.',
  REFERENCE_MAPPING_INVALID_DECISION: 'Decisão inválida.',
  REFERENCE_ACCOUNT_NOT_FOUND: 'Referência inexistente ou fora da vigência.',
  REFERENCE_ACCOUNT_NATURE_MISMATCH: 'Natureza contábil incompatível com a referência.',
  REFERENCE_PACKAGE_NOT_APPLICABLE: 'Pacote oficial sem cobertura comprovada para este exercício.',
})[code] ?? `Impedimento ${code}.`;
const specialSituations = [
  { valor: 'NORMAL', rotulo: 'Exercício ordinário' },
  { valor: '1', rotulo: 'Extinção' }, { valor: '2', rotulo: 'Fusão' },
  { valor: '3', rotulo: 'Incorporação · incorporada' }, { valor: '4', rotulo: 'Incorporação · incorporadora' },
  { valor: '5', rotulo: 'Cisão total' }, { valor: '6', rotulo: 'Cisão parcial' },
  { valor: '7', rotulo: 'Mudança de qualificação · cobertura não comprovada' },
  { valor: '8', rotulo: 'Desenquadramento de imune/isenta · cobertura não comprovada' },
  { valor: '9', rotulo: 'Inclusão no Simples · cobertura não comprovada' },
];
const accountClassLabels: Readonly<Record<string, string>> = {
  ASSET: 'Ativo', LIABILITY: 'Passivo', EQUITY: 'Patrimônio líquido', REVENUE: 'Receita',
  EXPENSE: 'Despesa', COMPENSATION: 'Compensação', OTHER: 'Outros',
};
const civilDateFromInput = (value: string): string | null => {
  if (!/^\d{2}\/\d{2}\/\d{4}$/u.test(value)) return null;
  const [day, month, year] = value.split('/');
  const iso = `${year}-${month}-${day}`;
  return z.iso.date().safeParse(iso).success ? iso : null;
};
const maskCivilDate = (value: string): string => value.replace(/\D/gu, '').slice(0, 8)
  .replace(/^(\d{2})(\d)/u, '$1/$2').replace(/^(\d{2}\/\d{2})(\d)/u, '$1/$2');
const describeDecision = (entry: { kind: string; referenceCode: string | null; reason: string | null } | null): string =>
  entry === null ? 'Sem decisão' : entry.kind === 'MAPPED' ? `Mapeada: ${entry.referenceCode ?? '—'}` : `Não aplicável: ${entry.reason ?? '—'}`;

export const PlanoReferencial = ({ empresaId, somenteLeitura = false }: { empresaId: string; somenteLeitura?: boolean }) => {
  const cache = useQueryClient();
  const arquivoCsvId = useId();
  const params = useSearchParams();
  const calendarYear = params.get('referencialExercicio') === '2026' ? '2026' : '2025';
  const taxRegime = params.get('referencialRegime') === 'SIMPLES_NACIONAL' ? 'SIMPLES_NACIONAL' : 'LUCRO_PRESUMIDO';
  const specialSituation = params.get('referencialSituacao') ?? 'NORMAL';
  const buscaConta = params.get('referencialBusca') ?? '';
  const accountClass = params.get('referencialClasse') ?? 'ALL';
  const coverageFilter = params.get('referencialCobertura') ?? 'ALL';
  const centerFilter = params.get('referencialCentro') ?? 'ALL';
  const pageOffset = Math.max(0, Number(params.get('referencialPagina') ?? '0') || 0);
  const periodStart = civilDateFromInput(params.get('referencialInicio') ?? '');
  const periodEnd = civilDateFromInput(params.get('referencialFim') ?? '');
  const eventDate = civilDateFromInput(params.get('referencialEvento') ?? '');
  const periodReady = specialSituation === 'NORMAL' || (periodStart !== null && periodEnd !== null && eventDate !== null);
  const updateFilter = (name: string, value: string) => {
    const next = new URLSearchParams(params.toString());
    if (value === '') next.delete(name); else next.set(name, value);
    if (name !== 'referencialPagina') next.delete('referencialPagina');
    if (['referencialExercicio', 'referencialRegime', 'referencialSituacao', 'referencialInicio', 'referencialFim', 'referencialEvento'].includes(name)) {
      setVersaoId(null); setComparisonId(null); setValidacao(null);
      setEdicaoDecisoes(null); setEdicaoExcecoes(null); setPreviaCsv(null); setArquivoCsv(null);
    }
    window.history.replaceState(null, '', `?${next.toString()}`);
  };
  const [versaoId, setVersaoId] = useState<string | null>(null);
  const [comparisonId, setComparisonId] = useState<string | null>(null);
  const [arquivoCsv, setArquivoCsv] = useState<File | null>(null);
  const [previaCsv, setPreviaCsv] = useState<z.infer<typeof PreviaCsvSchema> | null>(null);
  const [validacao, setValidacao] = useState<z.infer<typeof ValidacaoSchema> | null>(null);
  const [edicaoExcecoes, setEdicaoExcecoes] = useState<{ key: string; values: Record<string, DecisaoRascunho> } | null>(null);
  const [edicaoDecisoes, setEdicaoDecisoes] = useState<{ key: string; values: Record<string, DecisaoRascunho> } | null>(null);
  const queryScope = ['plano-referencial', empresaId, calendarYear, taxRegime, specialSituation, periodStart, periodEnd, eventDate];
  const consulta = useQuery({
    queryKey: [...queryScope,
      buscaConta, accountClass, coverageFilter, centerFilter, pageOffset],
    enabled: periodReady,
    placeholderData: (previous, previousQuery) =>
      JSON.stringify(previousQuery?.queryKey.slice(0, queryScope.length)) === JSON.stringify(queryScope) ? previous : undefined,
    queryFn: async () => {
      const params = new URLSearchParams({ calendarYear, taxRegime });
      if (buscaConta !== '') params.set('accountSearch', buscaConta);
      if (accountClass !== 'ALL') params.set('accountClass', accountClass);
      if (coverageFilter !== 'ALL') params.set('coverage', coverageFilter);
      if (centerFilter !== 'ALL') params.set('centerCode', centerFilter);
      if (pageOffset > 0) params.set('offset', String(pageOffset));
      if (specialSituation !== 'NORMAL' && periodStart !== null && periodEnd !== null && eventDate !== null) {
        params.set('specialSituation', specialSituation);
        params.set('periodStart', periodStart); params.set('periodEnd', periodEnd); params.set('eventDate', eventDate);
      }
      return ConsultaSchema.parse(await ler(`/empresas/${empresaId}/plano-referencial?${params.toString()}`));
    },
  });
  const pacote = consulta.data?.packages.find((item) => item.id === consulta.data?.selectedPackageId);
  const pacotesHistoricos = consulta.data?.packages.filter((item) => item.status !== 'AVAILABLE') ?? [];
  const rascunho = consulta.data?.mappings.find((item) => item.status === 'DRAFT' && !item.discardedAt
    && (consulta.data.selectedDraftId === undefined || item.id === consulta.data.selectedDraftId));
  const versao = useQuery({ queryKey: ['plano-referencial-versao', empresaId, versaoId], enabled: versaoId !== null,
    queryFn: async () => VersaoSchema.parse(await ler(`/empresas/${empresaId}/plano-referencial/versoes/${versaoId}`)) });
  const comparison = useQuery({ queryKey: ['plano-referencial-versao', empresaId, comparisonId], enabled: comparisonId !== null,
    queryFn: async () => VersaoSchema.parse(await ler(`/empresas/${empresaId}/plano-referencial/versoes/${comparisonId}`)) });
  const chaveRascunho = `${rascunho?.id ?? ''}:${rascunho?.revision ?? ''}`;
  const decisoesRemotas = useMemo(() => {
    const iniciais: Record<string, DecisaoRascunho> = {};
    for (const item of consulta.data?.draftDecisions ?? []) {
      if (item.centerCode === null) iniciais[item.accountCode] = { kind: item.kind, referenceCode: item.referenceCode ?? '', reason: item.reason ?? '' };
    }
    return iniciais;
  }, [consulta.data?.draftDecisions]);
  const decisoes = edicaoDecisoes?.key === chaveRascunho ? edicaoDecisoes.values : decisoesRemotas;
  const excecoesRemotas = useMemo(() => {
    const iniciais: Record<string, DecisaoRascunho> = {};
    for (const item of consulta.data?.draftDecisions ?? []) {
      if (item.centerCode !== null) iniciais[`${item.accountCode}\u0000${item.centerCode}`] = {
        kind: item.kind, referenceCode: item.referenceCode ?? '', reason: item.reason ?? '',
      };
    }
    return iniciais;
  }, [consulta.data?.draftDecisions]);
  const excecoes = edicaoExcecoes?.key === chaveRascunho ? edicaoExcecoes.values : excecoesRemotas;
  const decisionComplete = (item: DecisaoRascunho | undefined): boolean => item?.kind === 'MAPPED'
    ? item.referenceCode !== '' : item?.kind === 'NOT_APPLICABLE' && item.reason.trim() !== '';
  const contasFiltradas = (consulta.data?.eligibleAccounts ?? []).filter((item) => {
    const decision = decisoes[item.code];
    return `${item.code} ${item.name}`.toLocaleLowerCase('pt-BR').includes(buscaConta.trim().toLocaleLowerCase('pt-BR'))
      && (accountClass === 'ALL' || item.accountClass === accountClass)
      && (coverageFilter === 'ALL' || (coverageFilter === 'PENDING' ? !decisionComplete(decision) : decision?.kind === coverageFilter))
      && (centerFilter === 'ALL' || excecoes[`${item.code}\u0000${centerFilter}`] !== undefined);
  });
  const totalContas = consulta.data?.eligibleCount ?? consulta.data?.eligibleAccounts.length ?? 0;
  const decisoesCompletas = Object.values(decisoes).filter(decisionComplete).length;
  const pendentes = Math.max(0, totalContas - decisoesCompletas);

  const atualizarDecisao = (codigo: string, alteracao: Partial<DecisaoRascunho>) => {
    setValidacao(null);
    const atual = decisoes[codigo] ?? { kind: '' as const, referenceCode: '', reason: '' };
    setEdicaoDecisoes({ key: chaveRascunho, values: { ...decisoes, [codigo]: { ...atual, ...alteracao } } });
  };
  const atualizarExcecao = (conta: string, centro: string, alteracao: Partial<DecisaoRascunho>) => {
    setValidacao(null);
    const key = `${conta}\u0000${centro}`;
    const atual = excecoes[key] ?? { kind: 'MAPPED' as const, referenceCode: '', reason: '' };
    setEdicaoExcecoes({ key: chaveRascunho, values: { ...excecoes, [key]: { ...atual, ...alteracao } } });
  };
  const removerExcecao = (conta: string, centro: string) => {
    setValidacao(null);
    const values = { ...excecoes };
    delete values[`${conta}\u0000${centro}`];
    setEdicaoExcecoes({ key: chaveRascunho, values });
  };

  const invalidar = async () => cache.invalidateQueries({ queryKey: ['plano-referencial', empresaId] });
  const criarRascunho = useMutation({
    mutationFn: () => ler(`/empresas/${empresaId}/plano-referencial/rascunhos`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ calendarYear: Number(calendarYear), taxRegime,
        specialSituation: specialSituation === 'NORMAL' ? null : specialSituation,
        ...(specialSituation === 'NORMAL' ? {} : { periodStart, periodEnd, eventDate }),
        packageId: consulta.data?.selectedPackageId }) }),
    onSuccess: async () => { toast.success('Rascunho referencial criado.'); await invalidar(); },
    onError: () => toast.error('Não foi possível criar o rascunho referencial.'),
  });
  const salvarDecisoes = useMutation({
    mutationFn: () => ler(`/empresas/${empresaId}/plano-referencial/rascunhos/${rascunho?.id}/decisoes`, { method: 'PUT',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ expectedRevision: rascunho?.revision,
        decisions: [...Object.entries(excecoes).map(([key, item]) => {
          const [accountCode, centerCode] = key.split('\u0000');
          return { accountCode, centerCode, kind: item.kind,
            referenceCode: item.kind === 'MAPPED' ? item.referenceCode || null : null,
            reason: item.kind === 'NOT_APPLICABLE' ? item.reason || null : null };
        }),
          ...Object.entries(decisoes).flatMap(([accountCode, item]) => item.kind === '' ? [] : [{ accountCode, centerCode: null,
          kind: item.kind, referenceCode: item.kind === 'MAPPED' ? item.referenceCode || null : null,
          reason: item.kind === 'NOT_APPLICABLE' ? item.reason || null : null }])] }) }),
    onSuccess: async () => { setEdicaoDecisoes(null); setEdicaoExcecoes(null); setPreviaCsv(null); setValidacao(null); toast.success('Decisões do rascunho salvas.'); await invalidar(); },
    onError: () => toast.error('Não foi possível salvar. Atualize o rascunho e tente novamente.'),
  });
  const previsualizarCsv = useMutation({
    mutationFn: async (arquivo: File) => {
      const body = new FormData();
      body.append('expectedRevision', String(rascunho?.revision));
      body.append('arquivo', arquivo);
      return PreviaCsvSchema.parse(await ler(`/empresas/${empresaId}/plano-referencial/rascunhos/${rascunho?.id}/csv/previsualizacao`,
        { method: 'POST', body }));
    },
    onSuccess: (result) => { setPreviaCsv(result); setValidacao(null); },
    onError: () => toast.error('Não foi possível analisar o CSV. Confira o formato e tente novamente.'),
  });
  const confirmarCsv = useMutation({
    mutationFn: () => ler(`/empresas/${empresaId}/plano-referencial/rascunhos/${rascunho?.id}/csv/confirmacao`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
        previewId: previaCsv?.previewId, fileHash: previaCsv?.fileHash, expectedRevision: previaCsv?.expectedRevision,
      }),
    }),
    onSuccess: async () => {
      setPreviaCsv(null); setArquivoCsv(null); setEdicaoDecisoes(null); setEdicaoExcecoes(null); setValidacao(null);
      toast.success('Importação CSV aplicada ao rascunho.'); await invalidar();
    },
    onError: () => toast.error('O rascunho ou os cadastros mudaram. Gere uma nova prévia antes de confirmar.'),
  });
  const validar = useMutation({
    mutationFn: async () => ValidacaoSchema.parse(await ler(
      `/empresas/${empresaId}/plano-referencial/rascunhos/${rascunho?.id}/validacao`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ expectedRevision: rascunho?.revision }),
      })),
    onSuccess: setValidacao,
    onError: () => toast.error('Não foi possível validar. Atualize o rascunho.'),
  });
  const publicar = useMutation({
    mutationFn: () => ler(`/empresas/${empresaId}/plano-referencial/rascunhos/${rascunho?.id}/publicacao`, { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ expectedRevision: rascunho?.revision }) }),
    onSuccess: async () => { setValidacao(null); toast.success('Versão referencial publicada.'); await invalidar(); },
    onError: () => toast.error('A publicação foi bloqueada. Revise cobertura e compatibilidade.'),
  });
  const descartar = useMutation({
    mutationFn: () => ler(`/empresas/${empresaId}/plano-referencial/rascunhos/${rascunho?.id}/descarte`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ expectedRevision: rascunho?.revision }),
    }),
    onSuccess: async () => { setEdicaoDecisoes(null); setEdicaoExcecoes(null); setPreviaCsv(null); setValidacao(null); toast.success('Rascunho descartado.'); await invalidar(); },
    onError: () => toast.error('Não foi possível descartar. Recarregue o rascunho.'),
  });

  return <section aria-labelledby="plano-referencial-titulo" className="grid gap-lg" data-testid="plano-referencial">
    <header>
      <h3 id="plano-referencial-titulo" className="text-title-lg">Plano referencial</h3>
      <p className="mt-xs max-w-3xl text-body-sm text-muted-foreground">Vincule contas analíticas da empresa a um pacote oficial, por exercício. Este cadastro não gera livros nem arquivo ECD.</p>
    </header>

    <div className="grid gap-md rounded-lg border border-border bg-card p-md tablet:grid-cols-2">
      <Select rotulo="Exercício civil" valor={calendarYear} onValorChange={(value) => updateFilter('referencialExercicio', value)} opcoes={[
        { valor: '2025', rotulo: '2025' }, { valor: '2026', rotulo: '2026' },
      ]} />
      <Select rotulo="Regime tributário" valor={taxRegime} onValorChange={(value) => updateFilter('referencialRegime', value)} opcoes={[
        { valor: 'LUCRO_PRESUMIDO', rotulo: 'Lucro Presumido' }, { valor: 'SIMPLES_NACIONAL', rotulo: 'Simples Nacional · configuração opcional' },
      ]} />
      <Select rotulo="Situação do exercício" valor={specialSituation}
        onValorChange={(value) => updateFilter('referencialSituacao', value)} opcoes={specialSituations} />
      {specialSituation !== 'NORMAL' ? <>
        <Campo rotulo="Início do período" placeholder="DD/MM/AAAA" inputMode="numeric"
          value={params.get('referencialInicio') ?? ''} onValorChange={(value) => updateFilter('referencialInicio', maskCivilDate(value))} />
        <Campo rotulo="Fim do período" placeholder="DD/MM/AAAA" inputMode="numeric"
          value={params.get('referencialFim') ?? ''} onValorChange={(value) => updateFilter('referencialFim', maskCivilDate(value))} />
        <Campo rotulo="Data do evento" placeholder="DD/MM/AAAA" inputMode="numeric"
          value={params.get('referencialEvento') ?? ''} onValorChange={(value) => updateFilter('referencialEvento', maskCivilDate(value))} />
        <p className="text-body-sm text-muted-foreground tablet:col-span-2">Informe datas civis válidas do exercício. Nos tipos com cobertura comprovada, o fim coincide com o evento. Nenhuma obrigação fiscal é inferida.</p>
      </> : null}
    </div>

    {!periodReady ? <p role="status" className="text-body-sm">Preencha as três datas no formato DD/MM/AAAA para consultar a cobertura.</p> : null}
    {consulta.isPending && periodReady ? <div role="status" className="grid gap-md rounded-md border border-border p-md text-body-sm text-muted-foreground">
      <p>Consultando a cobertura oficial…</p><Skeleton className="h-20 w-full" /><Skeleton className="h-32 w-full" />
    </div> : null}
    {consulta.isFetching && !consulta.isPending ? <p role="status" className="text-body-sm text-muted-foreground">Atualizando o mapeamento…</p> : null}
    {consulta.isError ? <ErroDeTela titulo="Falha ao consultar o catálogo referencial"
      descricao="Tente novamente. Se o problema continuar, informe o código ao suporte."
      correlationId={consulta.error instanceof ErroDaApi ? consulta.error.problema.correlationId : undefined}
      acao={<Button variante="contorno" onClick={() => { void consulta.refetch(); }}>Tentar novamente</Button>} /> : null}

    {consulta.data?.applicability === 'INDETERMINATE' ? <section role="status" className="grid gap-sm rounded-lg border border-warning/50 bg-warning/5 p-lg">
      <div className="flex flex-wrap items-center justify-between gap-sm">
        <h4 className="text-title-md">Cobertura oficial indeterminada</h4>
        <span className="rounded-full border border-warning/50 px-sm py-1 text-label-sm">INDETERMINATE</span>
      </div>
      <p className="max-w-3xl text-body-sm">Não há pacote oficial curado com cobertura comprovada para este exercício e esta situação. O sistema não oferece rascunho ou publicação sem essa cobertura.</p>
      {calendarYear === '2026' && specialSituation === 'NORMAL' ? <p className="text-body-sm">O ano-calendário ordinário de 2026 permanece sem cobertura declarada.</p> : null}
      <a className="w-fit text-label-md text-primary underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" href="https://www.gov.br/sped/pt-br/assuntos/escrituracoes-digitais/ecf" target="_blank" rel="noreferrer">Consultar a página oficial da ECF</a>
    </section> : null}

    {consulta.data?.applicability !== 'INDETERMINATE' && pacote ? <>
      <section className="grid gap-md rounded-lg border border-border bg-card p-lg">
        {taxRegime === 'SIMPLES_NACIONAL' ? <p role="status" className="text-body-sm">Configuração opcional para o Simples Nacional. Este cadastro não declara obrigação de ECD ou ECF.</p> : null}
        <div className="flex flex-wrap items-start justify-between gap-sm">
          <div><h4 className="text-title-md">Pacote aplicável</h4><p className="mt-xs text-body-sm text-muted-foreground">{pacote.authority} · {pacote.sourceDocument}</p></div>
          <span className="rounded-full border border-success/50 px-sm py-1 text-label-sm">{consulta.data?.applicability === 'OPTIONAL' ? 'Configuração opcional' : 'Cobertura disponível'}</span>
        </div>
        <dl className="grid gap-sm text-body-sm tablet:grid-cols-2">
          <div><dt className="text-muted-foreground">Leiaute e revisão</dt><dd>{pacote.layout} · {pacote.revision}</dd></div>
          {pacote.coveredCalendarYears.length > 0
            ? <div><dt className="text-muted-foreground">Anos cobertos</dt><dd>{pacote.coveredCalendarYears.join(', ')}</dd></div>
            : <div><dt className="text-muted-foreground">Situações especiais cobertas</dt>
              <dd>{pacote.coveredSpecialSituations.map((item) => `${specialSituations.find((option) => option.valor === item.code)?.rotulo ?? item.code} (${item.year})`).join(', ')}</dd></div>}
          <div><dt className="text-muted-foreground">SHA-256 do arquivo</dt><dd className="font-mono">{formatarHash(pacote.sourceSha256)}</dd></div>
          <div><dt className="text-muted-foreground">SHA-256 canônico</dt><dd className="font-mono">{formatarHash(pacote.canonicalSha256)}</dd></div>
        </dl>
        <details className="text-body-sm">
          <summary className="cursor-pointer text-label-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">Origem e hashes completos</summary>
          <div className="mt-sm grid gap-sm">
            <a href={pacote.sourceUrl} target="_blank" rel="noreferrer" className="w-fit text-primary underline">Consultar fonte oficial do pacote</a>
            <p className="break-all font-mono text-code-sm tabular-nums">Arquivo: {pacote.sourceSha256}</p>
            <p className="break-all font-mono text-code-sm tabular-nums">Conteúdo normalizado: {pacote.canonicalSha256}</p>
          </div>
        </details>
      </section>
      {!somenteLeitura && rascunho === undefined ? <Button variante="primaria" className="justify-self-start" onClick={() => criarRascunho.mutate()} disabled={criarRascunho.isPending}>Criar rascunho do exercício</Button> : null}
      {rascunho !== undefined ? <section aria-labelledby="decisoes-referenciais" className="grid gap-md">
        <div className="flex flex-wrap items-end justify-between gap-sm">
          <div><h4 id="decisoes-referenciais" className="text-title-md">Mapeamento-base</h4><p className="text-body-sm text-muted-foreground">Rascunho · revisão {rascunho.revision}</p></div>
          <label className="grid gap-xs text-label-sm">Filtrar contas<input value={buscaConta} onChange={(event) => updateFilter('referencialBusca', event.target.value)} className="h-10 rounded-md border border-input bg-background px-sm text-body-sm" /></label>
        </div>
        <div className="grid gap-md tablet:grid-cols-3" aria-label="Filtros do mapeamento">
          <Select rotulo="Classe contábil" valor={accountClass} onValorChange={(value) => updateFilter('referencialClasse', value)}
            opcoes={[{ valor: 'ALL', rotulo: 'Todas as classes' }, { valor: 'ASSET', rotulo: 'Ativo' },
              { valor: 'LIABILITY', rotulo: 'Passivo' }, { valor: 'EQUITY', rotulo: 'Patrimônio líquido' },
              { valor: 'REVENUE', rotulo: 'Receita' }, { valor: 'EXPENSE', rotulo: 'Despesa' },
              { valor: 'COMPENSATION', rotulo: 'Compensação' }, { valor: 'OTHER', rotulo: 'Outros' }]} />
          <Select rotulo="Estado de cobertura" valor={coverageFilter} onValorChange={(value) => updateFilter('referencialCobertura', value)}
            opcoes={[{ valor: 'ALL', rotulo: 'Todas as decisões' }, { valor: 'PENDING', rotulo: 'Pendentes' },
              { valor: 'MAPPED', rotulo: 'Mapeadas' }, { valor: 'NOT_APPLICABLE', rotulo: 'Não aplicáveis' }]} />
          <Select rotulo="Centro com exceção" valor={centerFilter} onValorChange={(value) => updateFilter('referencialCentro', value)}
            opcoes={[{ valor: 'ALL', rotulo: 'Todos os centros' }, ...(consulta.data?.eligibleCenters ?? []).map((center) =>
              ({ valor: center.code, rotulo: `${center.code} · ${center.name}` }))]} />
        </div>
        {contasFiltradas.length === 0 ? <p role="status" className="text-body-sm">Nenhuma conta corresponde aos filtros.</p> : null}
        <div className="grid gap-sm tablet:grid-cols-3" aria-label="Cobertura do rascunho">
          <div className="rounded-md border border-border bg-card p-md"><p className="text-label-sm text-muted-foreground">Contas ativas</p><p className="mt-xs text-title-md">{totalContas}</p></div>
          <div className="rounded-md border border-border bg-card p-md"><p className="text-label-sm text-muted-foreground">Decisões completas</p><p className="mt-xs text-title-md">{decisoesCompletas}</p></div>
          <div className="rounded-md border border-border bg-card p-md"><p className="text-label-sm text-muted-foreground">Pendentes</p><p className="mt-xs text-title-md">{pendentes}</p></div>
        </div>
        <div className="grid gap-sm" role="list" aria-label="Contas elegíveis">
          {contasFiltradas.map((account) => {
              const current = decisoes[account.code] ?? { kind: '' as const, referenceCode: '', reason: '' };
              const natureza = naturezaReferencialDaClasse(account.accountClass);
              const refs = consulta.data?.referenceAccounts.filter((item) => item.sourceNature === natureza
                && (item.validFrom === null || item.validFrom.slice(0, 4) <= calendarYear)
                && (item.validTo === null || item.validTo.slice(0, 4) >= calendarYear)) ?? [];
              const accountExceptions = Object.entries(excecoes).filter(([key]) => key.startsWith(`${account.code}\u0000`));
              const unusedCenters = (consulta.data?.eligibleCenters ?? []).filter((center) =>
                excecoes[`${account.code}\u0000${center.code}`] === undefined);
              return <article key={account.id} role="listitem" className="grid gap-sm rounded-md border border-border bg-card p-md tablet:grid-cols-[minmax(0,1fr)_12rem_minmax(0,1.2fr)]">
                <div>{account.parentCode ? <p className="text-label-sm text-muted-foreground">Conta-pai {account.parentCode}</p> : null}
                  <p className="font-mono text-label-sm tabular-nums">{account.code}</p><h5 className="text-title-sm">{account.name}</h5>
                  <p className="text-body-sm text-muted-foreground">Natureza oficial {natureza ?? 'sem correspondência'} · {accountClassLabels[account.accountClass ?? ''] ?? 'Sem classe'}</p>
                  {!account.complete ? <p className="text-body-sm text-destructive">Cadastro incompleto na F39</p> : null}
                </div>
                <Select rotulo={`Decisão da conta ${account.code}`} valor={current.kind || 'PENDING'}
                  onValorChange={(value) => atualizarDecisao(account.code, {
                    kind: value === 'PENDING' ? '' : value as DecisaoRascunho['kind'], referenceCode: '', reason: '',
                  })} disabled={somenteLeitura || !account.complete}
                  opcoes={[{ valor: 'PENDING', rotulo: 'Pendente' }, { valor: 'MAPPED', rotulo: 'Mapeada' },
                    { valor: 'NOT_APPLICABLE', rotulo: 'Não aplicável' }]} />
                <div>{current.kind === 'MAPPED' ? <ReferenciaPicker label={`Referência da conta ${account.code}`}
                  value={current.referenceCode} options={refs} disabled={somenteLeitura}
                  onChange={(value) => atualizarDecisao(account.code, { referenceCode: value })} />
                  : current.kind === 'NOT_APPLICABLE' ? <label className="grid gap-xs text-label-md">Justificativa da conta {account.code}
                    <input disabled={somenteLeitura} value={current.reason}
                      onChange={(event) => atualizarDecisao(account.code, { reason: event.target.value })}
                      placeholder="Justificativa obrigatória" className="h-10 w-full rounded-md border border-input bg-background px-sm text-body-sm" />
                  </label> : <p className="text-body-sm text-muted-foreground">Selecione uma decisão.</p>}</div>
                <details className="border-t border-border pt-sm tablet:col-span-3">
                  <summary className="cursor-pointer text-label-md">Exceções por centro ({accountExceptions.length})</summary>
                  <div className="mt-sm grid gap-sm">
                    {accountExceptions.map(([key, item]) => {
                      const centerCode = key.slice(account.code.length + 1);
                      return <div key={key} className="grid gap-sm rounded-md bg-muted p-sm tablet:grid-cols-2 desktop:grid-cols-[minmax(0,1fr)_12rem_minmax(0,1fr)_auto]">
                        <p className="font-mono text-body-sm">{centerCode}</p>
                        <Select rotulo={`Decisão da conta ${account.code} no centro ${centerCode}`}
                          valor={item.kind || 'MAPPED'} disabled={somenteLeitura}
                          onValorChange={(kind) => atualizarExcecao(account.code, centerCode, {
                            kind: kind as DecisaoRascunho['kind'], referenceCode: '', reason: '',
                          })}
                          opcoes={[{ valor: 'MAPPED', rotulo: 'Mapeada' }, { valor: 'NOT_APPLICABLE', rotulo: 'Não aplicável' }]} />
                        {item.kind === 'MAPPED' ? <ReferenciaPicker label={`Referência da conta ${account.code} no centro ${centerCode}`}
                          value={item.referenceCode} options={refs} disabled={somenteLeitura}
                          onChange={(value) => atualizarExcecao(account.code, centerCode, { referenceCode: value })} />
                          : <label className="grid gap-xs text-label-md">Justificativa no centro {centerCode}
                            <input value={item.reason} disabled={somenteLeitura}
                              onChange={(event) => atualizarExcecao(account.code, centerCode, { reason: event.target.value })}
                              className="h-10 rounded-md border border-input bg-background px-sm text-body-sm" />
                          </label>}
                        {!somenteLeitura ? <Button variante="contorno" onClick={() => removerExcecao(account.code, centerCode)}>Remover exceção</Button> : null}
                      </div>;
                    })}
                    {!somenteLeitura ? <CentroPicker label={`Adicionar exceção da conta ${account.code}`} centers={unusedCenters}
                      disabled={!account.complete || unusedCenters.length === 0}
                      onSelect={(centerCode) => atualizarExcecao(account.code, centerCode, { kind: 'MAPPED', referenceCode: '', reason: '' })} /> : null}
                  </div>
                </details>
              </article>;
            })}
        </div>
        {consulta.data?.page !== undefined && (pageOffset > 0 || consulta.data.page.hasNext) ? <nav aria-label="Páginas das contas" className="flex flex-wrap items-center justify-between gap-sm">
          <p className="text-body-sm">Página {Math.floor(pageOffset / 100) + 1} · até 100 contas por página</p>
          <div className="flex gap-sm">
            <Button variante="contorno" disabled={pageOffset === 0 || consulta.isFetching}
              onClick={() => updateFilter('referencialPagina', String(Math.max(0, pageOffset - 100)))}>Página anterior</Button>
            <Button variante="contorno" disabled={!consulta.data.page.hasNext || consulta.isFetching}
              onClick={() => updateFilter('referencialPagina', String(pageOffset + 100))}>Próxima página</Button>
          </div>
        </nav> : null}
        {!somenteLeitura ? <section className="grid gap-sm rounded-lg border border-border bg-card p-md" aria-label="Importação CSV referencial">
          <div><h5 className="text-title-sm">Importar decisões por CSV</h5>
            <p className="text-body-sm text-muted-foreground">Colunas: codigo_conta;codigo_centro_custo;decisao;codigo_referencial;justificativa. Centro vazio altera o vínculo-base. A prévia não modifica o rascunho.</p></div>
          <label htmlFor={arquivoCsvId} className="grid w-fit gap-xs text-label-md">Arquivo CSV
            <input id={arquivoCsvId} type="file" accept=".csv,text/csv" onChange={(event) => {
              setArquivoCsv(event.target.files?.[0] ?? null); setPreviaCsv(null);
            }} className="peer sr-only" />
            <span className="flex max-w-full flex-wrap items-center gap-sm rounded-md peer-focus-visible:ring-2 peer-focus-visible:ring-ring">
              <span className="rounded-md border border-border bg-background px-sm py-xs text-body-sm">Selecionar CSV</span>
              <span className="max-w-80 truncate text-body-sm text-muted-foreground">{arquivoCsv?.name ?? 'Nenhum arquivo selecionado'}</span>
            </span>
          </label>
          <div><Button variante="contorno" disabled={arquivoCsv === null || previsualizarCsv.isPending}
            onClick={() => { if (arquivoCsv !== null) previsualizarCsv.mutate(arquivoCsv); }}>
            {previsualizarCsv.isPending ? 'Analisando CSV…' : 'Gerar prévia CSV'}</Button></div>
          {previaCsv !== null ? <div role="status" className="grid gap-sm rounded-md border border-border bg-muted p-md text-body-sm">
            <p className="font-medium">{previaCsv.status === 'PREVIEW' ? 'Prévia válida' : 'Prévia com erros'} · {previaCsv.lineCount} linhas</p>
            <p>Criações: {previaCsv.created} · Alterações: {previaCsv.changed} · Sem mudança: {previaCsv.unchanged}</p>
            <p>Cobertura resultante. Mapeadas: {previaCsv.coverage.mapped} · Não aplicáveis: {previaCsv.coverage.notApplicable} · Pendentes: {previaCsv.coverage.pending} · Exceções por centro: {previaCsv.coverage.exceptions}</p>
            {previaCsv.errors.length > 0 ? <ul className="list-disc pl-lg">{previaCsv.errors.map((error, index) =>
              <li key={`${error.line ?? 'global'}-${index}`}>Linha {error.line ?? 'geral'}: {error.message} ({error.code})</li>)}</ul> : null}
            {previaCsv.status === 'PREVIEW' ? <div><Button variante="primaria" disabled={confirmarCsv.isPending || previaCsv.expectedRevision !== rascunho.revision}
              onClick={() => confirmarCsv.mutate()}>{confirmarCsv.isPending ? 'Aplicando…' : 'Confirmar importação CSV'}</Button></div> : null}
          </div> : null}
        </section> : null}
        {validacao !== null && validacao.expectedRevision === rascunho.revision ? <section className="grid gap-sm rounded-md border border-border bg-card p-md text-body-sm" aria-label="Resultado da validação">
          <p className="font-medium">{validacao.valid ? 'Pronto para publicação' : `${validacao.coverage.blockingErrors} impedimentos à publicação`}</p>
          <p>Contas: {validacao.coverage.total} · Mapeadas: {validacao.coverage.mapped} · Não aplicáveis: {validacao.coverage.notApplicable} · Pendentes: {validacao.coverage.pending} · Exceções: {validacao.coverage.exceptions}</p>
          {validacao.errors.length > 0 ? <ul className="max-h-64 list-disc overflow-y-auto pl-lg">{validacao.errors.map((error, index) => <li key={`${error.code}-${error.accountCode}-${index}`}>
            {error.accountCode ?? 'Pacote'}{error.centerCode ? ` / ${error.centerCode}` : ''}: {rotuloErro(error.code)}
          </li>)}</ul> : null}
        </section> : null}
        {!somenteLeitura ? <div className="flex flex-wrap justify-end gap-sm">
          <ConfirmacaoDeAcao gatilho={<Button variante="destrutiva">Descartar rascunho</Button>}
            titulo="Descartar rascunho referencial?" descricao={`As decisões do exercício ${calendarYear} deixarão de ser editáveis. O histórico de auditoria será preservado.`}
            rotuloDeConfirmacao="Descartar rascunho" destrutivo aoConfirmar={() => descartar.mutateAsync()} />
          <Button variante="contorno" onClick={() => salvarDecisoes.mutate()}
            disabled={salvarDecisoes.isPending || confirmarCsv.isPending || consulta.isFetching}>Salvar decisões</Button>
          <Button variante="contorno" onClick={() => validar.mutate()}
            disabled={validar.isPending || confirmarCsv.isPending || consulta.isFetching
              || edicaoDecisoes !== null || edicaoExcecoes !== null}>{validar.isPending ? 'Validando…' : 'Validar cobertura'}</Button>
          <ConfirmacaoDeAcao gatilho={<Button variante="primaria" disabled={publicar.isPending || !validacao?.valid
            || validar.isPending || confirmarCsv.isPending || consulta.isFetching || validacao.expectedRevision !== rascunho.revision
            || edicaoDecisoes !== null || edicaoExcecoes !== null}>Publicar versão</Button>}
            titulo="Publicar plano referencial?" descricao={`A versão do exercício ${calendarYear} será imutável e substituirá a versão publicada anterior.`}
            rotuloDeConfirmacao="Publicar versão" aoConfirmar={() => publicar.mutateAsync()} />
        </div> : null}
      </section> : null}
    </> : null}

    {consulta.data !== undefined && consulta.data.packages.length === 0 ? <p className="text-body-sm text-muted-foreground">Nenhum pacote oficial curado no catálogo.</p> : null}
    {consulta.data !== undefined && consulta.data.mappings.length > 0 ? <section aria-labelledby="plano-referencial-historico" className="grid gap-sm">
      <h4 id="plano-referencial-historico" className="text-title-md">Rascunhos e versões</h4>
      <ul className="grid gap-sm">{consulta.data.mappings.map((mapping) => <li key={mapping.id} className="flex flex-wrap items-center justify-between gap-sm rounded-md border border-border p-md">
        <div><p className="text-body-sm">{mapping.discardedAt ? 'Rascunho descartado' : mapping.status === 'DRAFT' ? 'Rascunho em edição' : `Versão ${mapping.version ?? '—'} · ${rotuloStatus(mapping.status)}`}</p>
          <p className="text-label-sm text-muted-foreground">{mapping.taxRegime === 'SIMPLES_NACIONAL' ? 'Simples Nacional · opcional' : 'Lucro Presumido'} · {
            specialSituations.find((item) => item.valor === (mapping.specialSituation ?? 'NORMAL'))?.rotulo ?? 'Situação especial'}</p></div>
        <span className="font-mono text-label-sm text-muted-foreground">{mapping.canonicalSha256 === null ? `revisão ${mapping.revision}` : formatarHash(mapping.canonicalSha256)}</span>
        <Button variante="contorno" onClick={() => { setVersaoId(mapping.id); setComparisonId(null); }}>Consultar detalhes</Button>
      </li>)}</ul>
    </section> : null}
    {versaoId !== null ? <section className="grid gap-sm rounded-lg border border-border bg-card p-lg" aria-label="Detalhes da versão">
      <div className="flex items-center justify-between gap-sm"><h4 className="text-title-md">Detalhes da versão</h4>
        <Button variante="contorno" onClick={() => { setVersaoId(null); setComparisonId(null); }}>Fechar detalhes</Button></div>
      {versao.isPending ? <p role="status">Carregando versão…</p> : null}
      {versao.isError ? <p role="alert">Não foi possível carregar a versão. Tente novamente.</p> : null}
      {versao.data ? <>
        {versao.data.mapping.calendarYear !== undefined ? <p className="text-body-sm">Exercício {versao.data.mapping.calendarYear} · {
          versao.data.mapping.taxRegime === 'SIMPLES_NACIONAL' ? 'Simples Nacional · opcional' : 'Lucro Presumido'} · {
            specialSituations.find((item) => item.valor === (versao.data.mapping.specialSituation ?? 'NORMAL'))?.rotulo ?? 'Situação especial'}</p> : null}
        {versao.data.mapping.periodStart && versao.data.mapping.periodEnd ? <p className="font-mono text-body-sm tabular-nums">
          Período {versao.data.mapping.periodStart.split('-').reverse().join('/')} a {versao.data.mapping.periodEnd.split('-').reverse().join('/')}
          {' · '}Evento {versao.data.mapping.eventDate?.split('-').reverse().join('/')}</p> : null}
        <p className="text-body-sm">{versao.data.mapping.sourceDocument} · revisão {versao.data.mapping.packageRevision}</p>
        <a href={versao.data.mapping.sourceUrl} target="_blank" rel="noreferrer" className="w-fit text-label-md text-primary underline">Origem oficial</a>
        <dl className="grid gap-xs text-body-sm"><div><dt>Hash do arquivo</dt><dd className="break-all font-mono tabular-nums">{versao.data.mapping.sourceSha256}</dd></div>
          <div><dt>Hash canônico do pacote</dt><dd className="break-all font-mono">{versao.data.mapping.packageCanonicalSha256}</dd></div>
          <div><dt>Hash da versão</dt><dd className="break-all font-mono">{versao.data.mapping.canonicalSha256 ?? 'Rascunho sem hash'}</dd></div></dl>
        <h5 className="text-title-sm">Decisões registradas</h5>
        <ul className="grid gap-xs">{versao.data.decisions.map((item) => <li key={`${item.accountCode}/${item.centerCode ?? ''}`} className="rounded-md bg-muted p-sm text-body-sm">
          <span className="font-mono">{item.accountCode}</span>{item.centerCode ? ` · centro ${item.centerCode}` : ' · base'}
          {' → '}{item.kind === 'MAPPED' ? item.referenceCode : `Não aplicável: ${item.reason}`}</li>)}</ul>
        <h5 className="text-title-sm">Auditoria</h5>
        <ul className="grid gap-xs text-body-sm">{versao.data.events.map((item, index) => <li key={`${item.occurredAt}/${index}`}>{rotuloEvento(item.action)} · {item.result === 'SUCESSO' ? 'Concluído' : item.result === 'RECUSADO' ? 'Recusado' : 'Falhou'} · {formatReferenceInstant(item.occurredAt)}</li>)}</ul>
        {versao.data.mapping.status !== 'DRAFT' ? <Select rotulo="Comparar com versão"
          valor={comparisonId ?? 'NONE'} onValorChange={(value) => setComparisonId(value === 'NONE' ? null : value)}
          opcoes={[{ valor: 'NONE', rotulo: 'Selecionar versão anterior' }, ...(consulta.data?.mappings ?? [])
            .filter((mapping) => mapping.id !== versaoId && mapping.status !== 'DRAFT')
            .map((mapping) => ({ valor: mapping.id, rotulo: `Versão ${mapping.version} · ${rotuloStatus(mapping.status)}` }))]} /> : null}
        {comparisonId !== null && comparison.isPending ? <p role="status">Carregando comparação…</p> : null}
        {comparisonId !== null && comparison.isError ? <p role="alert">Não foi possível carregar a comparação.</p> : null}
        {comparisonId !== null && comparison.data ? <section aria-label="Comparação entre versões" className="grid gap-sm">
          <h5 className="text-title-sm">Comparação entre versões</h5>
          <p className="text-body-sm">Versão {comparison.data.mapping.version} (antes) e versão {versao.data.mapping.version} (depois). Consulta sem alteração das versões.</p>
          <p className="break-all font-mono text-label-sm tabular-nums">Pacote antes: {comparison.data.mapping.packageCanonicalSha256}<br />Pacote depois: {versao.data.mapping.packageCanonicalSha256}</p>
          <ul className="grid gap-sm">{compareReferenceDecisions(comparison.data.decisions, versao.data.decisions).map((row) =>
            <li key={`${row.accountCode}/${row.centerCode ?? ''}`} className="grid gap-xs rounded-md border border-border p-sm text-body-sm">
              <p className="font-mono tabular-nums">{row.accountCode} · {row.centerCode ?? 'Base'} · {
                { ADDED: 'Adicionada', REMOVED: 'Removida', CHANGED: 'Alterada', UNCHANGED: 'Sem alteração' }[row.change]}</p>
              <p>Antes: {describeDecision(row.before)}</p><p>Depois: {describeDecision(row.after)}</p>
            </li>)}</ul>
        </section> : null}
      </> : null}
    </section> : null}
    {pacotesHistoricos.length > 0 ? <details className="rounded-md border border-border p-md">
      <summary className="cursor-pointer text-label-md">Pacotes históricos ou indisponíveis</summary>
      <ul className="mt-sm grid gap-xs">{pacotesHistoricos.map((item) => <li key={item.id} className="text-body-sm">{item.sourceDocument} · {item.revision} · {rotuloStatus(item.status)}</li>)}</ul>
    </details> : null}
  </section>;
};
