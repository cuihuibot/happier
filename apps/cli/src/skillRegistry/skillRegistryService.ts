import { readFile, writeFile } from 'node:fs/promises';
import { hostname, userInfo } from 'node:os';
import { join } from 'node:path';

import type {
  SkillRegistryEntryV1,
  SkillRegistryInstallResponseV1,
  SkillRegistryStatusResponseV1,
  SkillRegistrySubmitResponseV1,
} from '@happier-dev/protocol';

import {
  SkillRegistryError,
  type SkillRegistryCatalogSkill,
  type SkillRegistrySource,
} from './githubSkillRegistrySource';
import {
  diffFileHashes,
  hashSkillDirectory,
  isSafeRelativePath,
  isSafeSkillName,
  listInstalledSkills,
  pathExists,
  readReceipts,
  replaceSkillDirectory,
  sameFileHashes,
  sha256,
  writeReceipts,
  type SkillFileHashes,
  type SkillReceiptFile,
} from './localSkills';
import { bumpPatchVersion, compareSkillVersions, readSkillVersion, writeSkillVersion } from './skillVersion';

type Failure = { ok: false; errorCode: string; error: string };

function failure(errorCode: string, error: string): Failure {
  return { ok: false, errorCode, error };
}

function toFailure(error: unknown, fallbackCode: string): Failure {
  if (error instanceof SkillRegistryError) return failure(error.code, error.message);
  return failure(fallbackCode, error instanceof Error ? error.message : String(error));
}

async function readInstalledVersion(root: string, name: string): Promise<string | null> {
  try {
    return readSkillVersion(await readFile(join(root, name, 'SKILL.md'), 'utf8'));
  } catch {
    return null;
  }
}

async function readSkillFiles(dir: string, hashes: Readonly<SkillFileHashes>): Promise<Map<string, Buffer>> {
  const files = new Map<string, Buffer>();
  for (const relativePath of Object.keys(hashes).sort()) {
    files.set(relativePath, await readFile(join(dir, ...relativePath.split('/'))));
  }
  return files;
}

function catalogEntryFields(skill: SkillRegistryCatalogSkill): Partial<SkillRegistryEntryV1> {
  return {
    ...(skill.domain ? { domain: skill.domain } : {}),
    ...(skill.description ? { description: skill.description } : {}),
    latestVersion: skill.version,
    ...(skill.releaseNotes ? { releaseNotes: skill.releaseNotes } : {}),
    ...(skill.updatedAt ? { releasedAt: skill.updatedAt } : {}),
  };
}

export type SkillRegistryService = Readonly<{
  status(root: string): Promise<SkillRegistryStatusResponseV1>;
  install(root: string, input: Readonly<{ name: string; overwriteLocalChanges?: boolean }>): Promise<SkillRegistryInstallResponseV1>;
  submit(root: string, input: Readonly<{ name: string; summary: string }>): Promise<SkillRegistrySubmitResponseV1>;
}>;

