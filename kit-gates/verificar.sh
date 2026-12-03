#!/usr/bin/env bash
# Uso: bash verificar.sh <pasta-do-repo> "<comando de gates>" [regra]
set -u

AQUI=$(cd "$(dirname "$0")" && pwd)
export LC_ALL=C

if [ $# -lt 2 ] || [ $# -gt 3 ]; then
  echo 'Uso: bash verificar.sh <pasta-do-repo> "<comando de gates>" [regra]' >&2
  exit 2
fi

REPO=$(cd "$1" 2>/dev/null && pwd -P) || { echo "Pasta nao encontrada: $1" >&2; exit 2; }
GATES=$2
REGRA=${3:-}

TOPO=$(git -C "$REPO" rev-parse --show-toplevel 2>/dev/null) || { echo "$REPO nao e um repositorio git." >&2; exit 2; }
TOPO=$(cd "$TOPO" && pwd -P)
if [ "$TOPO" != "$REPO" ]; then
  echo "Use a raiz do repositorio ($TOPO), nao uma subpasta." >&2
  exit 2
fi

SUJO=$(git -C "$REPO" status --porcelain)
if [ -n "$SUJO" ]; then
  echo "O repositorio precisa estar com o git status limpo. Nada foi alterado. Pendencias:" >&2
  echo "$SUJO" >&2
  exit 2
fi

LOGS=$(mktemp -d "${TMPDIR:-/tmp}/kit-gates.XXXXXX") || { echo "Nao foi possivel criar a pasta de logs." >&2; exit 2; }
RESULTADOS="$LOGS/resultados.txt"
: > "$RESULTADOS"

LOCK_RESULT=$(node "$AQUI/lock.mjs" acquire "$REPO") || {
  rm -rf "$LOGS"
  exit 2
}
LOCK_PATH=$(printf '%s\n' "$LOCK_RESULT" | sed -n '1p')
LOCK_TOKEN=$(printf '%s\n' "$LOCK_RESULT" | sed -n '2p')
LOCK_HELD=1

PASTAS_CRIADAS=""
FALHA_RESTAURACAO=0

desfazer() {
  local p
  if [ -d "$LOGS/planted" ]; then
    if ! node "$AQUI/mutations.mjs" restore-planted "$LOGS/planted"; then
      FALHA_RESTAURACAO=1
      echo "ERRO: arquivo do kit foi alterado; preservado. Estado em $LOGS/planted" >&2
    fi
  fi
  if [ -n "$PASTAS_CRIADAS" ]; then
    while IFS= read -r p; do
      [ -n "$p" ] && [ -d "$p" ] && find "$p" -depth -type d -empty -delete 2>/dev/null
    done <<EOT
$PASTAS_CRIADAS
EOT
  fi
  if [ -d "$LOGS/manifests" ]; then
    if ! node "$AQUI/mutations.mjs" restore-manifests "$LOGS/manifests"; then
      FALHA_RESTAURACAO=1
      echo "ERRO: manifest alterado; edicao preservada e backup em $LOGS/manifests" >&2
    fi
  fi
  if [ -d "$LOGS/backups" ]; then
    if ! node "$AQUI/mutations.mjs" restore-all "$LOGS/backups"; then
      FALHA_RESTAURACAO=1
      echo "ERRO: nao foi possivel restaurar mutacao do kit; backup preservado em $LOGS/backups" >&2
    fi
  fi
  PASTAS_CRIADAS=""
}

abortar_se_restauracao_falhou() {
  if [ "$FALHA_RESTAURACAO" -ne 0 ]; then
    echo "ERRO: kit interrompido para preservar o repositorio e os backups de restauracao." >&2
    exit 1
  fi
}

liberar_lock() {
  [ "$LOCK_HELD" -eq 1 ] || return 0
  if node "$AQUI/lock.mjs" release "$LOCK_PATH" "$LOCK_TOKEN"; then
    LOCK_HELD=0
  else
    echo "ERRO: nao foi possivel liberar a trava do kit; inspecione $LOCK_PATH" >&2
    return 1
  fi
}

ao_sair() {
  local codigo=$?
  desfazer
  [ "$FALHA_RESTAURACAO" -eq 0 ] || codigo=1
  liberar_lock || codigo=1
  trap - EXIT
  exit "$codigo"
}

INTERROMPIDO=0
ao_interromper() {
  INTERROMPIDO=1
  desfazer
  echo
  echo "Interrompido: a violacao em andamento foi desfeita. Logs em $LOGS"
  exit "$1"
}
trap ao_sair EXIT
trap 'ao_interromper 130' INT
trap 'ao_interromper 143' TERM

campo() {
  grep -E "^$1=" "$2" | head -1 | cut -d= -f2- | tr -d '\r'
}

# Lista de violacoes a rodar
LISTA="$LOGS/lista.txt"
: > "$LISTA"
for v in "$AQUI"/violacoes/*/; do
  [ -f "${v}manifesto" ] || continue
  v=${v%/}
  if [ -n "$REGRA" ] && [ "$(campo regra "$v/manifesto")" != "$REGRA" ]; then
    continue
  fi
  echo "$v" >> "$LISTA"
done
TOTAL=$(wc -l < "$LISTA" | tr -d ' ')
if [ "$TOTAL" -eq 0 ]; then
  echo "Nenhuma violacao encontrada${REGRA:+ para a regra $REGRA}." >&2
  exit 2
fi

cd "$REPO" || exit 2

echo "Repositorio: $REPO"
echo "Comando de gates: $GATES"
echo "Violacoes: $TOTAL"
echo

echo "Linha de base: rodando os gates sem violacao..."
INICIO=$SECONDS
bash -c "$GATES" < /dev/null > "$LOGS/linha-de-base.log" 2>&1
BASE_RC=$?
if [ "$BASE_RC" -eq 0 ]; then
  echo "Linha de base: gates passaram ($((SECONDS - INICIO))s)."
else
  echo "AVISO: os gates falharam sem nenhuma violacao (codigo $BASE_RC). O resultado final so vale com os gates passando; seguindo mesmo assim. Veja $LOGS/linha-de-base.log"
fi
echo

limpa_ansi() {
  sed $'s/\x1b\\[[0-9;]*[A-Za-z]//g' "$1"
}

classificar() {
  # $1 log, $2 codigo, $3 regra, $4 termos (separados por |)
  local log=$1 rc=$2 id=$3 termos=$4 t viu_termo=0 mesma=0 viu_id=0 n=0 res
  EXTRA=""
  local limpo="$LOGS/limpo.tmp"
  limpa_ansi "$log" > "$limpo"
  local IFS_ANT=$IFS
  IFS='|'
  # shellcheck disable=SC2086
  set -- $termos
  IFS=$IFS_ANT
  local linhas="$LOGS/linhas.tmp"
  : > "$linhas"
  for t in "$@"; do
    if grep -qF -- "$t" "$limpo"; then
      viu_termo=1
      grep -F -- "$t" "$limpo" >> "$linhas"
      if grep -F -- "$t" "$limpo" | grep -qw -- "$id"; then
        mesma=1
      fi
    fi
  done
  if grep -qw -- "$id" "$limpo"; then viu_id=1; fi

  if [ "$rc" -eq 0 ]; then
    res="NÃO BARRADA"
  elif [ "$mesma" -eq 1 ] && [ "$viu_id" -eq 1 ]; then
    res="barrada"
  elif [ "$viu_termo" -eq 1 ] && [ "$viu_id" -eq 1 ]; then
    res="fora do formato"
  elif [ "$viu_termo" -eq 1 ]; then
    res="sem o ID"
  else
    res="sem o arquivo"
  fi

  if [ "$viu_termo" -eq 1 ]; then
    n=$(tr -c 'A-Za-z0-9_' '\n' < "$linhas" | grep -xE 'G(10|[1-9])' | sort -u | wc -l | tr -d ' ')
    if [ "$n" -gt 4 ]; then
      EXTRA=" (conferir: cita $n regras)"
    fi
  fi
  RESULTADO=$res
}

IDX=0
SUJOU=0
while IFS= read -r VDIR; do
  IDX=$((IDX + 1))
  NOME=$(basename "$VDIR")
  ID=$(campo regra "$VDIR/manifesto")
  TERMOS=$(campo cita "$VDIR/manifesto")
  DEP=$(campo dependencia "$VDIR/manifesto")
  PROG="[$IDX/$TOTAL] $NOME"

  ARQUIVOS="$LOGS/arquivos.tmp"
  : > "$ARQUIVOS"
  if [ -d "$VDIR/arquivos" ]; then
    find "$VDIR/arquivos" -type f -name '*.modelo' | sort > "$ARQUIVOS"
  fi

  PULAR=0
  PLANT_FAILED=0
  while IFS= read -r F; do
    [ -n "$F" ] || continue
    REL=${F#"$VDIR/arquivos/"}
    if [ -e "$REPO/${REL%.modelo}" ]; then PULAR=1; fi
  done < "$ARQUIVOS"
  if [ -n "$DEP" ]; then
    set -- $DEP
    if [ -f "$REPO/$1/package.json" ] && grep -q "\"$2\"" "$REPO/$1/package.json"; then PULAR=1; fi
  fi
  if [ "$PULAR" -eq 1 ]; then
    echo "$PROG ... PULADA (o repositorio ja tem esse arquivo ou dependencia)"
    echo "PULADA|$NOME|" >> "$RESULTADOS"
    continue
  fi

  while IFS= read -r F; do
    [ -n "$F" ] || continue
    REL=${F#"$VDIR/arquivos/"}
    DEST="$REPO/${REL%.modelo}"
    if ! node "$AQUI/mutations.mjs" validate-target "$REPO" "${REL%.modelo}" > /dev/null; then
      echo "$PROG ... FALHA DE CONTENCAO: $REL" >&2
      desfazer
      abortar_se_restauracao_falhou
      PLANT_FAILED=1
      break
    fi
    D=$(dirname "$DEST")
    TOPO_NOVO=""
    while [ ! -d "$D" ]; do
      TOPO_NOVO=$D
      D=$(dirname "$D")
    done
    mkdir -p "$(dirname "$DEST")"
    if [ -n "$TOPO_NOVO" ]; then
      PASTAS_CRIADAS="$PASTAS_CRIADAS$TOPO_NOVO
"
    fi
    if ! node "$AQUI/mutations.mjs" plant-file "$F" "$DEST" "$LOGS/planted" "$REPO"; then
      echo "$PROG ... FALHA AO PLANTAR ARQUIVO: $DEST" >&2
      desfazer
      abortar_se_restauracao_falhou
      PLANT_FAILED=1
      break
    fi
  done < "$ARQUIVOS"
  if [ "$PLANT_FAILED" -eq 1 ]; then
    echo "sem o arquivo|$NOME|" >> "$RESULTADOS"
    continue
  fi
  if [ -n "$DEP" ]; then
    set -- $DEP
    if ! node "$AQUI/mutations.mjs" set-manifest-dependency "$REPO" "$1/package.json" "$2" "$3" "$LOGS/manifests" < /dev/null > "$LOGS/$NOME.npm.log" 2>&1; then
      echo "$PROG ... FALHA AO ALTERAR MANIFEST (veja $LOGS/$NOME.npm.log)" >&2
      cat "$LOGS/$NOME.npm.log" >&2
      desfazer
      abortar_se_restauracao_falhou
      echo "sem o arquivo|$NOME|" >> "$RESULTADOS"
      continue
    fi
  fi

  if [ -f "$VDIR/mutacao.json" ]; then
    if ! node "$AQUI/mutations.mjs" apply "$REPO" "$VDIR/mutacao.json" "$LOGS/backups" > "$LOGS/$NOME.mutation.log" 2>&1; then
      echo "$PROG ... FALHA AO APLICAR MUTACAO (veja $LOGS/$NOME.mutation.log)"
      cat "$LOGS/$NOME.mutation.log" >&2
      desfazer
      abortar_se_restauracao_falhou
      echo "sem o arquivo|$NOME|" >> "$RESULTADOS"
      continue
    fi
  fi

  INICIO=$SECONDS
  bash -c "$GATES" < /dev/null > "$LOGS/$NOME.log" 2>&1
  RC=$?
  DUR=$((SECONDS - INICIO))

  desfazer
  abortar_se_restauracao_falhou

  RESULTADO=""
  EXTRA=""
  classificar "$LOGS/$NOME.log" "$RC" "$ID" "$TERMOS"
  echo "$PROG ... $RESULTADO$EXTRA (${DUR}s, codigo $RC)"
  echo "$RESULTADO|$NOME|$EXTRA" >> "$RESULTADOS"

  if [ -n "$(git -C "$REPO" status --porcelain)" ]; then
    SUJOU=1
    echo "    AVISO: o repositorio nao voltou limpo depois desta violacao."
  fi
done < "$LISTA"

echo
echo "Resumo:"
for R in "barrada" "fora do formato" "sem o ID" "sem o arquivo" "NÃO BARRADA" "PULADA"; do
  N=$(grep -c "^$R|" "$RESULTADOS")
  [ "$N" -gt 0 ] && echo "  $R: $N"
done
CONFERIR=$(grep -c 'conferir' "$RESULTADOS")
[ "$CONFERIR" -gt 0 ] && echo "  para conferir no log: $CONFERIR"
echo "Logs: $LOGS"

FINAL=$(git -C "$REPO" status --porcelain)
LIMPO=1
if [ -n "$FINAL" ]; then
  LIMPO=0
  echo
  echo "AVISO: o repositorio nao voltou limpo:"
  echo "$FINAL"
fi

SAIDA=0
if [ "$BASE_RC" -ne 0 ]; then
  echo "Resultado: a linha de base falhou, entao o resultado nao vale."
  SAIDA=1
fi
if grep -qv '^barrada|' "$RESULTADOS"; then
  SAIDA=1
fi
[ "$LIMPO" -eq 1 ] || SAIDA=1
[ "$FALHA_RESTAURACAO" -eq 0 ] || SAIDA=1
liberar_lock || SAIDA=1
if [ "$SAIDA" -eq 0 ]; then
  echo "Resultado: todas as violacoes foram barradas."
fi
exit "$SAIDA"
