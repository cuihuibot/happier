import { describe, expect, it, vi } from 'vitest';

import { getStorage, registerLocalVoiceEngineHarnessHooks } from './localVoiceEngine.testHarness';

const NOW = Date.now();
const LONG_REPLY = [
  `I pressed Always Load on two machines. ${'Every detail of the test run matters here. '.repeat(8)}`,
  '',
  '- Start now: finishes today, but opens AutoCAD on their machine.',
  '- Wait: nothing starts until its user opens AutoCAD.',
  '',
  '<options>',
  ...Array.from({ length: 12 }, (_, index) => `<option>Choice ${index + 1} with a deliberately long label that keeps going past the old limit</option>`),
  '</options>',
].join('\n');

async function seedSession() {
  const storage = await getStorage();
  const messages = [
    { id: 'u1', seq: 1, kind: 'user-text', localId: null, createdAt: NOW - 60_000, text: 'Run the tests' },
    ...Array.from({ length: 12 }, (_, index) => ({
      id: `m${index}`,
      seq: index + 2,
      kind: 'user-text',
      localId: null,
      createdAt: NOW - 50_000 + index,
      text: `Earlier message ${index} ${'with plenty of transcript detail '.repeat(8)}`,
    })),
    { id: 'a1', seq: 20, kind: 'agent-text', localId: null, createdAt: NOW - 1_000, text: LONG_REPLY },
  ];
  storage.__setState({
    settings: {
      ...storage.getState().settings,
      voice: {
        ...storage.getState().settings.voice,
        privacy: { ...storage.getState().settings.voice.privacy, shareRecentMessages: true, shareFilePaths: true },
      },
    },
    sessions: {
      s1: { id: 's1', seq: 20, active: true, metadata: { path: '/repo/autocad', host: 'mac', summary: { text: 'AutoCAD tests' } }, latestTurnStatus: 'completed', presence: 'online' },
    },
    sessionMessages: {
      s1: {
        messageIdsOldestFirst: messages.map((message) => message.id),
        messagesById: Object.fromEntries(messages.map((message) => [message.id, message])),
        isLoaded: true,
      },
    },
  });
}

async function followUpFor(action: Readonly<{ t: string; args: Record<string, unknown> }>) {
  await seedSession();
  const sendTurn = vi
    .fn()
    .mockResolvedValueOnce({ assistantText: `<voice_actions>${JSON.stringify({ actions: [action] })}</voice_actions>`, actions: [] })
    .mockResolvedValueOnce({ assistantText: 'Done.', actions: [] });
  const { runVoiceAgentTurnWithTools } = await import('./runVoiceAgentTurnWithTools');
  await runVoiceAgentTurnWithTools({
    sessionId: 'voice-hidden-s1',
    userText: 'check it',
    durableLocalId: `full-content-${action.t}`,
    voiceAgentSessions: { sendTurn },
  });
  const followUp = String(sendTurn.mock.calls[1]?.[1] ?? '');
  return JSON.parse(followUp.split('VOICE_TOOL_RESULTS_JSON:\n')[1]!.split('\nVOICE_TOOL_RESULT_INSTRUCTIONS')[0]!);
}

describe('runVoiceAgentTurnWithTools full session content', () => {
  registerLocalVoiceEngineHarnessHooks();

  it('passes the whole latest message and every option from a session brief to the voice agent', async () => {
    const payload = await followUpFor({ t: 'getSessionBrief', args: { sessionId: 's1' } });
    const brief = payload.toolResults[0].result;

    expect(brief.ok).toBe(true);
    expect(brief.latestMessage.text).toContain('Every detail of the test run matters here.');
    expect(brief.latestMessage.text).toContain('Wait: nothing starts until its user opens AutoCAD.');
    expect(brief.options).toHaveLength(12);
    expect(brief.options[11].label).toBe('Choice 12 with a deliberately long label that keeps going past the old limit');
  });

  it('passes every requested transcript message in full to the voice agent', async () => {
    const payload = await followUpFor({ t: 'getSessionTranscript', args: { sessionId: 's1', limit: 14 } });
    const transcript = payload.toolResults[0].result;

    expect(transcript.ok).toBe(true);
    expect(transcript.items).toHaveLength(14);
    expect(transcript.items.at(-1).text).toContain('Wait: nothing starts until its user opens AutoCAD.');
  });
});
