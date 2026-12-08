import { beforeEach, describe, expect, it, vi } from 'vitest';

let state: any;
let latestBindingConversationSessionId: string | null = null;

vi.mock('@/sync/domains/state/storage', () => ({ storage: { getState: () => state } }));
vi.mock('@/sync/ops/sessionExecutionRuns', () => ({ sessionExecutionRunStop: vi.fn() }));
vi.mock('@/sync/domains/session/control/effectiveRuntimeControlSurface', () => ({ supportsEffectiveLocalControlForSession: () => true }));
vi.mock('@/sync/store/domains/machines/resolveMachinesForActiveServerFromState', () => ({
  resolveMachineForActiveServerFromState: (s: any, id: string) => s?.machines?.[id] ?? null,
}));
vi.mock('@/utils/sessions/machineUtils', () => ({ isMachineOnline: (m: any) => m?.active === true }));
vi.mock('@/voice/sessionBinding/voiceConversationSession', () => ({
  findReusableVoiceConversationRuntimeSessionId: () => null,
  findVoiceConversationSessionId: () => null,
}));
vi.mock('@/voice/sessionBinding/resolveVoiceSessionBinding', () => ({
  resolveLatestVoiceSessionBinding: () => (latestBindingConversationSessionId ? { conversationSessionId: latestBindingConversationSessionId } : null),
  resolveVoiceSessionBindingByControlSessionId: () => null,
  resolveVoiceSessionBindingByConversationSessionId: () => null,
}));
vi.mock('@/voice/persistence/voiceAgentRunMetadata', () => ({
  clearVoiceAgentRunMetadataFromSession: vi.fn(),
  readVoiceAgentRunMetadataFromSession: () => null,
  writeVoiceAgentRunMetadataToSession: vi.fn(),
}));

function agentSettings(agent: Record<string, unknown>) {
  return { voice: { adapters: { local_conversation: { agent } } } };
}

describe('resolvePersistedDaemonConversationSessionId', () => {
  beforeEach(() => {
    vi.resetModules();
    latestBindingConversationSessionId = 'conv-arch01';
    state = {
      settings: agentSettings({ machineTargetMode: 'auto', autoTargetMachineId: 'mac' }),
      machines: { mac: { id: 'mac', active: true }, arch01: { id: 'arch01', active: true } },
      sessions: { 'conv-arch01': { id: 'conv-arch01', active: true, metadata: { machineId: 'arch01' } } },
    };
  });

  it('does not reuse a global voice conversation that lives on another machine than the voice machine', async () => {
    const { resolvePersistedDaemonConversationSessionId } = await import('./voiceAgentRunState');
    expect(resolvePersistedDaemonConversationSessionId()).toBeNull();
  });

  it('does not reuse a conversation whose machine is unknown while a voice machine is configured', async () => {
    state.sessions['conv-arch01'] = { id: 'conv-arch01', active: true, metadata: null };
    const { resolvePersistedDaemonConversationSessionId } = await import('./voiceAgentRunState');
    expect(resolvePersistedDaemonConversationSessionId()).toBeNull();
  });

  it('reads the machine from the session list row when the session metadata is not loaded', async () => {
    state.sessions['conv-mac'] = { id: 'conv-mac', active: true, metadata: null };
    state.sessionListRenderables = { 'conv-mac': { id: 'conv-mac', machineId: 'mac' } };
    latestBindingConversationSessionId = 'conv-mac';
    const { resolvePersistedDaemonConversationSessionId } = await import('./voiceAgentRunState');
    expect(resolvePersistedDaemonConversationSessionId()).toBe('conv-mac');
  });

  it('reuses a conversation on the voice machine', async () => {
    state.sessions['conv-mac'] = { id: 'conv-mac', active: true, metadata: { machineId: 'mac' } };
    latestBindingConversationSessionId = 'conv-mac';
    const { resolvePersistedDaemonConversationSessionId } = await import('./voiceAgentRunState');
    expect(resolvePersistedDaemonConversationSessionId()).toBe('conv-mac');
  });

  it('honours the fixed voice machine', async () => {
    state.settings = agentSettings({ machineTargetMode: 'fixed', machineTargetId: 'arch01' });
    const { resolvePersistedDaemonConversationSessionId } = await import('./voiceAgentRunState');
    expect(resolvePersistedDaemonConversationSessionId()).toBe('conv-arch01');
  });
});
