import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  collectEntries,
  diffIndex,
  renderIndex,
  sha256,
  stripTimestamp,
  type IndexEntry,
} from '#lib/prompt-index';

const RAW = 'https://raw.example/repo/main';
const AT = new Date('2026-01-02T03:04:05.678Z');

let root: string;

async function put(rel: string, content: string): Promise<void> {
  const file = path.join(root, rel);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, content, 'utf8');
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'harness-index-'));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('sha256', () => {
  it('не зависит от CRLF', () => {
    expect(sha256('a\r\nb\r\n')).toBe(sha256('a\nb\n'));
  });
});

describe('collectEntries', () => {
  it('собирает записи, сортирует по пути и пропускает файлы без key/kind', async () => {
    await put('prompts/b/z.md', '---\nkey: z\nkind: prompt\n---\n');
    await put('prompts/a/contract-v2.md', '---\nkey: c2\nkind: contract\n---\n');
    await put('prompts/a/contract.md', '---\nkey: c1\nkind: contract\n---\n');
    await put('patterns/README.md', '# Паттерны\n');
    await put('patterns/no-kind.md', '---\nkey: nk\n---\n');
    await put('prompts/notes.txt', 'не markdown');

    const { entries, skipped } = await collectEntries(root);

    expect(entries.map((e) => e.path)).toEqual([
      'prompts/a/contract-v2.md',
      'prompts/a/contract.md',
      'prompts/b/z.md',
    ]);
    expect(skipped).toEqual(['patterns/README.md', 'patterns/no-kind.md']);
  });

  it('читает списки applicable_to и patterns, хэширует содержимое', async () => {
    const content =
      '---\nkey: m\nkind: module\napplicable_to: [base]\npatterns: [source-sync]\n---\nbody\n';
    await put('prompts/modules/m.md', content);

    const { entries } = await collectEntries(root);

    expect(entries).toEqual([
      {
        kind: 'module',
        key: 'm',
        path: 'prompts/modules/m.md',
        sha256: sha256(content),
        applicableTo: ['base'],
        patterns: ['source-sync'],
      },
    ]);
  });

  it('работает без каталога patterns', async () => {
    await put('prompts/x.md', '---\nkey: x\nkind: prompt\n---\n');
    expect((await collectEntries(root)).entries).toHaveLength(1);
  });

  it('называет файл при невалидном frontmatter', async () => {
    await put('prompts/bad.md', '---\nkey: bad\nuse_case: a: b\n---\n');
    await expect(collectEntries(root)).rejects.toThrow(/prompts\/bad\.md/);
  });

  it('отвергает patterns, который не список строк', async () => {
    await put('prompts/bad.md', '---\nkey: bad\nkind: prompt\npatterns: source-sync\n---\n');
    await expect(collectEntries(root)).rejects.toThrow(/patterns должно быть списком строк/);
  });
});

