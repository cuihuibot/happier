import { open, readFile, realpath, stat } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, join } from 'node:path';

import type { Query } from '@anthropic-ai/claude-agent-sdk';
import type {
  SessionSkillCatalogItemV1,
  SessionSkillCatalogListResponseV1,
  SessionSkillCatalogReadResponseV1,
} from '@happier-dev/protocol';

import type { PreflightSessionControlsProbeParams } from '@/capabilities/probes/preflightSessionControlsProbeAdapterTypes';
import { configuration } from '@/configuration';
import { withClaudeNativeCatalogQuery } from '../preflight/probeClaudeCatalogs';

/**
 * The containing operation is a UI session/daemon RPC whose default deadline is 30s
 * (`DEFAULT_SERVER_SCOPED_RPC_TIMEOUT_MS`); the native probe must not outlive its caller.
 */
const CLAUDE_SKILL_CATALOG_PROBE_TIMEOUT_MS = 30_000;
// Skills are `SKILL.md`; legacy `.claude/commands/*.md` entries are reported alongside them.
const SKILL_DEFINITION_EXTENSION = '.md';

export type ClaudeSkillCatalogProbeOptions = Readonly<{
  cwd: string;
  accountSettings?: Readonly<Record<string, unknown>> | null;
  processEnv?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
}>;

export type ClaudeSkillCatalogControlSurface = Pick<Query, 'getContextUsage' | 'supportedCommands'>;

export type ClaudeSkillCatalogQuery = (
  options: ClaudeSkillCatalogProbeOptions,
  collect: (response: ClaudeSkillCatalogControlSurface) => Promise<SessionSkillCatalogItemV1[]>,
) => Promise<SessionSkillCatalogItemV1[]>;

function readString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

/** Claude appends the load source (" (user)") to a skill command description; the catalog carries `source` instead. */
function readCommandDescription(command: Record<string, unknown>): string | null {
  const description = readString(command.description);
  if (!description) return null;
  const ending = typeof command.descriptionEnding === 'string' ? command.descriptionEnding.trim() : '';
  return readString(ending && description.endsWith(ending) ? description.slice(0, -ending.length) : description);
}

function indexCommandDescriptions(commands: unknown): Map<string, string> {
  const descriptions = new Map<string, string>();
  for (const entry of Array.isArray(commands) ? commands : []) {
    const command = asRecord(entry);
    if (!command) continue;
    const name = readString(command.name);
    const description = readCommandDescription(command);
    if (name && description) descriptions.set(name, description);
  }
  return descriptions;
}

/**
 * Projects Claude's loaded-skill inventory (`getContextUsage().skills.skillFrontmatter`) onto the
 * session skill catalog. Current Claude Code reports `path`, but it is absent from the SDK's published
 * type, so it stays optional and a skill without a file (built-in) is still listed.
 */
export function normalizeClaudeContextUsageSkills(contextUsage: unknown, commands: unknown): SessionSkillCatalogItemV1[] {
  const skills = asRecord(asRecord(contextUsage)?.skills);
  const frontmatter = Array.isArray(skills?.skillFrontmatter) ? skills.skillFrontmatter : [];
  const descriptions = indexCommandDescriptions(commands);
  const seen = new Set<string>();
  const items: SessionSkillCatalogItemV1[] = [];
  for (const entry of frontmatter) {
    const record = asRecord(entry);
    const name = readString(record?.name);
    if (!record || !name) continue;
    const source = readString(record.source);
    const path = readString(record.path);
    const id = ['claude', source, name].filter(Boolean).join(':');
    if (seen.has(id)) continue;
    seen.add(id);
    const description = descriptions.get(name);
    items.push({
      id,
      name,
      displayName: name,
      origin: 'vendor',
      backendId: 'claude',
      enabled: true,
      ...(source ? { source } : {}),
      ...(path && isAbsolute(path) ? { path } : {}),
      ...(description ? { description } : {}),
    });
  }
  return items;
}

/** Claude's load source for skills the user installed at user scope (`~/.claude/skills`, `~/.claude/commands`). */
const CLAUDE_USER_SKILL_SOURCE = 'userSettings';
/** Skills Claude syncs from the account; each sync folder's `manifest.json` records who provided each one. */
const CLAUDE_SYNCED_SKILL_SOURCE = 'syncedSkills';
const SYNCED_SKILL_MANIFEST_FILE_NAME = 'manifest.json';

async function readSyncedSkillProviders(manifestPath: string): Promise<Map<string, string>> {
  const providers = new Map<string, string>();
  try {
    const manifest = asRecord(JSON.parse(await readFile(manifestPath, 'utf8')));
    for (const entry of Array.isArray(manifest?.skills) ? manifest.skills : []) {
      const record = asRecord(entry);
      const skillId = readString(record?.skillId) ?? readString(record?.name);
      const provider = readString(record?.source);
      if (skillId && provider) providers.set(skillId, provider);
    }
  } catch {
    // An unreadable manifest leaves every synced skill unattributed.
  }
  return providers;
}

/**
 * The tab is for reviewing the user's own skills, so it keeps user-scope skills and account-synced
 * skills the user provided, and hides Claude built-ins, Anthropic-provided synced skills, and the
 * repository's project skills.
 */
