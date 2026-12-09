/**
 * Reads and writes a skill's version, kept in the `SKILL.md` frontmatter as
 *
 * ```yaml
 * metadata:
 *   version: "1.2.3"
 * ```
 *
 * The parser is deliberately small: it only understands the block-mapping form above, plus a
 * legacy top-level `version:` line, which it reads but never writes.
 */

const FRONTMATTER = /^(\uFEFF?---\r?\n)([\s\S]*?)(\r?\n---)(\r?\n|$)/;
const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/;

function unquote(value: string): string {
  const trimmed = value.trim().replace(/\s+#.*$/, '');
  const quoted = /^(["'])(.*)\1$/.exec(trimmed);
  return (quoted ? quoted[2] : trimmed).trim();
}

export function readSkillVersion(content: string): string | null {
  const match = FRONTMATTER.exec(content);
  if (!match) return null;
  const lines = match[2].split(/\r?\n/);
  let inMetadata = false;
  let legacy: string | null = null;
  for (const line of lines) {
    if (/^metadata:\s*$/.test(line)) {
      inMetadata = true;
      continue;
    }
    if (inMetadata) {
      const nested = /^\s+version:\s*(.+)$/.exec(line);
      if (nested) {
        const value = unquote(nested[1]);
        if (value) return value;
      }
      if (/^\S/.test(line)) inMetadata = false;
    }
    if (!inMetadata) {
      const topLevel = /^version:\s*(.+)$/.exec(line);
      if (topLevel && SEMVER.test(unquote(topLevel[1]))) legacy = unquote(topLevel[1]);
    }
  }
  return legacy;
}

/** Returns `content` with `metadata.version` set, adding the frontmatter keys when missing. */
export function writeSkillVersion(content: string, version: string): string {
  const match = FRONTMATTER.exec(content);
  const newline = content.includes('\r\n') ? '\r\n' : '\n';
  const versionLine = `  version: "${version}"`;
  if (!match) {
    return `---${newline}metadata:${newline}${versionLine}${newline}---${newline}${content}`;
  }
  const lines = match[2].split(/\r?\n/);
  const metadataIndex = lines.findIndex((line) => /^metadata:\s*$/.test(line));
  if (metadataIndex < 0) {
    lines.push('metadata:', versionLine);
  } else {
    let end = metadataIndex + 1;
    while (end < lines.length && (/^\s/.test(lines[end]) || lines[end].trim() === '')) end += 1;
    const versionIndex = lines.slice(metadataIndex + 1, end).findIndex((line) => /^\s+version:/.test(line));
    if (versionIndex >= 0) lines[metadataIndex + 1 + versionIndex] = versionLine;
    else lines.splice(metadataIndex + 1, 0, versionLine);
  }
  return `${match[1]}${lines.join(newline)}${match[3]}${match[4]}${content.slice(match[0].length)}`;
}

/** Orders `a` against `b`; versions that are not semver sort before every semver version. */
export function compareSkillVersions(a: string | null | undefined, b: string | null | undefined): number {
  const pa = a ? SEMVER.exec(a.trim()) : null;
  const pb = b ? SEMVER.exec(b.trim()) : null;
  if (!pa && !pb) return 0;
  if (!pa) return -1;
  if (!pb) return 1;
  for (let i = 1; i <= 3; i += 1) {
    const diff = Number(pa[i]) - Number(pb[i]);
    if (diff !== 0) return diff < 0 ? -1 : 1;
  }
  return 0;
}

export function bumpPatchVersion(version: string | null | undefined): string {
  const parsed = version ? SEMVER.exec(version.trim()) : null;
  if (!parsed) return '1.0.0';
  return `${parsed[1]}.${parsed[2]}.${Number(parsed[3]) + 1}`;
}
