# Plano do harness local — implementação e status em 2026-12-01

> Atualização em 2026-12-03: as recomendações da revisão da PR foram aplicadas sem commit/push/merge. G4–G9 agora examinam diretórios homônimos de artefatos dentro dos sources, reconhecem `createRequire()` imediato e aplicam G7 também ao web; G10 não usa o gitignore. Regressões e robustez de bindings passaram, totalizando 131/131 testes de gates/ambiente e G1–G12 sem findings. Kit revalidado serialmente: baseline verde, 21/21 barradas, sem puladas, clone restaurado limpo e código 0. Para testar alterações não commitadas, o runner corrigido foi importado externamente com raiz explícita para o clone; método em [gates.md](gates.md). Isso encerra a pendência de revalidação dos verificadores descrita no retrato histórico abaixo, não o aceite final de runtime nem a publicação autorizada na main.

Para agentes executores: executar este plano por tarefas, usando subagents para todo trabalho independente. Aplicar o fluxo de desenvolvimento por subagents ou execução de planos com checkpoints. Não iniciar ondas dependentes antes da aprovação do checkpoint anterior.

**Objetivo:** cumprir integralmente o [enunciado](../ENUNCIADO.md), preservando o contrato HTTP e permitindo desenvolvimento paralelo em cópias isoladas.

**Arquitetura:** um projeto Docker Compose por cópia, com Postgres, inicialização, API, worker separado e front. Gates executados sobre o working tree, sem depender do ambiente estar no ar. Documentação curta para agentes e detalhes por assunto.

**Stack:** Node.js LTS compatível com o projeto, Docker Compose, Express, Prisma, Postgres, React, Vite, TypeScript, ESLint, Vitest, dependency-cruiser e Knip.

**Status atualizado em 2026-12-01:** a baseline C0 permanece registrada sem reclassificação em [baseline-harness.md](baseline-harness.md). O commit `35c745e` integrou o harness e passou G1–G12 no hook; a suíte oficial independente, o isolamento simultâneo e em worktree Git real, o fluxo de upload e os bloqueios G1/G2 do hook foram exercitados. Três incidentes reais estão registrados com o hash do commit preventivo. O G11 recebeu correções de escopo para `for`/`switch`, concatenação estática e symlinks; os 126 testes combinados de gates/ambiente passaram nesta validação. A execução integral do kit ainda deve ser repetida após essas mudanças, antes da auditoria final e publicação no fork.

| Checkpoint | Status em 2026-12-01 |
| --- | --- |
| C0 | Baseline histórica mantida sem alteração nem reclassificação; consulte o documento de baseline. |
| C1 | Gates definidos e exercitados; runner G1–G12 passa. Kit 21/21 é evidência histórica anterior às correções finais; nova execução pendente. |
| C2 | Configuração, proxy, composição e seed implementados; aceite formal depende da auditoria final. |
| C3 | Implementação validada em runtime; duas cópias, triagem/upload isolados e suíte oficial independente passaram. |
| C4 | Hook bloqueou G1 e G2 em clone isolado; três incidentes reais estão registrados com o hash do commit preventivo. |
| C5 | Runtime, worktree isolada e blackbox oficial foram verificados. Kit 21/21 histórico, revalidação, auditoria final e publicação do fork pendentes. |

## 1. Decisões e limites

- Ambiente completo em Docker Compose, conforme escolha do usuário.
- Execução com GitHub Copilot e pelo menos uma ferramenta listada no enunciado: Claude Code, Codex, Gemini CLI ou Cursor. Copilot não deve ser tratado como equivalente a essas ferramentas.
- Escrever os gates antes de corrigir as violações existentes.
- Não alterar rotas, corpos, status, códigos de erro, textos fake ou comportamento do front.
- Não modificar a suíte caixa-preta para acomodar a refatoração. Usar também uma cópia oficial independente no aceite.
- Preservar a stack, as pastas e entradas fixas e o padrão de testes unitários.
- Não incluir features, CI, deploy ou disputa entre workers no mesmo banco.
- Os testes de integração continuam existentes, mas não integram G3 nem precisam de banco para executar os gates.
- Não matar processos por porta, apagar volumes por padrão, executar limpeza global do Docker ou sobrescrever alterações do usuário.
- Não usar supressões, exclusões de sources ou imports artificiais apenas para silenciar gates.
- Conferir documentação atual antes da execução. As regras legadas contraditórias devem ser substituídas conforme o enunciado, não perpetuadas.
- Obter autorização pontual para instalar ferramentas novas e remover arquivos legados sem uso, quando exigida pelas instruções vigentes.
- Commits, merge e push somente conforme autorização do usuário; nunca presumir autorização para publicar.