async function selectUserSkills(items: readonly SessionSkillCatalogItemV1[]): Promise<SessionSkillCatalogItemV1[]> {
  const manifests = new Map<string, Promise<Map<string, string>>>();
  const visible: SessionSkillCatalogItemV1[] = [];
  for (const item of items) {
    if (item.source === CLAUDE_USER_SKILL_SOURCE) {
      visible.push(item);
      continue;
    }
    if (item.source !== CLAUDE_SYNCED_SKILL_SOURCE || !item.path) continue;
    const skillDir = dirname(item.path);
    const manifestPath = join(dirname(skillDir), SYNCED_SKILL_MANIFEST_FILE_NAME);
    let providers = manifests.get(manifestPath);
    if (!providers) {
      providers = readSyncedSkillProviders(manifestPath);
      manifests.set(manifestPath, providers);
    }
    const provider = (await providers).get(basename(skillDir));
    if (provider && !provider.startsWith('anthropic')) visible.push(item);
  }
  return visible;
}

const defaultClaudeSkillCatalogQuery: ClaudeSkillCatalogQuery = async (options, collect) => {
  const params: PreflightSessionControlsProbeParams = {
    cwd: options.cwd,
    timeoutMs: CLAUDE_SKILL_CATALOG_PROBE_TIMEOUT_MS,
    ...(options.signal ? { signal: options.signal } : {}),
    ...(options.accountSettings ? { accountSettings: options.accountSettings } : {}),
    ...(options.processEnv ? { processEnv: options.processEnv } : {}),
  };
  return await withClaudeNativeCatalogQuery(params, collect);
};

export type ClaudeSessionSkillCatalog = Readonly<{
  list: (options: ClaudeSkillCatalogProbeOptions) => Promise<SessionSkillCatalogListResponseV1>;
  read: (options: ClaudeSkillCatalogProbeOptions & Readonly<{ path: string }>) => Promise<SessionSkillCatalogReadResponseV1>;
}>;

/**
 * Owns what a Claude session discloses about its skills. A read is authorized only for a markdown
 * path of a listed skill Claude itself reported for the same working directory, so a client-supplied path can never
 * turn this into a general file reader.
 */
export function createClaudeSessionSkillCatalog(deps?: Readonly<{
  query?: ClaudeSkillCatalogQuery;
  readMaxBytes?: () => number;
}>): ClaudeSessionSkillCatalog {
  const query = deps?.query ?? defaultClaudeSkillCatalogQuery;
  const readMaxBytes = deps?.readMaxBytes ?? (() => configuration.filesReadMaxBytes);
  const reportedPathsByCwd = new Map<string, Map<string, string>>();

  const listItems = async (options: ClaudeSkillCatalogProbeOptions): Promise<SessionSkillCatalogItemV1[]> => {
    const items = await query(options, async (response) => {
      const [contextUsage, commands] = await Promise.all([
        response.getContextUsage(),
        // Descriptions are optional enrichment; the inventory itself comes from context usage.
        response.supportedCommands().catch(() => []),
      ]);
      return normalizeClaudeContextUsageSkills(contextUsage, commands);
    });
    const visible = await selectUserSkills(items);
    const reported = new Map<string, string>();
    for (const item of visible) {
      if (item.path) reported.set(item.path, item.name);
    }
    reportedPathsByCwd.set(options.cwd, reported);
    return visible;
  };

  const readSkillFile = async (path: string, name: string): Promise<SessionSkillCatalogReadResponseV1> => {
    try {
      const resolvedPath = await realpath(path);
      const info = await stat(resolvedPath);
      if (!info.isFile()) return { ok: false, errorCode: 'skill_file_unreadable', error: 'skill_file_not_a_file' };
      const length = Math.max(0, Math.min(info.size, readMaxBytes()));
      const handle = await open(resolvedPath, 'r');
      try {
        const buffer = Buffer.alloc(length);
        const { bytesRead } = await handle.read(buffer, 0, length, 0);
        return {
          ok: true,
          skill: {
            name,
            path,
            content: buffer.subarray(0, bytesRead).toString('utf8'),
            sizeBytes: info.size,
            truncated: info.size > bytesRead,
          },
        };
      } finally {
        await handle.close();
      }
    } catch {
      return { ok: false, errorCode: 'skill_file_unreadable', error: 'skill_file_unreadable' };
    }
  };

  return {
    list: async (options) => ({ skills: await listItems(options), mentionable: false }),
    read: async (options) => {
      const path = options.path.trim();
      if (!isAbsolute(path) || extname(path).toLowerCase() !== SKILL_DEFINITION_EXTENSION) {
        return { ok: false, errorCode: 'skill_not_in_catalog', error: 'skill_not_in_catalog' };
      }
      let name = reportedPathsByCwd.get(options.cwd)?.get(path);
      if (!name) {
        // The listing may have come from another process (daemon vs session) or predate a skill
        // change, so an unknown path is re-checked once against a fresh listing.
        await listItems(options);
        name = reportedPathsByCwd.get(options.cwd)?.get(path);
      }
      if (!name) return { ok: false, errorCode: 'skill_not_in_catalog', error: 'skill_not_in_catalog' };
      return await readSkillFile(path, name);
    },
  };
}
