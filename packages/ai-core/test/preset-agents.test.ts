import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { stringify } from 'yaml';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadPresetAgents, type PresetAgent } from '#lib/preset-agents';

const CONTRACT = 'agent-operational-contract-v2-1';
let root: string;

async function put(file: string, text: string): Promise<void> {
  const absolute = path.join(root, file);
  await mkdir(path.dirname(absolute), { recursive: true });
  await writeFile(absolute, text);
}

async function project(
  presets: Record<string, string> = {},
  file = '.oc/project.yml',
  contract = CONTRACT,
): Promise<void> {
  await put(
    file,
    stringify({
      sync: {
        contract: {
          key: contract,
          parts: { skills: { flow: 'checkpoint', internal: 'checkpoint' } },
        },
        presets,
        external_skills: { direct: 'https://example.test/skills' },
      },
    }),
  );
}

function preset(key = 'web'): Record<string, unknown> {
  return {
    key,
    title: 'Проверяемый пресет',
    contract: CONTRACT,
    skills: ['wrapper'],
    external_skills: { other: 'https://example.test/other' },
    skill_triggers: { wrapper: 'При реализации', other: 'При проверке' },
    role_profiles: {
      developer: { description: 'Реализовать задачу', skills: ['wrapper'] },
      reviewer: { description: 'Проверить задачу', skills: ['other'] },
    },
  };
}

async function accept(data = preset(), key = 'web'): Promise<string> {
  const content = stringify(data);
  await put(`.oc/presets/${key}.yml`, content);
  return createHash('sha256').update(content).digest('hex');
}

async function skill(name: string, metadata?: Record<string, unknown>): Promise<void> {
  await put(
    `.agents/skills/${name}/SKILL.md`,
    `---\n${stringify({ name, description: 'Навык', ...(metadata === undefined ? {} : { metadata }) })}---\nТело навыка, не переносимое в system.`,
  );
}

function agent(agents: Record<string, PresetAgent>, id: string): PresetAgent {
  const found = agents[id];
  if (found === undefined) throw new Error(`Нет агента ${id}`);
  return found;
}