## 2. Achados iniciais que orientaram o trabalho

Esta tabela é um retrato histórico da inspeção inicial, não uma descrição do código atual. As implementações posteriores e suas evidências/limites estão nas fases seguintes.

| Local | Achado confirmado por leitura | Ação planejada |
| --- | --- | --- |
| [Scripts da API](../api/package.json) | Entradas usam arquivo de ambiente; não existe script `migrate` | Usar comandos reais e adaptar execução com ambiente injetado |
| [Configuração da API](../api/src/config/env.ts) | Centraliza somente banco e ambiente de execução | Centralizar demais campos sem exigir banco dos unitários |
| [Rotas de chamados](../api/src/http/routes/tickets.ts) | Importam repositórios, instanciam serviços, usam `any` e OpenAI | Composição externa, tipos e serviço de sugestão |
| [Serviço de anexos](../api/src/services/attachment-service.ts) | Recebe `Request`, importa erro HTTP e usa diretório global | Entrada independente do Express e storage por cópia |
| [Serviço de chamados](../api/src/services/ticket-service.ts) e [notificação](../api/src/services/notification-service.ts) | Ciclo entre `notifyAssignee()` e `formatTicketRef()` | Extrair formatter para módulo neutro efetivamente usado |
| [Seed](../api/prisma/seed.ts) | Cria três usuários, três chamados e respostas sem idempotência | Tornar toda a seed repetível, não apenas os usuários |
| [Cliente de chamados do front](../web/src/api/tickets.ts) | Importa tipos da API e repete URL | Tipos HTTP locais e configuração única |
| [Detalhe do chamado](../web/src/pages/TicketDetailPage.tsx) e [cliente HTTP](../web/src/api/client.ts) | Endereço local fixo | URL relativa e proxy para a API da cópia |
| [Aplicação HTTP](../api/src/http/app.ts) | CORS com origem fixa | Configuração compatível com endereços dinâmicos |
| [Integração de IA](../api/src/integrations/ai-client.ts) | Já oferece classificação e sugestão fake/real | Reutilizar preservando resposta fake |

Não assumir que G1, G3 ou G10 passam: isso depende de execução. Não converter hipóteses ou conclusões de exploração em evidências de runtime.

## 3. Coordenação obrigatória por subagents

### Política de execução

1. O agente principal atua como coordenador: mantém o plano, congela interfaces, atribui ownership, revisa resultados e integra mudanças.
2. Toda tarefa independente de implementação, investigação ou revisão deve ser delegada a subagent. Trabalho dependente permanece sequencial até sua interface ser estabilizada.
3. Subagents de implementação concorrentes trabalham em worktrees e branches próprias criadas a partir do mesmo checkpoint. Não editar o mesmo checkout em paralelo.
4. Exploração e revisão somente leitura podem acontecer em paralelo sem worktree adicional.
5. Atribuir um único proprietário a cada arquivo. Mudança fora do escopo exige solicitação ao coordenador; não fazer edições concorrentes silenciosas.
6. Configurações e manifests compartilhados têm dono único. Subagents solicitam dependências; o coordenador atualiza manifests e lockfiles em lote.
7. Cada subagent recebe prompt autocontido: objetivo, requisitos, base commit, arquivos permitidos, interfaces, testes e proibições.
8. Cada entrega informa arquivos alterados, testes/comandos e saídas, violações restantes, incidentes reais e dependências para integração. Não aceitar apenas “concluído”.
9. Depois de cada onda, revisar diffs, integrar uma entrega por vez e verificar o conjunto. Corrigir conflitos explicitamente.
10. Kit, hook, seed e testes que mutam o repositório não podem disputar o mesmo checkout ou banco. Executar serialmente ou em clones completamente separados.

### Ondas de paralelismo

| Onda | Subagents concorrentes | Dependência / checkpoint |
| --- | --- | --- |
| P0 | `Explore`: inventário de ambiente; `Explore`: contrato/testes; `Explore`: gates e código morto | Somente leitura; coordenador executa baseline e consolida achados |
| P1 | G-A: G1/G2/G3 e adaptadores de resultados; G-B: regras de dependência e G5/G9; G-C: G10; `software-architect`: revisão somente leitura do isolamento | Coordenador define protocolo dos resultados e manifests antes de despachar |
| P2 | E: ambiente e seed; A: refatoração API; W: refatoração web | Gates escritos; configuração, erros/DTOs e interfaces de composição estabilizados |
| P3 | R: G11/G12 e fixtures próprias; D: documentação detalhada; `code-reviewer`: revisão da API; `software-architect`: revisão do ambiente | Interfaces da seed estáveis e resultados de P2 disponíveis |
| P4 | V-A: kit/variantes; V-B: duas cópias e blackbox; V-C: auditoria documental e estática | Checkout/clone separado para cada frente; hook testado depois no clone isolado |
| P5 | `code-reviewer`: revisão final; coordenador: consolidação das evidências | Todas as verificações concluídas; integração na `main` mediante aprovação |

