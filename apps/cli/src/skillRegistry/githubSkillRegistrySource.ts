import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { configuration } from '@/configuration';

export type SkillRegistryCatalogSkill = Readonly<{
  name: string;
  domain?: string;
  version: string;
  description?: string;
  /** Repository path of the skill directory. */
  path: string;
  /** Relative file path -> sha256 hex. */
  files: Readonly<Record<string, string>>;
  releaseNotes?: string;
  updatedAt?: string;
}>;

export type SkillRegistryCatalog = Readonly<{
  commit: string;
  generatedAt?: string;
  skills: readonly SkillRegistryCatalogSkill[];
}>;

export type SkillRegistryPullRequest = Readonly<{
  number: number;
  url: string;
  state: 'open' | 'merged' | 'closed';
  title?: string;
}>;

export type SkillRegistrySubmitInput = Readonly<{
  name: string;
  /** Repository path of the skill directory. */
  skillPath: string;
  /** Commit the change is based on. */
  baseCommit: string;
  /** Files of the skill after the change, by relative path. */
  files: ReadonlyMap<string, Buffer>;
  /** Relative paths present at `baseCommit` that the change removes. */
  deletedFiles: readonly string[];
  title: string;
  body: string;
  branch: string;
}>;

export interface SkillRegistrySource {
  readonly info: Readonly<{ source: string; url?: string; canSubmit: boolean }>;
  fetchCatalog(options?: Readonly<{ fresh?: boolean }>): Promise<SkillRegistryCatalog>;
  fetchFile(repoPath: string, commit: string): Promise<Buffer>;
  submitChange(input: SkillRegistrySubmitInput): Promise<SkillRegistryPullRequest>;
  readPullRequest(number: number): Promise<SkillRegistryPullRequest>;
}

export class SkillRegistryError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

export type GitHubSkillRegistryConfig = Readonly<{
  repo: string;
  /** Branch that holds the skills and receives pull requests. */
  branch: string;
  /** Ref whose root holds the published `catalog.json`. */
  catalogRef: string;
  token?: string;
  apiUrl: string;
}>;

const CONFIG_FILE = 'skill-registry.json';

/** Reads `<happier home>/skill-registry.json`; environment variables override the file. */
export async function readSkillRegistryConfig(
  env: NodeJS.ProcessEnv = process.env,
  homeDir: string = configuration.happyHomeDir,
): Promise<GitHubSkillRegistryConfig | null> {
  let file: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(await readFile(join(homeDir, CONFIG_FILE), 'utf8'));
    if (parsed && typeof parsed === 'object') file = parsed as Record<string, unknown>;
  } catch {
    // Missing or unreadable config means the registry is not configured.
  }
  const pick = (envKey: string, key: string): string | undefined => {
    const fromEnv = env[envKey]?.trim();
    if (fromEnv) return fromEnv;
    const value = file[key];
    return typeof value === 'string' && value.trim() ? value.trim() : undefined;
  };
  const repo = pick('HAPPIER_SKILL_REGISTRY_REPO', 'repo');
  if (!repo || !/^[\w.-]+\/[\w.-]+$/.test(repo)) return null;
  return {
    repo,
    branch: pick('HAPPIER_SKILL_REGISTRY_BRANCH', 'branch') ?? 'main',
    catalogRef: pick('HAPPIER_SKILL_REGISTRY_CATALOG_REF', 'catalogRef') ?? 'registry-catalog',
    token: pick('HAPPIER_SKILL_REGISTRY_TOKEN', 'token'),
    apiUrl: (pick('HAPPIER_SKILL_REGISTRY_API_URL', 'apiUrl') ?? 'https://api.github.com').replace(/\/+$/, ''),
  };
}

const GH_CANDIDATES = ['gh', '/opt/homebrew/bin/gh', '/usr/local/bin/gh', 'C:\\Program Files\\GitHub CLI\\gh.exe'];

function runGhAuthToken(command: string): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(command, ['auth', 'token'], { timeout: 10_000, windowsHide: true }, (error, stdout) => {
      const token = String(stdout ?? '').trim();
      resolve(!error && token ? token : null);
    });
  });
}

async function resolveGitHubToken(config: GitHubSkillRegistryConfig): Promise<string | null> {
  if (config.token) return config.token;
  const fromEnv = process.env.GITHUB_TOKEN?.trim() || process.env.GH_TOKEN?.trim();
  if (fromEnv) return fromEnv;
  for (const candidate of GH_CANDIDATES) {
    const token = await runGhAuthToken(candidate);
    if (token) return token;
  }
  return null;
}

const CATALOG_CACHE_MS = 30_000;

type GitHubPull = { number: number; html_url: string; state: string; merged_at?: string | null; title?: string };

