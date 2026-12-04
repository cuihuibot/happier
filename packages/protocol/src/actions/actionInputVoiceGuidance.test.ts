import { describe, expect, it } from 'vitest';

import { getActionInputFieldVoiceNotes, getActionVoiceWorkflowNotes } from './actionInputVoiceGuidance.js';

describe('actionInputVoiceGuidance', () => {
  it('uses backendTargetKeys in backend-selection guidance', () => {
    const fieldNotes = getActionInputFieldVoiceNotes(
      { id: 'subagents.plan.start' },
      { path: 'backendTargetKeys', optionsSourceId: 'execution.backends.enabled' } as any,
    ).join(' ');
    const workflowNotes = getActionVoiceWorkflowNotes('subagents.plan.start').join(' ');

    expect(fieldNotes).toContain('backendTargetKeys');
    expect(fieldNotes).toContain('provider/backend targets');
    expect(fieldNotes).toContain('not as parallelism capacity');
    expect(fieldNotes).not.toContain('backendIds');
    expect(workflowNotes).toContain('backendTargetKeys');
    expect(workflowNotes).toContain('provider/backend targets');
    expect(workflowNotes).not.toContain('backendIds');
  });

  it('prefers transcript access over activity for transcript-reading prompts', () => {
    const workflowNotes = getActionVoiceWorkflowNotes('session.activity.get').join(' ');
    const recentNotes = getActionVoiceWorkflowNotes('session.messages.recent.get').join(' ');
    const transcriptFieldNotes = getActionInputFieldVoiceNotes(
      { id: 'session.transcript.get' },
      { path: 'sessionId', title: 'Session id', widget: 'text' } as any,
    ).join(' ');

    expect(workflowNotes).toContain('Use getSessionTranscript only when the user asks what was said');
    expect(recentNotes).toContain('Use getSessionTranscript');
    expect(transcriptFieldNotes).toContain('Use listSessions');
  });

  it('routes status questions from getSessionActivity to getSessionBrief', () => {
    const activityNotes = getActionVoiceWorkflowNotes('session.activity.get').join(' ');
    const briefNotes = getActionVoiceWorkflowNotes('session.brief.get').join(' ');
    const attentionNotes = getActionVoiceWorkflowNotes('session.attention.list').join(' ');

    expect(activityNotes).toContain('call getSessionBrief instead');
    expect(activityNotes).toContain('low-level runtime flag check');
    expect(briefNotes).toContain('Pass sessionTitle when the user named a session');
    expect(briefNotes).toContain("Say the brief's spoken field");
    expect(attentionNotes).toContain('what needs me');
    expect(attentionNotes).toContain('name at most three sessions');
  });

  it('tells voice to use the full latest message and options before reading the transcript', () => {
    const briefNotes = getActionVoiceWorkflowNotes('session.brief.get').join(' ');
    const transcriptNotes = getActionVoiceWorkflowNotes('session.transcript.get').join(' ');

    expect(briefNotes).toContain('latestMessage');
    expect(briefNotes).toContain('recommend');
    expect(briefNotes).toContain('a few words on each other option');
    expect(briefNotes).toContain('do not read the full reasons');
    expect(transcriptNotes).toContain('whole transcript');
    expect(transcriptNotes).toContain('nextCursor');
  });
});