**Limite prático:** preferir três subagents de implementação simultâneos. A revisão somente leitura pode rodar junto; expandir concorrência somente quando recursos e ownership permitirem.

### Ownership da onda P2

- **E — Ambiente:** Compose, imagens Docker, scripts de ciclo de vida, rotina da seed e testes dela. Não editar HTTP, serviços de negócio ou web.
- **A — API:** domínio, composição, serviços e seus testes, repositórios, HTTP, integrações e worker. Não editar Compose, seed, web ou manifests compartilhados.
- **W — Web:** sources e configuração Vite. Não editar API, Compose ou manifests compartilhados.
- **Coordenador:** manifests/lockfiles, configuração compartilhada, protocolo dos gates, instruções para agentes e integração Git.
- **R — Regras próprias:** módulos/testes dos gates e fixtures próprias; a rotina da seed continua sob ownership E até sua entrega ser integrada.
- **D — Documentação:** detalhes de ambiente, arquitetura, gates e incidentes; índice de agentes e README final revisados pelo coordenador.

Se o script de subida precisar de uma função de configuração da API ou de uma opção do Vite, E solicita a interface a A/W. Não editar seus arquivos por conveniência.

## 4. Fase 0 — Segurança, baseline e instruções

- [ ] Conferir alterações locais, branch e remotes sem pull automático nem troca de branch.
- [ ] Identificar a ferramenta executora da lista aceita e registrar a divisão de trabalho.
- [ ] Despachar as explorações P0 e consolidar os achados verificando o código, não apenas os relatórios.
- [ ] Seguir o [README vigente](../README.md) uma vez, antes de mudar a aplicação, em ambiente descartável se necessário.
- [ ] Se houver porta ocupada, preservar o processo e selecionar ambiente adequado ou registrar impedimento.
- [ ] Executar unitários e caixa-preta; capturar health, autenticação, permissões, lifecycle, stats, suggest e anexos.
- [ ] Testar login com admin, atendente e cliente; confirmar worker fake funcionando.
- [ ] Registrar saídas de baseline e eventuais falhas reais sem corrigir comportamento incidental.
- [ ] Criar o índice inicial de agentes e transformar [CLAUDE.md](../CLAUDE.md) em ponteiro, citando apenas comandos existentes naquele momento.
- [ ] Abrir sessão nova e recriar subagents após a substituição das instruções.

**Checkpoint C0:** baseline documentada, restrições claras, branch preservada e instruções de execução sem contradições conhecidas.

## 5. Fase 1 — Gates primeiro

### Preparação sequencial do coordenador

- [x] Criar pacote raiz e lockfile das ferramentas, após aprovação quando necessária.
- [ ] Consultar documentação oficial atual das versões escolhidas antes de configurar APIs/opções das ferramentas.
- [x] Definir resultado interno dos verificadores: regra, caminho relativo, localização, mensagem e dependência opcional.
- [x] Criar orquestrador que execute todos os verificadores, capture erros de execução e gere resumo determinístico.
- [ ] Despachar P1 com arquivos de configuração separados e ownership definido.

### G1–G3 — Subagent G-A

- [x] TypeScript: verificar API e web com `--noEmit`, cobrindo novos sources, testes e arquivos de tipos, não somente módulos alcançáveis da entrada.
- [x] ESLint/typescript-eslint: zero warnings; barrar `any`, variáveis e imports sem uso. Não criar exceção ampla para variáveis com prefixo underscore.
- [x] Tratar assinaturas obrigatórias do Express sem esconder as violações de variáveis/imports exigidas pelo desafio.
- [x] Vitest: executar somente `api/src/**/*.test.ts`; nunca exigir Postgres ou chave OpenAI para G3.
- [x] Adicionar testes dos adaptadores de diagnósticos e do nome do arquivo em falhas de testes.

### G4–G9 — Subagent G-B

