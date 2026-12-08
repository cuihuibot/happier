import { mkdir, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';
import { claudeCatalogProcessFixture, waitForClosed } from '../preflight/claudeCatalogProcessFixture.testkit';
import { createClaudeSessionSkillCatalog, type ClaudeSkillCatalogQuery } from './claudeSessionSkillCatalog';

const sdkLogEnv = createEnvKeyScope(['DEBUG', 'DEBUG_SDK']);
beforeEach(() => sdkLogEnv.patch({ DEBUG: undefined, DEBUG_SDK: undefined }));
afterEach(() => sdkLogEnv.restore());

function fakeQuery(frontmatter: () => unknown[], counter?: { calls: number }): ClaudeSkillCatalogQuery {
  return async (_options, collect) => {
    if (counter) counter.calls += 1;
    return await collect({
      getContextUsage: async () => ({ skills: { skillFrontmatter: frontmatter() } }) as never,
      supportedCommands: async () => [],
    });
  };
}

describe('Claude session skill catalog', () => {
  it('lists loaded skills from a real SDK control exchange with source, path, and command descriptions', async () => {
    await withTempDir('happier-claude-skill-catalog-', async (cwd) => {
      const executable = join(cwd, 'claude.js');
      const logPath = join(cwd, 'transport.jsonl');
      await writeFile(executable, claudeCatalogProcessFixture);
      const skillPath = join(cwd, '.claude', 'skills', 'review', 'SKILL.md');
      const catalog = createClaudeSessionSkillCatalog();

      const result = await catalog.list({
        cwd,
        accountSettings: { claudeRemoteSettingSourcesV2: ['project'] },
        processEnv: {
          ...process.env,
          HAPPIER_CLAUDE_PATH: executable,
          HAPPIER_E2E_FAKE_CLAUDE_LOG: logPath,
          HAPPIER_E2E_CATALOG_COMMANDS: JSON.stringify([
            { name: 'review', description: 'Review changes (user)', descriptionEnding: ' (user)', argumentHint: '' },
          ]),
          HAPPIER_E2E_CONTEXT_SKILLS: JSON.stringify([
            { name: 'review', source: 'userSettings', path: skillPath, tokens: 12 },
            { name: 'init', source: 'built-in', tokens: 3 },
          ]),
        },
      });

      expect(result).toEqual({
        mentionable: false,
        skills: [
          {
            id: 'claude:userSettings:review', name: 'review', displayName: 'review', origin: 'vendor', backendId: 'claude',
            enabled: true, source: 'userSettings', path: skillPath, description: 'Review changes',
          },
        ],
      });
      const events = await waitForClosed(logPath);
      expect(events.some((event) => (event.request as { subtype?: string } | undefined)?.subtype === 'get_context_usage')).toBe(true);
      expect(events.some((event) => event.type === 'user')).toBe(false);
      expect(events.some((event) => event.type === 'closed')).toBe(true);
    });
  });

  it('reads only a SKILL.md path Claude reported and truncates at the configured read limit', async () => {
    await withTempDir('happier-claude-skill-read-', async (cwd) => {
      const skillDir = join(cwd, 'shared', 'review');
      await mkdir(skillDir, { recursive: true });
      const skillPath = join(skillDir, 'SKILL.md');
      await writeFile(skillPath, '---\nname: review\n---\nBody text');
      await writeFile(join(skillDir, 'secret.txt'), 'nope');
      const catalog = createClaudeSessionSkillCatalog({
        query: fakeQuery(() => [{ name: 'review', source: 'userSettings', path: skillPath }]),
        readMaxBytes: () => 8,
      });
      await catalog.list({ cwd });

      await expect(catalog.read({ cwd, path: skillPath })).resolves.toEqual({
        ok: true,
        skill: { name: 'review', path: skillPath, content: '---\nname', sizeBytes: 30, truncated: true },
      });
      await expect(catalog.read({ cwd, path: join(skillDir, 'secret.txt') })).resolves.toMatchObject({ ok: false, errorCode: 'skill_not_in_catalog' });
      await expect(catalog.read({ cwd, path: join(cwd, 'other', 'SKILL.md') })).resolves.toMatchObject({ ok: false, errorCode: 'skill_not_in_catalog' });
    });
  });

  it('reads a legacy command markdown file Claude reported but not an unreported or non-markdown file', async () => {
    await withTempDir('happier-claude-skill-command-', async (cwd) => {
      const commandsDir = join(cwd, '.claude', 'commands');
      await mkdir(commandsDir, { recursive: true });
      const commandPath = join(commandsDir, 'deploy.md');
      const scriptPath = join(commandsDir, 'deploy.sh');
      await writeFile(commandPath, '# Deploy');
      await writeFile(join(commandsDir, 'other.md'), 'hidden');
      await writeFile(scriptPath, 'echo');
      const catalog = createClaudeSessionSkillCatalog({
        query: fakeQuery(() => [
          { name: 'deploy', source: 'userSettings', path: commandPath },
          { name: 'script', source: 'userSettings', path: scriptPath },
        ]),
        readMaxBytes: () => 1024,
      });
      await catalog.list({ cwd });

      await expect(catalog.read({ cwd, path: commandPath })).resolves.toMatchObject({ ok: true, skill: { name: 'deploy', content: '# Deploy' } });
      await expect(catalog.read({ cwd, path: join(commandsDir, 'other.md') })).resolves.toMatchObject({ ok: false, errorCode: 'skill_not_in_catalog' });
      await expect(catalog.read({ cwd, path: scriptPath })).resolves.toMatchObject({ ok: false, errorCode: 'skill_not_in_catalog' });
    });
  });

  it('re-lists once before rejecting an unknown path so a newly loaded skill becomes readable', async () => {
    await withTempDir('happier-claude-skill-relist-', async (cwd) => {
      const skillPath = join(cwd, 'new', 'SKILL.md');
      await mkdir(join(cwd, 'new'), { recursive: true });
      await writeFile(skillPath, 'fresh');
      const counter = { calls: 0 };
      let reported: unknown[] = [];
      const catalog = createClaudeSessionSkillCatalog({ query: fakeQuery(() => reported, counter), readMaxBytes: () => 1024 });
      await catalog.list({ cwd });
      reported = [{ name: 'new', source: 'userSettings', path: skillPath }];

      await expect(catalog.read({ cwd, path: skillPath })).resolves.toMatchObject({ ok: true, skill: { content: 'fresh', truncated: false } });
      expect(counter.calls).toBe(2);
    });
  });

  it('lists only user skills and user-uploaded synced skills, hiding built-in, provider-synced, and project skills', async () => {
    await withTempDir('happier-claude-skill-visibility-', async (cwd) => {
      const syncedRoot = join(cwd, 'claude-config', 'skills', 'synced', 'org_account');
      const writeSkill = async (dir: string) => {
        await mkdir(dir, { recursive: true });
        await writeFile(join(dir, 'SKILL.md'), '---\nname: x\n---\n');
        return join(dir, 'SKILL.md');
      };
      const userPath = await writeSkill(join(cwd, 'user', 'mine'));
      const projectPath = await writeSkill(join(cwd, '.claude', 'skills', 'repo-skill'));
      const anthropicPath = await writeSkill(join(syncedRoot, 'pdf'));
      const examplePath = await writeSkill(join(syncedRoot, 'morning'));
      const uploadedPath = await writeSkill(join(syncedRoot, 'my-upload'));
      await writeFile(join(syncedRoot, 'manifest.json'), JSON.stringify({
        skills: [
          { skillId: 'pdf', name: 'pdf', source: 'anthropic' },
          { skillId: 'morning', name: 'morning', source: 'anthropic-example' },
          { skillId: 'my-upload', name: 'my-upload', source: 'user' },
        ],
      }));
      const catalog = createClaudeSessionSkillCatalog({
        query: fakeQuery(() => [
          { name: 'mine', source: 'userSettings', path: userPath },
          { name: 'repo-skill', source: 'projectSettings', path: projectPath },
          { name: 'init', source: 'built-in' },
          { name: 'pdf', source: 'syncedSkills', path: anthropicPath },
          { name: 'anthropic-skills:morning', source: 'syncedSkills', path: examplePath },
          { name: 'my-upload', source: 'syncedSkills', path: uploadedPath },
        ]),
        readMaxBytes: () => 1024,
      });

      const result = await catalog.list({ cwd });

      expect(result.skills.map((skill) => skill.name)).toEqual(['mine', 'my-upload']);
      await expect(catalog.read({ cwd, path: projectPath })).resolves.toMatchObject({ ok: false, errorCode: 'skill_not_in_catalog' });
      await expect(catalog.read({ cwd, path: anthropicPath })).resolves.toMatchObject({ ok: false, errorCode: 'skill_not_in_catalog' });
      await expect(catalog.read({ cwd, path: uploadedPath })).resolves.toMatchObject({ ok: true });
    });
  });

  it('reports a reported skill whose file resolves to a directory as unreadable', async () => {
    await withTempDir('happier-claude-skill-dir-', async (cwd) => {
      const target = join(cwd, 'target');
      await mkdir(target, { recursive: true });
      await mkdir(join(cwd, 'skill'), { recursive: true });
      const skillPath = join(cwd, 'skill', 'SKILL.md');
      await symlink(target, skillPath);
      const catalog = createClaudeSessionSkillCatalog({ query: fakeQuery(() => [{ name: 'skill', source: 'userSettings', path: skillPath }]) });

      await expect(catalog.read({ cwd, path: skillPath })).resolves.toMatchObject({ ok: false, errorCode: 'skill_file_unreadable' });
    });
  });
});
