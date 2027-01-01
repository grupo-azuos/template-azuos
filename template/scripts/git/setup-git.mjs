/**
 * Prepara o git desta máquina para o fluxo do projeto. Roda sozinho no `npm install`.
 *
 * 1. Copia a configuração do git-flow-next (`.gitflow`, na raiz) para o `.git/config`. É por ele
 *    que toda branch nasce. O comando também apaga as chaves `gitflow.*` do Git-Flow antigo.
 * 2. O template de mensagem de commit (`.gitmessage`) aparece no editor.
 * 3. Instala o hook `reference-transaction`, que o husky não conhece. Ele recusa, mesmo com
 *    `--no-verify`, branch que não veio do git-flow-next e título de commit ou merge fora do
 *    padrão.
 *
 * O template de mensagem só é gravado se ainda não houver um. Sem git (projeto baixado em .zip),
 * não faz nada. Sem o git-flow-next, as travas ficam ligadas e o aviso diz o que instalar.
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, chmodSync, existsSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

const COMMIT_TEMPLATE = '.gitmessage';
const LOCK_FILES = ['commit-title.sh', 'branch-flow.sh', 'reference-transaction'];

function git(args) {
  return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
}

function isInsideRepository() {
  try {
    return git(['rev-parse', '--is-inside-work-tree']) === 'true';
  } catch {
    return false;
  }
}

function readLocal(key) {
  try {
    return git(['config', '--local', '--get', key]);
  } catch {
    return '';
  }
}

/** Copia as travas para a pasta que o husky gera, assim elas valem também em branch antiga. */
function installLocks() {
  const hooks = resolve(git(['rev-parse', '--show-toplevel']), readLocal('core.hooksPath'));
  const source = dirname(hooks);
  if (basename(hooks) !== '_' || !existsSync(join(source, 'reference-transaction'))) return;
  for (const name of LOCK_FILES) {
    copyFileSync(join(source, name), join(hooks, name));
    chmodSync(join(hooks, name), 0o755);
  }
}

function hasGitFlowNext() {
  try {
    return git(['flow', 'version']).includes('git-flow-next');
  } catch {
    return false;
  }
}

function syncGitFlow() {
  if (hasGitFlowNext()) {
    git(['flow', 'config', 'sync']);
    return;
  }
  console.warn(
    'Falta o git-flow-next: sem ele não dá para criar branch. Instale (https://git-flow.sh) e rode "npm run prepare" na pasta template.',
  );
}

if (isInsideRepository()) {
  if (readLocal('commit.template') === '') git(['config', '--local', 'commit.template', COMMIT_TEMPLATE]);
  installLocks();
  syncGitFlow();
}