describe('collectEntries: title и feature', () => {
  const mod = (key: string, extra: string): string =>
    `---\nkey: ${key}\nkind: module\ntitle: "Модуль: ${key}"\n${extra}---\n`;

  it('читает title и feature модуля, asks в индекс не идёт', async () => {
    await put('prompts/modules/harness.md', mod('harness', ''));
    await put(
      'prompts/modules/worktrees.md',
      mod(
        'worktrees',
        'feature:\n  summary: параллельные ветки\n  default: false\n  requires: [harness]\n  asks:\n    - key: x\n',
      ),
    );
    const { entries } = await collectEntries(root);
    expect(entries.find((e) => e.key === 'harness')).toMatchObject({ title: 'Модуль: harness' });
    expect(entries.find((e) => e.key === 'harness')?.feature).toBeUndefined();
    expect(entries.find((e) => e.key === 'worktrees')?.feature).toEqual({
      summary: 'параллельные ветки',
      default: false,
      requires: ['harness'],
      conflicts: [],
    });
  });

  it.each([
    [
      'многострочный title',
      '---\nkey: m\nkind: module\ntitle: |\n  a\n  b\n---\n',
      /title должно быть непустой строкой/,
    ],
    [
      'feature не у модуля',
      '---\nkey: m\nkind: contract\nfeature:\n  summary: s\n  default: true\n---\n',
      /только у kind: module/,
    ],
    [
      'feature не объект',
      '---\nkey: m\nkind: module\nfeature: yes\n---\n',
      /feature должно быть объектом/,
    ],
    [
      'неизвестное поле',
      '---\nkey: m\nkind: module\nfeature:\n  summary: s\n  default: true\n  dflt: 1\n---\n',
      /неизвестные поля feature: dflt/,
    ],
    [
      'нет summary',
      '---\nkey: m\nkind: module\nfeature:\n  default: true\n---\n',
      /нет feature\.summary/,
    ],
    [
      'default не boolean',
      '---\nkey: m\nkind: module\nfeature:\n  summary: s\n  default: "yes"\n---\n',
      /true или false/,
    ],
    [
      'requires на себя',
      '---\nkey: m\nkind: module\nfeature:\n  summary: s\n  default: true\n  requires: [m]\n---\n',
      /ссылается на сам модуль/,
    ],
    [
      'conflicts на чужое',
      '---\nkey: m\nkind: module\nfeature:\n  summary: s\n  default: true\n  conflicts: [nope]\n---\n',
      /модуля «nope» нет в индексе/,
    ],
  ])('ошибка: %s', async (_name, content, message) => {
    await put('prompts/modules/m.md', content);
    await expect(collectEntries(root)).rejects.toThrow(message);
  });
});

describe('collectEntries: skills и agents', () => {
  it('skill — каталог с файлами, SHA меняется при правке любого файла', async () => {
    await put('skills/keeper/SKILL.md', '---\nname: keeper\ndescription: ведёт доку\n---\nтело\n');
    await put('skills/keeper/ref/a.md', 'a\n');
    const first = (await collectEntries(root)).entries;
    expect(first).toEqual([
      {
        kind: 'skill',
        key: 'keeper',
        path: 'skills/keeper',
        sha256: sha256(
          `${sha256('---\nname: keeper\ndescription: ведёт доку\n---\nтело\n')}  SKILL.md\n${sha256('a\n')}  ref/a.md\n`,
        ),
        applicableTo: [],
        patterns: [],
        title: 'ведёт доку',
        files: [
          {
            path: 'skills/keeper/SKILL.md',
            sha256: sha256('---\nname: keeper\ndescription: ведёт доку\n---\nтело\n'),
          },
          { path: 'skills/keeper/ref/a.md', sha256: sha256('a\n') },
        ],
      },
    ]);
    await put('skills/keeper/ref/a.md', 'b\n');
    expect((await collectEntries(root)).entries[0]?.sha256).not.toBe(first[0]?.sha256);
  });

  it('agent — файл agents/<name>.md', async () => {
    const content = '---\nname: keeper\ndescription: субагент\nskills: [keeper]\n---\nинструкция\n';
    await put('agents/keeper.md', content);
    await put('agents/notes.txt', 'не агент');
    expect((await collectEntries(root)).entries).toEqual([
      {
        kind: 'agent',
        key: 'keeper',
        path: 'agents/keeper.md',
        sha256: sha256(content),
        applicableTo: [],
        patterns: [],
        title: 'субагент',
      },
    ]);
  });

  it.each([
    ['нет SKILL.md', 'skills/x/README.md', 'x\n', /skills\/x: нет SKILL\.md/],
    [
      'name skill не совпадает',
      'skills/x/SKILL.md',
      '---\nname: y\ndescription: d\n---\n',
      /name должно совпадать с именем «x»/,
    ],
    ['нет description', 'skills/x/SKILL.md', '---\nname: x\n---\n', /нет description/],
    [
      'name агента не совпадает',
      'agents/x.md',
      '---\nname: y\ndescription: d\n---\n',
      /agents\/x\.md: name/,
    ],
  ])('ошибка: %s', async (_name, file, content, message) => {
    await put(file, content);
    await expect(collectEntries(root)).rejects.toThrow(message);
  });
});

