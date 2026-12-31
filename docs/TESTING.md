# TESTING.md — Estratégia de teste, evidência e relatório

> **Normativo.** O que se testa, como se classifica, o que conta como prova e o que nunca conta.
> Aceite de entrega é **CI verde** (`CLAUDE.md`). Este documento define o que precisa estar verde.

---

## 1. Princípios

1. **Testa-se comportamento, não implementação.** Teste que quebra em refactor sem mudança de comportamento é custo, não prova.
2. **O risco manda no esforço.** Isolamento de tenant, cálculo tributário, partida dobrada, idempotência de manifestação e prazo do eSocial concentram o risco do produto. Botão que abre modal, não.
3. **Ausência de ambiente é `not_run`, nunca `pass`** (`CLAUDE.md`). Falha de worker ou falta de infraestrutura jamais vira PASS.
4. **Correção de bug entra com teste de regressão** quando há comportamento verificável; sem teste viável, a PR registra o motivo e a prova alternativa (`CLAUDE.md`).
5. **Teste instável é defeito.** Rerun não resolve, quarentena sem issue `[FIX]` é remoção de prova.
6. **Nada de teste contra órgão de governo em CI de PR.** Sefaz e eSocial entram por dublê contratual; o ambiente real é prova condicional.

---

## 2. Categorias obrigatórias

As quatro categorias de `CLAUDE.md`, com a fronteira explícita:

| Categoria | Job de CI | Escopo | Ferramenta | Dublê |
|---|---|---|---|---|
| **regras** | `test-regras` | funções puras: motor tributário, partida dobrada, motor de obrigações, conciliação multi-critério, validadores de CPF/CNPJ/chave, formatadores, máquina de estados | Vitest | tudo em memória; "agora" injetado |
| **banco** | `test-banco` | migrations, **RLS de dois níveis**, repositórios, transação, constraint, índice, append-only | Vitest + Postgres efêmero (Testcontainers ou service container) | banco real, sem mock de SQL |
| **tela** | `test-tela` | componente e fluxo de UI: estados, validação, máscara, acessibilidade, procedência de IA | Vitest + Testing Library + `jest-axe` | API por MSW |
| **E2E** | `e2e` | caminho crítico ponta a ponta no navegador | Playwright | órgão governamental por dublê contratual |

Categoria não aplicável à fatia é declarada como tal na PR — **não omitida**.

---

## 3. Prova obrigatória por tipo de risco

### 3.1 Isolamento de tenant (RLS) — a prova mais importante do produto

O PRD exige teste automatizado de RLS em **100% das tabelas sensíveis** no caminho de aplicação padrão (§4.6).

Para toda tabela transacional nova, `test-banco` prova:

- [ ] Usuário do tenant A **não lê** linha do tenant B;
- [ ] Usuário do tenant A **não escreve** em linha do tenant B (INSERT, UPDATE, DELETE);
- [ ] Usuário do escritório **fora da carteira** não lê dado da empresa;
- [ ] Usuário `cliente_portal` lê **estritamente** o próprio `empresa_id`;
- [ ] Consulta sem `tenant_id`/`empresa_id` no contexto **não retorna nada** — nunca retorna tudo;
- [ ] `tenant_id` e `empresa_id` existem, são `NOT NULL` e estão indexados;
- [ ] Impersonation de super-admin usa **role de serviço separada** e gera entrada no log global.

**Anti-drift:** um teste varre o schema e falha se existir tabela transacional sem `tenant_id`/`empresa_id`, sem índice ou sem política de RLS habilitada. Tabela nova não pode escapar por esquecimento. Esse teste é validado pelo `gate` e **não pode ser removido** ([`CI-PR.md`](CI-PR.md) §4).

### 3.2 Cálculo fiscal e contábil

