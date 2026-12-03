import { syncPresetAgentConfig } from '#lib/opencode-preset-config';
import { loadPresetAgents } from '#lib/preset-agents';
import type { CommandArgs } from '#shared/args';

export async function runOpenCodeRoles(mode: 'check' | 'sync', args: CommandArgs): Promise<number> {
  const agents = await loadPresetAgents(args.root, args.file);
  const changed = await syncPresetAgentConfig(args.root, agents, mode);
  if (mode === 'check' && changed) {
    console.error('Роли OpenCode расходятся с проектом: выполните ai opencode roles sync');
    return 1;
  }
  console.log(
    `OpenCode: ${Object.keys(agents).length} ролей, ${changed ? 'настройки обновлены' : 'настройки актуальны'}`,
  );
  return 0;
}
