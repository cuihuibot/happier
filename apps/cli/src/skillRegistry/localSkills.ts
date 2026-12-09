import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';

const IGNORED_NAMES = new Set(['.DS_Store']);
const MAX_SKILL_FILES = 500;

export const RECEIPT_FILE = '.happier-skill-registry.json';
export const BACKUP_DIR = '.happier-skill-backups';

export type SkillFileHashes = Record<string, string>;

export function sha256(content: Buffer | string): string {
  return createHash('sha256').update(content).digest('hex');
}

/** True for a skill name that is safe to use as a single directory name. */
export function isSafeSkillName(name: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(name) && !name.includes('..');
}

/** True for a relative path inside a skill directory: no absolute, empty, `.` or `..` segments. */
export function isSafeRelativePath(path: string): boolean {
  if (!path || path.startsWith('/') || path.includes('\\') || /^[A-Za-z]:/.test(path)) return false;
  return path.split('/').every((segment) => segment.length > 0 && segment !== '.' && segment !== '..');
}

export async function pathExists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

/** Hashes every file of a skill directory, keyed by `/`-separated relative path. */
export async function hashSkillDirectory(dir: string): Promise<SkillFileHashes> {
  const hashes: SkillFileHashes = {};
  let count = 0;
  async function walk(current: string): Promise<void> {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      if (IGNORED_NAMES.has(entry.name)) continue;
      const absolute = join(current, entry.name);
      // Follow symlinks the way the agent does when it loads the skill.
      const info = entry.isSymbolicLink() ? await stat(absolute) : entry;
      if (info.isDirectory()) {
        await walk(absolute);
      } else if (info.isFile()) {
        count += 1;
        if (count > MAX_SKILL_FILES) throw new Error(`skill has more than ${MAX_SKILL_FILES} files`);
        hashes[relative(dir, absolute).split(sep).join('/')] = sha256(await readFile(absolute));
      }
    }
  }
  await walk(dir);
  return hashes;
}

export function diffFileHashes(
  base: Readonly<SkillFileHashes>,
  current: Readonly<SkillFileHashes>,
): { edited: string[]; added: string[]; deleted: string[] } {
  const edited: string[] = [];
  const added: string[] = [];
  const deleted: string[] = [];
  for (const [path, hash] of Object.entries(current)) {
    if (!(path in base)) added.push(path);
    else if (base[path] !== hash) edited.push(path);
  }
  for (const path of Object.keys(base)) if (!(path in current)) deleted.push(path);
  return { edited: edited.sort(), added: added.sort(), deleted: deleted.sort() };
}

export function sameFileHashes(a: Readonly<SkillFileHashes>, b: Readonly<SkillFileHashes>): boolean {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key]);
}

/** Lists skill directories (immediate children holding a `SKILL.md`) under a skills root. */
export async function listInstalledSkills(root: string): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch {
    return [];
  }
  const names: string[] = [];
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    if (await pathExists(join(root, entry.name, 'SKILL.md'))) names.push(entry.name);
  }
  return names.sort();
}

export type SkillInstallReceipt = {
  version: string;
  commit: string;
  files: SkillFileHashes;
  installedAt: string;
  pullRequest?: { number: number; url: string; version: string; submittedAt: string };
};

export type SkillReceiptFile = {
  schemaVersion: 1;
  registry: string;
  skills: Record<string, SkillInstallReceipt>;
};

export async function readReceipts(root: string, registry: string): Promise<SkillReceiptFile> {
  try {
    const parsed = JSON.parse(await readFile(join(root, RECEIPT_FILE), 'utf8')) as SkillReceiptFile;
    if (parsed && parsed.schemaVersion === 1 && parsed.registry === registry && parsed.skills) return parsed;
  } catch {
    // Missing or unreadable receipts mean nothing was installed from this registry yet.
  }
  return { schemaVersion: 1, registry, skills: {} };
}

export async function writeReceipts(root: string, receipts: SkillReceiptFile): Promise<void> {
  const target = join(root, RECEIPT_FILE);
  const temp = `${target}.${process.pid}.tmp`;
  await writeFile(temp, `${JSON.stringify(receipts, null, 2)}\n`, 'utf8');
  await rename(temp, target);
}

/**
 * Replaces `<root>/<name>` with `files`, keeping the previous copy under the backup directory.
 * The new copy is fully written before the swap, and the old one is restored if the swap fails.
 */
export async function replaceSkillDirectory(params: Readonly<{
  root: string;
  name: string;
  files: ReadonlyMap<string, Buffer>;
  now?: Date;
}>): Promise<{ backupPath?: string }> {
  const stamp = (params.now ?? new Date()).toISOString().replace(/[:.]/g, '-');
  const target = join(params.root, params.name);
  const staging = join(params.root, `.${params.name}.staging-${stamp}`);
  await rm(staging, { recursive: true, force: true });
  try {
    for (const [relativePath, content] of params.files) {
      if (!isSafeRelativePath(relativePath)) throw new Error(`unsafe path ${relativePath}`);
      const destination = join(staging, ...relativePath.split('/'));
      await mkdir(dirname(destination), { recursive: true });
      await writeFile(destination, content);
    }
  } catch (error) {
    await rm(staging, { recursive: true, force: true });
    throw error;
  }

  let backupPath: string | undefined;
  if (await pathExists(target)) {
    await mkdir(join(params.root, BACKUP_DIR), { recursive: true });
    backupPath = join(params.root, BACKUP_DIR, `${params.name}-${stamp}`);
    await rename(target, backupPath);
  }
  try {
    await rename(staging, target);
  } catch (error) {
    if (backupPath) await rename(backupPath, target).catch(() => undefined);
    await rm(staging, { recursive: true, force: true });
    throw error;
  }
  return backupPath ? { backupPath } : {};
}
