# Incidentes verificáveis

## Estado

Até 2026-11-30, não há três incidentes de agentes que atendam simultaneamente aos critérios do plano: erro real observado durante o trabalho, causa e prevenção verificáveis, e hash de commit do harness que implementou a prevenção. Não há hashes publicados/fornecidos para registrar. Nenhum incidente foi inventado para preencher a meta.

A ausência de registros qualificados não significa que o harness já tenha sido aprovado: commits não foram autorizados, o que impede associar uma prevenção a um hash; runtime Docker, blackbox, worktrees e hook também seguem sem verificação completa. O status de cada checkpoint está em [plano-harness.md](plano-harness.md).

## Critérios para futuros registros

Um novo item só deve entrar nesta página depois de confirmar:

1. O evento aconteceu de fato e há saída, diff ou outra evidência reproduzível.
2. A causa foi identificada; não basta registrar uma hipótese ou um aviso de ferramenta.
3. A prevenção foi implementada no harness e está ligada ao evento.
4. O hash citado existe e aponta para o commit preventivo. Não estimar, inventar ou antecipar hashes.
5. O item não é apenas uma fixture deliberada do kit, um teste negativo ou uma possibilidade encontrada em revisão.

## Registro

| Data | Erro observado e evidência | Causa | Prevenção aplicada | Commit verificável |
| --- | --- | --- | --- | --- |
| — | Nenhum incidente qualificado registrado. | — | — | — |