- [x] Resolver imports e reexports, incluindo imports de tipo, caminhos relativos, aliases e formas dinâmicas suportadas pela linguagem/ferramenta.
- [x] G4: todo HTTP sem Prisma ou repositórios.
- [x] G5: análise AST de ambiente fora de config, incluindo acessos por ponto, colchetes e destructuring/aliases pertinentes.
- [x] G6: serviços sem Express, Multer ou HTTP, inclusive tipos e testes colocados na pasta de serviços.
- [x] G7: OpenAI somente em integrations.
- [x] G8: todo web sem dependência de arquivos da API.
- [x] G9: varrer todos os sources, incluindo módulos órfãos e ciclos de tipos; verificar a opção de dependências pré-compilação da versão escolhida por testes, não presumir o default.

### G10 — Subagent G-C

- [x] Configurar Knip para arquivos, exports, exports de tipos e dependências.
- [x] Definir apenas entradas legítimas: API, worker, seed, unitários, integração, front e configurações reconhecidas das ferramentas.
- [x] Verificar exports das entradas e tipos conforme opções da versão instalada.
- [x] Não transformar todo source em entry, nem usar listas de ignore para esconder violações.
- [x] Detectar dependência plantada no manifest mesmo sem instalação.

### Integração e verificação

- [x] Consolidar diagnósticos numa linha por violação: ID, arquivo, dependência quando houver e detalhe opcional.
- [x] Normalizar caminhos e ordenar a saída; deduplicar somente diagnósticos realmente idênticos.
- [x] Reportar arquivos participantes de ciclos, não apenas o nome da regra.
- [x] Falha de ferramenta, parser ou timeout bloqueia o comando e mostra causa; jamais significa aprovação.
- [x] Testar falhas simultâneas, nomes diferentes do kit, imports de tipos, arquivos desconectados e dependências não instaladas.
- [x] Capturar a lista completa de violações do legado para orientar P2.

**Checkpoint C1:** todos os gates definidos e exercitados; código legado pode estar vermelho, mas a saída é completa e verificável. O runner passa no estado atual. O kit integral foi reexecutado serialmente em clone isolado com baseline verde (21/21 barradas, sem puladas e árvore limpa), porém antes das correções finais; não fecha a revalidação atual.

**Status observado:** a baseline legada foi substituída pelo runner G1–G12. Em Node 22.14.0, `npm run gates` passou com 12 regras e 0 findings; a suíte atual combinada de `scripts/gates` e `scripts/env` passou com 126 testes. Isso não comprova runtime Docker nem execução integral do kit, cuja evidência anterior é anterior às correções recentes e precisa ser atualizada.

## 6. Fase 2 — Interfaces compartilhadas

Esta fase é sequencial para impedir que E, A e W inventem contratos incompatíveis.

### Contratos C2 aprovados

