import { afterEach, describe, expect, it, vi } from 'vitest';

const { runCommandCaptureMock } = vi.hoisted(() => ({
  runCommandCaptureMock: vi.fn(),
}));

vi.mock('./taskRuntime.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./taskRuntime.js')>();
  return {
    ...actual,
    runCommandCapture: runCommandCaptureMock,
  };
});

import { createSetupCliScope, readAuthStatus } from './localDaemonCli.js';

afterEach(() => {
  vi.clearAllMocks();
});

function cliResult(params: Readonly<{ status: number; stdout: string; stderr?: string }>) {
  return {
    status: params.status,
    stdout: params.stdout,
    stderr: params.stderr ?? '',
  };
}

function invocation() {
  return createSetupCliScope({
    cli: { command: '/fake/happier', provenance: 'managed', version: '0.2.13' },
    target: { serverUrl: 'https://relay.example.test', webappUrl: 'https://app.example.test', localServerUrl: null },
    processEnv: { PATH: '/bin' },
  }).target;
}

// Cuihui customization: local auth status fails closed. Only the CLI's exact signed-out envelope
// (exit 1, `kind: auth_status`, `not_authenticated`) may be admitted after a nonzero exit.
describe('readAuthStatus fail-closed envelope admission', () => {
  it('reports the authenticated account when the CLI exits zero with a success envelope', async () => {
    runCommandCaptureMock.mockResolvedValue(cliResult({
      status: 0,
      stdout: '{"v":1,"ok":true,"kind":"auth_status","data":{"authenticated":true,"accountId":"acct-1","machineId":" machine-1 "}}\n',
    }));

    await expect(readAuthStatus('stable', invocation())).resolves.toMatchObject({
      authenticated: true,
      accountId: 'acct-1',
      machineId: 'machine-1',
    });
  });

  it('reports an unauthenticated machine for the explicit not_authenticated envelope on exit 1', async () => {
    runCommandCaptureMock.mockResolvedValue(cliResult({
      status: 1,
      stdout: '{"v":1,"ok":false,"kind":"auth_status","error":{"code":"not_authenticated"}}\n',
    }));

    await expect(readAuthStatus('stable', invocation())).resolves.toMatchObject({
      authenticated: false,
      machineId: null,
    });
  });

  it('fails closed when the CLI exits nonzero but prints a success-shaped envelope', async () => {
    runCommandCaptureMock.mockResolvedValue(cliResult({
      status: 1,
      stdout: '{"v":1,"ok":true,"kind":"auth_status","data":{"authenticated":true,"accountId":"acct-1","machineId":"machine-1"}}\n',
      stderr: 'relay unreachable\n',
    }));

    await expect(readAuthStatus('stable', invocation())).rejects.toMatchObject({
      code: 'cli_command_failed',
    });
  });

  it('fails closed when a nonzero exit prints an unexpected or malformed envelope', async () => {
    for (const output of [
      { status: 2, stdout: '{"v":1,"ok":false,"kind":"auth_status","error":{"code":"not_authenticated"}}\n' },
      { status: 1, stdout: '{"ok":false,"error":{"code":"not_authenticated"}}\n' },
      { status: 2, stdout: 'not json at all\n' },
    ]) {
      runCommandCaptureMock.mockResolvedValue(cliResult({ ...output, stderr: 'unexpected failure\n' }));
      await expect(readAuthStatus('stable', invocation())).rejects.toMatchObject({
        code: 'cli_command_failed',
      });
    }
  });

  it('fails closed on a zero exit whose failure envelope is not not_authenticated', async () => {
    runCommandCaptureMock.mockResolvedValue(cliResult({
      status: 0,
      stdout: '{"v":1,"ok":false,"kind":"auth_status","error":{"code":"relay_unreachable"}}\n',
    }));

    await expect(readAuthStatus('stable', invocation())).rejects.toMatchObject({
      code: 'relay_unreachable',
    });
  });

  it('rejects zero-exit auth responses without an explicit auth_status success envelope', async () => {
    for (const stdout of [
      'not json at all\n',
      '{}\n',
      '{"ok":false,"error":{"code":"not_authenticated"}}\n',
      '{"ok":true,"kind":"server_configure","data":{"authenticated":false}}\n',
      '{"ok":true,"kind":"auth_status","data":{}}\n',
      '{"ok":true,"kind":"auth_status","data":{"authenticated":"yes"}}\n',
    ]) {
      runCommandCaptureMock.mockResolvedValue(cliResult({ status: 0, stdout }));
      await expect(readAuthStatus('stable', invocation())).rejects.toMatchObject({
        code: 'invalid_cli_response',
      });
    }
  });
});