- [ ] Teste de tabela com casos reais por regime (Simples, Presumido, Real);
- [ ] **Vigência:** regra cadastrada com vigência futura não altera apuração já fechada (PRD §6.5);
- [ ] **Reprodutibilidade:** recálculo de período fechado devolve exatamente o mesmo resultado;
- [ ] **IBS/CBS:** documento emitido a partir de 03/08/2026 é apurado com os campos novos;
- [ ] **Partida dobrada:** todo lançamento tem contrapartida válida e o razão fecha no período (PRD §6.5);
- [ ] **Arredondamento** explicitado e testado nas bordas — meio centavo, rateio, alíquota;
- [ ] **Nenhum float** no caminho de dinheiro ([ADR-005](adr/ADR-005-representacao-de-dinheiro.md)).

### 3.3 Integração governamental (DF-e, eSocial)

- [ ] **Idempotência:** mesmo NSU ou mesma chave de acesso reprocessados não duplicam documento (PRD §5.3);
- [ ] **Controle de NSU:** nenhuma requisição é emitida em violação do `tempoMedio`; lote de 50 respeitado; Rejeição 656 não ocorre em operação normal (PRD §5.4);
- [ ] **Retry exponencial** e alerta após 3 falhas;
- [ ] **Manifestação:** Confirmação, Desconhecimento e Operação não Realizada **nunca** são transmitidas sem aprovação humana registrada — teste que falha se o caminho automático existir;
- [ ] **Ciência da Emissão** automática registrada com autor `agente`;
- [ ] **XML original** recuperável com hash validado;
- [ ] Contrato do órgão testado por **fixture de XML real anonimizado**, versionada no repositório.

Chamada real a Sefaz/eSocial é **prova condicional**: roda fora da CI de PR, contra homologação, e é declarada `not_run` quando o ambiente não estiver disponível.

**Signer e dublês mTLS (SPEC-012).** Os dublês locais de DF-e e eSocial são servidores mTLS reais, com a PKI de teste gerada a cada rodada (`pnpm signer:segredos`). Provas de infraestrutura que exigem a composição no ar (`pnpm check:signer-infra`, também no job `e2e` da CI): o Signer **não publica porta** e a rede dele é `internal`; da API a identidade `api` alcança o Signer, sem certificado o handshake é recusado e a alçada da `api` não inclui assinar; o token `signer-leitura` lê o dado do segredo e nada mais, e a API não lê nada em `kv/`. Sem a composição ou sem o Vault, cada uma é **pulada com a razão explícita** (`not_run`), nunca PASS. O E2E `spec-012-signer-mtls` percorre a jornada contra essa pilha (cadastro → diagnóstico automático → teste manual → papéis → falha de finalidade → incidente e recuperação → desativação) e varre respostas, logs dos contêineres e artefatos atrás de senha, token e chave.

### 3.4 Agentes de IA e HITL

- [ ] **LLM nunca calcula:** teste prova que o resultado fiscal vem do motor determinístico, mesmo com o LLM devolvendo outro número;
- [ ] **Threshold:** score abaixo do corte escala para humano;
- [ ] **Fila HITL:** aprovar executa, rejeitar não executa e gera feedback, timeout de 24h escala para supervisor;
- [ ] **Isolamento vetorial:** busca no pgvector nunca retorna embedding de outro tenant/empresa;
- [ ] **Trilha:** toda decisão de agente registra prompt, contexto, ferramenta, score, custo e aprovador;
- [ ] Resposta de LLM é tratada como **dado hostil** — validada por schema antes de qualquer uso.

O LLM é **sempre dublado** em teste automatizado. Avaliação de qualidade de modelo é rotina própria, fora do gate de PR.

### 3.5 Tela

- [ ] Os quatro estados: carregando (Skeleton), vazio (variante correta), erro (com `correlationId`), sucesso;
- [ ] Validação e máscara de cada campo BR ([`FRONTEND.md`](FRONTEND.md) §9), incluindo colar valor formatado;
- [ ] Ação destrutiva exige confirmação; ação em lote exibe contagem e escopo;
- [ ] Valor sugerido por IA aparece com marca, score e fonte, e **Aceitar/Rejeitar visíveis**;
- [ ] Acessibilidade: `jest-axe` sem violação crítica, navegação por teclado, foco visível;
- [ ] Nenhum dado da empresa anterior permanece após troca de empresa.