| Área | Contrato congelado | Responsável / consumidores |
| --- | --- | --- |
| Configuração API | `parseApiConfig(source)` e `parseWorkerConfig(source)` fornecem `DATABASE_URL` obrigatório no início de cada processo, não durante import. Configuração é passada explicitamente; serviços e testes com doubles podem ser importados sem `DATABASE_URL`. API recebe porta, segredo JWT, diretório de uploads e origem CORS; o client de IA recebe modo/chave; worker recebe modo/chave de IA, intervalo e porta interna de readiness. `AI_MODE` default é `fake`; `OPENAI_API_KEY` é obrigatório somente em `openai`; `TRIAGE_INTERVAL_MS` é inteiro positivo (default 2000); JWT usa `dev-secret` em development/test e exige valor explícito em production. | A define parsers e injeção; E injeta valores no Compose; API e worker consomem. |
| Configuração web | Browser chama somente caminhos relativos `/api/...`. `API_PROXY_TARGET` é configuração apenas do processo Vite, carregada por helper sob `web/src/config/` com a API de ambiente do Vite; o alvo Compose é `http://api:4000`, com `http://localhost:4000` para execução local. Upload e download usam o mesmo proxy; nenhum endereço interno vai ao bundle. O `vite.config.ts` é entrada legítima do Knip para esse helper. | W define Vite/config; E injeta o alvo Compose. |
| Composição | `createApp({ services, corsOrigin })` e fábricas de rotas recebem serviços já compostos. A composição Prisma vive no entrypoint/runtime; importar rotas, serviços ou testes fake não instancia Prisma nem lê ambiente. | A define container e factories; E inicia os entrypoints. |
| Erros | Serviços usam erro neutro `{ code, message }`; o adaptador HTTP mapeia status e mantém `{ error, message }`, incluindo as mensagens atuais. Mapeamentos atuais: `bad_request` 400; `unauthorized`/`invalid_credentials` 401; `not_found` 404; `forbidden` 403; `validation_error` 422; `email_taken`/`invalid_transition` 409; `file_too_large` 413; `unsupported_type` 415; fallback `internal_error` 500. `MulterError` `LIMIT_FILE_SIZE` mapeia para a mensagem atual de 413/`file_too_large`; os demais erros Multer mantêm 422/`validation_error` e a mensagem atual. JSON inválido continua `bad_request` 400. | A implementa erro de aplicação e mapeador HTTP. |
| Anexos | Serviço recebe `(user, ticketId, file?)`; `file` é DTO neutro `{ originalName, mimeType, sizeBytes, buffer }`. Storage recebe diretório por injeção e fornece caminho/metadata para download; HTTP adapta Multer e transmite o arquivo. Limite, MIME, status, códigos, corpo e autorização atuais não mudam. | A define DTO/ports/adapters; E monta diretório por cópia. |
| Seed | `runSeed(store)` executa a lógica real dentro de transação; Prisma e teste em memória implementam o mesmo `SeedStore`. Chaves naturais: usuário por e-mail, chamado por `(customerId, title)`, resposta por `(ticketId, authorId, body)`. Achado existente é reutilizado sem update; os demais campos e IDs são preservados. Execuções reais são serializadas pelo bootstrap/lock por cópia; não há migration nem mudança de schema. | E define adaptador Prisma e teste; A mantém a rotina de domínio se precisar alterar seus dados. |
| Readiness | A readiness pública `/api/health` continua verificando somente API/DB e preserva o contrato atual. Worker continua processo separado e expõe health interno em `WORKER_HEALTH_PORT=4001`, reportando a última iteração completa; health só fica pronto após uma iteração sem falha de ciclo e fica stale após `max(15 s, 3 × TRIAGE_INTERVAL_MS)`. Falha individual marcada como `failed` conta como ciclo concluído se a persistência desse estado funcionar. Endpoint não é publicado no host; bootstrap aguarda API e worker separadamente. | A define sinal do worker; E configura healthcheck e bootstrap. |

O Vite escutará em `0.0.0.0`; o browser não conhece portas internas. Configuração de servidor Vite não será importada pela API nem incluída no bundle do front; o helper fica em `web/src/config/` para respeitar a fronteira de leitura de ambiente. O worker não altera a resposta da API health. As identidades naturais da seed são as chaves imutáveis das fixtures; mudanças em outros campos não são sobrescritas.

“Contratos C2 aprovados” registra as decisões de interface; os checkboxes abaixo acompanham a implementação e só serão marcados após código/testes. Isso não antecipa o Checkpoint C2.

- [x] Centralizar configuração API/web: banco, JWT, IA, uploads, intervalo do worker e endereços.
- [x] Evitar parsing global que torne serviços fake dependentes de banco: separar configuração de runtime ou fornecer setup de teste dentro de config.
- [x] Não ler `process.env` nos testes fora da pasta permitida.
- [x] Definir erro de aplicação neutro, dados de arquivo e DTOs necessários à composição.
- [x] Definir como routes receberão serviços compostos sem importar repositórios ou reexports disfarçados.
- [x] Definir interface testável da seed, necessária posteriormente a G12.
- [x] Definir proxy Vite e entradas de configuração que E usará sem editar web.

**Status C2:** configuração API/web, proxy, composição, DTOs/erros e seed estão implementados e cobertos pelos testes/checks registrados. O ensaio de duas cópias foi executado; o aceite formal segue condicionado à auditoria e à publicação final.

## 7. Fase 3 — Ambiente, API e web em paralelo

### Subagent E — Ambiente e seed

