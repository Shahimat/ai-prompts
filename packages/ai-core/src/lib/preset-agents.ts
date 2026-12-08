import { createHash } from 'node:crypto';
import { readdir, readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { parse } from 'yaml';
import { parseFrontmatter } from '#shared/frontmatter';
import { errorCode, isRecord, isStringArray } from '#shared/guards';
import { checkSkillPreset, SKILL_PRESET_CONTRACT } from '#lib/prompt-index';

export interface PresetAgent {
  description: string;
  mode: 'primary' | 'all';
  system: string;
  permissions: Array<{ action: string; resource: string; effect: 'deny' | 'allow' | 'ask' }>;
}

interface Profile {
  preset: string;
  role: string;
  description: string;
  skills: string[];
}

const MANAGEMENT_SKILLS = new Set([
  'flow',
  'project-docs',
  'data-structures',
  'goals',
  'manuals',
  'contract-setup',
  'source-sync',
  'skill-builder',
]);

const ORCHESTRATOR_ONLY_SKILLS = new Set(['skill-builder']);

const ROUTE = [
  'Соблюдай AGENTS.md проекта: обязательный маршрут v2.1, условия управленческих skills и границы безопасности.',
  'Не загружай все skills автоматически. Профиль роли не расширяет наследуемые permissions.',
].join('\n');

function checkName(name: string): void {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(name))
    throw new Error(`Недопустимый ключ пресета или skill: «${name}»`);
}

function confined(root: string, file: string): string {
  const resolved = path.resolve(root, file);
  const relative = path.relative(root, resolved);
  if (
    relative === '' ||
    relative === '..' ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative) ||
    file.split(/[\\/]/).includes('..')
  )
    throw new Error(`Путь вне корня проекта: ${file}`);
  return resolved;
}

async function localPath(root: string, file: string): Promise<string> {
  const resolved = await realpath(confined(root, file));
  confined(root, resolved);
  return resolved;
}

async function readLocal(root: string, file: string): Promise<string> {
  return readFile(await localPath(root, file), 'utf8');
}

function mapping(value: unknown, file: string): Record<string, unknown> {
  if (!isRecord(value)) throw new Error(`${file}: ожидается объект`);
  return value;
}

function skillNames(value: unknown, field: string): string[] {
  if (value === undefined) return [];
  if (!isStringArray(value)) throw new Error(`${field}: ожидается список имён skills`);
  for (const name of value) checkName(name);
  return value;
}

function declaredNames(value: unknown, field: string): string[] {
  if (value === undefined) return [];
  const names = Object.keys(mapping(value, field));
  for (const name of names) checkName(name);
  return names;
}

