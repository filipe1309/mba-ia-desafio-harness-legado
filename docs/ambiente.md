# Ambiente local

Este guia descreve o ciclo de vida implementado no workspace e separa testes de código de verificações que ainda dependem do Docker. O estado geral e os limites de execução estão no [README](../README.md); o histórico inicial permanece em [baseline-harness.md](baseline-harness.md).

## Pré-requisitos

- Node.js 22 ou superior e npm.
- Docker com o plugin `docker compose` disponível para o ciclo de vida local.

O runtime foi exercitado com duas cópias isoladas e simultâneas neste host: A usou API `http://localhost:53276` e web `http://localhost:53277`; B usou API `http://localhost:61033` e web `http://localhost:61034`. Ambas passaram health e login pelo front. Na B foi criado `Fatura em dobro, urgente`; o worker classificou Financeiro/Urgente em cerca de 1,5 segundo, e o arquivo `acceptance-attachment.txt` foi gravado somente no diretório de uploads da B. A lista da A não exibiu o chamado recém-criado na B; um chamado de verificação criado na A também foi triado independentemente.

A suíte blackbox foi obtida de um clone independente do repositório base e passou nas duas APIs (8 arquivos e 51 testes em cada execução). O runtime passou por restart do Docker durante o ensaio; A foi recuperada, B foi iniciada novamente, e ambas ficaram saudáveis. Em uma verificação adicional, uma worktree Git real em `/tmp/balcao-worktree-b-20261201` subiu com portas próprias (`58188` API e `58189` web), criou chamado e recebeu anexo TXT; o arquivo persistiu apenas no diretório dessa worktree e a lista autenticada da cópia A não continha o chamado. A worktree B foi encerrada pelo lifecycle, preservando Postgres e anexos; A continuou saudável. Os dados e uploads de cada cópia permaneceram em diretórios/volumes distintos. As URLs são evidência dos ensaios, não portas fixas para uso futuro.

Em 2026-12-14, com Node 22.14.0, duas cópias descartáveis sem dependências locais subiram apenas com `up`, passaram os gates e tiveram projetos, redes, volumes, portas e anexos distintos. A repetição da subida preservou a identidade e o login; o hook rejeitou erros de tipo e variável não utilizada. Um lockfile incompatível interrompeu duas tentativas antes de criar containers ou instalar o hook. Os 136 testes combinados de `scripts/gates` e `scripts/env` passaram; o encerramento de A não afetou o health de B, e os volumes e anexos foram preservados.

A subida prepara automaticamente as dependências locais da raiz, de `api/` e de `web/` com `npm ci --include=dev`, gera o Prisma Client no host e habilita o hook. Essa preparação é repetida a cada subida e recria os três diretórios `node_modules`; não execute instalações ou gates simultaneamente na mesma cópia. O primeiro preparo requer acesso aos registries npm e aos artefatos do Prisma; os builds também podem precisar baixar imagens Docker. Uma falha encerra a subida e informa a etapa; corrija a causa e repita o mesmo comando.

Os pacotes de `blackbox/` continuam separados e só precisam ser instalados para executar aquela suíte. A geração local não substitui a geração do Prisma Client na imagem Docker.

## Subir e encerrar

Na raiz do repositório, inicie o ambiente:

```sh
node scripts/env/up.mjs
```

O comando prepara as dependências e o Prisma Client locais, habilita o hook, constrói as imagens, sobe Postgres, inicializa migrations e seed, e aguarda health da API, web e worker. Ao concluir, imprime as URLs do front e da API, a identificação do banco e o diretório de anexos desta cópia. A API e o web são publicados somente em `127.0.0.1`, usando portas efêmeras; o banco e a porta de readiness do worker não são publicados no host. O banco é identificado pelo projeto Compose, rede e volume; `db:5432/balcao` é seu endereço interno, não uma conexão pelo host.

Encerre a cópia com:

