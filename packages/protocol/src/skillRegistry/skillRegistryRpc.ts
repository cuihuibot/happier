import { z } from 'zod';

import { lazySchema } from '../lazySchema.js';

/**
 * Skill registry: compares the skills a session's agent loads on its machine with the versions
 * published in the team's skill registry, installs registry versions on that machine, and
 * submits local edits back to the registry for review.
 *
 * These are daemon RPCs addressed to the machine that runs the session, so an update always
 * applies where the session runs.
 */

export const SkillRegistryEntryStateV1Schema = lazySchema(() => z.enum([
  /** Installed files equal the latest registry version. */
  'up_to_date',
  /** Installed from the registry, unchanged locally, and a newer version is published. */
  'update_available',
  /** Installed from the registry and edited on this machine since. */
  'modified',
  /** Installed, also published in the registry, but not installed from it and its files differ. */
  'unmanaged',
  /** Published in the registry but not installed on this machine. */
  'not_installed',
  /** Installed on this machine only; the registry has no skill with this name. */
  'local_only',
]));
export type SkillRegistryEntryStateV1 = z.infer<typeof SkillRegistryEntryStateV1Schema>;

export const SkillRegistryPullRequestV1Schema = lazySchema(() => z.object({
  number: z.number().int().positive(),
  url: z.string().min(1),
  state: z.enum(['open', 'merged', 'closed']),
  title: z.string().optional(),
  version: z.string().optional(),
}).passthrough());
export type SkillRegistryPullRequestV1 = z.infer<typeof SkillRegistryPullRequestV1Schema>;

export const SkillRegistryLocalChangesV1Schema = lazySchema(() => z.object({
  edited: z.array(z.string()).default([]),
  added: z.array(z.string()).default([]),
  deleted: z.array(z.string()).default([]),
}).passthrough());
export type SkillRegistryLocalChangesV1 = z.infer<typeof SkillRegistryLocalChangesV1Schema>;

export const SkillRegistryEntryV1Schema = lazySchema(() => z.object({
  name: z.string().min(1),
  state: z.union([SkillRegistryEntryStateV1Schema, z.string().min(1)]),
  domain: z.string().min(1).optional(),
  description: z.string().optional(),
  installedVersion: z.string().min(1).optional(),
  latestVersion: z.string().min(1).optional(),
  /** True when the registry publishes a version newer than the installed one. */
  updateAvailable: z.boolean().optional(),
  releaseNotes: z.string().optional(),
  releasedAt: z.string().optional(),
  /** Installed `SKILL.md` on the session's machine. */
  path: z.string().min(1).optional(),
  localChanges: SkillRegistryLocalChangesV1Schema.optional(),
  pullRequest: SkillRegistryPullRequestV1Schema.optional(),
}).passthrough());
export type SkillRegistryEntryV1 = z.infer<typeof SkillRegistryEntryV1Schema>;

export const SkillRegistryInfoV1Schema = lazySchema(() => z.object({
  /** Human-readable registry location, for example `owner/repo`. */
  source: z.string().min(1),
  url: z.string().optional(),
  commit: z.string().optional(),
  fetchedAt: z.string().optional(),
  /** False when this machine cannot submit changes for review. */
  canSubmit: z.boolean().optional(),
}).passthrough());
export type SkillRegistryInfoV1 = z.infer<typeof SkillRegistryInfoV1Schema>;

export const SkillRegistryErrorCodeV1Schema = lazySchema(() => z.enum([
  'invalid_request',
  'unsupported',
  'registry_not_configured',
  'registry_unavailable',
  'skills_root_unknown',
  'skill_not_in_registry',
  'skill_not_installed',
  'local_changes',
  'no_local_changes',
  'integrity_failed',
  'install_failed',
  'submit_failed',
]));
export type SkillRegistryErrorCodeV1 = z.infer<typeof SkillRegistryErrorCodeV1Schema>;

const SkillRegistryFailureV1Schema = lazySchema(() => z.object({
  ok: z.literal(false),
  errorCode: z.union([SkillRegistryErrorCodeV1Schema, z.string().min(1)]),
  error: z.string().min(1).optional(),
}).passthrough());

const skillRegistrySessionTargetV1Shape = () => ({
  sessionId: z.string().trim().min(1),
  cwd: z.string().min(1).optional(),
});

export const SkillRegistryStatusRequestV1Schema = lazySchema(() => z.object({
  ...skillRegistrySessionTargetV1Shape(),
}).passthrough());
export type SkillRegistryStatusRequestV1 = z.infer<typeof SkillRegistryStatusRequestV1Schema>;

export const SkillRegistryStatusResponseV1Schema = lazySchema(() => z.union([
  z.object({
    ok: z.literal(true),
    registry: SkillRegistryInfoV1Schema,
    /** Directory on the session's machine that registry skills install into. */
    skillsRoot: z.string().min(1).optional(),
    skills: z.array(SkillRegistryEntryV1Schema).default([]),
  }).passthrough(),
  SkillRegistryFailureV1Schema,
]));
export type SkillRegistryStatusResponseV1 = z.infer<typeof SkillRegistryStatusResponseV1Schema>;

export const SkillRegistryInstallRequestV1Schema = lazySchema(() => z.object({
  ...skillRegistrySessionTargetV1Shape(),
  name: z.string().trim().min(1),
  /** Required to replace a skill that was edited on this machine. */
  overwriteLocalChanges: z.boolean().optional(),
}).passthrough());
export type SkillRegistryInstallRequestV1 = z.infer<typeof SkillRegistryInstallRequestV1Schema>;

export const SkillRegistryInstallResponseV1Schema = lazySchema(() => z.union([
  z.object({
    ok: z.literal(true),
    name: z.string().min(1),
    version: z.string().min(1),
    previousVersion: z.string().optional(),
    /** Where the replaced copy was kept, when one existed. */
    backupPath: z.string().optional(),
  }).passthrough(),
  SkillRegistryFailureV1Schema,
]));
export type SkillRegistryInstallResponseV1 = z.infer<typeof SkillRegistryInstallResponseV1Schema>;

export const SkillRegistrySubmitRequestV1Schema = lazySchema(() => z.object({
  ...skillRegistrySessionTargetV1Shape(),
  name: z.string().trim().min(1),
  /** What changed and why, shown to the domain reviewer. */
  summary: z.string().trim().min(1).max(4000),
}).passthrough());
export type SkillRegistrySubmitRequestV1 = z.infer<typeof SkillRegistrySubmitRequestV1Schema>;

export const SkillRegistrySubmitResponseV1Schema = lazySchema(() => z.union([
  z.object({
    ok: z.literal(true),
    name: z.string().min(1),
    version: z.string().min(1),
    pullRequest: SkillRegistryPullRequestV1Schema,
  }).passthrough(),
  SkillRegistryFailureV1Schema,
]));
export type SkillRegistrySubmitResponseV1 = z.infer<typeof SkillRegistrySubmitResponseV1Schema>;
