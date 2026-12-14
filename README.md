# Balcão

Central de chamados: clientes abrem chamados, a IA faz triagem em segundo plano, atendentes respondem e resolvem, e o admin acompanha estatísticas.

- API: Express + Prisma; o worker de triagem é um processo separado.
- Web: React + Vite.
- `blackbox/`: testes caixa-preta da API.

## Como rodar

Requisitos: Node.js 22 ou superior e Docker com `docker compose`. O fluxo implementado é por cópia, com Postgres, API, worker e web isolados e portas públicas efêmeras em loopback.

Na raiz:

```sh
node scripts/env/up.mjs
```

A subida instala as dependências locais da raiz, de `api/` e de `web/`, incluindo as de desenvolvimento, e gera o Prisma Client local antes de habilitar o hook e subir os serviços. Depois dela, `npm run gates` funciona no host sem instalação manual adicional.

Use as URLs, a identificação do banco e o caminho de anexos impressos pelo comando. O banco é identificado pelo projeto Compose, rede e volume da cópia; seu endereço `db:5432/balcao` é interno, sem porta publicada no host.

Para encerrar sem apagar os dados:

```sh
node scripts/env/down.mjs
```

O comando de encerramento preserva volume e anexos. Não mate processos por porta, não pare serviços Docker alheios e não use `docker compose down -v`. A porta 5432 não é publicada pelo Compose deste harness. Duas cópias simultâneas passaram health, login pelo front e a suíte oficial independente do repositório base (51 testes em cada API). O chamado de teste foi triado como Financeiro/Urgente em menos de 15 segundos; o anexo ficou somente no diretório da cópia que o recebeu, e a outra cópia não exibiu o chamado novo. Consulte [ambiente](docs/ambiente.md) para os detalhes e limites do ensaio.

## Contas

| Papel | E-mail | Senha |
| --- | --- | --- |
| Admin | `admin@balcao.dev` | `Admin@123` |
| Atendente | `agente@balcao.dev` | `Agente@123` |
| Cliente | `cliente@balcao.dev` | `Cliente@123` |

O Compose usa `AI_MODE=fake`; não precisa de chave OpenAI. A configuração da API também reconhece modo OpenAI, que exige `OPENAI_API_KEY`, mas o fluxo local documentado mantém o modo fake.

## Gates e verificações

O comando agregado é:

```sh
npm run gates
```

| Regra | Ferramenta/verificação |
| --- | --- |
| G1 | TypeScript (`tsc --noEmit`) para API e web. |
| G2 | ESLint + typescript-eslint: erros, warnings, `any` explícito e variáveis/imports sem uso. |
| G3 | Vitest: testes unitários da API sem banco nem chave OpenAI. |
| G4–G8 | Analisador AST TypeScript do harness para fronteiras de HTTP, ambiente, serviços, OpenAI e web/API. |
| G9 | dependency-cruiser e resolução TypeScript para ciclos, incluindo type-only e fontes órfãs. |
| G10 | Knip para arquivos, exports (inclusive tipos) e dependências não usadas. |
| G11 | Analisador AST TypeScript do harness para URLs locais absolutas fixas e diretório global legado de anexos. |
| G12 | Vitest executando a rotina real da seed contra adaptador persistente em memória. |

G11 protege contra configuração fixa de endereço/armazenamento por cópia; G12 protege a idempotência e a preservação de dados da seed. Em um clone limpo, com gates verdes, rode cada exemplo separadamente para aplicar a violação, conferir o gate e restaurar os arquivos:

```sh
bash kit-gates/verificar.sh . "npm run gates" G11
bash kit-gates/verificar.sh . "npm run gates" G12
```

Estado verificado em 2026-12-03, Node 22.14.0: runner G1–G12 com zero findings; 131 testes combinados de `scripts/gates` e `scripts/env` passaram. O kit foi reexecutado serialmente: 21/21 fixtures barradas, baseline verde, sem puladas e clone restaurado limpo. Para preservar a branch sem criar commits, os verificadores corrigidos foram importados externamente com a raiz do clone explícita. A suíte oficial independente passou historicamente 51/51 contra cada uma das duas cópias; runtime não foi reexecutado nesta rodada. Para método e limites, veja [gates](docs/gates.md).

## Arquitetura

HTTP adapta protocolo e injeta serviços compostos; serviços não dependem de Express/Multer nem de módulos HTTP. O navegador usa `/api` via proxy Vite; repositórios Prisma e integração de IA ficam na API, e o worker fica separado. A seed é transacional e idempotente por chaves naturais, com advisory transaction lock no adaptador Prisma. Não houve alteração de schema ou migrations. O diagrama e as fronteiras estão em [arquitetura](docs/arquitetura.md).

## Decisões e limites

- URLs do browser são relativas e o proxy é configurado no processo Vite.
- API, worker, banco e web são serviços distintos; o worker possui health interno não publicado no host.
- `down` preserva banco e anexos; a identidade dos recursos decorre do caminho real da cópia.
- Cada cópia tem projeto, rede, volume Postgres, portas loopback, diretório de uploads e worker próprios, validados por labels de ownership.
- As violações legadas foram corrigidas no código: composição/repositórios fora de HTTP, serviços sem dependências HTTP, leitura de ambiente centralizada, integração OpenAI confinada, fronteira web/API e imports cíclicos/dead code eliminados.
- A documentação de agentes usa `AGENTS.md` como índice curto; `CLAUDE.md` apenas aponta para ele e detalhes foram divididos em guias por assunto.
- `legacy-sla.ts` foi removido com autorização; Axios foi removido por não estar em uso.
- O contrato HTTP e o schema Prisma/migrations não foram alterados.
- Hook de commit versionado e instalado automaticamente na subida; commit limpo foi permitido e commits de teste com erro de tipo e variável sem uso foram bloqueados no clone isolado.
- O blackbox oficial obtido em clone independente passou em A e B (51 testes por cópia). O fluxo de browser validou criação, triagem e upload em cópias isoladas, inclusive em uma worktree Git real. Essas são evidências históricas. A revisão atual corrigiu lacunas em G4–G9 e G10 e revalidou o kit com 21/21 fixtures; o aceite final de runtime permanece separado.

## Incidentes

Consulte o [registro de incidentes](docs/incidentes.md), que documenta três falhas observadas, suas prevenções e o hash verificável do commit que as implementa.

## Documentação do harness

- [Ambiente local](docs/ambiente.md)
- [Arquitetura](docs/arquitetura.md)
- [Gates e kit](docs/gates.md)
- [Incidentes](docs/incidentes.md)
- [Plano, fases e checkpoints](docs/plano-harness.md)
- [Baseline original, sem reclassificação](docs/baseline-harness.md)
