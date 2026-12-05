import { describe, expect, it, vi } from 'vitest';

import { registerLocalVoiceEngineHarnessHooks } from './localVoiceEngine.testHarness';

describe('runVoiceAgentTurnWithTools invalid action blocks', () => {
  registerLocalVoiceEngineHarnessHooks();

  it('asks the agent to re-emit an unparseable action block instead of passing on its success claim', async () => {
    const sendTurn = vi
      .fn()
      .mockResolvedValueOnce({
        assistantText: 'Gửi summary vào session rồi.\n<voice_actions>\n{actions: [}\n</voice_actions>',
        actions: [],
      })
      .mockResolvedValueOnce({ assistantText: 'Em chưa gửi được, anh nói lại giúp em nhé.', actions: [] });
    const { runVoiceAgentTurnWithTools } = await import('./runVoiceAgentTurnWithTools');

    const result = await runVoiceAgentTurnWithTools({
      sessionId: 'voice-hidden-s1',
      userText: 'gửi những vấn đề này vào session',
      durableLocalId: 'invalid-actions-test-1',
      voiceAgentSessions: { sendTurn },
    });

    expect(sendTurn).toHaveBeenCalledTimes(2);
    expect(sendTurn.mock.calls[1][1]).toContain('VOICE_ACTIONS_PARSE_ERROR');
    expect(result.assistantTurns).toEqual(['Em đang thử lại thao tác đó.', 'Em chưa gửi được, anh nói lại giúp em nhé.']);
  });

  it('names a rejected action instead of calling well-formed JSON invalid', async () => {
    const sendTurn = vi
      .fn()
      .mockResolvedValueOnce({
        assistantText: 'Checking.\n<voice_actions>{"actions":[{"t":"frobnicate","args":{}}]}</voice_actions>',
        actions: [],
      })
      .mockResolvedValueOnce({ assistantText: 'I cannot do that one.', actions: [] });
    const { runVoiceAgentTurnWithTools } = await import('./runVoiceAgentTurnWithTools');

    await runVoiceAgentTurnWithTools({
      sessionId: 'voice-hidden-s1',
      userText: 'do the thing',
      durableLocalId: 'invalid-actions-test-2',
      voiceAgentSessions: { sendTurn },
    });

    const followUp = String(sendTurn.mock.calls[1][1]);
    expect(followUp).toContain('VOICE_ACTIONS_REJECTED');
    expect(followUp).toContain('frobnicate');
    expect(followUp).not.toContain('not valid JSON');
  });
});