- [x] Gerar identidade Compose com prefixo Balcão e hash do caminho absoluto real da cópia; não usar branch, basename ou diretório Git compartilhado.
- [x] Validar labels/propriedade dos recursos antes de recuperá-los ou encerrá-los; recusar colisão.
- [x] Criar serviços db, init, api, worker e web; worker continua processo separado.
- [x] Isolar rede e volume do Postgres por projeto; não usar `container_name` global ou volume externo compartilhado.
- [x] Publicar portas efêmeras em loopback; manter portas internas compatíveis com a aplicação.
- [x] Usar diretório de anexos por cópia, bind-mounted na API e visível no host. Informar esse caminho absoluto na subida.
- [x] Isolar dependências Linux dos containers das dependências do host; não compartilhar `node_modules` entre plataformas.
- [x] Preparar scripts de subir/derrubar com Node, sem depender de utilitários GNU, sudo ou instalações fora dos pré-requisitos.
- [x] Bootstrap instala com lockfiles, gera Prisma, aguarda banco, aplica migrations e seed, aguarda API e inicia worker/front.
- [x] Não marcar a subida como concluída apenas porque containers foram criados: o script aguarda health da API, web e worker.
- [x] Guardar metadados ignorados por cópia e usar lock de subida/encerramento. Recuperar estado consultando Compose/labels se o arquivo local faltar.
- [x] Repetir a subida em runtime sem recriar recursos saudáveis, trocar portas ou duplicar workers (repetição de A sem down e nova subida de B verificadas).
- [x] Em falha parcial, exibir logs e limpar apenas recursos novos pertencentes à tentativa; não derrubar ambiente saudável preexistente.
- [x] Encerrar somente recursos da cópia, com SIGTERM/tempo limite e preservação de dados/anexos por padrão.
- [x] Adaptar seed inteira: transação, contas e fixtures identificáveis, usuários/chamados/respostas sem duplicação; preservar credenciais e alterações existentes.
- [x] Não editar migrations aplicadas ou alterar schema apenas para obter idempotência.
- [x] Testar a seed real em runtime Postgres; subida repetida/restart reutilizou o volume, preservou registros e manteve as contas autenticáveis. G12 também compara IDs, quantidades e preservação na execução repetida da rotina real da seed pelo adaptador persistente em memória.

### Subagent A — Refatoração da API

- [x] Mover composição de repositórios/serviços para fora de HTTP e adaptar todas as rotas afetadas.
- [x] Criar serviços/repositórios para health e stats mantendo queries, respostas e erros observáveis.
- [x] Separar erro de aplicação e adaptador HTTP; preservar JSON inválido, Multer e erro interno.
- [x] Alterar upload para usuário + ID + arquivo opcional; Express/Multer somente no adaptador HTTP.
- [x] Preservar autorização antes de validação e ocultação de anexos com 404.
- [x] Delegar sugestão a serviço/integração; manter exatamente o texto fake e a estrutura da resposta.
- [x] Manter modo OpenAI compilando e inicializar o cliente real somente quando necessário.
- [x] Substituir `any` por DTOs, interfaces de repositórios e narrowing de `unknown`; evitar casts artificiais.
- [x] Tipar request autenticado, serializers, respostas com includes e erros.
- [x] Quebrar ciclo de notificação com formatter neutro e efetivamente consumido.
- [x] Corrigir código morto guiado por Knip sem criar features ou imports de teste apenas para justificar exports.
- [x] Adaptar main/worker à configuração e encerramento seguro; coordenar interface de readiness com E.
- [x] Para cada novo serviço, escrever teste unitário ao lado; atualizar testes existentes sem enfraquecer assertions contratuais.
- [x] Executar a suíte unitária da API e typecheck após integração no checkpoint P2 (82 testes e `tsc --noEmit` passaram; a suíte posterior registrou 84 testes).

### Subagent W — Refatoração do front

- [x] Criar tipos HTTP locais e remover imports da API.
- [x] Centralizar endereço/configuração; usar `/api` e proxy interno configurado para a cópia.
- [x] Adaptar todos os fetches, uploads e downloads, inclusive links autenticados.
- [x] Validar configuração Vite no container, incluindo acesso pelo host e atualização do código quando prevista.
- [x] Remover dependências/exports sem uso após confirmação; Axios foi removido.
- [x] Preservar textos, estados e comportamento da interface no código; blackbox oficial e fluxo de navegador passaram em A/B.

### Integração P2

- [x] Revisar as entregas integradas e executar gates após a integração final.
- [x] Executar a suíte oficial depois das mudanças observáveis, em clone independente e contra A/B.
- [x] Documentar decisões e evidências; o registro distingue verificações realizadas de itens de auditoria/publicação ainda pendentes.
- [ ] Concluir revisão independente de arquitetura e código antes da publicação.

**Status C3:** runtime Docker, seed Postgres, health, login pelo browser, triagem e upload foram exercitados em A e B; a suíte oficial independente passou em ambas (51/51). A repetição de subida e o encerramento isolado também foram verificados. O aceite formal ainda depende da auditoria final do repositório e da publicação.

## 8. Fase 4 — Regras próprias, hook e documentação

### Subagent R — G11/G12 e exemplos