describe('deprecated', () => {
  it('попадает в индекс строкой после sha256', async () => {
    await put(
      'prompts/old.md',
      '---\nkey: old\nkind: contract\ndeprecated: presets/personal.yml\n---\n',
    );
    const { entries } = await collectEntries(root);
    expect(entries[0]?.deprecated).toBe('presets/personal.yml');
    const out = renderIndex(entries, { rawBase: RAW, generatedAt: AT });
    expect(out).toMatch(/    sha256: [0-9a-f]{64}\n    deprecated: presets\/personal\.yml\n/);
  });

  it('многострочный deprecated — ошибка', async () => {
    await put('prompts/old.md', '---\nkey: old\nkind: contract\ndeprecated: |\n  a\n  b\n---\n');
    await expect(collectEntries(root)).rejects.toThrow(/deprecated должно быть непустой строкой/);
  });
});

describe('collectEntries: presets', () => {
  async function base(): Promise<void> {
    await put('prompts/c.md', '---\nkey: core\nkind: contract\n---\n');
    await put('prompts/modules/m.md', '---\nkey: m\nkind: module\napplicable_to: [core]\n---\n');
    await put(
      'prompts/modules/old.md',
      '---\nkey: old\nkind: module\napplicable_to: [other]\n---\n',
    );
  }
  const preset = (body: string): string => `key: p\ntitle: Пресет\ncontract: core\n${body}`;

  it('пресет — запись с контрактом в applicable_to', async () => {
    await base();
    const content = preset('modules:\n  - key: m\n    answers: {x: 1}\n');
    await put('presets/p.yml', content);
    const entry = (await collectEntries(root)).entries.find((e) => e.kind === 'preset');
    expect(entry).toEqual({
      kind: 'preset',
      key: 'p',
      path: 'presets/p.yml',
      sha256: sha256(content),
      applicableTo: ['core'],
      patterns: [],
      title: 'Пресет',
    });
  });

  it.each([
    [
      'key не по имени файла',
      'key: q\ntitle: t\ncontract: core\nmodules: [{key: m}]\n',
      /key должно совпадать/,
    ],
    ['нет title', 'key: p\ncontract: core\nmodules: [{key: m}]\n', /нет title/],
    [
      'нет контракта',
      'key: p\ntitle: t\ncontract: nope\nmodules: [{key: m}]\n',
      /контракта «nope» нет/,
    ],
    ['пустые modules', 'key: p\ntitle: t\ncontract: core\nmodules: []\n', /непустой список/],
    ['нет модуля', 'key: p\ntitle: t\ncontract: core\nmodules: [{key: x}]\n', /модуля «x» нет/],
    [
      'неприменимый модуль',
      'key: p\ntitle: t\ncontract: core\nmodules: [{key: old}]\n',
      /не применим к «core»/,
    ],
    ['skills в пресете модулей', preset('modules: [{key: m}]\nskills: [a11y]\n'), /пресетам v2.1/],
    [
      'skill_triggers в пресете модулей',
      preset('modules: [{key: m}]\nskill_triggers: {a11y: При проверке интерфейса}\n'),
      /пресетам v2.1/,
    ],
    [
      'role_profiles в пресете модулей',
      preset(
        'modules: [{key: m}]\nrole_profiles: {reviewer: {description: Проверяет, skills: [a11y]}}\n',
      ),
      /пресетам v2.1/,
    ],
  ])('ошибка: %s', async (_name, content, message) => {
    await base();
    await put('presets/p.yml', content);
    await expect(collectEntries(root)).rejects.toThrow(message);
  });
});

