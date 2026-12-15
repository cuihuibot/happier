import type { PrimaryTurnStatusV1 } from '@happier-dev/protocol';

import { parseMarkdownBlock } from '@/components/markdown/parseMarkdownBlock';
import type { SessionWorkStateSnapshot } from '@/components/sessions/workState/sessionWorkStateTypes';
import type { Message, ToolCallMessage } from '@/sync/domains/messages/messageTypes';
import { redactVoicePathLikeString } from '@/voice/shared/redactVoicePathLikeData';

export type SessionBriefState = 'needs_you' | 'error' | 'done_unreviewed' | 'working' | 'idle';

export type SessionBriefPendingRequest = Readonly<{
  id: string;
  tool: string;
  arguments: unknown;
}>;

export type SessionBriefPermission = Readonly<{ tool: string; target: string; requestId: string }>;

export type SessionBriefProgress = Readonly<{ done: number; total: number; current: string | null }>;

export type SessionBriefOption = Readonly<{ label: string; description: string | null }>;

export type SessionBriefLatestMessage = Readonly<{
  role: 'user' | 'assistant';
  /** Full message text without its interactive options block, so reasons and details stay available. */
  text: string;
  createdAt: number;
}>;

export type SessionBrief = Readonly<{
  ok: true;
  sessionId: string;
  title: string;
  project: string | null;
  state: SessionBriefState;
  stateAgeSeconds: number | null;
  task: string | null;
  lastUserRequest: string | null;
  lastResult: string | null;
  progress: SessionBriefProgress | null;
  pendingQuestion: string | null;
  /** Choices the session is waiting on, from its latest reply or a pending question request. */
  options: readonly SessionBriefOption[];
  latestMessage: SessionBriefLatestMessage | null;
  pendingPermission: SessionBriefPermission | null;
  lastError: string | null;
  filesChanged: number | null;
  testsHint: 'pass' | 'fail' | null;
  suggestedNext: string | null;
  spoken: string;
}>;

export type SessionBriefLegacyTodo = Readonly<{ content: string; status: 'pending' | 'in_progress' | 'completed' }>;

export type DeriveSessionBriefInput = Readonly<{
  sessionId: string;
  title: string;
  project: string | null;
  working: boolean;
  latestTurnStatus?: PrimaryTurnStatusV1 | null;
  runtimeIssueText?: string | null;
  lastViewedSeq?: number | null;
  /** Session-level seq, used to detect unviewed results when the transcript is not loaded. */
  sessionSeq?: number | null;
  messages: readonly Message[];
  permissionRequests: readonly SessionBriefPendingRequest[];
  userActionRequests: readonly SessionBriefPendingRequest[];
  workState: SessionWorkStateSnapshot | null;
  legacyTodos?: readonly SessionBriefLegacyTodo[] | null;
  fallbackActivityAtMs?: number | null;
  /** Voice privacy: full message text keeps file paths only when this is true. */
  shareFilePaths?: boolean;
  nowMs: number;
}>;

const TASK_MAX_CHARS = 160;
const TEXT_MAX_CHARS = 240;
const SPOKEN_MAX_WORDS = 50;
const FILE_EDIT_TOOL_NAMES = new Set(['edit', 'write', 'multiedit', 'notebookedit', 'apply_patch', 'str_replace_based_edit_tool']);
const SHELL_TOOL_NAMES = new Set(['bash', 'shell', 'exec', 'exec_command', 'run_terminal_cmd', 'terminal']);

function basenameOf(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, '');
  const parts = trimmed.split(/[\\/]/);
  return parts[parts.length - 1] || trimmed;
}