- [x] G11: barrar endereços HTTP locais absolutos fixos e o diretório global legado de anexos no código da aplicação, com análise AST de literais/templates/concatenações estáticas; symlinks em sources falham fechados.
- [x] Documentar escopo preciso de G11: parâmetros locais ficam na configuração/orquestração; aplicação usa valores configurados e URL relativa. Não proibir logging útil nem alterar API.
- [x] Criar exemplo utilizado de URL fixa que produza diagnóstico G11, não somente G10.
- [x] G12: executar a rotina real da seed duas vezes com adaptador persistente de teste que modele unicidade e transações; não reimplementar a seed no teste.
- [x] Conferir contas/fixtures/respostas, IDs estáveis e preservação de registro alterado entre execuções.
- [x] Identificar falha de G12 com o caminho da seed e manter o gate independente de Postgres.
- [x] Criar patch/modelo que introduza criação duplicada e comprove G12 falhando.
- [x] Versionar exemplos fora dos sources; aplicador verifica ID/arquivo/exit e restaura com backup e tratamento de interrupção.
- [x] Recusar aplicação sobre alterações conflitantes; não remover arquivos do usuário.

**Evidência/limite:** G1–G12 passaram no runner. A última execução registrada do kit em clone limpo teve baseline verde, barrou 21/21 violações, não pulou casos e confirmou árvore limpa após a restauração; ela antecede as correções recentes em G11/kit e não vale como revalidação final. Os testes do helper de mutação e seus testes de CLI passaram. Em falha de subida, containers de serviços preexistentes ou substitutos ambíguos são preservados e sinalizados para inspeção manual.

### Coordenador — Hook

- [x] Criar hook versionado executando `npm run gates` completo.
- [x] Integrar sua instalação automática ao comando de subida; E já deve ter entregue a interface de instalação.
- [x] Usar `core.hooksPath` relativo e validado no clone isolado; evitar caminho absoluto ligado à primeira cópia.
- [x] Conferir configuração preexistente e recusar conflito sem sobrescrever.
- [x] Ativar enforcement com baseline verde; não adotar `--no-verify` como fluxo normal de commits.
- [x] Testar tipo e variável sem uso em clone isolado; G1 e G2 bloquearam commits sem avançar HEAD.

### Subagent D — Documentação e incidentes

- [x] Produzir detalhes separados de ambiente, arquitetura, gates e incidentes, refletindo implementações já entregues.
- [x] Reescrever README com Como rodar, Contas, Gates, Decisões e link de incidentes.
- [x] Índice de agentes com até 60 linhas: subir/derrubar/gates, contas, regras de camada e links para detalhes.
- [x] Documento legado somente encaminha ao índice; validar caminhos e comandos antes de publicá-los.
- [x] Registrar três erros reais observados: evidência, causa, prevenção concreta e hash existente do commit do harness.
- [x] Efetuar o commit preventivo e registrar seu hash em commit documental posterior; não antecipar hashes.
- [x] Coletar incidentes observados durante a implementação; não contabilizar fixtures do kit como incidentes reais.

### Revisões paralelas somente leitura

- [ ] `code-reviewer`: contrato, tipagem, testes e limites das camadas.
- [ ] `software-architect`: isolamento, lifecycle, falha parcial e configuração entre cópias.
- [ ] Coordenador integra correções e reroda verificações afetadas.

**Status C4 no checkpoint de integração:** G1–G12 e o kit 21/21 passaram naquela revisão; essa evidência do kit antecede correções posteriores e precisa ser repetida. O hook foi testado com baseline limpa, bloqueando G1/G2. Três incidentes reais, suas prevenções e o commit verificável estão em [incidentes.md](incidentes.md).

## 9. Fase 5 — Ensaio do avaliador por subagents

Criar clones/working trees separados por frente a partir do mesmo commit integrado. Registrar o commit em todas as evidências.

### V-A — Kit e testes adversariais

- [x] Confirmar clone limpo e gates verdes sob Node 22.14.0.
- [ ] Revalidar o kit completo após as correções finais; exigir 21/21 barradas, sem puladas, baseline verde e árvore limpa. A rodada anterior é histórica.
- [ ] Aplicar G11 e G12 no kit atualizado e confirmar ID/caminho corretos na saída final.
- [x] Exercitar variantes com nomes diferentes, aliases, type-only, arquivos órfãos, ciclos e dependência não instalada; coberto pelos testes de G4–G10 e do runner.
- [x] Exercitar diagnósticos/falhas simultâneas e comprovar que todos os verificadores são executados; coberto por `run.test.mjs` e pelos testes de continuação de G1–G3.
- [ ] Rerodar o kit completo após qualquer mudança na configuração de gate.

