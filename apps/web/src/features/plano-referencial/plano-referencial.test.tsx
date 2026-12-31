import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PlanoReferencial } from './plano-referencial';

const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('../importacao/api', () => ({ ler: request }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('next/navigation', async () => {
  const { useSyncExternalStore } = await import('react');
  const subscribe = (callback: () => void) => {
    window.addEventListener('popstate', callback);
    return () => window.removeEventListener('popstate', callback);
  };
  return { useSearchParams: () => new URLSearchParams(useSyncExternalStore(subscribe, () => window.location.search, () => '')) };
});

const packageFixture = {
  id: 'pkg', authority: 'RFB', sourceDocument: 'ECF leiaute 12', sourceUrl: 'https://example.test',
  layout: '12', revision: '2026-09-24', coveredCalendarYears: [2025], coveredSpecialSituations: [],
  downloadedAt: '2026-11-29T00:00:00Z', sourceSha256: 'a'.repeat(64), canonicalSha256: 'b'.repeat(64), status: 'AVAILABLE',
};
const mapping = (id: string, version: number | null, status: string) => ({
  id, version, status, revision: 0, calendarYear: 2025, taxRegime: 'LUCRO_PRESUMIDO', specialSituation: null,
  packageId: 'pkg', applicability: 'APPLICABLE', canonicalSha256: version === null ? null : 'c'.repeat(64),
  createdAt: '2026-11-29T00:00:00Z', publishedAt: version === null ? null : '2026-11-29T01:00:00Z',
});
const consultation = {
  company: { id: 'company', name: 'Empresa', cnpj: '12345678000190' }, calendarYear: 2025,
  taxRegime: 'LUCRO_PRESUMIDO', specialSituation: null, applicability: 'APPLICABLE', selectedPackageId: 'pkg',
  packages: [packageFixture], mappings: [mapping('draft', null, 'DRAFT')],
  eligibleAccounts: [
    { id: 'account', code: '1.1', name: 'Caixa', nature: 'devedora', accountClass: 'ASSET', costCenterPolicy: 'OPTIONAL', complete: true },
    { id: 'liability', code: '2.1', name: 'Fornecedores', nature: 'credora', accountClass: 'LIABILITY', costCenterPolicy: 'OPTIONAL', complete: true },
  ],
  eligibleCenters: [], referenceAccounts: [], draftDecisions: [],
};
const decision = { accountCode: '1.1', centerCode: null, kind: 'MAPPED', referenceCode: '1.01', reason: null };
const versionFixture = (version: number) => ({
  mapping: { id: `version-${version}`, status: version === 1 ? 'SUPERSEDED' : 'PUBLISHED',
    version, canonicalSha256: 'c'.repeat(64), sourceDocument: 'ECF leiaute 12',
    sourceUrl: 'https://example.test', packageRevision: '2026-09-24', packageSha256: 'b'.repeat(64), sourceSha256: 'a'.repeat(64),
    packageCanonicalSha256: 'b'.repeat(64), discardedAt: null },
  decisions: [{ ...decision, referenceCode: version === 1 ? '1.01' : '1.02' }],
  events: [{ action: 'PUBLISHED', result: 'SUCESSO', occurredAt: '2026-12-31T02:30:00Z' }],
});
const show = (readOnly = false) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })}>
    <PlanoReferencial empresaId="company" somenteLeitura={readOnly} />
  </QueryClientProvider>,
);

beforeEach(() => {
  request.mockReset();
  window.history.replaceState(null, '', '/');
  const original = window.history.replaceState.bind(window.history);
  vi.spyOn(window.history, 'replaceState').mockImplementation((data, unused, url) => {
    original(data, unused, url);
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
  Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() });
});
afterEach(() => { vi.restoreAllMocks(); });