describe('collectEntries: пресеты skills v2.1', () => {
  const contract = 'agent-operational-contract-v2-1';
  const header = `key: web\ntitle: Веб-разработка\ncontract: ${contract}\n`;
  const file = 'presets/web.yml';
  const triggers = { a11y: 'При проверке доступности', 'web-style': 'При создании интерфейса' };
  const profiles = {
    developer: { description: 'Создаёт интерфейс', skills: ['a11y', 'web-style'] },
    reviewer: { description: 'Проверяет доступность', skills: ['a11y'] },
  };
  const profiled = (conditions: unknown = triggers, roles: unknown = profiles): string =>
    `skills: [a11y]\nexternal_skills: {web-style: other/repo}\nskill_triggers: ${JSON.stringify(conditions)}\nrole_profiles: ${JSON.stringify(roles)}`;

  beforeEach(async () => {
    await put('prompts/contract.md', `---\nkey: ${contract}\nkind: contract\n---\n`);
    await put(
      'skills/a11y/SKILL.md',
      '---\nname: a11y\ndescription: Доступность интерфейса\n---\n',
    );
    await put(
      'skills/foreign/SKILL.md',
      '---\nname: foreign\ndescription: Не входит в пресет\n---\n',
    );
  });

  it('публикует внешний skill в пресете и меняет SHA при добавлении внутреннего', async () => {
    const first = `${header}external_skills:\n  web-style: https://example.org/web\n`;
    await put(file, first);
    const initial = (await collectEntries(root)).entries.find((entry) => entry.kind === 'preset');
    expect(initial).toMatchObject({
      key: 'web',
      path: file,
      applicableTo: [contract],
      sha256: sha256(first),
    });

    const expanded = `${first}skills: [a11y]\n`;
    await put(file, expanded);
    const { entries } = await collectEntries(root);
    const updated = entries.find((entry) => entry.kind === 'preset');
    expect(updated).toEqual({ ...initial, sha256: sha256(expanded) });
    expect(updated?.sha256).not.toBe(initial?.sha256);
    const index = renderIndex(entries, { rawBase: RAW, generatedAt: AT });
    expect(index).toContain(`raw: ${RAW}/${file}`);
    expect(index).toContain(`applicable_to: [${contract}]`);

    await put(
      'skills/legacy--name/SKILL.md',
      '---\nname: legacy--name\ndescription: Внутреннее имя старого формата\n---\n',
    );
    let previous = updated;
    for (const body of [
      'external_skills: {web-style: other/repo}\nskill_triggers: {web-style: При создании интерфейса}\nrole_profiles: {developer: {description: Создаёт интерфейс, skills: [web-style]}}',
      profiled(),
      profiled({ ...triggers, a11y: 'При изменении интерфейса' }),
      profiled(triggers, {
        ...profiles,
        reviewer: { ...profiles.reviewer, description: 'Проверяет весь интерфейс' },
      }),
      profiled(triggers, {
        ...profiles,
        reviewer: { ...profiles.reviewer, skills: ['a11y', 'web-style'] },
      }),
      'skills: [a11y]\nskill_triggers: {a11y: При проверке доступности}\nrole_profiles: {accessibility-reviewer: {description: Проверяет доступность, skills: [a11y]}}',
      'skills: [legacy--name]\nskill_triggers: {legacy--name: При проверке старого проекта}\nrole_profiles: {reviewer: {description: Проверяет старый проект, skills: [legacy--name]}}',
    ]) {
      const content = `${header}${body}\n`;
      await put(file, content);
      const current = (await collectEntries(root)).entries.find((entry) => entry.kind === 'preset');
      expect(current).toEqual({ ...initial, sha256: sha256(content) });
      expect(current?.sha256).not.toBe(previous?.sha256);
      previous = current;
    }
  });

  it.each([
    ['skills: []\nexternal_skills: {}', /хотя бы один skill/],
    ['skills: [missing]', /skill «missing» нет в индексе/],
    ['skills: [a11y, a11y]', /повтор имени/],
    ['skills: a11y', /списком имён/],
    ['skills: [a11y]\nexternal_skills: {a11y: other/repo}', /и в external_skills/],
    ['external_skills: [web-style]', /картой источников/],
    ['external_skills: {web-style: ""}', /источник для skills add/],
    ['external_skills: {web-style: --all}', /источник для skills add/],
    ['external_skills: {"a/b": other/repo}', /имя внешнего skill/],
    ['skills: [a11y]\nmodules: [{key: old}]', /неизвестные поля пресета v2.1: modules/],
    ['skills: [a11y]\nskill_triggers: {a11y: При проверке}', /должны присутствовать вместе/],
    ['skills: [a11y]\nrole_profiles: {}', /должны присутствовать вместе/],
    [profiled(null), /картой условий/],
    [profiled([]), /картой условий/],
    [profiled({}), /нет skill_triggers.a11y/],
    [profiled({ a11y: triggers.a11y }), /нет skill_triggers.web-style/],
    [profiled({ ...triggers, foreign: 'При работе' }), /skill «foreign» не объявлен/],
    ...[' \t ', 1].map((value): [string, RegExp] => [
      profiled({ ...triggers, a11y: value }),
      /skill_triggers.a11y должен задавать непустое условие/,
    ]),
    ...[null, {}].map((value): [string, RegExp] => [
      profiled(triggers, value),
      /непустой картой ролей/,
    ]),
    ...['1reviewer', 'reviewer--web'].map((role): [string, RegExp] => [
      profiled(triggers, { [role]: profiles.developer }),
      /недопустимое имя роли/,
    ]),
    [profiled(triggers, { developer: null }), /должен быть объектом/],
    [
      profiled(triggers, { developer: { ...profiles.developer, model: 'some-model' } }),
      /неизвестные поля role_profiles.developer: model/,
    ],
    ...[' \t ', 1].map((description): [string, RegExp] => [
      profiled(triggers, { developer: { ...profiles.developer, description } }),
      /description должен быть непустой строкой/,
    ]),
    [
      profiled(triggers, { developer: { skills: ['a11y', 'web-style'] } }),
      /description должен быть непустой строкой/,
    ],
    [profiled(triggers, { developer: { description: 'Создаёт интерфейс' } }), /непустым списком/],
    ...[[], 'a11y', [1]].map((skills): [string, RegExp] => [
      profiled(triggers, { developer: { ...profiles.developer, skills } }),
      /непустым списком/,
    ]),
    [
      profiled(triggers, { developer: { ...profiles.developer, skills: ['a11y', 'a11y'] } }),
      /повтор имени в role_profiles.developer.skills/,
    ],
    ...['foreign', 'missing'].map((name): [string, RegExp] => [
      profiled(triggers, { developer: { ...profiles.developer, skills: ['a11y', name] } }),
      /не объявлен в пресете/,
    ]),
    [
      profiled(triggers, { reviewer: profiles.reviewer }),
      /skill «web-style» не назначен ни одной роли/,
    ],
    [
      profiled(triggers, {
        developer: { description: 'Создаёт интерфейс', skills: ['web-style'] },
      }),
      /skill «a11y» не назначен ни одной роли/,
    ],
    [
      'skills: [a11y]\nskill_triggers: {a11y: Проверка, a11y: Другая проверка}\nrole_profiles: {reviewer: {description: Проверяет, skills: [a11y]}}',
      /невалидный YAML/,
    ],
    [
      'skills: [a11y]\nskill_triggers: {a11y: При проверке}\nrole_profiles: {reviewer: {description: Проверяет, skills: [a11y]}, reviewer: {description: Перепроверяет, skills: [a11y]}}',
      /невалидный YAML/,
    ],
  ])('отвергает неверное объявление: %s', async (body, error) => {
    await put(file, `${header}${body}\n`);
    await expect(collectEntries(root)).rejects.toThrow(error);
  });
});

