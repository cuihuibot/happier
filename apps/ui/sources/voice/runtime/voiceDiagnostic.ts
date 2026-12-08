import { invokeTauri, isTauriDesktop } from '@/utils/platform/tauri';

const DIAGNOSTIC_COMMAND = 'desktop_voice_diagnostic_log';

type DiagnosticValue = string | number | boolean | null | undefined;

function formatValue(value: DiagnosticValue): string {
  if (value === undefined) return '';
  if (typeof value === 'string') return JSON.stringify(value.length > 80 ? `${value.slice(0, 80)}…` : value);
  return String(value);
}

/**
 * Records one voice step to the desktop diagnostic log: an event name plus ids, states and timings.
 * Never pass message text. Does nothing outside the desktop app and never throws.
 */
export function voiceDiagnostic(event: string, fields: Readonly<Record<string, DiagnosticValue>> = {}): void {
  if (!isTauriDesktop()) return;
  const parts = Object.entries(fields)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => `${key}=${formatValue(value)}`);
  const line = [event, ...parts].join(' ');
  void Promise.resolve()
    .then(() => invokeTauri(DIAGNOSTIC_COMMAND, { line }))
    .catch(() => undefined);
}

export function describeVoiceDiagnosticError(error: unknown): string {
  if (error instanceof Error) return error.message.slice(0, 120);
  return String(error).slice(0, 120);
}
