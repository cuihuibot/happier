import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type {
  SkillRegistryCatalog,
  SkillRegistrySource,
  SkillRegistrySubmitInput,
} from './githubSkillRegistrySource';
import { sha256 } from './localSkills';
import { createSkillRegistryService } from './skillRegistryService';
import { bumpPatchVersion, compareSkillVersions, readSkillVersion, writeSkillVersion } from './skillVersion';

const skillMd = (version: string, body = 'Body') =>
  `---\nname: stair-core\ndescription: Stairs\nmetadata:\n  version: "${version}"\n---\n${body}\n`;

class FakeSource implements SkillRegistrySource {
  readonly info = { source: 'acme/skills', canSubmit: true };
  files = new Map<string, string>();
  catalog!: SkillRegistryCatalog;
  submitted: SkillRegistrySubmitInput[] = [];
  pullState: 'open' | 'merged' | 'closed' = 'open';

  publish(commit: string, version: string, body = 'Body') {
    const content = skillMd(version, body);
    this.files.set(`${commit}:skills/arch/stair-core/SKILL.md`, content);
    this.catalog = {
      commit,
      skills: [{
        name: 'stair-core',
        domain: 'arch',
        version,
        path: 'skills/arch/stair-core',
        files: { 'SKILL.md': sha256(content) },
        releaseNotes: `release ${version}`,
      }],
    };
  }

  async fetchCatalog() { return this.catalog; }
  async fetchFile(path: string, commit: string) {
    const content = this.files.get(`${commit}:${path}`);
    if (content === undefined) throw new Error(`missing ${path}`);
    return Buffer.from(content);
  }
  async submitChange(input: SkillRegistrySubmitInput) {
    this.submitted.push(input);
    return { number: 7, url: 'https://example.test/pull/7', state: 'open' as const };
  }
  async readPullRequest(number: number) {
    return { number, url: 'https://example.test/pull/7', state: this.pullState };
  }
}

describe('skill versions', () => {
  it('reads metadata.version and the legacy top-level version', () => {
    expect(readSkillVersion(skillMd('1.2.3'))).toBe('1.2.3');
    expect(readSkillVersion('---\nname: a\nversion: 2.0.1\n---\n')).toBe('2.0.1');
    expect(readSkillVersion('---\nname: a\nversion: draft for Binh\n---\n')).toBeNull();
    expect(readSkillVersion('no frontmatter')).toBeNull();
  });

  it('writes metadata.version in place or adds it', () => {
    expect(readSkillVersion(writeSkillVersion(skillMd('1.0.0'), '1.0.1'))).toBe('1.0.1');
    expect(writeSkillVersion(skillMd('1.0.0', 'Hello'), '1.0.1')).toContain('\nHello\n');
    const added = writeSkillVersion('---\nname: a\n---\nBody\n', '1.0.0');
    expect(added).toBe('---\nname: a\nmetadata:\n  version: "1.0.0"\n---\nBody\n');
    expect(readSkillVersion(writeSkillVersion('---\nname: a\nmetadata:\n  owner: x\n---\n', '3.0.0'))).toBe('3.0.0');
  });

  it('compares and bumps semver', () => {
    expect(compareSkillVersions('1.10.0', '1.9.9')).toBe(1);
    expect(compareSkillVersions('1.0.0', '1.0.0')).toBe(0);
    expect(compareSkillVersions(null, '0.0.1')).toBe(-1);
    expect(bumpPatchVersion('1.2.3')).toBe('1.2.4');
    expect(bumpPatchVersion(undefined)).toBe('1.0.0');
  });
});