### 3.6 E2E (caminho crítico)

Mínimo por MVP:

1. Login → seleção de empresa → dashboard com semáforo;
2. Cadastro de empresa com CNPJ válido → aparece na listagem;
3. Upload de certificado A1 inválido/expirado → rejeitado com mensagem correta;
4. Inbox de manifestação → aprovar uma sugestão → trilha registrada;
5. Onboarding: importar CSV com linhas boas e ruins → relatório de aceitas e rejeitadas, sem interromper o restante.

E2E roda nos **dois temas** quando a fatia tem prova visual.

**Importação do plano de contas (SPEC-013).** O E2E `spec-013-plano-contas` cobre o item 5 contra a composição real (API, workers, Redis/BullMQ, MinIO e PostgreSQL com RLS), sem dublê no caminho da importação: CSV legado em Latin-1 com `;` → mapeamento → validação parcial → prévia → confirmação → plano atualizado → relatório CSV → histórico, conferindo no banco e na fila (Redis) o `correlationId` do envio. Contrafactuais: arquivo acima de 10 MB e de 10.000 linhas (gerados na execução, fora do repositório), cabeçalho inválido, só cabeçalho, zero linhas válidas, ciclo, pai ausente e rejeitado (inclusive a filha de conta arquivada trazida no lote), filha de pai analítico, código repetido, conta arquivada, conflito concorrente (409), falha do worker, reenvio idêntico e cancelamento; permissões, notificação só do iniciador, pendência e a etapa opcional do onboarding. A falha do worker **não derruba contêiner** (as specs de importação rodam encadeadas, uma por vez; o resto da suíte segue em paralelo): pausa só a fila de validação do plano e aponta o original da tentativa para um objeto que o MinIO recusa, até o BullMQ esgotar as 5 tentativas. As fixtures pequenas ficam em `tests/e2e/fixtures/*.csv` com os bytes exatos (`-text` no `.gitattributes`). As provas visuais (`<estado>-<tema>-<largura>.png`, CLARO/ESCURO em 768/1024/1440) e o axe (WCAG 2.1 A/AA, injetado a partir do `axe-core` do workspace) de cada estado-chave saem em `test-results/SPEC-013/e2e/provas/`.

