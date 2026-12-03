import { runAdapters } from '#commands/adapters/index';
import { runChangelog } from '#commands/changelog/index';
import { runContext } from '#commands/context/index';
import { runData } from '#commands/data/index';
import { runDelta } from '#commands/delta/index';
import { runExpect } from '#commands/expect/index';
import { runGoals } from '#commands/goals/index';
import { runInbox, runMemory } from '#commands/memory/index';
import { runModels } from '#commands/models/index';
import { runOpenCodeRoles } from '#commands/opencode-roles/index';
import { runOperator } from '#commands/operator/index';
import { runOutdated } from '#commands/outdated/index';
import { runIndex } from '#commands/prompt-index/index';
import { runRoleCommand } from '#commands/role/index';
import { runRoles, runSkills } from '#commands/roles/index';
import { runSecretsScan } from '#commands/secrets/index';
import { runTree } from '#commands/tree/index';
import type { CommandNode } from '#shared/node';

export const COMMAND_NODES: readonly CommandNode[] = [
  {
    path: ['data', 'check'],
    kind: 'command',
    effect: 'query',
    run: (args) => runData('check', args),
  },
  ...(['check', 'sync'] as const).map((command): CommandNode => ({
    path: ['opencode', 'roles', command],
    kind: 'command',
    effect: command === 'check' ? 'query' : 'mutation',
    options: '[--file <project.yml>]',
    run: (args) => runOpenCodeRoles(command, args),
  })),
  ...(['enqueue', 'pending', 'batch'] as const).map((command): CommandNode => ({
    path: ['memory', 'inbox', command],
    kind: 'command',
    effect: command === 'pending' ? 'query' : 'mutation',
    options: '[--file <json|->]',
    run: (args) => runInbox(command, args),
  })),
  ...(['preflight', 'verify', 'ready'] as const).map((command): CommandNode => ({
    path: command === 'verify' ? ['operator', command, '<name>'] : ['operator', command],
    kind: 'command',
    effect: command === 'ready' ? 'query' : 'mutation',
    options: '--file <task-packet> | --ticket <key>',
    run: (args) => runOperator(command, args),
  })),
  {
    path: ['models', 'check'],
    kind: 'command',
    effect: 'query',
    run: (args) => runModels('check', args),
  },
  {
    path: ['adapters', 'sync'],
    kind: 'command',
    effect: 'mutation',
    run: (args) => runAdapters('sync', args),
  },
  {
    path: ['adapters', 'check'],
    kind: 'command',
    effect: 'query',
    run: (args) => runAdapters('check', args),
  },
  {
    path: ['changelog', 'lint'],
    kind: 'command',
    effect: 'query',
    run: (args) => runChangelog('lint', args),
  },
  {
    path: ['context', 'check'],
    kind: 'command',
    effect: 'query',
    run: (args) => runContext('check', args),
  },
  {
    path: ['memory', 'build'],
    kind: 'command',
    effect: 'mutation',
    run: (args) => runMemory('build', args),
  },
  {
    path: ['memory', 'check'],
    kind: 'command',
    effect: 'query',
    run: (args) => runMemory('check', args),
  },
  {
    path: ['tree', 'check'],
    kind: 'command',
    effect: 'query',
    run: (args) => runTree('check', args),
  },
  {
    path: ['delta', 'check'],
    kind: 'command',
    effect: 'query',
    options: '[--name <дельта>]',
    run: (args) => runDelta('check', args),
  },
  {
    path: ['delta', 'close'],
    kind: 'command',
    effect: 'mutation',
    options: '[--name <дельта>]',
    run: (args) => runDelta('close', args),
  },
  { path: ['outdated'], kind: 'command', effect: 'query', run: (args) => runOutdated(args) },
  {
    path: ['role', 'run', '<name>'],
    kind: 'command',
    effect: 'mutation',
    options: '--file <задание> [--out <ответ>]',
    run: (args) => runRoleCommand('run', args),
  },
  {
    path: ['role', 'channel', '<message>'],
    kind: 'command',
    effect: 'mutation',
    options: '--out <файл>',
    run: (args) => runRoleCommand('channel', args),
  },
  {
    path: ['expect', 'init'],
    kind: 'command',
    effect: 'mutation',
    run: (args) => runExpect('init', args),
  },
  {
    path: ['expect', 'report', '<file>'],
    kind: 'command',
    effect: 'query',
    effects: { html: 'mutation' },
    options: '[--html <out>]',
    run: (args) => runExpect('report', args),
  },
  {
    path: ['expect', 'serve', '<file>'],
    kind: 'command',
    effect: 'query',
    options: '[--port <n>]',
    run: (args) => runExpect('serve', args),
  },
  {
    path: ['expect', 'lint', '<file>'],
    kind: 'command',
    effect: 'query',
    run: (args) => runExpect('lint', args),
  },
  {
    path: ['expect', 'judge', '<file>'],
    kind: 'command',
    effect: 'mutation',
    options: '[--apply | --run]',
    run: (args) => runExpect('judge', args),
  },
  {
    path: ['goals', 'check', '<file>'],
    kind: 'command',
    effect: 'query',
    options: '--ticket <key> [--baseline <path>]',
    run: (args) => runGoals('check', args),
  },
  {
    path: ['goals', 'status'],
    kind: 'command',
    effect: 'query',
    run: (args) => runGoals('status', args),
  },
  {
    path: ['goals', 'status', '<file>'],
    kind: 'command',
    effect: 'query',
    run: (args) => runGoals('status', args),
  },
  {
    path: ['roles', 'check'],
    kind: 'command',
    effect: 'query',
    run: (args) => runRoles('check', args),
  },
  {
    path: ['skills', 'check'],
    kind: 'command',
    effect: 'query',
    run: (args) => runSkills('check', args),
  },
  {
    path: ['operator', 'state', 'check'],
    kind: 'command',
    effect: 'query',
    run: (args) => runOperator('check', args),
  },
  {
    path: ['models'],
    kind: 'command',
    effect: 'query',
    run: (args) => runModels('list', args),
  },
  {
    path: ['models', 'set', '<role>', '<model>'],
    kind: 'command',
    effect: 'mutation',
    run: (args) => runModels('set', args),
  },
  {
    path: ['models', 'apply'],
    kind: 'command',
    effect: 'mutation',
    run: (args) => runModels('apply', args),
  },
  {
    path: ['index', 'build'],
    kind: 'command',
    effect: 'mutation',
    options: '--raw-base <url> [--out <file>]',
    run: (args) => runIndex('build', args),
  },
  {
    path: ['index', 'check'],
    kind: 'command',
    effect: 'query',
    options: '--raw-base <url>',
    run: (args) => runIndex('check', args),
  },
  {
    path: ['secrets', 'scan'],
    kind: 'command',
    effect: 'query',
    options: '[--file <path>]',
    run: runSecretsScan,
  },
];
