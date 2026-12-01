# Baseline do Balcão — 2026-11-29

## Estado do repositório

- Branch: `feature/balcao-legacy` (preservada); commit inicial: `e515681`.
- Remotes `origin` e `upstream` presentes. Sem alterações versionadas antes da execução; `docs/` já estava não versionada e foi preservada.
- Node.js 22.14.0 foi selecionado entre as versões instaladas; Docker Compose 2.15.1.
- `codex` 0.150.0 está instalado, atendendo à disponibilidade de uma ferramenta de agente listada no enunciado, além do GitHub Copilot.
- Divisão registrada: Copilot coordena checkpoints e integração; três subagents `Explore` fizeram os inventários P0 somente leitura; Codex CLI fica reservado para uma frente de implementação com ownership único após a estabilização dos gates/interfaces.

## Evidências de runtime

- `npm ci` terminou em `api/`, `web/` e `blackbox/`, usando os lockfiles existentes; não alterou manifests/lockfiles. O npm reportou vulnerabilidades existentes (API: 9, web: 2, blackbox: 1); não foi executado `npm audit fix`.
- `cd api && npm test`: **4 arquivos e 33 testes passaram**.
- Para preservar o serviço alheio que já ocupava `5432`, a baseline usou um container Postgres temporário e isolado em `127.0.0.1:58920`; migrations e seed inicial concluíram. O container foi parado e removido ao final.
- API e worker subiram em portas livres `4000` e `5173` estava livre para o front. A API respondeu `GET /api/health` com `200 {"status":"ok","db":"ok"}`.
- Os logins seed de admin, agente e cliente responderam `HTTP 200`, com os papéis esperados.
- `API_URL=http://127.0.0.1:4000 npm test`, dentro de `blackbox/`: **8 arquivos e 51 testes passaram**, incluindo ciclo de vida, permissões, anexos, sugestão e triagem fake.
- API, worker, front, banco temporário, arquivo `api/.env` temporário e diretório de uploads temporário foram encerrados/removidos. O container preexistente na porta 5432 permaneceu intacto.

## Riscos e pendências observados

- A subida descrita no README atual não pôde usar sua publicação fixa em `5432`, pois a porta estava ocupada por outro projeto. O teste contornou isso sem parar o processo existente; o futuro harness deve publicar portas efêmeras em loopback.
- A seed foi executada uma vez na baseline. Idempotência será verificada quando a implementação de E estiver disponível.
- O harness ainda não existe: configuração centralizada, gates G1–G10, refatoração, isolamento de cópias, hook e documentação final permanecem pendentes.
- A análise estática inicial e os achados de contrato estão resumidos nos relatórios dos agentes desta sessão e serão verificados durante P1/P2; não são evidências de execução dos gates.