**Importação de empregados (SPEC-014).** O E2E `spec-014-importacao-empregados` cobre o mesmo item 5 para a base de empregados, contra a mesma composição real e sem dublê no caminho da importação: CSV legado em Latin-1 com `;` (cabeçalho de ERP, linhas em branco no fim) → mapeamento dos cinco campos → validação parcial → prévia → confirmação → base atualizada → relatório CSV → histórico, conferindo no banco e na fila (Redis) o `correlationId` do envio. A jornada é também a reimportação: chave CPF + matrícula nova inclui, existente atualiza só nome, nascimento e admissão, ausente fica intacta, arquivada é rejeitada e não reativa, e o mesmo CPF com outra matrícula (`00400` ≠ `400`) é outro empregado. Contrafactuais: arquivo acima de 10 MB e de 10.000 linhas e um ZIP com extensão `.csv` (gerados na execução, fora do repositório), o modelo do ContaIA baixado pela tela e importado de volta, cabeçalho inválido, só cabeçalho, mapeamento incompleto, CPF inválido, data impossível (`31/02/1990`) e ambígua (`1/2/20`), nascimento igual à admissão, nome em branco, chave repetida (todas as ocorrências rejeitadas), zero linhas válidas (a pendência segue e o onboarding não bloqueia), conflito concorrente (409 → nova validação), falha do worker, reenvio idêntico (reuso sem nova notificação), mesmo arquivo com outro mapeamento (nova tentativa), confirmação repetida em sequência e em paralelo (uma aplica, a outra 409 `ESTADO_INVALIDO_PARA_ACAO`, sem empregado nem aviso duplicado) e cancelamento. A falha durante a aplicação (transação revertida inteira) é provada na integração da API (`empregados.service.integration.test.ts`, trigger de falha), não no E2E. Permissões por papel — o papel personalizado de DP opera (o `dp` padrão só existe no MVP-3), contador e auditor consultam e baixam sem importar nem confirmar, auxiliar não acessa, fora da carteira 403, outro escritório 404 —, notificação do iniciador e dos `admin_escritorio` com a empresa na carteira (contador, auditor e administrador sem carteira não recebem), pendência e a etapa opcional de empregados do onboarding, a aba sem edição, arquivamento ou reativação, e nenhum CPF ou nome do CSV nos logs da API e dos workers. Como na SPEC-013, a falha do worker **não derruba contêiner**: pausa só a fila `empregados-validacao` (a do plano de contas, usada pela spec-013 e pela spec-015, não é tocada: as specs de importação rodam uma por vez, em cadeia) e aponta o original da tentativa para um objeto que o MinIO recusa, até o BullMQ esgotar as 5 tentativas; o `afterAll` retoma a fila mesmo se a prova cair no meio. Os auxiliares de API, fila, armazenamento e prova visual são os da SPEC-013 (`tests/e2e/fixtures/plano-contas.ts`), parametrizados pelo domínio; o que é de empregados fica em `tests/e2e/fixtures/empregados.ts`. As fixtures pequenas ficam em `tests/e2e/fixtures/empregados*.csv` com os bytes exatos (`-text` no `.gitattributes`). As provas visuais (`<estado>-<tema>-<largura>.png`, CLARO/ESCURO em 768/1024/1440), o axe (WCAG 2.1 A/AA, em 1024 px por tema; 768 e 1440 só medem rolagem horizontal, como na F13) de cada estado-chave e a captura do protótipo de referência (`referencia-code-html-1440.png`) saem em `test-results/SPEC-014/e2e/provas/`, com um `COMPARACAO.md` local de apoio; a comparação com a referência que vale como evidência está no corpo da PR; com esse escopo, as da spec-013 (mesmos nomes de estado, rodando em cadeia antes desta) vão para a subpasta `provas/spec-013/`.