/** Make session-authored text safe and short for speech: no code, URLs, or full paths. */
export function sanitizeForSpeech(raw: string): string {
  return raw
    .replace(/```[\s\S]*?```/g, ' (code) ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/https?:\/\/\S+/g, 'a link')
    .replace(/(?:~|\.{1,2})?(?:\/[\w.@-]+){2,}\/?/g, (match) => basenameOf(match))
    .replace(/^[#>*\-\s]+/gm, '')
    .replace(/[*_]{1,3}([^*_]+)[*_]{1,3}/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

export function clipText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const slice = text.slice(0, maxChars);
  const lastSpace = slice.lastIndexOf(' ');
  return `${(lastSpace > maxChars * 0.6 ? slice.slice(0, lastSpace) : slice).replace(/[\s,;:.-]+$/, '')}…`;
}

function splitSentences(text: string): string[] {
  return text.split(/(?<=[.!?])\s+/).map((part) => part.trim()).filter(Boolean);
}

function firstSentence(text: string | null): string | null {
  if (!text) return null;
  return splitSentences(text)[0] ?? text;
}

function lastQuestionSentence(text: string): string | null {
  const sentences = splitSentences(text);
  for (let index = sentences.length - 1; index >= 0; index -= 1) {
    if (sentences[index].endsWith('?')) return sentences[index];
  }
  return null;
}

function clipWords(text: string, maxWords: number): string {
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length <= maxWords) return text;
  return `${words.slice(0, maxWords).join(' ').replace(/[,;:.-]+$/, '')}…`;
}

function readUserText(message: Message): string {
  if (message.kind !== 'user-text') return '';
  return String(message.displayText ?? message.text ?? '');
}

/** Separates the interactive options the transcript renders as buttons from the explanatory reply text. */
function splitReplyOptions(text: string): Readonly<{ body: string; options: readonly string[] }> {
  const options: string[] = [];
  const optionLines = new Set<number>();
  for (const block of parseMarkdownBlock(text, { includeSourceRanges: true })) {
    if (block.type !== 'options') continue;
    options.push(...block.items.map((item) => item.trim()).filter(Boolean));
    if (!block.sourceRange) continue;
    for (let line = block.sourceRange.startLine; line <= block.sourceRange.endLine; line += 1) optionLines.add(line - 1);
  }
  if (optionLines.size === 0) return { body: text.trim(), options };
  const body = text
    .split('\n')
    .filter((_, index) => !optionLines.has(index))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return { body, options };
}

function readableMessageText(text: string, shareFilePaths: boolean): string {
  const plain = text.replace(/(\*\*|__)(.+?)\1/g, '$2');
  return shareFilePaths ? plain : redactVoicePathLikeString(plain);
}

function readUserActionOptions(request: SessionBriefPendingRequest | null): readonly SessionBriefOption[] {
  const args = readRecord(request?.arguments);
  const questions = Array.isArray(args?.questions) ? args.questions : [];
  const options = readRecord(questions[0])?.options;
  if (!Array.isArray(options)) return [];
  return options.flatMap((option) => {
    const record = readRecord(option);
    const label = readString(record?.label) ?? readString(option);
    return label ? [{ label, description: readString(record?.description) }] : [];
  });
}

function messageSeq(message: Message | null): number | null {
  return message && typeof message.seq === 'number' ? message.seq : null;
}

function readRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function readString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function readToolTargetPath(input: unknown): string | null {
  const record = readRecord(input);
  return readString(record?.file_path) ?? readString(record?.filePath) ?? readString(record?.path) ?? readString(record?.notebook_path);
}

function readShellCommand(input: unknown): string | null {
  const record = readRecord(input);
  const command = record?.command ?? record?.cmd;
  if (Array.isArray(command)) return command.map((part) => String(part)).join(' ');
  return readString(command);
}

function stringifyToolResult(result: unknown): string {
  if (typeof result === 'string') return result;
  const record = readRecord(result);
  if (!record) return '';
  const candidates = [record.error, record.stderr, record.output, record.stdout, record.content, record.text, record.message];
  return candidates
    .map((candidate) => {
      if (typeof candidate === 'string') return candidate;
      if (Array.isArray(candidate)) {
        return candidate
          .map((part) => (typeof part === 'string' ? part : readString(readRecord(part)?.text) ?? ''))
          .join('\n');
      }
      return '';
    })
    .filter(Boolean)
    .join('\n');
}

/** Turn a permission request into plain words: "run npm test", "edit auth.ts". */
export function describePermissionTarget(tool: string, args: unknown): string {
  const lowered = tool.toLowerCase();
  if (SHELL_TOOL_NAMES.has(lowered)) {
    const command = readShellCommand(args);
    return command ? `run ${clipText(sanitizeForSpeech(command), 60)}` : 'run a shell command';
  }
  const path = readToolTargetPath(args);
  if (FILE_EDIT_TOOL_NAMES.has(lowered)) return path ? `edit ${basenameOf(path)}` : 'edit a file';
  if (lowered === 'read') return path ? `read ${basenameOf(path)}` : 'read a file';
  if (lowered === 'webfetch' || lowered === 'websearch') return 'access the web';
  return `use the ${tool} tool`;
}

function describeUserActionQuestion(request: SessionBriefPendingRequest): string {
  const args = readRecord(request.arguments);
  const questions = Array.isArray(args?.questions) ? args.questions : [];
  const firstQuestion = readString(readRecord(questions[0])?.question);
  if (firstQuestion) return firstQuestion;
  const question = readString(args?.question);
  if (question) return question;
  if (request.tool === 'ExitPlanMode' || readString(args?.plan)) return 'Should it go ahead with its plan?';
  return 'It needs an answer from you.';
}

function summarizeToolError(tool: ToolCallMessage['tool']): string {
  const firstLine = stringifyToolResult(tool.result)
    .split('\n')
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  const target = SHELL_TOOL_NAMES.has(tool.name.toLowerCase()) ? readShellCommand(tool.input) : readToolTargetPath(tool.input);
  const subject = target ? `${tool.name} ${clipText(sanitizeForSpeech(target), 50)}` : tool.name;
  return firstLine ? `${subject} failed: ${clipText(sanitizeForSpeech(firstLine), 120)}` : `${subject} failed`;
}

const TEST_FAIL_PATTERN = /\b\d+\s+(?:failed|failing)\b|\bFAIL(?:ED)?\b|\btests? failed\b/i;
const TEST_PASS_PATTERN = /\b\d+\s+passed\b|\ball tests passed\b|\bTests?:\s+\d+ passed\b/i;
const TEST_COMMAND_PATTERN = /\b(?:test|tests|vitest|jest|pytest|go test|cargo test|mocha|playwright)\b/i;

function readTestsHint(tool: ToolCallMessage['tool']): 'pass' | 'fail' | null {
  if (!SHELL_TOOL_NAMES.has(tool.name.toLowerCase())) return null;
  const command = readShellCommand(tool.input) ?? '';
  const output = stringifyToolResult(tool.result);
  if (!TEST_COMMAND_PATTERN.test(command) && !TEST_COMMAND_PATTERN.test(output.slice(0, 400))) return null;
  if (TEST_FAIL_PATTERN.test(output) || (tool.state === 'error' && TEST_COMMAND_PATTERN.test(command))) return 'fail';
  if (TEST_PASS_PATTERN.test(output)) return 'pass';
  return null;
}

function deriveProgress(
  workState: SessionWorkStateSnapshot | null,
  legacyTodos: readonly SessionBriefLegacyTodo[] | null | undefined,
): SessionBriefProgress | null {
  const todos = workState?.items.filter((item) => item.kind === 'todo') ?? [];
  if (todos.length > 0) {
    const current = todos.find((item) => item.status === 'active') ?? null;
    return {
      done: todos.filter((item) => item.status === 'complete').length,
      total: todos.length,
      current: current ? clipText(sanitizeForSpeech(current.title), TASK_MAX_CHARS) : null,
    };
  }
  if (legacyTodos && legacyTodos.length > 0) {
    const current = legacyTodos.find((todo) => todo.status === 'in_progress') ?? null;
    return {
      done: legacyTodos.filter((todo) => todo.status === 'completed').length,
      total: legacyTodos.length,
      current: current ? clipText(sanitizeForSpeech(current.content), TASK_MAX_CHARS) : null,
    };
  }
  return null;
}

function deriveTask(workState: SessionWorkStateSnapshot | null, lastUserRequest: string | null): string | null {
  const items = workState?.items ?? [];
  const goal = items.find((item) => item.kind === 'goal' && item.status === 'active')
    ?? items.find((item) => item.kind === 'task' && item.status === 'active');
  if (goal?.title) return clipText(sanitizeForSpeech(goal.title), TASK_MAX_CHARS);
  return lastUserRequest ? clipText(lastUserRequest, TASK_MAX_CHARS) : null;
}

/** Spoken age: "just now", "five minutes ago", "about two hours ago". */
export function formatSpokenAge(seconds: number | null): string | null {
  if (seconds === null || !Number.isFinite(seconds) || seconds < 0) return null;
  if (seconds < 60) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return minutes === 1 ? 'a minute ago' : `${minutes} minutes ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return hours === 1 ? 'about an hour ago' : `about ${hours} hours ago`;
  const days = Math.round(hours / 24);
  return days === 1 ? 'yesterday' : `${days} days ago`;
}

function lowerFirst(text: string): string {
  return text.length > 0 ? text[0].toLowerCase() + text.slice(1) : text;
}

function withoutTrailingPunctuation(text: string): string {
  return text.replace(/[.!?…]+$/, '');
}

function deriveSuggestedNext(input: Readonly<{
  state: SessionBriefState;
  pendingPermission: SessionBriefPermission | null;
  pendingQuestion: string | null;
  hasOptions: boolean;
  lastError: string | null;
}>): string | null {
  if (input.pendingPermission) return `Approve or deny: ${input.pendingPermission.target}`;
  if (input.hasOptions) return 'Choose one of its options';
  if (input.pendingQuestion) return 'Answer its question';
  if (input.state === 'error') return 'Ask it to fix the error';
  if (input.state === 'done_unreviewed') return 'Review what it finished';
  if (input.state === 'idle') return 'Give it a next task';
  return null;
}

function buildSpoken(input: Readonly<{
  title: string;
  state: SessionBriefState;
  task: string | null;
  lastResult: string | null;
  progress: SessionBriefProgress | null;
  pendingQuestion: string | null;
  options: readonly SessionBriefOption[];
  pendingPermission: SessionBriefPermission | null;
  lastError: string | null;
  age: string | null;
}>): string {
  const result = firstSentence(input.lastResult);
  const parts: string[] = [];
  if (input.pendingPermission) {
    parts.push(`${input.title} needs your permission to ${input.pendingPermission.target}.`, 'Approve or deny?');
  } else if (input.pendingQuestion) {
    parts.push(`${input.title} is waiting on you. It's asking: ${input.pendingQuestion}`);
  } else if (input.options.length > 0) {
    parts.push(input.options.length === 1
      ? `${input.title} is waiting on you to confirm its option.`
      : `${input.title} is waiting on you to choose between ${spokenOptionCount(input.options.length)}.`);
  } else if (input.state === 'error') {
    parts.push(`${input.title} hit an error: ${withoutTrailingPunctuation(input.lastError ?? 'the last step failed')}.`, 'Want me to ask it to fix that?');
  } else if (input.state === 'working') {
    const task = input.task ? ` on ${lowerFirst(withoutTrailingPunctuation(input.task))}` : '';
    const progress = input.progress && input.progress.total > 0
      ? `, ${input.progress.done} of ${input.progress.total} todos done`
      : '';
    parts.push(`${input.title} is still working${task}${progress}.`);
    if (input.progress?.current) parts.push(`Right now: ${withoutTrailingPunctuation(input.progress.current)}.`);
  } else if (input.state === 'done_unreviewed') {
    const when = input.age ? ` ${input.age}` : '';
    parts.push(result ? `${input.title} finished${when}: ${result}` : `${input.title} finished${when}.`);
  } else {
    parts.push(result ? `${input.title} is idle. Last thing it said: ${result}` : `${input.title} is idle with nothing pending.`);
  }
  const spoken = clipWords(parts.join(' '), SPOKEN_MAX_WORDS);
  if (!input.pendingQuestion || input.pendingPermission || input.options.length === 0) return spoken;
  // The agent recommends one choice from the structured options; speech only signals that choices exist.
  return `${spoken} It offers ${spokenOptionCount(input.options.length)}.`;
}

export function deriveSessionBrief(input: DeriveSessionBriefInput): SessionBrief {
  const messages = input.messages;
  let lastUserIndex = -1;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index].kind === 'user-text' && readUserText(messages[index]).trim().length > 0) {
      lastUserIndex = index;
      break;
    }
  }
  const lastUserMessage = lastUserIndex >= 0 ? messages[lastUserIndex] : null;
  const lastUserRequest = lastUserMessage ? clipText(sanitizeForSpeech(readUserText(lastUserMessage)), TEXT_MAX_CHARS) : null;
  const sinceLastUser = messages.slice(lastUserIndex + 1);

  let lastAgentText: Message | null = null;
  for (let index = sinceLastUser.length - 1; index >= 0; index -= 1) {
    const message = sinceLastUser[index];
    if (message.kind === 'agent-text' && message.isThinking !== true && message.text.trim().length > 0) {
      lastAgentText = message;
      break;
    }
  }
  const lastAgentReply = lastAgentText?.kind === 'agent-text' ? splitReplyOptions(lastAgentText.text) : null;
  const lastAgentRaw = lastAgentReply ? sanitizeForSpeech(lastAgentReply.body) : null;
  const lastResult = lastAgentRaw ? clipText(lastAgentRaw, TEXT_MAX_CHARS) : null;

  const toolCalls = sinceLastUser.filter((message): message is ToolCallMessage => message.kind === 'tool-call');
  const editedPaths = new Set<string>();
  let testsHint: 'pass' | 'fail' | null = null;
  let lastFailedTool: ToolCallMessage | null = null;
  for (const message of toolCalls) {
    if (FILE_EDIT_TOOL_NAMES.has(message.tool.name.toLowerCase()) && message.tool.state !== 'error') {
      const path = readToolTargetPath(message.tool.input);
      if (path) editedPaths.add(path);
    }
    testsHint = readTestsHint(message.tool) ?? testsHint;
    if (message.tool.state === 'error') lastFailedTool = message;
  }
  const lastToolMessage = toolCalls[toolCalls.length - 1] ?? null;
  const failureIsLatest = lastFailedTool !== null && (lastToolMessage === lastFailedTool || testsHint === 'fail');
  const runtimeIssue = readString(input.runtimeIssueText);
  const lastError = failureIsLatest && lastFailedTool
    ? summarizeToolError(lastFailedTool.tool)
    : runtimeIssue
      ? clipText(sanitizeForSpeech(runtimeIssue), 160)
      : null;

  const permissionRequest = input.permissionRequests[0] ?? null;
  const pendingPermission = permissionRequest
    ? { tool: permissionRequest.tool, target: describePermissionTarget(permissionRequest.tool, permissionRequest.arguments), requestId: permissionRequest.id }
    : null;
  const userActionRequest = input.userActionRequests[0] ?? null;
  const pendingQuestion = userActionRequest
    ? clipText(sanitizeForSpeech(describeUserActionQuestion(userActionRequest)), TEXT_MAX_CHARS)
    : !input.working && lastAgentRaw
      ? lastQuestionSentence(lastAgentRaw)
      : null;
  const options: readonly SessionBriefOption[] = userActionRequest
    ? readUserActionOptions(userActionRequest)
    : !input.working && lastAgentReply
      ? lastAgentReply.options.map((label) => ({ label, description: null }))
      : [];

  const lastAgentSeq = messageSeq(lastAgentText)
    ?? (messages.length === 0 && input.latestTurnStatus === 'completed' ? input.sessionSeq ?? null : null);
  // A session that was never opened (for example one another agent started) has no viewed position;
  // its latest reply is still unreviewed.
  const finishedUnviewed = lastAgentSeq !== null
    && (typeof input.lastViewedSeq !== 'number' || lastAgentSeq > input.lastViewedSeq);

  const state: SessionBriefState = pendingPermission || pendingQuestion || options.length > 0
    ? 'needs_you'
    : input.working
      ? 'working'
      : lastError || input.latestTurnStatus === 'failed'
        ? 'error'
        : finishedUnviewed
          ? 'done_unreviewed'
          : 'idle';

  const lastMessage = messages[messages.length - 1] ?? null;
  let latestMessage: SessionBriefLatestMessage | null = null;
  for (let index = messages.length - 1; index >= 0 && !latestMessage; index -= 1) {
    const message = messages[index];
    const text = message.kind === 'agent-text' && message.isThinking !== true
      ? splitReplyOptions(message.text).body
      : message.kind === 'user-text' ? readUserText(message).trim() : '';
    if (text) {
      latestMessage = {
        role: message.kind === 'user-text' ? 'user' : 'assistant',
        text: readableMessageText(text, input.shareFilePaths === true),
        createdAt: message.createdAt,
      };
    }
  }
  const stateSinceMs = lastMessage?.createdAt ?? input.fallbackActivityAtMs ?? null;
  const stateAgeSeconds = typeof stateSinceMs === 'number' && stateSinceMs > 0
    ? Math.max(0, Math.round((input.nowMs - stateSinceMs) / 1000))
    : null;

  const progress = deriveProgress(input.workState, input.legacyTodos);
  const task = deriveTask(input.workState, lastUserRequest);
  const suggestedNext = deriveSuggestedNext({ state, pendingPermission, pendingQuestion, hasOptions: options.length > 0, lastError });

  return {
    ok: true,
    sessionId: input.sessionId,
    title: input.title,
    project: input.project,
    state,
    stateAgeSeconds,
    task,
    lastUserRequest,
    lastResult,
    progress,
    pendingQuestion,
    options,
    latestMessage,
    pendingPermission,
    // A failed tool mid-run is usually retried; only report it once the session has stopped.
    lastError: state === 'working' ? null : lastError,
    filesChanged: editedPaths.size > 0 ? editedPaths.size : null,
    testsHint,
    suggestedNext,
    spoken: buildSpoken({
      title: input.title,
      state,
      task,
      lastResult,
      progress,
      pendingQuestion,
      options,
      pendingPermission,
      lastError,
      age: formatSpokenAge(stateAgeSeconds),
    }),
  };
}

