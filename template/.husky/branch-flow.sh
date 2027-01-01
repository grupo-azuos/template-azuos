#!/bin/sh
# Branch só nasce pelo git-flow-next: `git flow feature|bugfix|release|hotfix start <nome>`.
# Branch criada pelo git puro, ou com nome fora do padrão, não existe, não entra na develop nem na main e não sobe para o GitHub.
# O mesmo arquivo vive em plataforma, gitops, server, framework, auditor e template.
#   branch-flow.sh create <ref> <sha>   branch nova (reference-transaction)
#   branch-flow.sh update <ref> <sha>   develop ou main mudando de commit (reference-transaction)
#   branch-flow.sh commit <ref> <sha>   branch de trabalho recebendo commit (reference-transaction)
#   branch-flow.sh push                 linhas do pre-push na entrada
#   branch-flow.sh name <nome>          só o nome (CI do PR)
set -eu
VALID='^(feature|bugfix|release|hotfix|agent)/[a-z0-9][a-z0-9._-]*(/[a-z0-9][a-z0-9._-]*)*$'

refuse() {
  {
    echo "Recusado: $1"
    echo '  criar:    git flow feature start <nome>   (ou bugfix, release, hotfix)'
    echo '  nome:     minúsculas, números, ponto e hífen; barra separa pastas (feature/platform/argo-visual)'
    echo '  integrar: git flow feature finish <nome> --no-ff -M "[tipo](escopo): Integra ..."'
  } >&2
  exit 1
}

is_base() { [ "$1" = develop ] || [ "$1" = main ]; }
valid_name() { printf '%s\n' "$1" | grep -Eq "$VALID"; }
# O git-flow-next grava a base de cada branch que ele cria.
registered() { [ -n "$(git config --get "gitflow.branch.$1.base" || true)" ]; }
is_zero() { [ -z "$(printf '%s' "$1" | tr -d 0)" ]; }

# Git Bash: o `ps` não tem `-o` e o git-flow.exe não aparece nele. Sobe até o processo que o Windows abriu e segue os pais dele.
from_git_flow_windows() {
  pid=$$
  while parent=$(cat "/proc/$pid/ppid" 2>/dev/null) && [ "$parent" -gt 1 ]; do pid=$parent; done
  # shellcheck disable=SC2016
  HOOK_PID=$(cat "/proc/$pid/winpid") powershell.exe -NoProfile -NonInteractive -Command '
    $all = @{}
    Get-CimInstance Win32_Process | ForEach-Object { $all[[int]$_.ProcessId] = $_ }
    $next = [int]$env:HOOK_PID
    for ($i = 0; $i -lt 64 -and $all.ContainsKey($next); $i++) {
      if ($all[$next].Name -eq "git-flow.exe") { exit 0 }
      $next = [int]$all[$next].ParentProcessId
    }
    exit 1' </dev/null >/dev/null 2>&1
}

from_git_flow() {
  if [ -r "/proc/$$/winpid" ]; then from_git_flow_windows; return; fi
  pid=$PPID
  while [ "$pid" -gt 1 ]; do
    line=$(ps -o ppid=,comm= -p "$pid") || return 1
    case "${line##*[ /]}" in git-flow) return 0 ;; esac
    pid=$(printf '%s\n' "$line" | awk '{print $1}')
  done
  return 1
}

check_create() {
  name=${1#refs/heads/}
  if is_base "$name"; then return 0; fi
  valid_name "$name" || refuse "nome de branch fora do padrão: $name"
  if from_git_flow; then return 0; fi
  # Trazer para cá uma branch que já está no remoto não é criar.
  for remote in $(git remote); do
    [ "$(git rev-parse -q --verify "refs/remotes/$remote/$name" || true)" != "$2" ] || return 0
  done
  refuse "a branch $name não foi criada pelo git-flow-next"
}

# Nome de cada branch, local ou do remoto, que aponta para o commit.
names_at() {
  git for-each-ref --points-at "$1" --format='%(refname:lstrip=2)' refs/heads
  git for-each-ref --points-at "$1" --format='%(refname:lstrip=3)' refs/remotes
}

# $2: a própria base, que não conta como origem quando o commit é o dela.
allowed_source() {
  for source in $(names_at "$1"); do
    if is_base "$source"; then return 0; fi
    if valid_name "$source" && { registered "$source" || ! git show-ref -q --verify "refs/heads/$source"; }; then return 0; fi
  done
  return 1
}

check_update() {
  base=${1#refs/heads/}
  old=$(git rev-parse -q --verify "$1") || return 0
  if git merge-base --is-ancestor "$2" "$old"; then return 0; fi
  if allowed_source "$2"; then return 0; fi
  merged=$(git rev-list --parents -n 1 "$2" | cut -d' ' -f3-)
  # Avanço direto até a ponta de outra branch. Sem branch nenhuma na ponta, é um commit novo.
  [ -n "$merged" ] || [ -z "$(names_at "$2")" ] || refuse "$base não recebe $(names_at "$2" | head -n 1): ela não veio do git-flow-next"
  for tip in $merged; do
    if git merge-base --is-ancestor "$tip" "$old" || allowed_source "$tip"; then continue; fi
    refuse "$base não recebe $(names_at "$tip" | head -n 1 | grep . || echo "o commit $tip, que não é ponta de nenhuma branch"): não veio do git-flow-next"
  done
}

# `git branch -m` não passa por hook nenhum: a branch renomeada perde o registro do git-flow-next e para aqui.
check_commit() {
  name=${1#refs/heads/}
  old=$(git rev-parse -q --verify "$1") || return 0
  if git merge-base --is-ancestor "$2" "$old"; then return 0; fi
  valid_name "$name" || refuse "nome de branch fora do padrão: $name"
  if registered "$name" || from_git_flow; then return 0; fi
  for remote in $(git remote); do
    if git show-ref -q --verify "refs/remotes/$remote/$name"; then return 0; fi
  done
  refuse "a branch $name não foi criada pelo git-flow-next e não recebe commit"
}

check_push() {
  while read -r local_ref sha remote_ref remote_sha; do
    case "$remote_ref" in refs/heads/*) ;; *) continue ;; esac
    if is_zero "$sha"; then continue; fi
    target=${remote_ref#refs/heads/}
    source=${local_ref#refs/heads/}
    [ "$source" != HEAD ] || source=$(git symbolic-ref -q --short HEAD || echo HEAD)
    if is_base "$target"; then
      is_base "$source" || refuse "$target não recebe $source direto: integre pela branch do git-flow-next"
      continue
    fi
    valid_name "$target" || refuse "nome de branch fora do padrão: $target"
    registered "$source" || ! is_zero "$remote_sha" || refuse "a branch $source não foi criada pelo git-flow-next"
  done
}

mode=$1
shift
case "$mode" in
  create) check_create "$@" ;;
  update) check_update "$@" ;;
  commit) check_commit "$@" ;;
  push) check_push ;;
  name) is_base "$1" || valid_name "$1" || refuse "nome de branch fora do padrão: $1" ;;
  *) echo "modo desconhecido: $mode" >&2; exit 2 ;;
esac
