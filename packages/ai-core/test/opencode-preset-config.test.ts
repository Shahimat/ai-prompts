import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { applyEdits, modify, parse } from 'jsonc-parser';
import { syncPresetAgentConfig } from '#lib/opencode-preset-config';
import type { PresetAgent } from '#lib/preset-agents';
import { isRecord } from '#shared/guards';

const agent: PresetAgent = {
  description: 'Тестовая роль',
  mode: 'all',
  system: 'Инструкция',
  permissions: [{ action: 'edit', resource: '*', effect: 'deny' }],
};
const agents = { orchestrator: agent, 'web/reviewer': agent };
const roots: string[] = [];

async function fixture(source?: string): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), 'preset-config-'));
  roots.push(root);
  if (source !== undefined) {
    await mkdir(path.join(root, '.opencode'));
    await writeFile(path.join(root, '.opencode/opencode.jsonc'), source);
  }
  return root;
}

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

describe('syncPresetAgentConfig', () => {
  it('проверяет без создания папок и синхронизирует идемпотентно', async () => {
    const root = await fixture();
    expect(await syncPresetAgentConfig(root, agents, 'check')).toBe(true);
    expect(await readdir(root)).toEqual([]);
    expect(await syncPresetAgentConfig(root, agents, 'sync')).toBe(true);
    const file = path.join(root, '.opencode/opencode.jsonc');
    const before = await readFile(file, 'utf8');
    expect(before).toContain('  "$schema": "https://opencode.ai/config.json"');
    expect(before).toContain('\n  "agents": {\n    "orchestrator": {\n');
    expect(before.endsWith('\n')).toBe(true);
    expect(await syncPresetAgentConfig(root, agents, 'sync')).toBe(false);
    expect(await syncPresetAgentConfig(root, agents, 'check')).toBe(false);
    expect(await readFile(file, 'utf8')).toBe(before);
    expect(await readdir(path.dirname(file))).toEqual(['opencode.jsonc']);
  });

  it('принимает проектную роль project/<имя> как управляемую запись', async () => {
    const root = await fixture();
    await syncPresetAgentConfig(root, { ...agents, 'project/release-engineer': agent }, 'sync');
    const source = await readFile(path.join(root, '.opencode/opencode.jsonc'), 'utf8');
    expect(source).toContain('<!-- ai-presets:v1:project/release-engineer:');
    expect(
      await syncPresetAgentConfig(root, { ...agents, 'project/release-engineer': agent }, 'check'),
    ).toBe(false);
  });

  it('сохраняет чужой JSONC и удаляет только собственные устаревшие роли', async () => {
    const root = await fixture(
      '{\r\n  // Keep this\r\n  "agents": {"mine": {"system": "User",},},\r\n  "model": "x/y",\r\n}\r\n',
    );
    await syncPresetAgentConfig(root, agents, 'sync');
    const file = path.join(root, '.opencode/opencode.jsonc');
    const annotated = (await readFile(file, 'utf8')).replace(
      '"orchestrator": {',
      '"orchestrator": {/* Keep managed comment */',
    );
    await writeFile(file, annotated);
    await syncPresetAgentConfig(root, { orchestrator: { ...agent, system: 'Обновлено' } }, 'sync');
    const source = await readFile(file, 'utf8');
    expect(source).toContain('// Keep this\r\n');
    expect(source).toContain('/* Keep managed comment */');
    const config: unknown = parse(source);
    expect(isRecord(config) && isRecord(config['agents']) && config['agents']['mine']).toEqual({
      system: 'User',
    });
    expect(source).toMatch(/"system": "User",\r\n/);
    expect(source).toContain('"model": "x/y",');
    expect(source).not.toContain('web/reviewer');
    expect(source.replaceAll('\r\n', '')).not.toContain('\n');
    expect(
      await syncPresetAgentConfig(
        root,
        { orchestrator: { ...agent, system: 'Обновлено' } },
        'check',
      ),
    ).toBe(false);
  });

  it('не перезаписывает изменённую управляемую роль или default_agent', async () => {
    const root = await fixture();
    await syncPresetAgentConfig(root, agents, 'sync');
    const file = path.join(root, '.opencode/opencode.jsonc');
    const original = await readFile(file, 'utf8');
    for (const location of [['agents', 'web/reviewer', 'description'], ['default_agent']]) {
      const changed = applyEdits(original, modify(original, location, 'manual', {}));
      await writeFile(file, changed);
      await expect(syncPresetAgentConfig(root, agents, 'sync')).rejects.toThrow('conflict');
      expect(await readFile(file, 'utf8')).toBe(changed);
    }
    const missingDefault = applyEdits(original, modify(original, ['default_agent'], undefined, {}));
    await writeFile(file, missingDefault);
    await expect(syncPresetAgentConfig(root, agents, 'sync')).rejects.toThrow('conflict');
    expect(await readFile(file, 'utf8')).toBe(missingDefault);
  });

  it('не считает префикс ID доказательством владения', async () => {
    const root = await fixture('{"agents":{"web/reviewer":{"system":"Mine"}}}');
    const file = path.join(root, '.opencode/opencode.jsonc');
    const before = await readFile(file, 'utf8');
    await expect(syncPresetAgentConfig(root, agents, 'sync')).rejects.toThrow('not owned');
    expect(await readFile(file, 'utf8')).toBe(before);
    await syncPresetAgentConfig(root, { orchestrator: agent }, 'sync');
    const value: unknown = parse(await readFile(file, 'utf8'));
    expect(isRecord(value) && isRecord(value['agents']) && value['agents']['web/reviewer']).toEqual(
      { system: 'Mine' },
    );
  });

  it('обнаруживает совпадения в других конфигурациях и Markdown по имени и пути', async () => {
    for (const file of ['opencode.json', 'opencode.jsonc', '.opencode/opencode.json']) {
      const root = await fixture('{}');
      await writeFile(path.join(root, file), '{"agents":{"web/reviewer":{}}}');
      await expect(syncPresetAgentConfig(root, agents, 'check')).rejects.toThrow('another config');
      expect(await readFile(path.join(root, '.opencode/opencode.jsonc'), 'utf8')).toBe('{}');
    }
    for (const [file, body] of [
      ['web/reviewer.md', 'Body'],
      ['custom.md', '---\nname: web/reviewer\n---\nBody'],
    ]) {
      const root = await fixture('{}');
      const location = path.join(root, '.opencode/agents', file ?? '');
      await mkdir(path.dirname(location), { recursive: true });
      await writeFile(location, body ?? '');
      await expect(syncPresetAgentConfig(root, agents, 'sync')).rejects.toThrow(
        'also defined by a file',
      );
      expect(await readFile(path.join(root, '.opencode/opencode.jsonc'), 'utf8')).toBe('{}');
    }
  });

  it('использует явный Markdown name вместо ID из пути', async () => {
    const root = await fixture('{}');
    const file = path.join(root, '.opencode/agents/web/reviewer.md');
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, '---\nname: unrelated\n---\nBody');
    expect(await syncPresetAgentConfig(root, agents, 'check')).toBe(true);
    expect(await syncPresetAgentConfig(root, agents, 'sync')).toBe(true);
    expect(await syncPresetAgentConfig(root, agents, 'check')).toBe(false);
    expect(await readFile(file, 'utf8')).toBe('---\nname: unrelated\n---\nBody');
  });

  it('отказывает на симлинках, дубликатах ключей и занятом lock без изменения конфигурации', async () => {
    const root = await fixture('{"agents":{},"agents":{}}');
    await expect(syncPresetAgentConfig(root, agents, 'check')).rejects.toThrow('duplicate');
    const file = path.join(root, '.opencode/opencode.jsonc');
    await writeFile(file, '{}');
    await mkdir(path.join(root, '.opencode/.preset-agents.lock'));
    await expect(syncPresetAgentConfig(root, agents, 'sync')).rejects.toThrow(
      'sync already running',
    );
    expect(await readFile(file, 'utf8')).toBe('{}');
    const linked = await fixture();
    await symlink(path.join(root, '.opencode'), path.join(linked, '.opencode'));
    await expect(syncPresetAgentConfig(linked, agents, 'check')).rejects.toThrow('symbolic links');
  });
});
