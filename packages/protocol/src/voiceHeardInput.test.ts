import { describe, expect, it } from 'vitest';

import {
  buildVoiceHeardInput,
  createVoiceReplyStreamFilter,
  sanitizeVoiceAssistantReply,
} from './voiceHeardInput.js';

function streamThrough(text: string, chunkSize: number): string {
  const filter = createVoiceReplyStreamFilter();
  let out = '';
  for (let i = 0; i < text.length; i += chunkSize) out += filter.push(text.slice(i, i + chunkSize));
  return out + filter.flush();
}

describe('buildVoiceHeardInput', () => {
  it('wraps both transcripts when the phrase transcript adds information', () => {
    expect(
      buildVoiceHeardInput({ full: 'kiểm tra C2 coi tới đâu', phrases: ['Alo 123', 'kiểm tra C2 coi tới đâu'] }),
    ).toEqual({
      agentText: '<heard><full>kiểm tra C2 coi tới đâu</full><phrases>Alo 123 ‖ kiểm tra C2 coi tới đâu</phrases></heard>',
      displayText: 'kiểm tra C2 coi tới đâu',
    });
  });

  it('sends plain text when the phrase transcript matches the full one apart from punctuation and case', () => {
    expect(buildVoiceHeardInput({ full: 'Check C2, please.', phrases: ['check C2', 'please'] })).toEqual({
      agentText: 'Check C2, please.',
      displayText: 'Check C2, please.',
    });
  });

  it('falls back to the phrases when the full transcript is empty or much shorter', () => {
    expect(buildVoiceHeardInput({ full: '', phrases: ['check C2'] }).displayText).toBe('check C2');
    expect(
      buildVoiceHeardInput({ full: 'C2', phrases: ['Thử nghiệm một hai ba', 'check the C2 session progress'] }).displayText,
    ).toBe('Thử nghiệm một hai ba check the C2 session progress');
  });
});

describe('sanitizeVoiceAssistantReply', () => {
  it('extracts and strips the heard_as block', () => {
    expect(sanitizeVoiceAssistantReply('<heard_as>Alo 123.</heard_as>\n\nNghe rõ.')).toEqual({
      text: 'Nghe rõ.',
      heardAs: 'Alo 123.',
    });
  });

  it('drops a leading paragraph that narrates the user in the third person', () => {
    const reply =
      "<heard_as>Ok.</heard_as>\n\nThe user is chatting, so I'll reply briefly. Since they switched, I'll answer in English.\n\nGot it, we can switch to English.";
    expect(sanitizeVoiceAssistantReply(reply).text).toBe('Got it, we can switch to English.');
  });

  it('drops leading narration sentences when there is no paragraph break', () => {
    const reply =
      '<heard_as>Thử với từ trace 700.</heard_as>\n\nThe user is asking me to try "trace 700," but it is unclear. Do you want me to send this to C2?';
    expect(sanitizeVoiceAssistantReply(reply).text).toBe('Do you want me to send this to C2?');
  });

  it('keeps a reply that is only narration rather than going silent, and leaves normal replies alone', () => {
    expect(sanitizeVoiceAssistantReply('The user said hi.').text).toBe('The user said hi.');
    expect(sanitizeVoiceAssistantReply("I'll check C2 now.").text).toBe("I'll check C2 now.");
    expect(sanitizeVoiceAssistantReply('Userland tools are fine.\n\nOk.').text).toBe('Userland tools are fine.\n\nOk.');
  });
});

describe('createVoiceReplyStreamFilter', () => {
  const replies = [
    '<heard_as>Alo 123.</heard_as>\n\nNghe rõ.',
    "<heard_as>Ok.</heard_as>\n\nThe user is chatting, so I'll reply.\n\nGot it, we can switch to English.",
    '<heard_as>Thử.</heard_as>\n\nThe user is asking me. Do you want me to send this to C2?',
    "I'll check C2 now.",
    'Đã gửi cho C2.\n<voice_actions>{"actions":[]}</voice_actions>',
  ];

  it.each([1, 3, 7, 1000])('matches the non-streaming sanitizer for chunk size %i', (chunkSize) => {
    for (const reply of replies) {
      expect(streamThrough(reply, chunkSize).trim()).toBe(sanitizeVoiceAssistantReply(reply).text);
    }
  });

  it('starts emitting a normal reply before the stream ends', () => {
    const filter = createVoiceReplyStreamFilter();
    expect(filter.push('<heard_as>Hi.</heard_as>\n\nĐã gửi ')).toBe('Đã gửi ');
    expect(filter.push('cho C2.')).toBe('cho C2.');
  });
});
