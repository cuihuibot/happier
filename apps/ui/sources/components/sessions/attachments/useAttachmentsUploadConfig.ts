import * as React from 'react';

import { useSetting } from '@/sync/domains/state/storage';
import type { AttachmentsUploadConfig } from '@/sync/domains/transfers/ops/uploadSessionAttachment';

export function useAttachmentsUploadConfig(): AttachmentsUploadConfig {
    const attachmentsUploadsUploadLocation = useSetting('attachmentsUploadsUploadLocation');
    const attachmentsUploadsWorkspaceRelativeDir = useSetting('attachmentsUploadsWorkspaceRelativeDir');
    const attachmentsUploadsVcsIgnoreStrategy = useSetting('attachmentsUploadsVcsIgnoreStrategy');
    const attachmentsUploadsVcsIgnoreWritesEnabled = useSetting('attachmentsUploadsVcsIgnoreWritesEnabled');
    const attachmentsUploadsMaxFileBytes = useSetting('attachmentsUploadsMaxFileBytes');

    return React.useMemo(() => resolveAttachmentsUploadConfig({
        attachmentsUploadsUploadLocation,
        attachmentsUploadsWorkspaceRelativeDir,
        attachmentsUploadsVcsIgnoreStrategy,
        attachmentsUploadsVcsIgnoreWritesEnabled,
        attachmentsUploadsMaxFileBytes,
    }), [
        attachmentsUploadsMaxFileBytes,
        attachmentsUploadsUploadLocation,
        attachmentsUploadsVcsIgnoreStrategy,
        attachmentsUploadsVcsIgnoreWritesEnabled,
        attachmentsUploadsWorkspaceRelativeDir,
    ]);
}

export type AttachmentsUploadSettingValues = Readonly<{
    attachmentsUploadsUploadLocation?: unknown;
    attachmentsUploadsWorkspaceRelativeDir?: unknown;
    attachmentsUploadsVcsIgnoreStrategy?: unknown;
    attachmentsUploadsVcsIgnoreWritesEnabled?: unknown;
    attachmentsUploadsMaxFileBytes?: unknown;
}>;

/** Upload config from the account settings, for callers outside React (voice actions). */
export function resolveAttachmentsUploadConfig(values: AttachmentsUploadSettingValues): AttachmentsUploadConfig {
    const {
        attachmentsUploadsUploadLocation,
        attachmentsUploadsWorkspaceRelativeDir,
        attachmentsUploadsVcsIgnoreStrategy,
        attachmentsUploadsVcsIgnoreWritesEnabled,
        attachmentsUploadsMaxFileBytes,
    } = values;
    const uploadLocation = attachmentsUploadsUploadLocation === 'os_temp' ? 'os_temp' : 'workspace';
    const workspaceRelativeDir =
        typeof attachmentsUploadsWorkspaceRelativeDir === 'string' && attachmentsUploadsWorkspaceRelativeDir.trim().length > 0
            ? attachmentsUploadsWorkspaceRelativeDir.trim()
            : '.happier/uploads';
    const vcsIgnoreStrategy =
        attachmentsUploadsVcsIgnoreStrategy === 'gitignore' || attachmentsUploadsVcsIgnoreStrategy === 'none'
            ? attachmentsUploadsVcsIgnoreStrategy
            : 'git_info_exclude';
    const vcsIgnoreWritesEnabled = attachmentsUploadsVcsIgnoreWritesEnabled !== false;
    const maxFileBytes =
        typeof attachmentsUploadsMaxFileBytes === 'number' && Number.isFinite(attachmentsUploadsMaxFileBytes)
            ? Math.max(1024, Math.floor(attachmentsUploadsMaxFileBytes))
            : 25 * 1024 * 1024;

    return {
        uploadLocation,
        workspaceRelativeDir,
        vcsIgnoreStrategy,
        vcsIgnoreWritesEnabled,
        maxFileBytes,
    };
}