**Importação de planilhas XLSX e ODS (SPEC-015).** **Serialização das specs de importação:** as specs 013, 014 e 015 usam as mesmas filas de validação (`plano-contas-validacao`, `empregados-validacao`) nos mesmos workers, e a prova de falha de cada uma pausa a fila do seu domínio; rodando em paralelo, os jobs de uma ficariam parados durante a pausa da outra e as retomadas se cruzariam. Por isso o `playwright.config.ts` as põe em projetos encadeados por `dependencies` (`importacao-013` → `importacao-014` → `importacao-015`, cada um com o seu `testMatch`), e o projeto `chromium` roda o resto da suíte em paralelo (com `testIgnore` das três); em CI continuam 2 workers. Consequência: se uma delas falha, as seguintes da cadeia não rodam, e rodar uma só localmente também roda as anteriores (`--project=importacao-015` lista 54 testes: 18 da 013, 20 da 014 e 16 da 015). O E2E `spec-015-importacao-planilhas` cobre XLSX e ODS como entrada dos dois domínios, contra a mesma composição real (o leitor de planilha roda no processo filho dentro dos contêineres da API e dos workers) e sem dublê no caminho da importação. Uma jornada XLSX e uma ODS por domínio, sobre planilhas **regravadas pelo LibreOffice** e versionadas em `packages/planilhas/fixtures/{plano-contas,empregados}-libreoffice.{xlsx,ods}` (um XLSX montado pelo construtor do pacote — título na linha 1, linha 2 em branco, cabeçalho na 3, linha 6 oculta, fórmula e mescla dentro e fora das colunas mapeadas; nos ODS, três abas com a de dados na posição 2 e uma vazia — passado por `soffice --headless --convert-to xlsx|ods`; a CI só lê os bytes): escolha do arquivo → leitura → aba única ou escolhida entre várias (a vazia recusada) → cabeçalho sugerido e alterado para a linha 3 (título ignorado, linha oculta processada e contada) → mapeamento por letra → validação parcial (fórmula e mescla em coluna mapeada rejeitam só a linha, fora das mapeadas nada acontece) → prévia com o grupo "Planilha lida" → confirmação → base → relatório CSV → histórico com formato, aba e cabeçalho, conferindo no banco a configuração e os diagnósticos da tentativa e os eventos `SELECAO_DE_PLANILHA` e `LEITURA_PLANILHA`. Nos empregados, CPF numérico com máscara, matrícula numérica com `00000` e data nativa valem o exibido; número serial em formato que não é data é rejeitado. Os modelos oficiais XLSX e ODS de cada domínio são baixados pela tela, importados de volta e confirmados (e guardados em `provas/modelos/` para a conferência manual no LibreOffice). Equivalência: o mesmo conteúdo em CSV, XLSX e ODS (o `plano-parcial.csv` e o `empregados-legado.csv`, com tipos nativos no XLSX) dá os mesmos totais, as mesmas rejeições — hierarquia do plano e duplicidade de empregados incluídas — e a mesma base aplicada. Contrafactuais, montados na execução com os construtores de `@contaia/planilhas/testes` (lidos do `dist`, que o `pnpm build` gera; nada grande entra no repositório): `.xls` (o real do LibreOffice, também renomeado `.xlsx`), `.xlsm` (também renomeado), XLSX criptografado, ZIP truncado, CSV com extensão `.xlsx`, bomba de ZIP com tamanho declarado mentiroso, acima de 10 MB e de 10.000 linhas, cabeçalho mesclado (bloqueia o mapeamento até outra linha), configuração incompleta, reenvio idêntico (reuso sem aviso novo), troca de aba, de cabeçalho e de mapeamento (novas tentativas sobre o mesmo objeto), permissões por papel nos dois domínios, carteira e tenant, serviço de leitura ocupado — 503 `SERVICO_OCUPADO` real com `Retry-After`: a leitura da tela fica retida no navegador, que reenvia o mesmo pedido à API até ela responder 503 com as duas vagas tomadas por planilhas pesadas e entrega à página essa resposta real (prazo de 60 s, com falha explícita se o 503 não vier) — e falha do worker (mesma técnica das SPEC-013/014: pausa a fila `plano-contas-validacao` pelo tempo do envio, retoma no `finally` do próprio teste e aponta o original para um objeto que o MinIO recusa, até o BullMQ esgotar as 5 tentativas; nenhum contêiner é parado). Nenhum CPF, nome ou valor de célula das planilhas aparece nos logs da API e dos workers. As provas visuais (`<estado>-<tema>-<largura>.png`, 21 estados, CLARO/ESCURO em 768/1024/1440, axe WCAG 2.1 A/AA em 1024 px por tema e rolagem horizontal nas três larguras) e a captura do protótipo saem em `test-results/SPEC-015/e2e/provas/`, com um `COMPARACAO.md` local de apoio; a comparação que vale como evidência está no corpo da PR. Com esse escopo, as provas da spec-013 e da spec-014 (que rodam antes, na cadeia) vão para as subpastas `provas/spec-013/` e `provas/spec-014/`.