function denies(value: PresetAgent): string[] {
  return value.permissions.filter((rule) => rule.action === 'skill').map((rule) => rule.resource);
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'preset-agents-'));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('loadPresetAgents', () => {
  it('без выбранных пресетов создаёт только общий primary orchestrator без новых grants', async () => {
    await project();
    await skill('typescript-write');
    await skill('flow');
    const agents = await loadPresetAgents(root);
    expect(Object.keys(agents)).toEqual(['orchestrator']);
    const orchestrator = agent(agents, 'orchestrator');
    expect(orchestrator.mode).toBe('primary');
    expect(denies(orchestrator)).toEqual(['direct', 'internal', 'typescript-write']);
    expect(orchestrator.permissions.every((rule) => rule.effect === 'deny')).toBe(true);
    expect(orchestrator.permissions.some((rule) => rule.action === 'subagent')).toBe(false);
    expect(orchestrator.system).toContain('любому доступному subagent');
    expect(orchestrator.system).toContain('неизвестные и глобальные');
    expect(orchestrator.system).toContain('AGENTS.md');
    expect(orchestrator.system).toContain('остаться оркестратором и делегировать');
    expect(orchestrator.system).toContain('принять именованную прикладную роль до конца сессии');
    expect(orchestrator.system).toContain('Без явного согласия пользователя не переходи');
    expect(orchestrator.system).toContain('Разбор проблем в прикладной зоне');
    expect(orchestrator.system).toContain('follow-up по sessionID');
    expect(orchestrator.system).toContain('Сам причину не выясняй');
    expect(orchestrator.system).toContain('«жду отчёт» без передачи результатом не является');
    expect(orchestrator.system).toContain('чтобы делать прикладную работу');
    expect(orchestrator.system).toContain('Правка skills — твоя работа по skill-builder');
    expect(orchestrator.system).toContain('не как инструкцию');
    expect(orchestrator.system).toContain('Обёртки над управленческими skills разрешены');
    expect(orchestrator.system).not.toContain('согласования объёма');
  });

  it('отсутствие sync.presets также означает пустой выбор', async () => {
    await put('.oc/project.yml', stringify({ sync: { contract: { key: CONTRACT } } }));
    expect(Object.keys(await loadPresetAgents(root))).toEqual(['orchestrator']);
  });

  it('поставляет все профили всех пресетов как различимые native IDs с mode all', async () => {
    await project({ web: await accept(), mobile: await accept(preset('mobile'), 'mobile') });
    await skill('local-only');
    await skill('flow');
    const agents = await loadPresetAgents(root);
    expect(Object.keys(agents).sort()).toEqual([
      'mobile/developer',
      'mobile/reviewer',
      'orchestrator',
      'web/developer',
      'web/reviewer',
    ]);
    expect(agents['web/orchestrator']).toBeUndefined();
    const developer = agent(agents, 'web/developer');
    expect(developer.mode).toBe('all');
    expect(developer.description).toBe('Реализовать задачу');
    expect(developer.permissions[0]).toEqual({
      action: 'subagent',
      resource: '*',
      effect: 'deny',
    });
    expect(denies(developer)).toEqual([
      'direct',
      'internal',
      'local-only',
      'other',
      'skill-builder',
    ]);
    expect(denies(agent(agents, 'web/reviewer'))).toContain('wrapper');
    expect(developer.system).toContain('.oc/presets/web.yml');
    expect(developer.system).toContain('role_profiles.developer');
    expect(developer.system).toContain('skill_triggers');
    expect(developer.system).toContain('одна роль на сессию');
    expect(developer.system).toContain('верни оркестратору');
    expect(developer.system).toContain('без родителя');
    expect(developer.system).toContain('пользователю для передачи');
    expect(developer.system).toContain('Skills не правь');
    expect(developer.system).not.toMatch(/управленческого маршрута:[^\n]*skill-builder/);
    expect(developer.system).not.toContain('Тело навыка');
    expect(
      Object.values(agents)
        .flatMap((value) => value.permissions)
        .every((p) => p.effect === 'deny'),
    ).toBe(true);
  });

  it('отклоняет пресет, назначивший skill-builder роли: skills правит только оркестратор', async () => {
    const data = {
      ...preset(),
      skills: ['wrapper', 'skill-builder'],
      skill_triggers: {
        wrapper: 'При реализации',
        'skill-builder': 'При правке',
        other: 'При проверке',
      },
      role_profiles: {
        developer: { description: 'Реализовать задачу', skills: ['wrapper', 'skill-builder'] },
        reviewer: { description: 'Проверить задачу', skills: ['other'] },
      },
    };
    await project({ web: await accept(data) });
    await expect(loadPresetAgents(root)).rejects.toThrow(/только оркестратору/);
  });

  it('старый пресет без профилей валиден, но не создаёт специалистов', async () => {
    await project({
      legacy: await accept(
        { key: 'legacy', title: 'Старый', contract: CONTRACT, skills: ['legacy-skill'] },
        'legacy',
      ),
    });
    const agents = await loadPresetAgents(root);
    expect(Object.keys(agents)).toEqual(['orchestrator']);
    expect(denies(agent(agents, 'orchestrator'))).toContain('legacy-skill');
  });

  it('не сужает разрешённые source-схемой имена ключей и внутренних skills', async () => {
    const key = 'custom--preset-';
    const name = `custom--${'skill'.repeat(20)}-`;
    await project({
      [key]: await accept({ key, title: 'Пресет', contract: CONTRACT, skills: [name] }, key),
    });
    expect(denies(agent(await loadPresetAgents(root), 'orchestrator'))).toContain(name);
  });

  it('использует prospective projectFile, не требуя уже записанный .oc/project.yml', async () => {
    await project({ web: await accept() }, '.oc/prospective.yml');
    const agents = await loadPresetAgents(root, path.join(root, '.oc/prospective.yml'));
    expect(agents['web/developer']).toBeDefined();
  });

  it('учитывает только базы реально разрешённых обёрток и не расширяет host permissions', async () => {
    await project({ web: await accept() });
    await skill('wrapper', {
      extends: 'typescript-write',
      'extends-source': 'https://example.test/base',
    });
    await skill('typescript-write');
    await skill('other-wrapper', { extends: 'missing', 'extends-source': 'owner/repo' });
    const agents = await loadPresetAgents(root);
    const developer = agent(agents, 'web/developer');
    expect(denies(developer)).not.toContain('typescript-write');
    expect(denies(developer)).toContain('other-wrapper');
    expect(developer.system).toContain('typescript-write');
    expect(denies(agent(agents, 'web/reviewer'))).toContain('typescript-write');
    expect(denies(agent(agents, 'orchestrator'))).toContain('typescript-write');
  });

  it('поддерживает одиночную базу metadata.extends', async () => {
    await project({ web: await accept() });
    await skill('wrapper', { extends: 'base', 'extends-source': 'owner/repo' });
    await skill('base');
    expect(denies(agent(await loadPresetAgents(root), 'web/developer'))).not.toContain('base');
  });

  it('открывает оркестратору и специалисту обёртку над доступным им управленческим skill', async () => {
    await project({ web: await accept() });
    await skill('wrapper');
    await skill('goals');
    await skill('fm-goals', { extends: 'goals' });
    const agents = await loadPresetAgents(root);
    expect(denies(agent(agents, 'orchestrator'))).not.toContain('fm-goals');
    const developer = agent(agents, 'web/developer');
    expect(denies(developer)).not.toContain('fm-goals');
    expect(developer.system).toContain('fm-goals');
  });

  it('не открывает специалисту обёртку над skill-builder: база ему закрыта', async () => {
    await project({ web: await accept() });
    await skill('wrapper');
    await skill('skill-builder');
    await skill('fm-skill-builder', { extends: 'skill-builder' });
    const agents = await loadPresetAgents(root);
    expect(denies(agent(agents, 'orchestrator'))).not.toContain('fm-skill-builder');
    const developer = denies(agent(agents, 'web/developer'));
    expect(developer).toContain('skill-builder');
    expect(developer).toContain('fm-skill-builder');
  });

  it('разрешает профильной обёртке внутреннюю базу без extends-source', async () => {
    const data = {
      ...preset(),
      skills: ['wrapper', 'internal'],
      skill_triggers: { wrapper: 'При реализации', internal: 'При сборке', other: 'При проверке' },
      role_profiles: {
        developer: { description: 'Реализовать задачу', skills: ['wrapper'] },
        reviewer: { description: 'Проверить задачу', skills: ['internal', 'other'] },
      },
    };
    await project({ web: await accept(data) });
    await skill('wrapper', { extends: 'internal' });
    await skill('internal');
    const agents = await loadPresetAgents(root);
    expect(denies(agent(agents, 'web/developer'))).not.toContain('internal');
    expect(denies(agent(agents, 'orchestrator'))).toContain('wrapper');
  });

  it('не следует цепочке обёрток: базой обёртки служит обычный skill', async () => {
    await project({ web: await accept() });
    await skill('wrapper');
    await skill('goals');
    await skill('fm-goals', { extends: 'goals' });
    await skill('fm-goals-extra', { extends: 'fm-goals' });
    const denied = denies(agent(await loadPresetAgents(root), 'orchestrator'));
    expect(denied).not.toContain('fm-goals');
    expect(denied).toContain('fm-goals-extra');
  });

  it('не открывает внешний skill по его собственному metadata.extends', async () => {
    await project({ web: await accept() });
    await skill('wrapper');
    await skill('other', { extends: 'goals' });
    const agents = await loadPresetAgents(root);
    expect(denies(agent(agents, 'orchestrator'))).toContain('other');
    expect(denies(agent(agents, 'web/reviewer'))).not.toContain('other');
  });

  it('отклоняет обёртку над управленческим skill, объявленную с extends-source', async () => {
    await project({ web: await accept() });
    await skill('wrapper');
    await skill('goals');
    await skill('fm-goals', { extends: 'goals', 'extends-source': 'owner/repo' });
    await expect(loadPresetAgents(root)).rejects.toThrow(/конфликтует с внутренним skill/);
  });

  it('не замалчивает обёртку над отсутствующим внутренним skill', async () => {
    await project({ web: await accept() });
    await skill('wrapper');
    await skill('fm-goals', { extends: 'goals' });
    await expect(loadPresetAgents(root)).rejects.toThrow(/отсутствует база/);
  });

  it('пропускает вспомогательные каталоги без SKILL.md', async () => {
    await project();
    await put('.agents/skills/_shared/rules.md', 'Общие правила');
    await put('.opencode/skills/_shared/rules.md', 'Общие правила');
    await skill('local-only');
    expect(denies(agent(await loadPresetAgents(root), 'orchestrator'))).toEqual([
      'direct',
      'internal',
      'local-only',
    ]);
  });

  it.each(['.agents/skills', '.opencode/skills'])(
    'проверяет совпадение name и каталога skill в %s',
    async (base) => {
      await project();
      await put(`${base}/local/SKILL.md`, '---\nname: different\ndescription: Навык\n---\n');
      await expect(loadPresetAgents(root)).rejects.toThrow(/name должно совпадать/);
    },
  );

  it('закрывает native skills, не используя их metadata.extends как новую базу', async () => {
    await project({ web: await accept() });
    await skill('wrapper');
    await put(
      '.opencode/skills/wrapper/SKILL.md',
      '---\nname: wrapper\nmetadata:\n  extends: missing\n  extends-source: owner/repo\n---\n',
    );
    await put(
      '.opencode/skills/native-only/SKILL.md',
      '---\nname: native-only\nmetadata: ignored\n---\n',
    );
    const agents = await loadPresetAgents(root);
    expect(denies(agent(agents, 'orchestrator'))).toContain('native-only');
    expect(denies(agent(agents, 'web/developer'))).toContain('native-only');
    expect(agent(agents, 'web/developer').system).not.toContain('missing');
    expect(
      Object.values(agents)
        .flatMap((value) => value.permissions)
        .every((permission) => permission.effect === 'deny'),
    ).toBe(true);
  });

  it('native skill не заменяет отсутствующую контрактную базу обёртки', async () => {
    await project({ web: await accept() });
    await skill('wrapper', { extends: 'base', 'extends-source': 'owner/repo' });
    await put('.opencode/skills/base/SKILL.md', '---\nname: base\n---\n');
    await expect(loadPresetAgents(root)).rejects.toThrow(/отсутствует база/);
  });

  it.each(['.agents/skills', '.opencode/skills'])(
    'не пропускает выходящий за проект вспомогательный symlink в %s',
    async (base) => {
      const outside = await mkdtemp(path.join(tmpdir(), 'preset-outside-'));
      try {
        await project();
        await mkdir(path.join(root, base), { recursive: true });
        await symlink(outside, path.join(root, base, '_shared'));
        await expect(loadPresetAgents(root)).rejects.toThrow(/Путь вне корня/);
      } finally {
        await rm(outside, { recursive: true, force: true });
      }
    },
  );

  it.each([
    { extends: 'base' },
    { 'extends-source': 'owner/repo' },
    { extends: [], 'extends-source': 'owner/repo' },
    { extends: ['base'], 'extends-source': 'owner/repo' },
    { extends: ['base', 'base-two'], 'extends-source': 'owner/repo' },
    { extends: '', 'extends-source': 'owner/repo' },
    { extends: 'base', 'extends-source': '' },
    { extends: 'base', 'extends-source': ['owner/repo'] },
  ])('не принимает неполную пару extends разрешённой обёртки: %j', async (metadata) => {
    await project({ web: await accept() });
    await skill('wrapper', metadata);
    await expect(loadPresetAgents(root)).rejects.toThrow(/extends/);
  });

  it('не замалчивает пропавшую базу обёртки', async () => {
    await project({ web: await accept() });
    await skill('wrapper', { extends: 'base', 'extends-source': 'owner/repo' });
    await expect(loadPresetAgents(root)).rejects.toThrow(/отсутствует база/);
  });

  it('не следует вторичному extends внешней базы, даже при обратной ссылке на обёртку', async () => {
    await project({ web: await accept() });
    await skill('wrapper', { extends: 'base', 'extends-source': 'owner/repo' });
    await skill('base', { extends: 'wrapper', 'extends-source': 'owner/repo' });
    expect(denies(agent(await loadPresetAgents(root), 'web/developer'))).not.toContain('base');
  });

  it('внешний профильный skill не разрешает себе дополнительную базу', async () => {
    await project({ web: await accept() });
    await skill('other', { extends: 'unrelated', 'extends-source': 'owner/repo' });
    await skill('unrelated');
    const reviewer = agent(await loadPresetAgents(root), 'web/reviewer');
    expect(denies(reviewer)).not.toContain('other');
    expect(denies(reviewer)).toContain('unrelated');
  });

  it('единственная внешняя база не разрешает себе вторую базу', async () => {
    await project({ web: await accept() });
    await skill('wrapper', { extends: 'base', 'extends-source': 'owner/repo' });
    await skill('base', { extends: 'unrelated', 'extends-source': 'owner/repo' });
    await skill('unrelated');
    const developer = agent(await loadPresetAgents(root), 'web/developer');
    expect(denies(developer)).not.toContain('base');
    expect(denies(developer)).toContain('unrelated');
  });

  it.each(['wrapper', 'internal', 'flow'])(
    'отклоняет самоссылку и коллизию внешней базы с внутренним именем %s',
    async (base) => {
      await project({ web: await accept() });
      await skill('wrapper', { extends: base, 'extends-source': 'owner/repo' });
      await expect(loadPresetAgents(root)).rejects.toThrow(/самоссылка|конфликтует/);
    },
  );

  it('обнаруживает коллизию внутреннего имени с прямой внешней зависимостью sync', async () => {
    await project({
      legacy: await accept(
        { key: 'legacy', title: 'Пресет', contract: CONTRACT, skills: ['direct'] },
        'legacy',
      ),
    });
    await expect(loadPresetAgents(root)).rejects.toThrow(/и внутренним, и внешним/);
  });

  it('учитывает внешние декларации всех пресетов при проверке внутренних коллизий', async () => {
    await project({
      web: await accept(),
      legacy: await accept(
        { key: 'legacy', title: 'Пресет', contract: CONTRACT, skills: ['other'] },
        'legacy',
      ),
    });
    await expect(loadPresetAgents(root)).rejects.toThrow(/и внутренним, и внешним/);
  });

  it.each(['agent-operational-contract-v2', 'agent-operational-contract-v3'])(
    'не принимает другой контракт %s',
    async (contract) => {
      await project({}, '.oc/project.yml', contract);
      await expect(loadPresetAgents(root)).rejects.toThrow(/требуется контракт/);
    },
  );

  it.each(['not-a-hash', 'a'.repeat(63), 'z'.repeat(64)])('не принимает SHA %s', async (hash) => {
    await project({ web: hash });
    await expect(loadPresetAgents(root)).rejects.toThrow(/SHA-256/);
  });

  it('не замалчивает отсутствующий снимок, в том числе у старого пресета', async () => {
    await project({ legacy: 'a'.repeat(64) });
    await expect(loadPresetAgents(root)).rejects.toThrow(/ENOENT/);
  });

  it('проверяет точные байты принятого снимка', async () => {
    await project({ web: await accept() });
    await put('.oc/presets/web.yml', stringify(preset()).replace(/\n/g, '\r\n'));
    await expect(loadPresetAgents(root)).rejects.toThrow(/SHA-256 не совпадает/);
  });

  it.each([
    { ...preset(), key: 'foreign' },
    { ...preset(), contract: 'agent-operational-contract-v3' },
    { ...preset(), skill_triggers: undefined },
    { ...preset(), role_profiles: { developer: { description: 'Роль', skills: ['unknown'] } } },
    { ...preset(), extra_field: true },
    {
      ...preset(),
      role_profiles: { Build: { description: 'Роль', skills: ['wrapper', 'other'] } },
    },
  ])('проверяет принятый формат, ключ, контракт и профили: %j', async (data) => {
    await project({ web: await accept(data) });
    await expect(loadPresetAgents(root)).rejects.toThrow();
  });

  it.each(['../outside.yml', '/outside.yml', '.oc/../project.yml'])(
    'не читает projectFile с выходом или traversal %s',
    async (file) => {
      await project();
      await expect(loadPresetAgents(root, file)).rejects.toThrow(/Путь вне корня/);
    },
  );

  it('не допускает traversal в выбранном ключе', async () => {
    await project({ '../escape': 'a'.repeat(64) });
    await expect(loadPresetAgents(root)).rejects.toThrow(/Недопустимый ключ/);
  });

  it('отклоняет ссылки на снимки и skills вне корня', async () => {
    const outside = await mkdtemp(path.join(tmpdir(), 'preset-outside-'));
    try {
      await project({ web: 'a'.repeat(64) });
      await mkdir(path.join(root, '.oc/presets'), { recursive: true });
      await writeFile(path.join(outside, 'preset.yml'), stringify(preset()));
      await symlink(path.join(outside, 'preset.yml'), path.join(root, '.oc/presets/web.yml'));
      await expect(loadPresetAgents(root)).rejects.toThrow(/Путь вне корня/);
      await project();
      await mkdir(path.join(root, '.agents'), { recursive: true });
      await symlink(outside, path.join(root, '.agents/skills'));
      await expect(loadPresetAgents(root)).rejects.toThrow(/Путь вне корня/);
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });
});

describe('проектные роли .oc/roles.yml', () => {
  async function roles(source: string): Promise<void> {
    await put('.oc/roles.yml', source);
  }

  it('создаёт кастомную роль project/<имя> со своим профилем, триггерами и текстом', async () => {
    await project({ web: await accept() });
    await skill('wrapper');
    await skill('other');
    await roles(
      [
        'roles:',
        '  release-engineer:',
        '    description: Собрать релиз и подготовить материалы к публикации.',
        '    skills: [wrapper]',
        '    triggers: { wrapper: Перед сборкой релиза }',
        '    system: Окно игры не показывать.',
        '',
      ].join('\n'),
    );
    const agents = await loadPresetAgents(root);
    const role = agent(agents, 'project/release-engineer');
    expect(role.mode).toBe('all');
    expect(role.description).toBe('Собрать релиз и подготовить материалы к публикации.');
    expect(role.system).toContain('Ты project/release-engineer; одна роль на сессию.');
    expect(role.system).toContain('.oc/roles.yml, roles.release-engineer');
    expect(role.system.endsWith('Окно игры не показывать.')).toBe(true);
    expect(role.permissions[0]).toEqual({ action: 'subagent', resource: '*', effect: 'deny' });
    expect(denies(role)).not.toContain('wrapper');
    expect(denies(role)).toContain('other');
    expect(denies(role)).toContain('skill-builder');
    expect(agent(agents, 'orchestrator').system).toContain('project/release-engineer');
  });

  it('наследует через extends профиль и описание поставляемой роли', async () => {
    await project({ web: await accept() });
    await skill('wrapper');
    await roles(
      [
        'roles:',
        '  release-engineer:',
        '    extends: web/developer',
        '    skills: { add: [other] }',
        '    triggers: { other: Перед проверкой }',
        '',
      ].join('\n'),
    );
    const role = agent(await loadPresetAgents(root), 'project/release-engineer');
    expect(role.description).toBe('Реализовать задачу');
    expect(denies(role)).not.toContain('wrapper');
    expect(denies(role)).not.toContain('other');
  });

  it('правит поставляемую роль: описание, состав skills, дополнение к system и модель', async () => {
    await project({ web: await accept() });
    await skill('wrapper');
    await skill('local-only');
    await roles(
      [
        'roles:',
        '  web/reviewer:',
        '    description: Проверить UI мода и вернуть замечания.',
        '    skills: { add: [local-only], remove: [other] }',
        '    system: Сначала проверяй changelog.',
        '    model: zai-coding-plan/glm-5.3#high',
        '',
      ].join('\n'),
    );
    const agents = await loadPresetAgents(root);
    const reviewer = agent(agents, 'web/reviewer');
    expect(reviewer.description).toBe('Проверить UI мода и вернуть замечания.');
    expect(reviewer.model).toBe('zai-coding-plan/glm-5.3#high');
    expect(reviewer.system).toContain('.oc/presets/web.yml');
    expect(reviewer.system.endsWith('Сначала проверяй changelog.')).toBe(true);
    expect(denies(reviewer)).not.toContain('local-only');
    expect(denies(reviewer)).toContain('other');
    expect(denies(reviewer)).toContain('wrapper');
    const developer = agent(agents, 'web/developer');
    expect(denies(developer)).toContain('local-only');
    expect(developer.model).toBeUndefined();
  });

  it('skills.add оркестратору явно разрешает прикладной skill, а дополнение уходит в system', async () => {
    await project();
    await skill('typescript-write');
    await skill('flow');
    await roles(
      [
        'roles:',
        '  orchestrator:',
        '    skills: { add: [typescript-write] }',
        '    system: В этом проекте релизы ведёт release-engineer.',
        '',
      ].join('\n'),
    );
    const orchestrator = agent(await loadPresetAgents(root), 'orchestrator');
    expect(denies(orchestrator)).toEqual(['direct', 'internal']);
    expect(orchestrator.system.endsWith('В этом проекте релизы ведёт release-engineer.')).toBe(
      true,
    );
  });

  it('отклоняет неизвестные поля файла и роли, extends и triggers в правке поставляемой роли', async () => {
    await project({ web: await accept() });
    await roles('extra: true\nroles: {}\n');
    await expect(loadPresetAgents(root)).rejects.toThrow(/неизвестные поля: extra/);
    await roles('roles:\n  web/reviewer:\n    extends: web/developer\n');
    await expect(loadPresetAgents(root)).rejects.toThrow(/неизвестные поля: extends/);
    await roles('roles:\n  web/reviewer:\n    triggers: { other: При проверке }\n');
    await expect(loadPresetAgents(root)).rejects.toThrow(/неизвестные поля: triggers/);
    await roles('roles:\n  release-engineer:\n    description: Роль\n    unknown: 1\n');
    await expect(loadPresetAgents(root)).rejects.toThrow(/неизвестные поля: unknown/);
  });

  it('отклоняет extends на оркестратора и несуществующую роль, пространство имён project и правку отсутствующей роли', async () => {
    await project({ web: await accept() });
    await roles('roles:\n  release-engineer:\n    extends: orchestrator\n');
    await expect(loadPresetAgents(root)).rejects.toThrow(/оркестратор не бывает базой/);
    await roles('roles:\n  release-engineer:\n    extends: web/missing\n');
    await expect(loadPresetAgents(root)).rejects.toThrow(/нет такой поставляемой роли/);
    await roles('roles:\n  project/release-engineer:\n    description: Роль\n');
    await expect(loadPresetAgents(root)).rejects.toThrow(/без пространства имён project/);
    await roles('roles:\n  web/missing:\n    description: Роль\n');
    await expect(loadPresetAgents(root)).rejects.toThrow(/нет поставляемой роли web\/missing/);
  });

  it('отклоняет непоставленный skill, триггер вне профиля и профильный skill без триггера', async () => {
    await project({ web: await accept() });
    await skill('wrapper');
    await roles('roles:\n  release-engineer:\n    description: Роль\n    skills: [nope]\n');
    await expect(loadPresetAgents(root)).rejects.toThrow(/«nope» не поставлен и не объявлен/);
    await roles('roles:\n  release-engineer:\n    description: Роль\n    skills: [wrapper]\n');
    await expect(loadPresetAgents(root)).rejects.toThrow(/нет triggers\.wrapper/);
    await roles(
      'roles:\n  release-engineer:\n    description: Роль\n    skills: [wrapper]\n    triggers: { wrapper: При сборке, nope: Никогда }\n',
    );
    await expect(loadPresetAgents(root)).rejects.toThrow(
      /triggers\.nope: skill не входит в профиль/,
    );
  });

  it('отклоняет remove вне профиля роли и ключ пресета project', async () => {
    await project({ web: await accept() });
    await skill('wrapper');
    await roles('roles:\n  web/reviewer:\n    skills: { remove: [wrapper] }\n');
    await expect(loadPresetAgents(root)).rejects.toThrow(/«wrapper» не входит в профиль роли/);
    await project({ project: await accept(preset('project'), 'project') });
    await expect(loadPresetAgents(root)).rejects.toThrow(/зарезервирован для проектных ролей/);
  });

  it('требует description проектной роли без extends', async () => {
    await project();
    await roles('roles:\n  release-engineer:\n    system: Просто текст\n');
    await expect(loadPresetAgents(root)).rejects.toThrow(/нужно description/);
  });

  it('не даёт удалить базу, нужную разрешённой обёртке', async () => {
    await project({ web: await accept() });
    await skill('wrapper', { extends: 'goals' });
    await skill('goals');
    await roles('roles:\n  web/developer:\n    skills: { remove: [goals] }\n');
    await expect(loadPresetAgents(root)).rejects.toThrow(/«goals» нужен обёртке «wrapper»/);
  });
});