export function createSkillRegistryService(params: Readonly<{
  source: SkillRegistrySource;
  now?: () => Date;
  machine?: () => Readonly<{ host: string; user: string }>;
}>): SkillRegistryService {
  const { source } = params;
  const now = params.now ?? (() => new Date());
  const machine = params.machine ?? (() => {
    let user = 'unknown';
    try {
      user = userInfo().username;
    } catch {
      // Some service accounts have no passwd entry.
    }
    return { host: hostname(), user };
  });

  async function refreshPullRequest(receipts: SkillReceiptFile, name: string): Promise<boolean> {
    const pending = receipts.skills[name]?.pullRequest;
    if (!pending) return false;
    try {
      const pull = await source.readPullRequest(pending.number);
      if (pull.state === 'open') return false;
      // Merged or closed: the catalog decides what happens next, the pending marker goes away.
      delete receipts.skills[name].pullRequest;
      return true;
    } catch {
      return false;
    }
  }

  return {
    async status(root) {
      let catalog;
      try {
        catalog = await source.fetchCatalog();
      } catch (error) {
        return toFailure(error, 'registry_unavailable') as SkillRegistryStatusResponseV1;
      }
      const receipts = await readReceipts(root, source.info.source);
      let receiptsChanged = false;
      const registryByName = new Map(catalog.skills.map((skill) => [skill.name, skill]));
      const installed = await listInstalledSkills(root);
      const names = [...new Set([...installed, ...registryByName.keys()])].sort();
      const skills: SkillRegistryEntryV1[] = [];

      for (const name of names) {
        const latest = registryByName.get(name);
        const isInstalled = installed.includes(name);
        if (!isInstalled) {
          if (latest) skills.push({ name, state: 'not_installed', ...catalogEntryFields(latest) });
          continue;
        }
        const path = join(root, name, 'SKILL.md');
        const installedVersion = await readInstalledVersion(root, name);
        const base = { name, path, ...(installedVersion ? { installedVersion } : {}) };
        if (!latest) {
          skills.push({ ...base, state: 'local_only' });
          continue;
        }
        if (await refreshPullRequest(receipts, name)) receiptsChanged = true;
        let local: SkillFileHashes;
        try {
          local = await hashSkillDirectory(join(root, name));
        } catch {
          continue;
        }
        const receipt = receipts.skills[name];
        const fields = catalogEntryFields(latest);
        const pending = receipt?.pullRequest;
        const pullRequest = pending
          ? { pullRequest: { number: pending.number, url: pending.url, state: 'open' as const, version: pending.version } }
          : {};

        if (sameFileHashes(local, latest.files)) {
          if (!receipt || receipt.commit !== catalog.commit || receipt.version !== latest.version) {
            // Same files as the registry: adopt the skill so later edits and updates are tracked.
            receipts.skills[name] = {
              version: latest.version,
              commit: catalog.commit,
              files: { ...latest.files },
              installedAt: receipt?.installedAt ?? now().toISOString(),
            };
            receiptsChanged = true;
          }
          skills.push({ ...base, ...fields, state: 'up_to_date' });
          continue;
        }
        if (receipt && sameFileHashes(local, receipt.files)) {
          const updateAvailable = compareSkillVersions(latest.version, receipt.version) > 0;
          skills.push({
            ...base,
            ...fields,
            installedVersion: installedVersion ?? receipt.version,
            state: updateAvailable ? 'update_available' : 'up_to_date',
            updateAvailable,
            ...pullRequest,
          });
          continue;
        }
        skills.push({
          ...base,
          ...fields,
          state: receipt ? 'modified' : 'unmanaged',
          updateAvailable: compareSkillVersions(latest.version, receipt?.version ?? installedVersion) > 0,
          localChanges: diffFileHashes(receipt?.files ?? latest.files, local),
          ...pullRequest,
        });
      }

      if (receiptsChanged) await writeReceipts(root, receipts).catch(() => undefined);
      return {
        ok: true,
        registry: {
          ...source.info,
          commit: catalog.commit,
          fetchedAt: now().toISOString(),
        },
        skillsRoot: root,
        skills,
      };
    },

    async install(root, input) {
      if (!isSafeSkillName(input.name)) return failure('invalid_request', 'invalid skill name');
      try {
        const catalog = await source.fetchCatalog({ fresh: true });
        const latest = catalog.skills.find((skill) => skill.name === input.name);
        if (!latest) return failure('skill_not_in_registry', `${input.name} is not published in the registry`);
        const receipts = await readReceipts(root, source.info.source);
        const receipt = receipts.skills[input.name];
        const dir = join(root, input.name);
        const previousVersion = await readInstalledVersion(root, input.name);

        if (await pathExists(dir)) {
          const local = await hashSkillDirectory(dir);
          const pristine = sameFileHashes(local, latest.files) || (receipt && sameFileHashes(local, receipt.files));
          if (!pristine && input.overwriteLocalChanges !== true) {
            return failure('local_changes', `${input.name} has changes made on this machine`);
          }
        }

        const files = new Map<string, Buffer>();
        for (const [relativePath, expected] of Object.entries(latest.files)) {
          if (!isSafeRelativePath(relativePath)) return failure('integrity_failed', `unsafe path ${relativePath}`);
          const content = await source.fetchFile(`${latest.path}/${relativePath}`, catalog.commit);
          if (sha256(content) !== expected) {
            return failure('integrity_failed', `${relativePath} does not match the published checksum`);
          }
          files.set(relativePath, content);
        }
        const { backupPath } = await replaceSkillDirectory({ root, name: input.name, files, now: now() });
        receipts.skills[input.name] = {
          version: latest.version,
          commit: catalog.commit,
          files: { ...latest.files },
          installedAt: now().toISOString(),
        };
        await writeReceipts(root, receipts);
        return {
          ok: true,
          name: input.name,
          version: latest.version,
          ...(previousVersion ? { previousVersion } : {}),
          ...(backupPath ? { backupPath } : {}),
        };
      } catch (error) {
        return toFailure(error, 'install_failed') as SkillRegistryInstallResponseV1;
      }
    },

    async submit(root, input) {
      if (!isSafeSkillName(input.name)) return failure('invalid_request', 'invalid skill name');
      if (!source.info.canSubmit) return failure('unsupported', 'this machine cannot submit skill changes');
      try {
        const dir = join(root, input.name);
        if (!(await pathExists(join(dir, 'SKILL.md')))) {
          return failure('skill_not_installed', `${input.name} is not installed on this machine`);
        }
        const catalog = await source.fetchCatalog({ fresh: true });
        const latest = catalog.skills.find((skill) => skill.name === input.name);
        if (!latest) return failure('skill_not_in_registry', `${input.name} is not published in the registry`);
        const receipts = await readReceipts(root, source.info.source);
        const receipt = receipts.skills[input.name];
        const baseFiles = receipt?.files ?? latest.files;
        const baseCommit = receipt?.commit ?? catalog.commit;
        const baseVersion = receipt?.version ?? latest.version;

        const localBefore = await hashSkillDirectory(dir);
        const changes = diffFileHashes(baseFiles, localBefore);
        if (changes.edited.length + changes.added.length + changes.deleted.length === 0) {
          return failure('no_local_changes', `${input.name} has no changes to submit`);
        }

        // The proposed version must be newer than both what the user edited and what is published.
        const newer = compareSkillVersions(latest.version, baseVersion) > 0 ? latest.version : baseVersion;
        const version = bumpPatchVersion(newer);
        const skillMdPath = join(dir, 'SKILL.md');
        const skillMd = await readFile(skillMdPath, 'utf8');
        await writeFile(skillMdPath, writeSkillVersion(skillMd, version), 'utf8');

        const localAfter = await hashSkillDirectory(dir);
        const files = await readSkillFiles(dir, localAfter);
        const deletedFiles = Object.keys(baseFiles).filter((path) => !(path in localAfter));
        const who = machine();
        const stamp = now().toISOString().replace(/[-:]/g, '').replace(/\..*$/, '');
        const summaryLine = input.summary.split(/\r?\n/)[0].slice(0, 72);
        const title = `${input.name} ${version}: ${summaryLine}`;
        const body = [
          input.summary,
          '',
          '---',
          `Skill: \`${input.name}\`${latest.domain ? ` (domain: ${latest.domain})` : ''}`,
          `Version: ${baseVersion} → ${version}`,
          `Based on: ${baseCommit}`,
          `Submitted from: ${who.user}@${who.host} via Happier`,
          '',
          `Edited: ${changes.edited.join(', ') || '—'}`,
          `Added: ${changes.added.join(', ') || '—'}`,
          `Deleted: ${changes.deleted.join(', ') || '—'}`,
        ].join('\n');

        const pullRequest = await source.submitChange({
          name: input.name,
          skillPath: latest.path,
          baseCommit,
          files,
          deletedFiles,
          title,
          body,
          branch: `skill-update/${input.name}-${stamp}`,
        });
        receipts.skills[input.name] = {
          version: baseVersion,
          commit: baseCommit,
          files: { ...baseFiles },
          installedAt: receipt?.installedAt ?? now().toISOString(),
          pullRequest: { number: pullRequest.number, url: pullRequest.url, version, submittedAt: now().toISOString() },
        };
        await writeReceipts(root, receipts);
        return { ok: true, name: input.name, version, pullRequest: { ...pullRequest, version } };
      } catch (error) {
        return toFailure(error, 'submit_failed') as SkillRegistrySubmitResponseV1;
      }
    },
  };
}