function toPullRequest(pull: GitHubPull): SkillRegistryPullRequest {
  return {
    number: pull.number,
    url: pull.html_url,
    state: pull.merged_at ? 'merged' : pull.state === 'open' ? 'open' : 'closed',
    ...(pull.title ? { title: pull.title } : {}),
  };
}

function encodePath(path: string): string {
  return path.split('/').map(encodeURIComponent).join('/');
}

export function createGitHubSkillRegistrySource(
  config: GitHubSkillRegistryConfig,
  deps: Readonly<{ fetch?: typeof fetch; resolveToken?: () => Promise<string | null> }> = {},
): SkillRegistrySource {
  const doFetch = deps.fetch ?? fetch;
  let tokenPromise: Promise<string | null> | null = null;
  let cachedCatalog: { at: number; catalog: SkillRegistryCatalog } | null = null;
  const token = () => (tokenPromise ??= (deps.resolveToken ?? (() => resolveGitHubToken(config)))());

  async function request(
    path: string,
    init: Readonly<{ method?: string; body?: unknown; accept?: string }> = {},
  ): Promise<Response> {
    const auth = await token();
    const response = await doFetch(`${config.apiUrl}/repos/${config.repo}${path}`, {
      method: init.method ?? 'GET',
      headers: {
        Accept: init.accept ?? 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'happier-skill-registry',
        ...(auth ? { Authorization: `Bearer ${auth}` } : {}),
        ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      throw new SkillRegistryError(
        'registry_unavailable',
        `GitHub ${init.method ?? 'GET'} ${path} failed: ${response.status} ${detail.slice(0, 300)}`,
      );
    }
    return response;
  }

  async function json<T>(path: string, init?: Parameters<typeof request>[1]): Promise<T> {
    return (await (await request(path, init)).json()) as T;
  }

  return {
    info: { source: config.repo, url: `https://github.com/${config.repo}`, canSubmit: true },

    async fetchCatalog(options) {
      if (!options?.fresh && cachedCatalog && Date.now() - cachedCatalog.at < CATALOG_CACHE_MS) {
        return cachedCatalog.catalog;
      }
      const response = await request(
        `/contents/catalog.json?ref=${encodeURIComponent(config.catalogRef)}`,
        { accept: 'application/vnd.github.raw' },
      );
      const raw = (await response.json()) as { commit?: unknown; generatedAt?: unknown; skills?: unknown };
      if (typeof raw.commit !== 'string' || !Array.isArray(raw.skills)) {
        throw new SkillRegistryError('registry_unavailable', 'catalog.json is malformed');
      }
      const catalog: SkillRegistryCatalog = {
        commit: raw.commit,
        ...(typeof raw.generatedAt === 'string' ? { generatedAt: raw.generatedAt } : {}),
        skills: (raw.skills as SkillRegistryCatalogSkill[]).filter((skill) => (
          skill && typeof skill.name === 'string' && typeof skill.version === 'string'
          && typeof skill.path === 'string' && skill.files && typeof skill.files === 'object'
        )),
      };
      cachedCatalog = { at: Date.now(), catalog };
      return catalog;
    },

    async fetchFile(repoPath, commit) {
      const response = await request(
        `/contents/${encodePath(repoPath)}?ref=${encodeURIComponent(commit)}`,
        { accept: 'application/vnd.github.raw' },
      );
      return Buffer.from(await response.arrayBuffer());
    },

    async submitChange(input) {
      const baseCommit = await json<{ tree: { sha: string } }>(`/git/commits/${input.baseCommit}`);
      const tree: Array<{ path: string; mode: '100644'; type: 'blob'; sha: string | null }> = [];
      for (const [relativePath, content] of input.files) {
        const blob = await json<{ sha: string }>('/git/blobs', {
          method: 'POST',
          body: { content: content.toString('base64'), encoding: 'base64' },
        });
        tree.push({ path: `${input.skillPath}/${relativePath}`, mode: '100644', type: 'blob', sha: blob.sha });
      }
      for (const relativePath of input.deletedFiles) {
        tree.push({ path: `${input.skillPath}/${relativePath}`, mode: '100644', type: 'blob', sha: null });
      }
      const newTree = await json<{ sha: string }>('/git/trees', {
        method: 'POST',
        body: { base_tree: baseCommit.tree.sha, tree },
      });
      const commit = await json<{ sha: string }>('/git/commits', {
        method: 'POST',
        body: { message: input.title, tree: newTree.sha, parents: [input.baseCommit] },
      });
      await json('/git/refs', { method: 'POST', body: { ref: `refs/heads/${input.branch}`, sha: commit.sha } });
      const pull = await json<GitHubPull>('/pulls', {
        method: 'POST',
        body: { title: input.title, head: input.branch, base: config.branch, body: input.body },
      });
      return toPullRequest(pull);
    },

    async readPullRequest(number) {
      return toPullRequest(await json<GitHubPull>(`/pulls/${number}`));
    },
  };
}
