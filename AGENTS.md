# Índice de instruções — Balcão

## Estado e segurança

- Branch atual: `feature/balcao-legacy`; não trocar, fazer pull, commit, merge ou push sem autorização.
- Gates disponíveis: `npm run gates` (G1–G12). Ciclo de vida implementado: `node scripts/env/up.mjs` e `node scripts/env/down.mjs`.
- Docker foi validado em duas cópias simultâneas; o hook versionado roda `npm run gates` e bloqueou commits de teste com erro de tipo e variável sem uso.
- Kit de violações: revalidado em 2026-12-03, 21/21 sob Node 22.14.0, baseline verde e clone restaurado limpo, usando os verificadores corrigidos da PR com raiz explícita para o clone. Testes do harness: 131/131. A suíte oficial passou historicamente 51/51 em cada cópia; fluxo de UI, isolamento em worktree e upload também foram verificados. Restam aceite final de runtime e publicação na main autorizada.
- Não tocar processos/containers alheios nem tentar liberar a porta 5432. Nunca usar `docker compose down -v`, limpeza global ou apagar alterações que não foram criadas por esta tarefa.
- Não alterar contrato HTTP, schema/migrations ou arquivos fora do ownership autorizado.

## Contas locais

- Admin: `admin@balcao.dev` / `Admin@123`
- Atendente: `agente@balcao.dev` / `Agente@123`
- Cliente: `cliente@balcao.dev` / `Cliente@123`

## Fronteiras obrigatórias

- HTTP adapta protocolo; não acessa Prisma nem repositórios.
- Serviços não importam Express, Multer ou módulos HTTP.
- Ambiente é lido apenas nas configurações de API/web.
- OpenAI fica em integrações da API; web não importa arquivos da API.
- Evitar ciclos, código/export/dependência sem uso e alterações de contrato.

## Documentação detalhada

- Execução, estado e verificações: [README.md](README.md) e [docs/ambiente.md](docs/ambiente.md).
- Fronteiras e diagramas: [docs/arquitetura.md](docs/arquitetura.md).
- Regras e limitações dos gates: [docs/gates.md](docs/gates.md).
- Histórico verificável: [docs/incidentes.md](docs/incidentes.md).
- Plano/checkpoints: [docs/plano-harness.md](docs/plano-harness.md).
- Baseline inicial, preservada: [docs/baseline-harness.md](docs/baseline-harness.md).
