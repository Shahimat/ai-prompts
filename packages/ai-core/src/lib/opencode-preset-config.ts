import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import {
  link,
  lstat,
  mkdir,
  open,
  readdir,
  realpath,
  rename,
  rmdir,
  unlink,
} from 'node:fs/promises';
import path from 'node:path';
import {
  applyEdits,
  getNodeValue,
  modify,
  parseTree,
  type Node,
  type ParseError,
} from 'jsonc-parser';
import { parseDocument } from 'yaml';
import type { PresetAgent } from '#lib/preset-agents';
import { errorCode, isRecord } from '#shared/guards';

const marker = '<!-- ai-presets:v1:';
const agentId = /^(?:orchestrator|[a-z0-9][a-z0-9-]*\/[a-z0-9][a-z0-9-]*)$/;

function conflict(location: string, reason: string): never {
  throw new Error(`OpenCode preset conflict: ${location}: ${reason}`);
}

async function stat(location: string) {
  try {
    const result = await lstat(location);
    if (result.isSymbolicLink()) conflict(location, 'symbolic links are not supported');
    return result;
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return undefined;
    throw error;
  }
}

async function text(location: string): Promise<string | undefined> {
  const info = await stat(location);
  if (info === undefined) return undefined;
  if (!info.isFile()) conflict(location, 'expected a regular file');
  const handle = await open(location, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const opened = await handle.stat();
    if (opened.dev !== info.dev || opened.ino !== info.ino)
      conflict(location, 'file changed while reading');
    const bytes = await handle.readFile();
    const result = bytes.toString('utf8');
    if (!Buffer.from(result).equals(bytes)) conflict(location, 'invalid UTF-8');
    return result;
  } finally {
    await handle.close();
  }
}

function object(text: string, location: string): Record<string, unknown> {
  const errors: ParseError[] = [];
  const tree = parseTree(text, errors, { allowTrailingComma: true });
  if (tree === undefined || errors.length !== 0) conflict(location, 'invalid JSONC');
  function unique(node: Node): void {
    if (node.type === 'object') {
      const keys = new Set<string>();
      for (const property of node.children ?? []) {
        const key: unknown = property.children?.[0]?.value;
        if (typeof key !== 'string' || keys.has(key))
          conflict(location, 'duplicate JSONC properties');
        keys.add(key);
      }
    }
    for (const child of node.children ?? []) unique(child);
  }
  unique(tree);
  const value: unknown = getNodeValue(tree);
  if (!isRecord(value)) conflict(location, 'expected an object');
  if (value['agents'] !== undefined && !isRecord(value['agents']))
    conflict(location, 'agents must be an object');
  return value;
}

