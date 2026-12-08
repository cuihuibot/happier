import type { SessionCatalogControlAdapter } from '@/session/catalogControls/sessionCatalogControlTypes';
import { createClaudeSessionSkillCatalog } from '../skills/claudeSessionSkillCatalog';

const missingCwd = 'session_catalog_control_cwd_unknown';

/**
 * Inactive Claude sessions are probed from this machine with the daemon's environment and Claude's
 * default setting sources; the session-scoped runtime controls cover live sessions.
 */
export function createClaudeCatalogControlAdapter(
  catalog = createClaudeSessionSkillCatalog(),
): SessionCatalogControlAdapter {
  return {
    listSkills: async ({ cwd }) => cwd
      ? await catalog.list({ cwd })
      : { unsupported: true, skills: [], diagnostic: missingCwd },
    readSkill: async ({ cwd, path }) => cwd
      ? await catalog.read({ cwd, path })
      : { ok: false, errorCode: 'unsupported', error: missingCwd },
  };
}

export const claudeCatalogControlAdapter = createClaudeCatalogControlAdapter();