const ATTENTION_STATE_PRIORITY: Readonly<Record<SessionBriefState, number>> = {
  needs_you: 0,
  error: 1,
  done_unreviewed: 2,
  working: 3,
  idle: 4,
};

export type SessionAttentionSummary = Readonly<{
  ok: true;
  counts: Readonly<{ needs_you: number; error: number; done_unreviewed: number; working: number }>;
  items: readonly SessionBrief[];
  remaining: number;
  spoken: string;
}>;

function joinClauses(clauses: readonly string[]): string {
  if (clauses.length <= 1) return clauses.join('');
  return `${clauses.slice(0, -1).join(', ')} and ${clauses[clauses.length - 1]}`;
}

function spokenOptionCount(count: number): string {
  return `${numberWord(count).toLowerCase()} option${count === 1 ? '' : 's'}`;
}

function numberWord(count: number): string {
  const words = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten'];
  return words[count] ?? String(count);
}

function attentionClause(brief: SessionBrief): string {
  if (brief.pendingPermission) return `${brief.title} wants permission to ${brief.pendingPermission.target}`;
  if (brief.pendingQuestion) return `${brief.title} is asking ${withoutTrailingPunctuation(lowerFirst(brief.pendingQuestion))}`;
  if (brief.options.length > 0) return `${brief.title} is waiting for you to choose an option`;
  if (brief.state === 'error') return `${brief.title} hit an error`;
  if (brief.state === 'done_unreviewed') return `${brief.title} finished`;
  return `${brief.title} is still working`;
}

