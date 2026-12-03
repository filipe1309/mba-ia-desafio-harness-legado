# Incidentes verificáveis

Os três incidentes abaixo ocorreram durante a implementação e foram corrigidos no commit [35c745e](../README.md), cujo diff contém tanto as prevenções quanto os respectivos testes. Os casos são falhas observadas no trabalho, não fixtures negativas do kit.

| Incidente observado | Causa confirmada | Prevenção e evidência no repositório | Commit preventivo |
| --- | --- | --- | --- |
| A execução da seed falhou ao adquirir o advisory lock no PostgreSQL; o retorno bruto da função de lock não era decodificável pelo Prisma Client. | `pg_advisory_xact_lock` retorna `void`, tipo que o resultado raw usado não conseguia desserializar. | A consulta projeta o resultado para booleano com `IS NULL AS locked`; o adaptador Prisma e o teste de `createPrismaSeedStore` estão em [prisma-seed-store.ts](../api/src/repositories/prisma-seed-store.ts) e [prisma-seed-store.test.ts](../api/src/repositories/prisma-seed-store.test.ts). | [`35c745e`](../README.md) |
| Uma falha de Compose não podia ser classificada para recuperação de conflito de porta quando os streams eram herdados diretamente pelo terminal. | Com `stdio: inherit`, o processo pai não captura `stderr`; a lógica de classificação depende do texto de erro capturado. | O modo `tee` captura stdout/stderr e continua exibindo-os; o caminho é exercitado nos testes do ciclo de vida em [lifecycle.mjs](../scripts/env/lifecycle.mjs) e [lifecycle.test.mjs](../scripts/env/lifecycle.test.mjs). | [`35c745e`](../README.md) |
| Valores de ambiente com `$` eram alterados pela interpolação do Docker Compose ao gerar o arquivo de ambiente. | O valor era serializado sem escapar o cifrão para a sintaxe de interpolação do Compose. | O serializador duplica `$` antes de gerar o arquivo; há teste de regressão em [lifecycle.mjs](../scripts/env/lifecycle.mjs) e [lifecycle.test.mjs](../scripts/env/lifecycle.test.mjs). | [`35c745e`](../README.md) |

## Critérios de registro

Os hashes acima apontam para o commit existente que introduziu cada prevenção e os testes correspondentes. Não contar fixtures deliberadas do kit, testes negativos ou hipóteses encontradas em revisão como incidentes reais.
