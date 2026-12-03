import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { dataFiles, expectSchema } from '#lib/expect/schema';
import { presets } from '#lib/expect/repo';
import { collectEntries, diffIndex, INDEX_PATH, renderIndex } from '#lib/prompt-index';
import { isRecord, isStringArray } from '#shared/guards';

const REPO_ROOT = execFileSync('git', ['rev-parse', '--show-toplevel'], {
  cwd: import.meta.dirname,
  encoding: 'utf8',
}).trim();
const RAW_BASE = 'https://raw.githubusercontent.com/Shahimat/ai-prompts/main';

describe('индекс репозитория ai-prompts', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('совпадает с закоммиченным prompts/index.yml', async () => {
    const { entries } = await collectEntries(REPO_ROOT);
    const built = renderIndex(entries, { rawBase: RAW_BASE, generatedAt: new Date() });
    const committed = await readFile(path.join(REPO_ROOT, INDEX_PATH), 'utf8');
    expect(diffIndex(built, committed)).toEqual([]);
  });

  it('web доступен для v2.1, а сборка AGENTS.md получает пресеты модулей', async () => {
    vi.stubEnv('HARNESS_EXPECT_ROOT', REPO_ROOT);
    const { entries } = await collectEntries(REPO_ROOT);
    const catalog = entries.filter((entry) => entry.kind === 'preset');
    const files = await dataFiles(catalog.map((entry) => entry.path));
    await expectSchema(files, 'expectations/schemas/preset.schema.json');
    const web = files.find((file) => file.name === 'presets/web.yml')?.data;
    expect(web).toMatchObject({
      contract: 'agent-operational-contract-v2-1',
      external_skills: { 'typescript-write': 'https://github.com/metabase/metabase' },
    });
    const profiles = isRecord(web) ? web['role_profiles'] : undefined;
    if (!isRecord(profiles)) throw new Error('В web нет профилей');
    expect(Object.hasOwn(profiles, 'orchestrator')).toBe(false);
    const skillsOf = (role: string): string[] => {
      const profile = profiles[role];
      if (!isRecord(profile) || !isStringArray(profile['skills']))
        throw new Error(`В роли ${role} нет списка skills`);
      return profile['skills'];
    };
    const roles = Object.keys(profiles).sort();
    expect(roles.filter((role) => !skillsOf(role).includes('typescript-write'))).toEqual([
      'rust-developer',
      'ui-designer',
    ]);
    expect(roles.filter((role) => skillsOf(role).includes('astro'))).toEqual(['landing-developer']);
    expect(skillsOf('tauri-developer')).toContain('tauri-v2');
    expect(skillsOf('tauri-developer')).toContain('vercel-react-best-practices');
    const moduleKeys = (await presets()).map((preset) => preset.key);
    expect(moduleKeys).toContain('operational');
    expect(moduleKeys).not.toContain('web');
  });
});