export function summarizeSessionsNeedingAttention(
  briefs: readonly SessionBrief[],
  options: Readonly<{ includeWorking?: boolean; limit?: number }> = {},
): SessionAttentionSummary {
  const limit = Math.max(1, Math.min(10, Math.floor(options.limit ?? 3)));
  const counts = { needs_you: 0, error: 0, done_unreviewed: 0, working: 0 };
  for (const brief of briefs) {
    if (brief.state !== 'idle') counts[brief.state] += 1;
  }
  const eligible = briefs
    .filter((brief) => brief.state !== 'idle' && (options.includeWorking === true || brief.state !== 'working'))
    .slice()
    .sort((left, right) => {
      const byPriority = ATTENTION_STATE_PRIORITY[left.state] - ATTENTION_STATE_PRIORITY[right.state];
      if (byPriority !== 0) return byPriority;
      return (left.stateAgeSeconds ?? Number.MAX_SAFE_INTEGER) - (right.stateAgeSeconds ?? Number.MAX_SAFE_INTEGER);
    });
  const items = eligible.slice(0, limit);
  const remaining = eligible.length - items.length;

  let spoken: string;
  if (items.length === 0) {
    spoken = counts.working > 0
      ? `Nothing needs you right now. ${numberWord(counts.working)} ${counts.working === 1 ? 'session is' : 'sessions are'} still working.`
      : 'Nothing needs you right now.';
  } else {
    const sentences = [`${joinClauses(items.map(attentionClause))}.`];
    const workingNotListed = options.includeWorking === true ? 0 : counts.working;
    if (remaining > 0) sentences.push(`${numberWord(remaining)} more ${remaining === 1 ? 'needs' : 'need'} a look. Want those?`);
    else if (workingNotListed > 0) {
      sentences.push(`${numberWord(workingNotListed)} more ${workingNotListed === 1 ? 'is' : 'are'} still working.`);
    }
    spoken = sentences.join(' ');
  }

  return { ok: true, counts, items, remaining, spoken };
}