describe('renderIndex', () => {
  const entry = (over: Partial<IndexEntry>): IndexEntry => ({
    kind: 'prompt',
    key: 'k',
    path: 'prompts/k.md',
    sha256: 'abc',
    applicableTo: [],
    patterns: [],
    ...over,
  });

  it('пишет группы в фиксированном порядке, пустые — как []', () => {
    const out = renderIndex([entry({ kind: 'contract', key: 'c', patterns: ['a', 'b'] })], {
      rawBase: RAW,
      generatedAt: AT,
    });
    expect(out).toBe(
      [
        '# generated by ai index build — do not edit manually',
        'generated_at: 2026-01-02T03:04:05Z',
        '',
        'contracts:',
        '  - key: c',
        '    path: prompts/k.md',
        `    raw: ${RAW}/prompts/k.md`,
        '    sha256: abc',
        '    patterns: [a, b]',
        '',
        'patterns: []',
        '',
        'modules: []',
        '',
        'skills: []',
        '',
        'agents: []',
        '',
        'presets: []',
        '',
        'prompts: []',
        '',
      ].join('\n'),
    );
  });

  it('applicable_to выводится только у модулей', () => {
    const out = renderIndex(
      [
        entry({ kind: 'contract', key: 'c', applicableTo: ['x'] }),
        entry({ kind: 'module', key: 'm', applicableTo: ['c'] }),
      ],
      { rawBase: RAW, generatedAt: AT },
    );
    expect(out.match(/applicable_to/g)).toHaveLength(1);
    expect(out).toContain('  - key: m\n    path: prompts/k.md\n');
    expect(out).toContain('    applicable_to: [c]\n');
  });

  it('выводит title и feature, кавычит только при необходимости', () => {
    const out = renderIndex(
      [
        entry({
          kind: 'module',
          key: 'm',
          title: 'Модуль: m',
          feature: { summary: 'кратко', default: true, requires: ['h'], conflicts: [] },
        }),
        entry({ kind: 'prompt', key: 'p', title: 'Обычный заголовок — без кавычек' }),
      ],
      { rawBase: RAW, generatedAt: AT },
    );
    expect(out).toContain(
      [
        '  - key: m',
        '    title: "Модуль: m"',
        '    path: prompts/k.md',
        `    raw: ${RAW}/prompts/k.md`,
        '    sha256: abc',
        '    feature:',
        '      summary: кратко',
        '      default: true',
        '      requires: [h]',
        '      conflicts: []',
      ].join('\n'),
    );
    expect(out).toContain('  - key: p\n    title: Обычный заголовок — без кавычек\n');
  });

  it('у skill нет raw, у каждого файла — свой raw и sha256', () => {
    const out = renderIndex(
      [
        entry({
          kind: 'skill',
          key: 's',
          path: 'skills/s',
          title: 't',
          files: [{ path: 'skills/s/SKILL.md', sha256: 'f1' }],
        }),
      ],
      { rawBase: RAW, generatedAt: AT },
    );
    expect(out).toContain(
      [
        'skills:',
        '  - key: s',
        '    title: t',
        '    path: skills/s',
        '    sha256: abc',
        '    files:',
        '      - path: skills/s/SKILL.md',
        `        raw: ${RAW}/skills/s/SKILL.md`,
        '        sha256: f1',
      ].join('\n'),
    );
  });

  it('пропускает записи неизвестного kind', () => {
    const out = renderIndex([entry({ kind: 'draft' })], { rawBase: RAW, generatedAt: AT });
    expect(out).not.toContain('key: k');
  });
});

describe('diffIndex', () => {
  it('игнорирует generated_at и CRLF', () => {
    const a = 'h\ngenerated_at: 1\nx: 1\n';
    const b = 'h\r\ngenerated_at: 2\r\nx: 1\r\n';
    expect(diffIndex(a, b)).toEqual([]);
    expect(stripTimestamp(a)).toBe('h\nx: 1\n');
  });

  it('возвращает отличающиеся строки с номерами', () => {
    expect(diffIndex('a\nb\n', 'a\nc\nd\n')).toEqual([
      { line: 2, expected: 'b', actual: 'c' },
      { line: 3, expected: '', actual: 'd' },
      { line: 4, expected: undefined, actual: '' },
    ]);
  });
});
