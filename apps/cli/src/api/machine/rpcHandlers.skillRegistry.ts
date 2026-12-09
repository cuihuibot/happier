import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { realpath } from 'node:fs/promises';

import {
  SkillRegistryInstallRequestV1Schema,
  SkillRegistryStatusRequestV1Schema,
  SkillRegistrySubmitRequestV1Schema,
} from '@happier-dev/protocol';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';

import {
  createGitHubSkillRegistrySource,
  readSkillRegistryConfig,
  type SkillRegistrySource,
} from '@/skillRegistry/githubSkillRegistrySource';
import { createSkillRegistryService, type SkillRegistryService } from '@/skillRegistry/skillRegistryService';

import type { RpcHandlerRegistrar } from '../rpc/types';
import { listSessionSkillCatalogForMachine } from './rpcHandlers.sessionGoals';

const CLAUDE_USER_SKILL_SOURCE = 'userSettings';
const ROOT_CACHE_MS = 5 * 60_000;

type SkillsRootResult = { ok: true; root: string } | { ok: false; errorCode: string; error: string };

export type MachineSkillRegistryRpcDeps = Readonly<{
  listSessionSkills?: (input: Readonly<{ sessionId: string; cwd?: string }>) => Promise<unknown>;
  createSource?: () => Promise<SkillRegistrySource | null>;
  fallbackSkillsRoot?: () => string;
}>;

/**
 * The user skills directory of the agent that runs the session. It comes from the paths the
 * session's own skill catalog reports, so a session using a separate Claude config directory
 * updates the skills that session actually loads.
 */
export function resolveSkillsRootFromCatalog(catalog: unknown): string | null {
  const skills = (catalog as { skills?: unknown })?.skills;
  if (!Array.isArray(skills)) return null;
  for (const skill of skills) {
    const item = skill as { source?: unknown; path?: unknown };
    if (item?.source !== CLAUDE_USER_SKILL_SOURCE || typeof item.path !== 'string') continue;
    if (!/[\\/]SKILL\.md$/i.test(item.path)) continue;
    return dirname(dirname(item.path));
  }
  return null;
}

function defaultFallbackSkillsRoot(): string {
  const configDir = process.env.CLAUDE_CONFIG_DIR?.trim();
  return join(configDir || join(homedir(), '.claude'), 'skills');
}

export function registerMachineSkillRegistryRpcHandlers(params: Readonly<{
  rpcHandlerManager: RpcHandlerRegistrar;
  deps?: MachineSkillRegistryRpcDeps;
}>): void {
  const deps = params.deps ?? {};
  const rootCache = new Map<string, { at: number; root: string }>();
  let servicePromise: Promise<SkillRegistryService | null> | null = null;
  let serviceAt = 0;
  // Install and submit rewrite skill folders and the receipt file; run them one at a time.
  let writeQueue: Promise<unknown> = Promise.resolve();
  const serialized = <T>(task: () => Promise<T>): Promise<T> => {
    const run = writeQueue.then(task, task);
    writeQueue = run.catch(() => undefined);
    return run;
  };

  async function service(): Promise<SkillRegistryService | null> {
    // Re-read the config periodically so a newly written config applies without a daemon restart.
    if (!servicePromise || Date.now() - serviceAt > ROOT_CACHE_MS) {
      serviceAt = Date.now();
      servicePromise = (async () => {
        const source = deps.createSource
          ? await deps.createSource()
          : await readSkillRegistryConfig().then((config) => (config ? createGitHubSkillRegistrySource(config) : null));
        return source ? createSkillRegistryService({ source }) : null;
      })();
    }
    const resolved = await servicePromise;
    if (!resolved) servicePromise = null;
    return resolved;
  }

  async function skillsRoot(sessionId: string, cwd?: string): Promise<SkillsRootResult> {
    const cached = rootCache.get(sessionId);
    if (cached && Date.now() - cached.at < ROOT_CACHE_MS) return { ok: true, root: cached.root };
    const catalog = await (deps.listSessionSkills ?? listSessionSkillCatalogForMachine)({
      sessionId,
      ...(cwd ? { cwd } : {}),
    }).catch(() => null);
    const failed = catalog as { ok?: unknown; errorCode?: unknown; error?: unknown } | null;
    if (failed && failed.ok === false) {
      return {
        ok: false,
        errorCode: typeof failed.errorCode === 'string' ? failed.errorCode : 'skills_root_unknown',
        error: typeof failed.error === 'string' ? failed.error : 'could not read the session skills',
      };
    }
    let root = resolveSkillsRootFromCatalog(catalog) ?? (deps.fallbackSkillsRoot ?? defaultFallbackSkillsRoot)();
    root = await realpath(root).catch(() => root);
    rootCache.set(sessionId, { at: Date.now(), root });
    return { ok: true, root };
  }

  const notConfigured = {
    ok: false,
    errorCode: 'registry_not_configured',
    error: 'No skill registry is configured on this machine',
  };
  const invalid = { ok: false, errorCode: 'invalid_request', error: 'invalid_request' };

  params.rpcHandlerManager.registerHandler(RPC_METHODS.DAEMON_SKILL_REGISTRY_STATUS, async (raw: unknown) => {
    const parsed = SkillRegistryStatusRequestV1Schema.safeParse(raw);
    if (!parsed.success) return invalid;
    const registry = await service();
    if (!registry) return notConfigured;
    const root = await skillsRoot(parsed.data.sessionId, parsed.data.cwd);
    return root.ok ? await registry.status(root.root) : root;
  });

  params.rpcHandlerManager.registerHandler(RPC_METHODS.DAEMON_SKILL_REGISTRY_INSTALL, async (raw: unknown) => {
    const parsed = SkillRegistryInstallRequestV1Schema.safeParse(raw);
    if (!parsed.success) return invalid;
    const registry = await service();
    if (!registry) return notConfigured;
    const root = await skillsRoot(parsed.data.sessionId, parsed.data.cwd);
    if (!root.ok) return root;
    const rootPath = root.root;
    return await serialized(() => registry.install(rootPath, {
      name: parsed.data.name,
      ...(parsed.data.overwriteLocalChanges === true ? { overwriteLocalChanges: true } : {}),
    }));
  });

  params.rpcHandlerManager.registerHandler(RPC_METHODS.DAEMON_SKILL_REGISTRY_SUBMIT, async (raw: unknown) => {
    const parsed = SkillRegistrySubmitRequestV1Schema.safeParse(raw);
    if (!parsed.success) return invalid;
    const registry = await service();
    if (!registry) return notConfigured;
    const root = await skillsRoot(parsed.data.sessionId, parsed.data.cwd);
    if (!root.ok) return root;
    const rootPath = root.root;
    return await serialized(() => registry.submit(rootPath, { name: parsed.data.name, summary: parsed.data.summary }));
  });
}
