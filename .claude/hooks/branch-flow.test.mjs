import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const repository = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const husky = join(repository, 'template/.husky');
const setup = join(repository, 'template/scripts/git/setup-git.mjs');
const OFF = ['-c', 'core.hooksPath=/dev/null'];
const PRE_PUSH = '#!/bin/sh\nexec sh "$(dirname "$0")/branch-flow.sh" push\n';
// O git-flow-next de verdade não existe no CI. Este faz o que importa para a trava: chama o git como
// filho dele e grava a base da branch. O nome do arquivo é o nome do processo.
const FLOW = `#!/bin/sh
case "$1" in
  version) echo '2.1.0 (git-flow-next)' ;;
  config) git config gitflow.initialized true ;;
  *) git checkout -q -b "$1" develop && git config "gitflow.branch.$1.base" develop ;;
esac
`;
const cleanup = [];
after(() => {
  for (const folder of cleanup) rmSync(folder, { recursive: true, force: true });
});

// Dentro de um hook o git exporta GIT_DIR e afins: sem limpar, o teste mexeria no repositório de verdade.
function isolatedEnv(folder) {
  const clean = Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'));

  return {
    ...Object.fromEntries(clean),
    PATH: `${folder}:${process.env.PATH}`,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_SYSTEM: '/dev/null',
  };
}

function executable(path, content) {
  writeFileSync(path, content);
  chmodSync(path, 0o755);
}

function ok(result) {
  assert.equal(result.status, 0, result.stderr);

  return result.stdout.trim();
}

function refused(result, pattern) {
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, pattern);
}

// Projeto novo com remoto: as travas são ligadas pelo próprio setup-git.mjs, como no `npm install`.
function project() {
  const folder = mkdtempSync(join(tmpdir(), 'branch-flow-'));
  cleanup.push(folder);
  const cwd = join(folder, 'repo');
  const env = isolatedEnv(folder);
  const run = (command, ...args) => spawnSync(command, args, { cwd, env, encoding: 'utf8' });
  const git = (...args) => run('git', ...args);
  mkdirSync(join(cwd, 'template/.husky/_'), { recursive: true });
  cpSync(husky, join(cwd, 'template/.husky'), { recursive: true, filter: (path) => !path.endsWith('/_') });
  executable(join(folder, 'git-flow'), FLOW);
  ok(git('init', '-q', '--bare', join(folder, 'remote.git')));
  ok(git('init', '-q', '-b', 'main'));
  ok(git('config', 'user.name', 't'));
  ok(git('config', 'user.email', 't@t'));
  ok(git('commit', '-q', '--allow-empty', '-m', '[chore](ci): Cria a base'));
  ok(git('branch', 'develop'));
  ok(git('remote', 'add', 'origin', join(folder, 'remote.git')));
  ok(git('push', '-q', 'origin', 'main', 'develop'));
  ok(git('config', 'core.hooksPath', 'template/.husky/_'));
  ok(run(process.execPath, setup));
  executable(join(cwd, 'template/.husky/_/pre-push'), PRE_PUSH);
  // Mensagem diferente a cada vez: dois commits iguais no mesmo segundo teriam o mesmo sha.
  let count = 0;
  const commit = (...options) =>
    git(...options, 'commit', '-q', '--allow-empty', '-m', `[feat](web): Muda ${(count += 1)}`);
  const start = (name) => run('git-flow', name);
  ok(start('feature/good'));
  ok(commit());
  ok(git('checkout', '-q', 'develop'));

  return { git, start, commit };
}

// Branch que já existia antes das travas, um commit à frente da develop.
function rawBranch({ git, commit }, name) {
  ok(git(...OFF, 'checkout', '-q', '-b', name, 'develop'));
  ok(commit(...OFF));
  ok(git('checkout', '-q', 'develop'));
}

// feliz
test('a git-flow-next branch receives commits, is pushed and enters develop and main', () => {
  const { git } = project();
  assert.equal(ok(git('config', '--get', 'gitflow.initialized')), 'true');
  ok(git('push', '-q', 'origin', 'feature/good'));
  ok(git('merge', '-q', '--no-ff', '-m', '[merge](web): Integra', 'feature/good'));
  ok(git('push', '-q', 'origin', 'develop'));
  ok(git('checkout', '-q', 'main'));
  ok(git('merge', '-q', '--no-ff', '-m', '[merge](release): Leva para a main', 'develop'));
  ok(git('push', '-q', 'origin', 'main'));
});

// triste
test('plain git cannot create a branch, whatever the command', () => {
  const { git } = project();
  for (const args of [
    ['checkout', '-b', 'feature/raw'],
    ['switch', '-c', 'bugfix/raw'],
    ['branch', 'feature/raw'],
    ['update-ref', 'refs/heads/feature/raw', 'HEAD'],
    ['fetch', '.', 'develop:feature/raw'],
  ])
    refused(git(...args), /não foi criada pelo git-flow-next/);
  assert.equal(git('branch', '--list', '*raw').stdout, '');
});

// triste
test('a name outside the git-flow types is refused even from git-flow-next', () => {
  const { git, start } = project();
  for (const name of ['feat/x', 'fix/x', 'feature/Bad_Name', 'loose'])
    refused(start(name), /nome de branch fora do padrão/);
  assert.equal(git('branch', '--list').stdout.trim().split('\n').length, 3);
});

// triste
test('develop refuses a branch that did not come from git-flow-next', () => {
  const repo = project();
  const before = ok(repo.git('rev-parse', 'develop'));
  for (const name of ['feat/old', 'feature/raw']) {
    rawBranch(repo, name);
    for (const args of [
      ['--no-ff', '-m', '[merge](web): Integra', name],
      ['--no-ff', '--no-verify', '-m', '[merge](web): Integra', name],
      ['--ff-only', name],
      ['--no-ff', '-m', '[merge](web): Integra', ok(repo.git('rev-parse', name))],
    ]) {
      refused(repo.git('merge', ...args), /develop não recebe/);
      ok(repo.git('reset', '-q', '--hard'));
    }
  }
  assert.equal(ok(repo.git('rev-parse', 'develop')), before);
});

// triste
test('a renamed branch loses the record: no commit and no push', () => {
  const { git, commit } = project();
  ok(git('branch', '-m', 'feature/good', 'feature/other'));
  ok(git('checkout', '-q', 'feature/other'));
  refused(commit(), /não recebe commit/);
  refused(git('push', 'origin', 'feature/other'), /não foi criada pelo git-flow-next/);
});

// triste
test('a raw branch is not pushed, not even straight to develop', () => {
  const repo = project();
  rawBranch(repo, 'feat/old');
  rawBranch(repo, 'feature/raw');
  refused(repo.git('push', 'origin', 'feat/old'), /fora do padrão/);
  refused(repo.git('push', 'origin', 'feature/raw'), /não foi criada/);
  refused(repo.git('push', 'origin', 'feature/raw:develop'), /não recebe feature\/raw direto/);
});

// feliz
test('deleting a branch and the PR name check keep working', () => {
  const repo = project();
  rawBranch(repo, 'feat/old');
  ok(repo.git('branch', '-D', 'feat/old'));
  const name = (branch) => spawnSync('sh', [join(husky, 'branch-flow.sh'), 'name', branch]).status;
  for (const good of ['feature/platform/good', 'bugfix/good', 'release/1.2.0', 'hotfix/1.2.1']) assert.equal(name(good), 0);
  assert.equal(name('develop'), 0);
  assert.equal(name('feat/old'), 1);
});