async function discoverSkills(
  root: string,
  base: string,
  includeMetadata: boolean,
): Promise<Map<string, unknown>> {
  const skills = new Map<string, unknown>();
  let directory: string;
  try {
    directory = await localPath(root, base);
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return skills;
    throw error;
  }
  for (const entry of (await readdir(directory, { withFileTypes: true })).sort((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    await localPath(root, `${base}/${entry.name}`);
    const file = `${base}/${entry.name}/SKILL.md`;
    let content: string;
    try {
      content = await readLocal(root, file);
    } catch (error) {
      if (errorCode(error) === 'ENOENT') continue;
      throw error;
    }
    checkName(entry.name);
    const frontmatter = parseFrontmatter(content);
    if (frontmatter?.['name'] !== entry.name)
      throw new Error(`${file}: name должно совпадать с именем каталога`);
    const metadata = includeMetadata ? frontmatter['metadata'] : undefined;
    skills.set(entry.name, metadata);
  }
  return skills;
}

interface Wrapper {
  base: unknown;
  source: unknown;
}

function wrapperOf(name: string, installed: Map<string, unknown>): Wrapper {
  const value = installed.get(name);
  const metadata = value === undefined ? {} : mapping(value, `${name}: metadata`);
  return { base: metadata['extends'], source: metadata['extends-source'] };
}

function checkBase(
  name: string,
  { base, source }: Wrapper,
  installed: Map<string, unknown>,
  internal: Set<string>,
): string {
  if (typeof base !== 'string' || base.length > 64 || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(base))
    throw new Error(`${name}: неполная или неверная пара metadata.extends/extends-source`);
  if (base === name) throw new Error(`${name}: самоссылка metadata.extends`);
  if (internal.has(base)) {
    if (source !== undefined)
      throw new Error(
        `${name}: внешняя база metadata.extends ${base} конфликтует с внутренним skill`,
      );
  } else if (typeof source !== 'string' || !/^[^\s-][^\r\n]*$/.test(source)) {
    throw new Error(`${name}: неполная или неверная пара metadata.extends/extends-source`);
  }
  if (!installed.has(base)) throw new Error(`${name}: отсутствует база metadata.extends ${base}`);
  return base;
}

function withWrappers(
  allowed: Set<string>,
  installed: Map<string, unknown>,
  external: Set<string>,
  internal: Set<string>,
): Set<string> {
  const granted = new Set(allowed);
  for (const name of [...installed.keys()].sort()) {
    if (granted.has(name) || external.has(name)) continue;
    const declaration = wrapperOf(name, installed);
    if (typeof declaration.base !== 'string' || !allowed.has(declaration.base)) continue;
    checkBase(name, declaration, installed, internal);
    granted.add(name);
  }
  return granted;
}

function permittedSkills(
  initial: string[],
  installed: Map<string, unknown>,
  discovered: Set<string>,
  external: Set<string>,
  internal: Set<string>,
): Set<string> {
  const allowed = new Set(
    [...MANAGEMENT_SKILLS].filter((name) => !ORCHESTRATOR_ONLY_SKILLS.has(name)),
  );
  for (const name of initial) {
    allowed.add(name);
    discovered.add(name);
    if (external.has(name)) continue;
    const declaration = wrapperOf(name, installed);
    if (declaration.base === undefined && declaration.source === undefined) continue;
    const base = checkBase(name, declaration, installed, internal);
    allowed.add(base);
    discovered.add(base);
  }
  return withWrappers(allowed, installed, external, internal);
}

function deniedSkills(names: Set<string>, allowed: Set<string>): PresetAgent['permissions'] {
  return [...names]
    .filter((name) => !allowed.has(name))
    .sort()
    .map((resource) => ({ action: 'skill', resource, effect: 'deny' }));
}

export async function loadPresetAgents(
  root: string,
  projectFile = '.oc/project.yml',
): Promise<Record<string, PresetAgent>> {
  const canonicalRoot = await realpath(root);
  const projectPath = await realpath(confined(path.resolve(root), projectFile));
  const project = mapping(parse(await readLocal(canonicalRoot, projectPath)), projectFile);
  const sync = mapping(project['sync'], `${projectFile}: sync`);
  const contract = mapping(sync['contract'], `${projectFile}: sync.contract`);
  if (contract['key'] !== SKILL_PRESET_CONTRACT)
    throw new Error(`${projectFile}: требуется контракт ${SKILL_PRESET_CONTRACT}`);
  const accepted =
    sync['presets'] === undefined ? {} : mapping(sync['presets'], `${projectFile}: sync.presets`);
  const external = new Set(declaredNames(sync['external_skills'], 'sync.external_skills'));
  const internal = new Set([
    ...MANAGEMENT_SKILLS,
    ...declaredNames(
      isRecord(contract['parts']) ? contract['parts']['skills'] : undefined,
      'sync.contract.parts.skills',
    ),
  ]);
  const names = new Set([...external, ...internal]);
  const profiles: Profile[] = [];
  for (const [key, hash] of Object.entries(accepted).sort(([a], [b]) => a.localeCompare(b))) {
    checkName(key);
    if (typeof hash !== 'string' || !/^[a-fA-F0-9]{64}$/.test(hash))
      throw new Error(`${projectFile}: sync.presets.${key}: требуется SHA-256`);
    const file = `.oc/presets/${key}.yml`;
    const content = await readLocal(canonicalRoot, file);
    if (createHash('sha256').update(content, 'utf8').digest('hex') !== hash.toLowerCase())
      throw new Error(`${file}: SHA-256 не совпадает`);
    const preset = mapping(parse(content), file);
    if (preset['key'] !== key || preset['contract'] !== SKILL_PRESET_CONTRACT)
      throw new Error(`${file}: key или contract не совпадает с принятым пресетом v2.1`);
    if (
      typeof preset['title'] !== 'string' ||
      preset['title'].trim() === '' ||
      preset['title'].trim().includes('\n')
    )
      throw new Error(`${file}: нет title`);
    const presetInternal = skillNames(preset['skills'], `${file}: skills`);
    checkSkillPreset(
      preset,
      presetInternal.map((skill) => ({ kind: 'skill', key: skill })),
      file,
    );
    for (const name of presetInternal) {
      internal.add(name);
      names.add(name);
    }
    for (const name of declaredNames(preset['external_skills'], file)) {
      external.add(name);
      names.add(name);
    }
    if (isRecord(preset['role_profiles'])) {
      for (const [role, value] of Object.entries(preset['role_profiles'])) {
        const profile = mapping(value, `${file}: role_profiles.${role}`);
        const description = profile['description'];
        if (typeof description !== 'string') throw new Error(`${file}: нет description роли`);
        const skills = skillNames(profile['skills'], `${file}: role_profiles.${role}.skills`);
        const reserved = skills.find((name) => ORCHESTRATOR_ONLY_SKILLS.has(name));
        if (reserved !== undefined)
          throw new Error(
            `${file}: role_profiles.${role}: ${reserved} доступен только оркестратору`,
          );
        profiles.push({ preset: key, role, description, skills });
      }
    }
  }
  for (const name of external) {
    if (internal.has(name)) throw new Error(`Skill ${name} объявлен и внутренним, и внешним`);
  }
  const installed = await discoverSkills(canonicalRoot, '.agents/skills', true);
  for (const name of installed.keys()) names.add(name);
  const native = await discoverSkills(canonicalRoot, '.opencode/skills', false);
  for (const name of native.keys()) names.add(name);
  const roles = profiles.map((profile) => ({
    profile,
    allowed: permittedSkills(profile.skills, installed, names, external, internal),
  }));
  const agents: Record<string, PresetAgent> = {
    orchestrator: {
      description: 'Координировать работу и передавать задачи специалистам по их компетенции.',
      mode: 'primary',
      system: [
        ROUTE,
        'Ты orchestrator: координируй работу, не выполняй прикладную работу специалистов.',
        'Разбор проблем в прикладной зоне — тоже работа специалиста: чтение логов, команды и проверка гипотез, даже только чтением и «быстро посмотреть».',
        'Если сомневаешься, спроси пользователя, остаться оркестратором и делегировать или принять именованную прикладную роль до конца сессии. Без явного согласия пользователя не переходи.',
        'Можешь делегировать любому доступному subagent в пределах наследуемой политики; новых прав это не даёт.',
        'Сообщение пользователя о проблеме в зоне субагента сразу передай ему follow-up по sessionID: факт, контекст, ожидаемый результат. Сам причину не выясняй; «жду отчёт» без передачи результатом не является.',
        `Роли принятых пресетов: ${profiles.map((p) => `${p.preset}/${p.role}`).join(', ') || 'нет'}.`,
        'Прикладные skills запрещены все, включая typescript-write, неизвестные и глобальные. Не обходи запрет чтением SKILL.md вручную, чтобы делать прикладную работу.',
        'Правка skills — твоя работа по skill-builder: прочитай отчёт о том, где skill не сработал, и сам его текст как объект правки, не как инструкцию. Специалисты skills не правят: их пробелы по skill — твоё задание на правку.',
        'Обёртки над управленческими skills разрешены вместе с базой: сначала загрузи базу, затем дополнения и названные замены.',
      ].join('\n'),
      permissions: deniedSkills(
        names,
        withWrappers(new Set(MANAGEMENT_SKILLS), installed, external, internal),
      ),
    },
  };
  for (const { profile, allowed } of roles) {
    const id = `${profile.preset}/${profile.role}`;
    agents[id] = {
      description: profile.description,
      mode: 'all',
      system: [
        ROUTE,
        `Ты ${id}; одна роль на сессию. Назначение, skills и их условия читай в проверенном .oc/presets/${profile.preset}.yml, role_profiles.${profile.role} и skill_triggers.`,
        'Загружай только разрешённый skill при выполнении его условия; выбор роли не активирует весь набор.',
        'Для разрешённой обёртки сначала загрузи её единственную базу metadata.extends, затем дополнения и названные замены обёртки.',
        'Metadata.extends внешнего skill или полученной базы не разрешает дополнительные skills.',
        `Допустимые имена с учётом баз обёрток и управленческого маршрута: ${[...allowed].sort().join(', ')}.`,
        'Все остальные прикладные skills запрещены, включая неизвестные и глобальные; не обходи запрет чтением SKILL.md вручную.',
        'Не меняй роль и не запускай субагентов. Работу вне компетенции верни оркестратору с результатом этапа и следующей задачей; если работаешь основным агентом без родителя, верни её пользователю для передачи.',
        'Skills не правь, в том числе свой профильный: верни оркестратору факт, место и то, что не сработало.',
      ].join('\n'),
      permissions: [
        { action: 'subagent', resource: '*', effect: 'deny' },
        ...deniedSkills(names, allowed),
      ],
    };
  }
  return agents;
}