**Motor tributário base versionado (SPEC-016).** O E2E `spec-016/motor-tributario` usa Keycloak, PostgreSQL, API e Web reais (não usa cofre, workers nem dublês) e roda no projeto `chromium`, em paralelo com o resto, porque só mexe na identidade de regra `COFINS · Lucro Real · Compra de insumo`, no escritório `1616…` e nos usuários `e2e-f16-*`; o catálogo é global, então a limpeza apaga só essa identidade (como dono do banco, com os gatilhos desligados na própria conexão). **Pré-requisitos:** `pnpm db:seed` (publica as 7 versões de teste não oficiais: ICMS e a transição IBS/CBS de 2026 para 2027) e o realm importado com o usuário `super.admin` (um Keycloak criado antes da F16 precisa reimportar o realm). A jornada: `super_admin` cria, publica, simula e arquiva; regra futura publicada não altera o cálculo do passado (2026-06-15 segue na versão 1, 2027-03-10 usa a 2); vigência sobreposta é recusada (409 `TAX_RULE_OVERLAPPING_VALIDITY`) e a versão segue rascunho; versão arquivada deixa de ser aplicável (422 `TAX_RULE_NOT_APPLICABLE`, sem cálculo improvisado); a auditoria registra o ciclo na ordem; a contadora só lê e leva 403 `PLATFORM_ADMIN_REQUIRED` ao escrever; a NF-e de teste (a fixture do parser, com um marcador único no emitente) é analisada, completada e calculada por item e no total, o valor declarado é comparado (CBS calculado R$ 1,84 × declarado R$ 1,89) e o marcador **não aparece em nenhuma tabela `app.*`** (varredura de todas as tabelas); o auxiliar fica sem acesso. As listagens usam os filtros da URL, para a prova não depender de a regra cair na primeira página de um catálogo maior. As provas visuais (`<estado>-<tema>-<largura>.png`, 6 estados, CLARO/ESCURO em 768/1024/1440, axe WCAG 2.1 A/AA em 1024 px por tema e rolagem horizontal) saem em `test-results/SPEC-016/e2e/provas/`, sem o toast na captura (o contraste do `richColors` do Sonner é o padrão global, fora desta fatia). Rodar só esta spec contra uma pilha local (sem o `webServer` do Playwright): `DATABASE_URL=… KEYCLOAK_ISSUER_URL=… WEB_PORT=… PROVA_ESCOPO=SPEC-016 pnpm exec playwright test --config tests/e2e/playwright.sem-servidor.config.ts tests/e2e/spec-016/motor-tributario.spec.ts --project=chromium`; passar o caminho do arquivo (um filtro por nome roda a suíte toda).

---

## 4. Pirâmide e proporção

```
        E2E        ~5%   caminho crítico, lento, caro
     tela/banco    ~25%  comportamento com dependência real
       regras      ~70%  domínio puro, milissegundos
```

Suíte invertida (muito E2E, pouca regra) é lenta, instável e não diz onde quebrou. Se um bug de cálculo só é pego pelo E2E, falta teste de regra.

---

## 5. Cobertura

**Piso por categoria de risco, sem número global** ([ADR-008](adr/ADR-008-politica-de-cobertura.md)):

| Alvo | Piso | Bloqueia gate |
|---|---|---|
| Motor de regras tributárias, partida dobrada, motor de obrigações, conciliação, validadores | **95% de linhas e 100% dos invariantes documentados** | sim |
| Políticas de RLS e repositórios | **100% das tabelas sensíveis cobertas pelo anti-drift** | sim |
| Casos de uso da API | **80% de linhas** | sim |
| UI | sem piso numérico — prova por estado de tela + E2E do caminho crítico | sim (pela ausência de prova, não pelo número) |
| Adaptadores, DTO, configuração | sem piso | não |

Número global de cobertura é métrica ruim: premia testar o que é fácil. **Cobertura é chão, não teto** — 95% num motor sem teste de borda não vale nada.

---

## 6. Dados de teste

- **Dados reais estão previamente autorizados no ambiente local quando necessários.** Fixtures geradas ou anonimizadas continuam válidas quando forem suficientes para a prova.
- Fixtures de XML ficam versionadas em `tests/fixtures/`, com a origem documentada (layout, versão, órgão).
- Fábrica de dados (`factory`) por entidade, com padrão válido e sobrescrita por caso — nada de objeto literal copiado entre testes.
- **"Agora" injetado**, nunca `new Date()` dentro da função testada (`CLAUDE.md`). Teste de prazo fiscal congela o relógio.
- Banco de teste é **efêmero e recriado por execução** — teste que depende de ordem ou de resíduo é defeito.

---

## 7. Evidência e relatório

**F47/SPEC-047 — retomada.** A integração `apps/api/src/plano-referencial/plano-referencial.service.integration.test.ts` usa PostgreSQL real como `contaia_app`: prévia sem efeitos, CSV atômico/idempotente, drift F39, negativa auditada após rollback, publicações concorrentes com versões monotônicas, confirmação concorrente de uma prévia sem duplicação, período especial comprovado e paginação/filtros no SQL. As mutações compartilham a trava de empresa da F39 antes de ler o catálogo. O domínio prova período inválido/ausente, tipo sem curadoria, 2026 ordinário indeterminado e compatibilidade contábil.

