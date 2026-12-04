import { describe, expect, it, vi } from 'vitest';

import { registerLocalVoiceEngineHarnessHooks } from './localVoiceEngine.testHarness';

describe('runVoiceAgentTurnWithTools dual-transcript input', () => {
  registerLocalVoiceEngineHarnessHooks();

  it('sends the agent text to the model while persisting the clean display text', async () => {
    const sendTurn = vi.fn().mockResolvedValueOnce({
      assistantText: '<heard_as>Alo 123, coi C2 tới đâu.</heard_as>\n\nThe user wants a status.\n\nĐể em xem.',
      actions: [],
    });
    const { runVoiceAgentTurnWithTools } = await import('./runVoiceAgentTurnWithTools');
    const agentUserText = '<heard><full>coi C2 tới đâu</full><phrases>Alo 123 ‖ coi C2 tới đâu</phrases></heard>';

    const result = await runVoiceAgentTurnWithTools({
      sessionId: 'voice-hidden-s1',
      userText: 'coi C2 tới đâu',
      agentUserText,
      durableLocalId: 'dual-transcript-1',
      voiceAgentSessions: { sendTurn },
    });

    expect(sendTurn.mock.calls[0][1]).toBe(agentUserText);
    expect(sendTurn.mock.calls[0][2]).toMatchObject({ displayUserText: 'coi C2 tới đâu' });
    expect(result.assistantTurns).toEqual(['Để em xem.']);
  });
});