describe('skill registry service', () => {
  let root: string;
  let source: FakeSource;
  const service = () => createSkillRegistryService({
    source,
    machine: () => ({ host: 'mac', user: 'cuihui' }),
  });
  const statusOf = async (name: string) => {
    const result = await service().status(root);
    if (!result.ok) throw new Error(result.errorCode);
    return result.skills.find((skill) => skill.name === name);
  };

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'skill-registry-'));
    source = new FakeSource();
    source.publish('c1', '1.0.0');
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('installs, detects updates, and updates with a backup', async () => {
    expect((await statusOf('stair-core'))?.state).toBe('not_installed');

    const installed = await service().install(root, { name: 'stair-core' });
    expect(installed).toMatchObject({ ok: true, version: '1.0.0' });
    expect((await statusOf('stair-core'))).toMatchObject({ state: 'up_to_date', installedVersion: '1.0.0' });

    source.publish('c2', '1.1.0', 'New body');
    expect(await statusOf('stair-core')).toMatchObject({
      state: 'update_available',
      installedVersion: '1.0.0',
      latestVersion: '1.1.0',
      releaseNotes: 'release 1.1.0',
    });

    const updated = await service().install(root, { name: 'stair-core' });
    expect(updated).toMatchObject({ ok: true, version: '1.1.0', previousVersion: '1.0.0' });
    if (!updated.ok) throw new Error('update failed');
    expect(await readFile(join(updated.backupPath!, 'SKILL.md'), 'utf8')).toContain('Body');
    expect(await readFile(join(root, 'stair-core', 'SKILL.md'), 'utf8')).toContain('New body');
    expect((await statusOf('stair-core'))?.state).toBe('up_to_date');
  });

  it('rejects downloads that do not match the published checksum', async () => {
    source.files.set('c1:skills/arch/stair-core/SKILL.md', 'tampered');
    expect(await service().install(root, { name: 'stair-core' })).toMatchObject({
      ok: false,
      errorCode: 'integrity_failed',
    });
    expect((await statusOf('stair-core'))?.state).toBe('not_installed');
  });

  it('protects local edits and submits them for review with a bumped version', async () => {
    await service().install(root, { name: 'stair-core' });
    await writeFile(join(root, 'stair-core', 'SKILL.md'), skillMd('1.0.0', 'My better body'));
    await writeFile(join(root, 'stair-core', 'notes.md'), 'extra');

    expect(await statusOf('stair-core')).toMatchObject({
      state: 'modified',
      localChanges: { edited: ['SKILL.md'], added: ['notes.md'], deleted: [] },
    });
    expect(await service().install(root, { name: 'stair-core' })).toMatchObject({
      ok: false,
      errorCode: 'local_changes',
    });

    const submitted = await service().submit(root, { name: 'stair-core', summary: 'Clarify riser rules' });
    expect(submitted).toMatchObject({ ok: true, version: '1.0.1', pullRequest: { number: 7 } });
    const sent = source.submitted[0];
    expect(sent).toMatchObject({ baseCommit: 'c1', skillPath: 'skills/arch/stair-core', deletedFiles: [] });
    expect(sent.title).toBe('stair-core 1.0.1: Clarify riser rules');
    expect(sent.body).toContain('cuihui@mac');
    expect(readSkillVersion(sent.files.get('SKILL.md')!.toString())).toBe('1.0.1');
    expect([...sent.files.keys()]).toEqual(['SKILL.md', 'notes.md']);
    expect(await statusOf('stair-core')).toMatchObject({ state: 'modified', pullRequest: { number: 7, state: 'open' } });

    // The reviewer merges the change as submitted: the published files now equal the local ones.
    source.pullState = 'merged';
    const merged = await readFile(join(root, 'stair-core', 'SKILL.md'), 'utf8');
    source.catalog = {
      commit: 'c2',
      skills: [{
        ...source.catalog.skills[0],
        version: '1.0.1',
        files: { 'SKILL.md': sha256(merged), 'notes.md': sha256('extra') },
      }],
    };
    const after = await statusOf('stair-core');
    expect(after).toMatchObject({ state: 'up_to_date', installedVersion: '1.0.1' });
    expect(after?.pullRequest).toBeUndefined();
  });

  it('adopts identical unmanaged copies and lists local-only skills', async () => {
    await mkdir(join(root, 'stair-core'));
    await writeFile(join(root, 'stair-core', 'SKILL.md'), skillMd('1.0.0'));
    await mkdir(join(root, 'my-own'));
    await writeFile(join(root, 'my-own', 'SKILL.md'), '---\nname: my-own\n---\n');

    const result = await service().status(root);
    expect(result.ok && result.skills.map((skill: { name: string; state: string }) => [skill.name, skill.state])).toEqual([
      ['my-own', 'local_only'],
      ['stair-core', 'up_to_date'],
    ]);
    const receipt = JSON.parse(await readFile(join(root, '.happier-skill-registry.json'), 'utf8'));
    expect(receipt.skills['stair-core']).toMatchObject({ version: '1.0.0', commit: 'c1' });
  });

  it('reports a differing copy that was not installed from the registry as unmanaged', async () => {
    await mkdir(join(root, 'stair-core'));
    await writeFile(join(root, 'stair-core', 'SKILL.md'), skillMd('0.9.0', 'Old'));
    expect(await statusOf('stair-core')).toMatchObject({
      state: 'unmanaged',
      installedVersion: '0.9.0',
      updateAvailable: true,
    });
    expect(await service().install(root, { name: 'stair-core', overwriteLocalChanges: true })).toMatchObject({
      ok: true,
      version: '1.0.0',
    });
  });

  it('rejects unsafe skill names', async () => {
    expect(await service().install(root, { name: '../etc' })).toMatchObject({ ok: false, errorCode: 'invalid_request' });
  });
});