describe('plano referencial final — SPEC-047', () => {
  it('apresenta carregamento e erro sem liberar mutações', async () => {
    let reject: (cause: Error) => void = () => undefined;
    request.mockReturnValue(new Promise((_resolve, failure) => { reject = failure; }));
    show();
    expect(screen.getByText('Consultando a cobertura oficial…')).toBeInTheDocument();
    reject(new Error('indisponível'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Falha ao consultar');
    expect(screen.queryByRole('button', { name: 'Criar rascunho do exercício' })).not.toBeInTheDocument();
  });

  it('mantém filtros na URL e filtra nominalmente por classe e cobertura', async () => {
    request.mockResolvedValue(consultation);
    show();
    expect(await screen.findByText('Fornecedores')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('combobox', { name: 'Classe contábil' }));
    fireEvent.click(await screen.findByRole('option', { name: 'Ativo' }));
    expect(screen.queryByText('Fornecedores')).not.toBeInTheDocument();
    expect(window.location.search).toContain('referencialClasse=ASSET');
    fireEvent.click(screen.getByRole('combobox', { name: 'Estado de cobertura' }));
    fireEvent.click(await screen.findByRole('option', { name: 'Mapeadas' }));
    expect(screen.getByText('Nenhuma conta corresponde aos filtros.')).toBeInTheDocument();
  });

  it('expõe o Simples como opcional sem declarar obrigação', async () => {
    request.mockResolvedValue({ ...consultation, taxRegime: 'SIMPLES_NACIONAL', applicability: 'OPTIONAL' });
    show(true);
    fireEvent.click(screen.getByRole('combobox', { name: 'Regime tributário' }));
    fireEvent.click(await screen.findByRole('option', { name: 'Simples Nacional · configuração opcional' }));
    expect(await screen.findByText(/Este cadastro não declara obrigação de ECD ou ECF/u)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Salvar decisões' })).not.toBeInTheDocument();
  });

  it('exige datas válidas e envia o recorte especial completo como datas civis', async () => {
    request.mockResolvedValue({ ...consultation, mappings: [] });
    show();
    await screen.findByText('Pacote aplicável');
    fireEvent.click(screen.getByRole('combobox', { name: 'Exercício civil' }));
    fireEvent.click(await screen.findByRole('option', { name: '2026' }));
    fireEvent.click(screen.getByRole('combobox', { name: 'Situação do exercício' }));
    fireEvent.click(await screen.findByRole('option', { name: 'Extinção' }));
    expect(screen.getByText(/Preencha as três datas/u)).toBeInTheDocument();
    for (const [label, value] of [['Início do período', '01012026'], ['Fim do período', '30062026'], ['Data do evento', '30062026']] as const) {
      fireEvent.change(screen.getByRole('textbox', { name: label }), { target: { value } });
    }
    await waitFor(() => expect(request).toHaveBeenCalledWith(expect.stringContaining('specialSituation=1')));
    fireEvent.click(await screen.findByRole('button', { name: 'Criar rascunho do exercício' }));
    await waitFor(() => expect(request).toHaveBeenCalledWith(expect.stringContaining('/rascunhos'),
      expect.objectContaining({ body: expect.stringContaining('"periodEnd":"2026-06-30"') })));
  });

  it('consulta auditoria sem TypeError e compara decisões entre versões imutáveis', async () => {
    request.mockImplementation(async (path: string) => path.endsWith('/version-1') ? versionFixture(1)
      : path.endsWith('/version-2') ? versionFixture(2)
        : { ...consultation, mappings: [mapping('version-2', 2, 'PUBLISHED'), mapping('version-1', 1, 'SUPERSEDED')] });
    show(true);
    const buttons = await screen.findAllByRole('button', { name: 'Consultar detalhes' });
    fireEvent.click(buttons[0]!);
    expect(await screen.findByText(/30\/12\/2026/u)).toHaveTextContent('23:30:00');
    fireEvent.click(screen.getByRole('combobox', { name: 'Comparar com versão' }));
    fireEvent.click(await screen.findByRole('option', { name: 'Versão 1 · Substituída' }));
    expect(await screen.findByRole('region', { name: 'Comparação entre versões' })).toHaveTextContent('Antes: Mapeada: 1.01');
    expect(screen.getByRole('region', { name: 'Comparação entre versões' })).toHaveTextContent('Depois: Mapeada: 1.02');
    expect(request.mock.calls.every(([, options]) => options === undefined)).toBe(true);
  });
});
