import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { RPC_METHODS } from '@happier-dev/protocol/rpc';

import type { SkillRegistrySource } from '@/skillRegistry/githubSkillRegistrySource';
import { registerMachineSkillRegistryRpcHandlers } from './rpcHandlers.skillRegistry';
import type { RpcHandler, RpcHandlerRegistrar } from '../rpc/types';

describe('rpcHandlers.skillRegistry', () => {
  let configDir: string;
  let fallbackDir: string;

  beforeEach(async () => {
    configDir = await mkdtemp(join(tmpdir(), 'claude-config-'));
    fallbackDir = await mkdtemp(join(tmpdir(), 'fallback-skills-'));
    await mkdir(join(configDir, 'skills', 'mine'), { recursive: true });
    await writeFile(join(configDir, 'skills', 'mine', 'SKILL.md'), '---\nname: mine\n---\n');
  });
  afterEach(async () => {
    await rm(configDir, { recursive: true, force: true });
    await rm(fallbackDir, { recursive: true, force: true });
  });

  function register(params: Readonly<{ catalog: unknown; configured?: boolean }>) {
    const handlers = new Map<string, (raw: unknown) => Promise<unknown>>();
    const source: SkillRegistrySource = {
      info: { source: 'acme/skills', canSubmit: true },
      fetchCatalog: async () => ({ commit: 'c1', skills: [] }),
      fetchFile: async () => Buffer.from(''),
      submitChange: async () => { throw new Error('unused'); },
      readPullRequest: async () => { throw new Error('unused'); },
    };
    registerMachineSkillRegistryRpcHandlers({
      rpcHandlerManager: {
        registerHandler: <TRequest, TResponse>(method: string, handler: RpcHandler<TRequest, TResponse>) => {
          handlers.set(method, async (raw: unknown) => await handler(raw as TRequest));
        },
      } satisfies RpcHandlerRegistrar,
      deps: {
        listSessionSkills: async () => params.catalog,
        createSource: async () => (params.configured === false ? null : source),
        fallbackSkillsRoot: () => fallbackDir,
      },
    });
    return (method: string, raw: unknown) => handlers.get(method)!(raw);
  }

  it('manages the skills directory the session reports for its user skills', async () => {
    const call = register({
      catalog: {
        skills: [
          { name: 'retro', source: 'syncedSkills', path: '/elsewhere/synced/retro/SKILL.md' },
          { name: 'mine', source: 'userSettings', path: join(configDir, 'skills', 'mine', 'SKILL.md') },
        ],
      },
    });
    const result = await call(RPC_METHODS.DAEMON_SKILL_REGISTRY_STATUS, { sessionId: 's1' });
    expect(result).toMatchObject({
      ok: true,
      skillsRoot: await realpath(join(configDir, 'skills')),
      skills: [{ name: 'mine', state: 'local_only' }],
    });
  });

  it('falls back to the default skills directory when the session reports no user skills', async () => {
    const call = register({ catalog: { skills: [] } });
    expect(await call(RPC_METHODS.DAEMON_SKILL_REGISTRY_STATUS, { sessionId: 's1' })).toMatchObject({
      ok: true,
      skillsRoot: await realpath(fallbackDir),
    });
  });

  it('reports a missing registry configuration and invalid requests', async () => {
    const call = register({ catalog: { skills: [] }, configured: false });
    expect(await call(RPC_METHODS.DAEMON_SKILL_REGISTRY_STATUS, { sessionId: 's1' })).toMatchObject({
      ok: false,
      errorCode: 'registry_not_configured',
    });
    expect(await call(RPC_METHODS.DAEMON_SKILL_REGISTRY_INSTALL, { sessionId: 's1' })).toMatchObject({
      ok: false,
      errorCode: 'invalid_request',
    });
  });
});
