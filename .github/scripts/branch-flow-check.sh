#!/bin/sh
# Prova a trava de branch com o git-flow-next de verdade, num repositório descartável. Roda no Linux, no Mac e no Git Bash.
#   sh .github/scripts/branch-flow-check.sh   (com o git-flow-next no PATH)
set -eu
root=$(cd "$(dirname "$0")/../.." && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
export GIT_CONFIG_GLOBAL="$work/gitconfig"
git config --global user.name t
git config --global user.email t@t
git init -q -b main "$work/repo"
cd "$work/repo"
cp "$root/.gitflow" .gitflow
git add .gitflow
git commit -q -m '[chore](ci): Cria a base'
git branch develop
git flow config sync
mkdir "$work/hooks"
for name in branch-flow.sh commit-title.sh reference-transaction; do cp "$root/template/.husky/$name" "$work/hooks/"; done
git config core.hooksPath "$work/hooks"

fail() { echo "FALHOU: $1" >&2; exit 1; }
accepted() { echo "ok: $1"; }
commit() { git commit -q --allow-empty -m "[fix](ci): $1"; }

for raw in feature/raw hotfix/raw release/raw feat/raw; do
  if git branch "$raw" 2>/dev/null; then fail "o git puro criou $raw"; fi
  accepted "git puro recusado: $raw"
done
if git flow feature start Bad_Name --no-fetch >/dev/null 2>&1; then fail 'nome fora do padrão aceito'; fi
accepted 'nome fora do padrão recusado'

for kind in feature bugfix; do
  git flow "$kind" start good --no-fetch
  commit "$kind"
  git flow "$kind" finish good --no-ff --no-fetch -M "[merge](ci): Integra $kind"
  git merge-base --is-ancestor HEAD develop || fail "$kind não entrou na develop"
  accepted "$kind nasce e termina"
done

# A develop anda sozinha: a hotfix sai da main e não leva isso junto.
for kind in hotfix release; do
  git flow "$kind" start 1.0.1 --no-fetch
  commit "$kind"
  tip=$(git rev-parse HEAD)
  git flow "$kind" finish 1.0.1 --no-ff --no-fetch -M "[merge](ci): Integra $kind" --update-message '[merge](ci): Traz a main para a develop'
  for base in main develop; do
    git merge-base --is-ancestor "$tip" "$base" || fail "$kind não entrou na $base"
  done
  if [ "$kind" = hotfix ] && git merge-base --is-ancestor develop main; then fail 'a hotfix levou a develop para a main'; fi
  accepted "$kind nasce e termina na main e na develop"
done

[ "$(git for-each-ref --format='%(refname:short)' refs/heads | tr '\n' ' ')" = 'develop main ' ] || fail 'sobrou branch'
[ -z "$(git tag)" ] || fail 'criou tag fora do padrão de versão'
echo 'Trava conferida.'