A tela possui testes de regressão para o formatador de auditoria em São Paulo, comparação imutável por conta/centro, filtros na URL, Simples opcional, recorte especial e estados remotos. O E2E F47 foi ampliado para edição manual após CSV, substituição/comparação de versões, situação especial e leitura do auditor com mutação HTTP recusada. A existência do teste **não** equivale a execução: a PR registra os resultados e `not_run` separadamente. O escopo de artefatos da CI passa a `SPEC-047`; mantém regras, banco, tela, E2E, anti-drift e append-only.

**F24/SPEC-024:** a evidência cobre canonicalização/redaction (regras), migração limpa, append-only, captura transacional e RLS (banco), lista/detalhe redigido/vazio/acessibilidade automatizada (tela), e revelação autorizada apenas a `admin_escritorio` com justificativa, confirmação, checagem de hash e evento append-only. A captura atual parte dos campos que F20–F22 persistem; não comprova prompt/contexto/ferramentas inexistentes nas origens. Exportação JSON/CSV é assíncrona, enfileirada, gera artefato com hash, registra manifesto/download e expira em 24 horas; banco focado e matriz RLS passaram após migration limpa. E2E de origem até exportação e prova visual autenticada em CLARO/ESCURO, 768/1024/1440 permanecem `not_run` nesta execução.

Toda execução produz artefato bruto rastreável por **SPEC/issue** (`CLAUDE.md`):

```
test-results/
  <SPEC-NNN|FIX-N|INFRA-N>/
    regras/     junit.xml · coverage/
    banco/      junit.xml · coverage/ · rls-matrix.json
    tela/       junit.xml · a11y.json
    e2e/        report/ · traces/ · screenshots/{claro,escuro}/
    resumo.json
```

`resumo.json` por categoria: total, passou, falhou, pulado, **`not_run` com motivo**, duração, cobertura.

O job `gate` consolida, **não reexecuta** ([`CI-PR.md`](CI-PR.md) §2), e valida:

- toda categoria obrigatória reportou;
- anti-drift de RLS e de append-only passou;
- nenhum `not_run` sem motivo declarado;
- o relatório referencia a SPEC/issue da PR.

A tabela **Validação executada** da PR ([`PRS.md`](PRS.md) §2) aponta para esses artefatos. Afirmação sem artefato não é prova.

---

## 8. Mudança em teste, workflow ou gerador de relatório

Exige self-check e verificação do próprio relatório (`CLAUDE.md`):

- [ ] O relatório mudou como se esperava, e o motivo está na PR;
- [ ] Nenhuma categoria sumiu do agregado;
- [ ] Nenhum teste passou a ser pulado silenciosamente;
- [ ] Se tocou UI ou fluxo crítico, há prova visual/E2E anexada.

Redução de escopo de suíte é **mudança de contrato de prova** e exige justificativa explícita — não entra de carona em PR de feature.

---

## 9. Dependências de versão

Dependência web/mobile que não suporte **Node 24**, ou dependência de backend incompatível com a versão de Python fixada, é **bloqueio explícito**: documentar o erro e ajustar a matriz só com justificativa. **Nunca degradar versão em silêncio** (`CLAUDE.md`).

---

## Referências

- [`CI-PR.md`](CI-PR.md) · [`PRS.md`](PRS.md) · [`REVIEW.md`](REVIEW.md) · [`FRONTEND.md`](FRONTEND.md) · [`CONVENTION.md`](CONVENTION.md) · [`ARCHITECTURE.md`](ARCHITECTURE.md)
- [Vitest](https://vitest.dev) · [Testing Library](https://testing-library.com) · [Playwright](https://playwright.dev) · [Testcontainers](https://testcontainers.com) · [MSW](https://mswjs.io)