function canonical(value: unknown): string {
  if (value === null || typeof value === 'string' || typeof value === 'boolean')
    return JSON.stringify(value);
  if (typeof value === 'number' && Number.isFinite(value)) return JSON.stringify(value);
  if (Array.isArray(value)) {
    const items = value.map((item: unknown) => canonical(item));
    return `[${items.join(',')}]`;
  }
  if (isRecord(value)) {
    const properties = Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`);
    return `{${properties.join(',')}}`;
  }
  throw new Error('OpenCode preset: agent must contain only JSON values');
}

function digest(id: string, value: Record<string, unknown>): string {
  return createHash('sha256')
    .update(`${id}\n${canonical(value)}`)
    .digest('hex');
}

function generated(id: string, agent: PresetAgent): Record<string, unknown> {
  if (!agentId.test(id)) conflict(id, 'unsupported preset agent ID');
  if (!isRecord(agent) || typeof agent['system'] !== 'string')
    conflict(id, 'generated agent must have a system string');
  if (agent['system'].includes(marker)) conflict(id, 'reserved ownership marker in system');
  return { ...agent, system: `${marker}${id}:${digest(id, agent)} -->\n${agent['system']}` };
}

function owned(id: string, agent: unknown): boolean {
  if (!isRecord(agent) || typeof agent['system'] !== 'string') return false;
  const system = agent['system'];
  if (!system.startsWith(marker)) return false;
  const match = /^<!-- ai-presets:v1:([^:\n]+):([a-f0-9]{64}) -->\n/.exec(system);
  if (match === null || match[1] !== id || !agentId.test(id))
    conflict(id, 'invalid ownership marker');
  const plain = { ...agent, system: system.slice(match[0].length) };
  if (digest(id, plain) !== match[2])
    conflict(id, 'previously managed agent was modified; restore it or remove it explicitly');
  return true;
}

async function directory(location: string): Promise<boolean> {
  const info = await stat(location);
  if (info === undefined) return false;
  if (!info.isDirectory()) conflict(location, 'expected a directory');
  return true;
}

async function foreignAgents(base: string, ids: ReadonlySet<string>, prefix = ''): Promise<void> {
  if (!(await directory(base))) return;
  for (const name of (await readdir(base)).sort()) {
    const location = path.join(base, name);
    const info = await stat(location);
    if (info === undefined) conflict(location, 'agent file changed while scanning');
    const relative = prefix === '' ? name : `${prefix}/${name}`;
    if (info.isDirectory()) {
      await foreignAgents(location, ids, relative);
    } else if (name.endsWith('.md')) {
      const source = await text(location);
      if (source === undefined) conflict(location, 'agent file disappeared');
      let id = relative.slice(0, -3);
      const frontmatter = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(source);
      if (frontmatter !== null) {
        const document = parseDocument(frontmatter[1] ?? '');
        if (document.errors.length !== 0) conflict(location, 'invalid agent frontmatter');
        const data: unknown = document.toJS();
        if (isRecord(data) && typeof data['name'] === 'string') id = data['name'];
      }
      if (ids.has(id)) conflict(location, `agent ID ${id} is also defined by a file`);
    }
  }
}

async function otherSources(root: string, target: string, ids: ReadonlySet<string>): Promise<void> {
  let current = root;
  for (;;) {
    const hidden = path.join(current, '.opencode');
    const hasHidden = await directory(hidden);
    const candidates = [
      path.join(current, 'opencode.json'),
      path.join(current, 'opencode.jsonc'),
      ...(hasHidden
        ? [path.join(hidden, 'opencode.json'), path.join(hidden, 'opencode.jsonc')]
        : []),
    ];
    for (const candidate of candidates) {
      if (candidate === target) continue;
      const source = await text(candidate);
      if (source === undefined) continue;
      const config = object(source, candidate);
      if (config['default_agent'] !== undefined && config['default_agent'] !== 'orchestrator')
        conflict(candidate, 'another default_agent is configured');
      if (isRecord(config['agents'])) {
        for (const id of ids)
          if (Object.hasOwn(config['agents'], id))
            conflict(candidate, `agent ID ${id} is defined in another config`);
      }
    }
    if (hasHidden) await foreignAgents(path.join(hidden, 'agents'), ids);
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
}

async function projection(root: string, agents: Readonly<Record<string, PresetAgent>>) {
  const target = path.join(root, '.opencode', 'opencode.jsonc');
  await directory(path.dirname(target));
  const original = await text(target);
  const source = original ?? '{\n  "$schema": "https://opencode.ai/config.json"\n}\n';
  const config = object(source, target);
  if (config['default_agent'] !== undefined && config['default_agent'] !== 'orchestrator')
    conflict(target, 'default_agent was configured or modified manually');
  const existing = isRecord(config['agents']) ? config['agents'] : {};
  const desired = new Map<string, Record<string, unknown>>();
  for (const [id, agent] of Object.entries(agents)) desired.set(id, generated(id, agent));
  if (!desired.has('orchestrator')) conflict(target, 'orchestrator agent is required');
  const managed = new Set<string>();
  for (const [id, agent] of Object.entries(existing)) {
    if (owned(id, agent)) managed.add(id);
    else if (desired.has(id)) conflict(target, `agent ${id} is not owned by ai-presets`);
  }
  if (managed.size !== 0 && config['default_agent'] !== 'orchestrator')
    conflict(target, 'previously managed default_agent was removed');
  await otherSources(root, target, new Set([...desired.keys(), ...managed]));
  let projected = source;
  function set(location: (string | number)[], value: unknown): void {
    const edits = modify(projected, location, value, {
      formattingOptions: {
        insertSpaces: true,
        tabSize: 2,
        eol: source.includes('\r\n') ? '\r\n' : '\n',
      },
    });
    projected = applyEdits(projected, edits);
  }
  function update(location: (string | number)[], previous: unknown, next: unknown): void {
    if (canonical(previous) === canonical(next)) return;
    if (isRecord(previous) && isRecord(next)) {
      for (const key of Object.keys(previous))
        if (!Object.hasOwn(next, key)) set([...location, key], undefined);
      for (const key of Object.keys(next)) {
        if (Object.hasOwn(previous, key)) update([...location, key], previous[key], next[key]);
        else set([...location, key], next[key]);
      }
    } else if (Array.isArray(previous) && Array.isArray(next) && previous.length === next.length) {
      for (let index = 0; index < next.length; index++)
        update([...location, index], previous[index], next[index]);
    } else {
      set(location, next);
    }
  }
  if (config['default_agent'] !== 'orchestrator') set(['default_agent'], 'orchestrator');
  for (const id of managed) if (!desired.has(id)) set(['agents', id], undefined);
  for (const [id, agent] of desired) {
    if (Object.hasOwn(existing, id)) update(['agents', id], existing[id], agent);
    else set(['agents', id], agent);
  }
  object(projected, target);
  return { target, original, projected };
}

async function removeTemporary(location: string): Promise<void> {
  try {
    await unlink(location);
  } catch (error) {
    if (errorCode(error) !== 'ENOENT') throw error;
  }
}

export async function syncPresetAgentConfig(
  root: string,
  agents: Readonly<Record<string, PresetAgent>>,
  mode: 'sync' | 'check',
): Promise<boolean> {
  const resolved = await realpath(root);
  const plan = await projection(resolved, agents);
  if (plan.original === plan.projected) return false;
  if (mode === 'check') return true;
  const folder = path.dirname(plan.target);
  try {
    await mkdir(folder);
  } catch (error) {
    if (errorCode(error) !== 'EEXIST') throw error;
  }
  await directory(folder);
  const folderInfo = await lstat(folder);
  const lock = path.join(folder, '.preset-agents.lock');
  try {
    await mkdir(lock);
  } catch (error) {
    if (errorCode(error) === 'EEXIST')
      conflict(lock, 'sync already running or stale lock; retry after checking its owner');
    throw error;
  }
  const temporary = path.join(folder, `.opencode.jsonc.${randomUUID()}.tmp`);
  let temporaryCreated = false;
  try {
    const current = await projection(resolved, agents);
    if (current.original !== plan.original || current.projected !== plan.projected)
      conflict(plan.target, 'configuration changed before write; retry');
    const before = await stat(plan.target);
    const handle = await open(temporary, 'wx', before === undefined ? 0o600 : before.mode & 0o777);
    temporaryCreated = true;
    try {
      if (before !== undefined) await handle.chmod(before.mode & 0o777);
      await handle.writeFile(plan.projected, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
    const verified = await projection(resolved, agents);
    const after = await stat(plan.target);
    const parent = await stat(folder);
    if (
      parent === undefined ||
      parent.dev !== folderInfo.dev ||
      parent.ino !== folderInfo.ino ||
      before?.dev !== after?.dev ||
      before?.ino !== after?.ino ||
      verified.original !== plan.original ||
      verified.projected !== plan.projected
    )
      conflict(plan.target, 'configuration changed during write; retry');
    if (before === undefined) await link(temporary, plan.target);
    else await rename(temporary, plan.target);
    return true;
  } finally {
    try {
      if (temporaryCreated) await removeTemporary(temporary);
    } finally {
      await rmdir(lock);
    }
  }
}
