# Arquitetura atual

A implementação preserva o contrato HTTP existente e mantém a composição de infraestrutura fora das rotas. Este documento descreve o código presente; não afirma que o ambiente Docker foi iniciado neste host. Consulte também [ambiente.md](ambiente.md) e o [plano](plano-harness.md).

## Componentes e fronteiras

O navegador usa caminhos relativos `/api`. O servidor Vite encaminha essas chamadas para a API conforme configuração de processo, sem incluir o endereço interno no bundle. A camada HTTP adapta Express e Multer para serviços e converte erros neutros de aplicação em respostas HTTP.

A composição cria repositórios Prisma e serviços. Serviços não dependem de Express/Multer nem de módulos HTTP; rotas recebem serviços já compostos. A integração de IA fica na pasta de integrações da API; o worker de triagem é um processo separado, e sua readiness interna não altera o endpoint público de health da API.

Anexos atravessam um DTO de arquivo independente de Express e uma porta de storage configurada por diretório. A seed executa `runSeed` sobre `SeedStore` dentro de transação. O adaptador Prisma aplica advisory transaction lock; o teste em memória cobre repetição, preservação de dados alterados e rollback. O schema e as migrations permanecem inalterados.

### Diagrama de componentes

O diagrama mostra os limites entre navegador, HTTP, aplicação, infraestrutura e os dois processos que usam o banco.

```mermaid
graph LR
    Browser["Browser"] -- "usa /api" --> Vite["Vite proxy"]
    Vite -- "encaminha chamadas" --> Http["HTTP Express"]
    Http -- "invoca serviços" --> Services["Serviços de aplicação"]
    Services -- "usa ports" --> Repositories["Repositórios Prisma"]
    Repositories -- "consulta e grava" --> Database[("Postgres")]
    Services -- "classifica e sugere" --> AiIntegration["Integração de IA"]
    Worker["Worker de triagem"] -- "busca pendências" --> Database
    Worker -- "classifica chamados" --> AiIntegration
    Http -- "adapta arquivo" --> AttachmentService["Serviço de anexos"]
    AttachmentService -- "usa storage" --> FileStorage["Storage de arquivos"]
    SeedRunner["Runner da seed"] -- "executa transação" --> SeedStore["SeedStore"]
    SeedStore -- "persiste fixtures" --> Database
```

## Ciclo de vida por cópia

Os scripts Node resolvem o caminho real da cópia e derivam dele uma identidade. O Compose recebe nome e labels próprios, rede e volume isolados. API e web têm portas efêmeras vinculadas a loopback; a porta de banco e a readiness do worker ficam somente na rede Compose. O volume de Postgres e o diretório de anexos sobrevivem ao encerramento normal.

### Diagrama de implantação

O diagrama representa a topologia configurada no Compose; não constitui evidência de execução real dos containers.

```mermaid
graph TD
    subgraph Host["Host local"]
        Lifecycle["scripts/env"]
        Browser["Browser"]
        Uploads["Diretório de anexos da cópia"]
    end

    subgraph Compose["Projeto Compose isolado por caminho real"]
        Init["init: migrations e seed"]
        Api["API :4000"]
        Web["Vite :5173"]
        Worker["Worker + health interno :4001"]
        Db[("Postgres 16 + volume próprio")]
    end

    Lifecycle -- "constrói e coordena" --> Init
    Lifecycle -- "configura portas loopback" --> Api
    Lifecycle -- "configura portas loopback" --> Web
    Browser -- "acessa porta publicada" --> Web
    Web -- "proxy na rede Compose" --> Api
    Init -- "migra e semeia" --> Db
    Api -- "lê e grava" --> Db
    Worker -- "consulta e atualiza" --> Db
    Api -- "lê e grava" --> Uploads
```

## Decisões de fronteira

- HTTP adapta protocolo e não importa Prisma/repositórios.
- Serviços não importam Express, Multer ou módulos HTTP.
- Ambiente da API é lido pela configuração da API; o target do proxy é configuração do processo Vite.
- O web consome tipos locais, não arquivos da API.
- OpenAI fica nas integrações; o modo fake é o padrão do ambiente local.
- O worker e seu health interno são separados do health público da API.
- Configuração do storage é injetada; não há dependência da aplicação no diretório global legado.

As decisões e o status de comprovação estão resumidos em [README](../README.md#decisões-e-limites) e [plano-harness.md](plano-harness.md).