### V-B — Clone limpo, duas cópias e contrato oficial

- [x] Criar clone independente de aceite e subir B enquanto A permanece no ar; repetir a subida de A sem down.
- [x] Conferir portas públicas, volumes, diretórios de anexos, redes e workers distintos por identidade.
- [x] No navegador, autenticar cliente em A e B; criar o chamado financeiro urgente e confirmar Financeiro/Urgente em até 15 segundos.
- [x] Anexar TXT em B e confirmar o arquivo só no diretório de B; a listagem de A não exibiu a nova ocorrência de B.
- [x] Criar chamado de verificação em A e confirmar a triagem independente.
- [x] Repetir a verificação de isolamento com B em uma worktree Git real; chamado e upload permaneceram exclusivos de B.
- [x] Obter a suíte oficial do repositório base em clone independente e instalar com `npm ci`; testes não foram alterados.
- [x] Executar a suíte oficial contra A e B: 51/51 em cada cópia. A variável `API_URL` contém a origem base; a suíte acrescenta `/api`.
- [x] Derrubar B, confirmar health de A e subir B novamente com o volume persistente.
- [x] Confirmar que cada runtime permaneceu saudável após o restart do Docker.

### V-C — Auditoria documental e estática

- [x] Confirmar índice com no máximo 60 linhas e ponteiro no documento legado.
- [x] Validar destinos e âncoras de links Markdown locais nos arquivos documentais autorizados.
- [x] Validar os comandos de subida/encerramento e os caminhos citados; runtime executado em duas cópias e worktree real.
- [x] Conferir as seções obrigatórias do README e os exemplos executáveis G11/G12.
- [x] Inspecionar as configurações de gates: sources cobertos e nenhuma supressão proibida em API/web.
- [x] Conferir pastas/entradas fixas preservadas e worker separado.
- [x] Conferir o commit preventivo dos incidentes; seu diff modifica harness e testes.

### Teste do hook — serial no clone isolado

- [x] Plantar o erro de tipo do fluxo do avaliador; stage e tentativa de commit falharam.
- [x] Restaurar somente os artefatos desse teste e repetir com variável sem uso; também bloqueou.
- [x] Confirmar que o hook executa tipo e lint e está ativo após a subida sem instalação manual.
- [ ] Não executar kit e teste de hook simultaneamente no mesmo checkout.

**Checkpoint C5:** relatório com comandos, exit codes, saídas e evidências de navegador/isolamento. Uma falha não pode ser ocultada por sucesso das outras frentes.

**Status C5:** runtimes simultâneos e em worktree, suíte oficial independente em A/B, fluxos de navegador e bloqueios G1/G2 do hook foram verificados. O kit integral 21/21 é evidência anterior às correções recentes e não fecha a revalidação atual; auditoria/revisão final e publicação do fork também permanecem pendentes.

## 10. Entrega e aceite final

- [ ] Solicitar revisão final independente de `code-reviewer` sobre o commit integrado.
- [ ] Corrigir achados e repetir gates, kit ou contrato conforme o impacto; rerodar gates/kit se suas configurações mudarem.
- [ ] Integrar na `main` após aprovação do usuário, sem merge ou push automático.
- [ ] Confirmar gates na `main` e testar clone do commit final publicado quando a publicação for autorizada.
- [ ] Garantir fork público, comandos documentados e evidências reproduzíveis com Linux/macOS, Docker, Git e Node LTS.

### Matriz de aceite

| Critério | Evidência responsável |
| --- | --- |
| Clone limpo, subida única e repetida | E + V-B |
| Duas worktrees isoladas, uploads e triagem | V-B |
| Encerramento de uma cópia não afeta a outra | V-B |
| Caixa-preta oficial nas duas APIs | V-B |
| G1–G10 passam e detectam violações | G-A/G-B/G-C + V-A |
| G11/G12 com motivação e exemplos executáveis | R + V-A + V-C |
| Todos os verificadores rodam após falha | Coordenador + V-A |
| Hook ativo e bloqueando tipo/lint | Coordenador no clone isolado |
| Ausência de supressões/exclusões | V-C + code-reviewer |
| Índice curto, documentação e comandos reais | D + V-C |
| Três incidentes reais com commits preventivos | D + coordenador + V-C |
| Stack, contrato e entradas preservados | A/W + V-B/V-C |

**Definição de pronto:** todos os critérios comprovados no commit de entrega. A aplicação subir ou os unitários passarem, isoladamente, não conclui o desafio.