```sh
node scripts/env/down.mjs
```

O encerramento usa timeout e preserva volume do banco e anexos. Não use `docker compose down -v`, comandos de remoção global ou encerramento manual de processos por porta. Não tente liberar a porta 5432: o Compose usa a rede interna do projeto e não a publica no host.

## Isolamento e persistência

A identidade do projeto é derivada do caminho absoluto real da cópia. Estado, lock e configuração ficam em um diretório do usuário, e os recursos Docker recebem labels de propriedade. Antes de operar recursos existentes, o ciclo de vida confere identidade e labels; em caso de incompatibilidade, recusa a operação.

Cada cópia recebe projeto, rede e volume próprios. O banco usa Postgres 16; API e web recebem bindings de loopback escolhidos dinamicamente. Uma colisão detectada durante o bind provoca nova tentativa com portas diferentes. O worker permanece como serviço separado e tem health interno, sem publicação no host. Os anexos ficam em diretório persistente próprio da cópia, cujo caminho é informado na subida.

`down` não remove dados. Remova recursos apenas por um procedimento explicitamente autorizado e dirigido à cópia correta; não há comando de limpeza destrutiva recomendado neste guia.

Se a subida falhar, o cleanup só remove containers novos de serviços ausentes no baseline. Um container substituto de serviço que já existia é preservado e identificado no log para inspeção manual; o script não presume que possa apagar ou restaurar com segurança esse estado. Locks stale também exigem inspeção e remoção manual antes de uma nova tentativa.

## Seed e configuração

A aplicação inicializa com `AI_MODE=fake`. A seed cria as contas e fixtures documentadas abaixo, dentro de uma transação; o adaptador Prisma usa advisory transaction lock para serializar execuções concorrentes. Registros existentes são reutilizados por chaves naturais e não são atualizados pela seed. Nenhuma migration ou alteração de schema foi feita para essa idempotência.

Contas locais:

| Papel | E-mail | Senha |
| --- | --- | --- |
| Admin | `admin@balcao.dev` | `Admin@123` |
| Atendente | `agente@balcao.dev` | `Agente@123` |
| Cliente | `cliente@balcao.dev` | `Cliente@123` |

A configuração tipada da API exige `DATABASE_URL`; `AI_MODE` aceita `fake` ou `openai`, e o modo OpenAI exige `OPENAI_API_KEY`. Em produção, `JWT_SECRET` explícito é obrigatório. O Compose atual injeta modo fake e segredo de desenvolvimento; não configure chaves reais no repositório.

## Verificações sem subir o runtime

Para executar os gates sem subir o runtime, prepare as dependências e o Prisma Client localmente:

```sh
npm ci --include=dev
(cd api && npm ci --include=dev)
(cd web && npm ci --include=dev)
(cd api && node node_modules/prisma/build/index.js generate --schema prisma/schema.prisma)
```

Esses comandos não são necessários separadamente após a subida. Execute na raiz:

```sh
npm run gates
node --test scripts/gates/*.test.mjs
node --test scripts/env/*.test.mjs
env -u DATABASE_URL npm --prefix api test
(cd api && npx tsc --noEmit)
npm --prefix web run build
node --experimental-strip-types --test web/tests/config.test.mjs web/tests/error-message.test.mjs
```

Resultados verificados em Node 22.14.0: gates G1–G12, 0 findings; 126 testes combinados de `scripts/gates` e `scripts/env`; 84 testes da API sem `DATABASE_URL`; typecheck da API; build web; e 6 testes Node do web. O ciclo de vida foi validado em cópias A/B, incluindo worktree Git, e a suíte oficial independente passou em A e B (51 testes cada). Consulte [gates.md](gates.md) para escopo e limites dos gates.

## Referências

- [Arquitetura](arquitetura.md)
- [Gates e kit de mutações](gates.md)
- [Plano e checkpoints](plano-harness.md)
- [Incidentes verificáveis](incidentes.md)
