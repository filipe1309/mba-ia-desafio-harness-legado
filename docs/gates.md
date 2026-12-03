# Gates e kit de mutações

`npm run gates` executa as doze regras por meio do runner raiz. A saída é ordenada e normalizada, apresenta uma linha por finding e retorna código diferente de zero quando há finding ou falha de ferramenta. Estado registrado em Node 22.14.0: 12 regras executadas, 0 findings. Isso demonstra o estado do código no momento da verificação, não a ausência de erros em runtime.

## Regras atuais

| Regra | Verificação |
| --- | --- |
| G1 | TypeScript API e web sem emissão. |
| G2 | ESLint: sem `any`, imports/variáveis sem uso e warnings proibidos. |
| G3 | Testes unitários da API sem exigir Postgres ou chave OpenAI. |
| G4 | Rotas HTTP sem acesso a Prisma ou repositórios. |
| G5 | Leitura de ambiente confinada à configuração permitida. |
| G6 | Serviços sem dependência de Express, Multer ou módulos HTTP. |
| G7 | OpenAI confinado à pasta de integrações da API. |
| G8 | Web sem importar arquivos da API. |
| G9 | Ausência de ciclos nos sources da API e do web, inclusive módulos órfãos. |
| G10 | Ausência de arquivos, exports, exports de tipos e dependências não usados. |
| G11 | Ausência de URLs HTTP locais absolutas hardcoded e do diretório global legado de anexos nos sources de API/web; concatenações estáticas são avaliadas e symlinks nas árvores examinadas bloqueiam a aprovação. |
| G12 | Execução do teste real da seed, incluindo idempotência, preservação de campos alterados e rollback transacional. |

G11 analisa AST/literais, templates e concatenações estáticas nos sources de API e web; exclui configurações, testes e diretórios de teste, e não trata mensagens de console como endpoints. Symlinks nas raízes ou árvores de source falham fechados para evitar conteúdo não examinado. A configuração aprovada continua sendo a fonte dos endereços e caminhos.

G12 chama Vitest para o teste de `runSeed` e exige que as asserções contratuais específicas sejam executadas e passem. O adaptador em memória exercita a rotina real sem depender de Postgres. Isso não substitui uma execução da seed em um Postgres real.

## Comandos de validação registrados

```sh
npm run gates
node --test scripts/gates/*.test.mjs
node --test scripts/env/*.test.mjs
env -u DATABASE_URL npm --prefix api test
(cd api && npx tsc --noEmit)
npm --prefix web run build
node --experimental-strip-types --test web/tests/config.test.mjs web/tests/error-message.test.mjs
```

Resultados verificados para Node 22.14.0: `npm run gates` passou com 12 regras e 0 findings; os testes combinados de `scripts/gates` e `scripts/env` passaram (126), a API passou sem `DATABASE_URL` (84), o typecheck da API passou, o build do web passou e os testes Node do web passaram (6). A suíte agregada inclui testes de escaping/streaming do lifecycle, concorrência/recuperação do kit e composição estática/symlinks de G11.

## Kit `kit-gates`

O kit planta uma violação por vez, roda o comando de gates e exige que a regra e o caminho apareçam juntos na saída. A fixture G12 usa `mutacao.json` para alterar temporariamente a implementação alvo. O helper guarda backup fora do repositório, restaura o conteúdo e recusa sobrescrever o arquivo se ele tiver sido alterado concorrentemente. A fixture G12 tem restauração também nos sinais INT/TERM.

Os testes do helper de mutação e da CLI passaram. A última revalidação serial registrada foi executada em clone isolado com baseline verde: 21/21 fixtures barradas, nenhuma pulada, e árvore limpa após restauração; ela antecede as correções finais de G11/kit e não é evidência da versão atual. Repita em clone limpo e isolado; não rode o kit em paralelo com outra operação que modifique o mesmo checkout nem edite o clone durante a execução. A trava serializa somente execuções do kit: não coordena com editores ou outros processos, e Node não oferece operações portáveis de filesystem que tornem a validação de symlinks e a restauração condicionada ao hash indivisíveis contra escritores externos concorrentes. Esse risco residual é mitigado operacionalmente pelo clone descartável e pela proibição de escritores concorrentes; a trava não deve ser interpretada como isolamento contra eles.

## Limites de evidência

- O Docker runtime foi exercitado com duas cópias simultâneas; a suíte oficial independente, obtida do repositório base em clone separado, passou 51/51 em cada API.
- O hook passou com commit limpo e bloqueou tentativas de commit com erros G1 e G2 em clone isolado.
- O fluxo de browser confirmou login, triagem e upload isolados, inclusive em uma worktree Git real. Três incidentes observados e suas prevenções estão registrados em [incidentes.md](incidentes.md), vinculados ao commit preventivo verificável. Permanecem a auditoria/revisão final e a publicação do fork na `main`.

Consulte [ambiente.md](ambiente.md) para ambiente e [plano-harness.md](plano-harness.md) para checkpoints bloqueados.
