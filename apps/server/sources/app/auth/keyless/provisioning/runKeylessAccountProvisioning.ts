import { readFile } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";

import {
    ConnectedServiceIdSchema,
    ConnectedServicesDefaultAuthByAgentIdV1Schema,
    accountSettingsParse,
} from "@happier-dev/protocol";

import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { markAccountChanged } from "@/app/changes/markAccountChanged";
import { recordAccountSettingsSnapshotsForWrite } from "@/app/accountSettings/accountSettingsHistoryRepository";
import { storePlainAccountSettingsDbValue } from "@/app/encryption/accountSettingsStorage";
import { resolveEffectiveAccountEncryptionModeFromAccountRow } from "@/app/encryption/accountEncryptionMode";
import { mutateConnectedServiceCredential } from "@/app/api/routes/connect/credentials/mutation";
import { ConnectedServiceProfileIdSchema } from "@/app/api/routes/connect/connectedServicesV2/profileIdSchema";
import {
    openPlainCredentialRow,
    sealPlainCredentialRecordForStorage,
} from "@/app/api/routes/connect/connectedServicesV3/plainCredentialStorage";

/**
 * Run-once company provisioning for keyless (plain) accounts created by external-auth auto-provision.
 *
 * Configured by `HAPPIER_KEYLESS_ACCOUNT_PROVISIONING_FILE` (JSON, see schema below). When unset the
 * feature is off. The best-effort entry point never throws: failures are logged and login proceeds.
 *
 * Idempotency:
 * - settings are written only while the account is still at settingsVersion 0 (never overwrites);
 * - a credential is written only when the target profile does not exist yet (expected revision null).
 */
export const KEYLESS_ACCOUNT_PROVISIONING_FILE_ENV = "HAPPIER_KEYLESS_ACCOUNT_PROVISIONING_FILE";

const CredentialCopySourceSchema = z.union([
    z.object({ accountId: z.string().trim().min(1), profileId: ConnectedServiceProfileIdSchema.optional() }).strict(),
    z.object({ username: z.string().trim().min(1), profileId: ConnectedServiceProfileIdSchema.optional() }).strict(),
]);

export const KeylessAccountProvisioningConfigSchema = z.object({
    v: z.literal(1),
    id: z.string().trim().min(1).max(128).optional(),
    /** Top-level account settings keys applied to the new account's (empty) settings. */
    settings: z.record(z.string(), z.unknown()).optional(),
    /** Connected-service credentials copied from a plain (server-readable) source account. */
    connectedServiceCredentials: z.array(z.object({
        serviceId: ConnectedServiceIdSchema,
        profileId: ConnectedServiceProfileIdSchema,
        copyFrom: CredentialCopySourceSchema,
    }).strict()).optional(),
}).strict();

export type KeylessAccountProvisioningConfig = z.infer<typeof KeylessAccountProvisioningConfigSchema>;

export type KeylessAccountProvisioningStepResult = Readonly<{
    step: string;
    status: "applied" | "skipped" | "failed";
    reason?: string;
}>;

export type KeylessAccountProvisioningResult = Readonly<{
    status: "disabled" | "skipped" | "completed" | "failed";
    reason?: string;
    configId?: string;
    steps: readonly KeylessAccountProvisioningStepResult[];
}>;

export type KeylessAccountProvisioningLogger = (
    level: "info" | "warn" | "error",
    message: string,
    details: Record<string, unknown>,
) => void;

export async function loadKeylessAccountProvisioningConfig(
    env: NodeJS.ProcessEnv,
    deps: Readonly<{ readFileText?: (path: string) => Promise<string> }> = {},
): Promise<KeylessAccountProvisioningConfig | null> {
    const path = (env[KEYLESS_ACCOUNT_PROVISIONING_FILE_ENV] ?? "").trim();
    if (!path) return null;
    const text = await (deps.readFileText ?? ((p) => readFile(p, "utf8")))(path);
    return KeylessAccountProvisioningConfigSchema.parse(JSON.parse(text));
}

type CredentialCopyItem = NonNullable<KeylessAccountProvisioningConfig["connectedServiceCredentials"]>[number];

async function resolveSourceAccountId(source: CredentialCopyItem["copyFrom"]): Promise<string | null> {
    if ("accountId" in source) return source.accountId;
    const row = await db.account.findFirst({ where: { username: source.username }, select: { id: true } });
    return row?.id ?? null;
}

async function copyConnectedServiceCredential(params: Readonly<{
    accountId: string;
    item: CredentialCopyItem;
    env: NodeJS.ProcessEnv;
}>): Promise<KeylessAccountProvisioningStepResult> {
    const { accountId, item, env } = params;
    const step = `credential:${item.serviceId}/${item.profileId}`;

    const sourceAccountId = await resolveSourceAccountId(item.copyFrom);
    if (!sourceAccountId) return { step, status: "failed", reason: "source_account_not_found" };
    if (sourceAccountId === accountId) return { step, status: "skipped", reason: "source_is_target" };
    const sourceProfileId = item.copyFrom.profileId ?? item.profileId;

    const sourceAccount = await db.account.findUnique({
        where: { id: sourceAccountId },
        select: { publicKey: true, encryptionMode: true },
    });
    if (!sourceAccount) return { step, status: "failed", reason: "source_account_not_found" };
    if (resolveEffectiveAccountEncryptionModeFromAccountRow(sourceAccount) !== "plain") {
        // An e2ee account's credentials are sealed with that user's key; the server cannot read them.
        return { step, status: "failed", reason: "source_account_not_plain" };
    }

    const row = await db.serviceAccountToken.findUnique({
        where: { accountId_vendor_profileId: { accountId: sourceAccountId, vendor: item.serviceId, profileId: sourceProfileId } },
        select: { token: true, metadata: true },
    });
    if (!row) return { step, status: "failed", reason: "source_credential_not_found" };

    const opened = openPlainCredentialRow({
        accountId: sourceAccountId,
        serviceId: item.serviceId,
        profileId: sourceProfileId,
        token: row.token,
        metadata: row.metadata,
    });
    if (!opened.ok) return { step, status: "failed", reason: `source_credential_${opened.reason}` };

    const record = { ...opened.record, profileId: item.profileId };
    const sealed = sealPlainCredentialRecordForStorage({
        accountId,
        serviceId: item.serviceId,
        profileId: item.profileId,
        record,
        env,
    });
    const incomingIdentity = record.kind === "oauth"
        ? { providerEmail: record.oauth.providerEmail, providerAccountId: record.oauth.providerAccountId }
        : { providerEmail: record.token.providerEmail, providerAccountId: record.token.providerAccountId };

    const result = await mutateConnectedServiceCredential({
        accountId,
        serviceId: item.serviceId,
        profileId: item.profileId,
        token: sealed.token,
        metadata: sealed.metadata,
        expiresAt: typeof record.expiresAt === "number" && Number.isFinite(record.expiresAt) ? new Date(record.expiresAt) : null,
        storageMode: "plain",
        incomingIdentity,
        allowProviderIdentityChange: false,
        // Run-once: only create; never overwrite a credential the account already has.
        expectedCredentialRevision: null,
    });
    if (result.status === "written") return { step, status: "applied" };
    if (result.status === "superseded") return { step, status: "skipped", reason: "target_profile_exists" };
    return { step, status: "failed", reason: result.status };
}

/**
 * Drops default-auth bindings that point at connected profiles the account does not have, so a
 * failed credential copy degrades to the agent's native auth instead of a broken session start.
 */
async function filterDefaultAuthBindingsToExistingProfiles(
    accountId: string,
    settings: Record<string, unknown>,
): Promise<{ settings: Record<string, unknown>; dropped: string[] }> {
    const raw = settings.connectedServicesDefaultAuthByAgentIdV1;
    if (raw === undefined) return { settings, dropped: [] };
    const parsed = ConnectedServicesDefaultAuthByAgentIdV1Schema.parse(raw) as {
        v: 1;
        bindingsByAgentId: Record<string, { bindingsByServiceId?: Record<string, any> } & Record<string, unknown>>;
    };
    const rows = await db.serviceAccountToken.findMany({ where: { accountId }, select: { vendor: true, profileId: true } });
    const existing = new Set(rows.map((r) => `${r.vendor}/${r.profileId}`));
    const dropped: string[] = [];
    const bindingsByAgentId: Record<string, unknown> = {};
    for (const [agentId, agentBindings] of Object.entries(parsed.bindingsByAgentId)) {
        const bindingsByServiceId: Record<string, unknown> = {};
        for (const [serviceId, binding] of Object.entries(agentBindings.bindingsByServiceId ?? {})) {
            const profileId = binding?.source === "connected" && binding?.selection === "profile" ? binding.profileId : null;
            if (profileId && !existing.has(`${serviceId}/${profileId}`)) {
                dropped.push(`${agentId}:${serviceId}/${profileId}`);
                continue;
            }
            bindingsByServiceId[serviceId] = binding;
        }
        if (Object.keys(bindingsByServiceId).length > 0) {
            bindingsByAgentId[agentId] = { ...agentBindings, bindingsByServiceId };
        }
    }
    if (dropped.length === 0) return { settings, dropped };
    return { settings: { ...settings, connectedServicesDefaultAuthByAgentIdV1: { ...parsed, bindingsByAgentId } }, dropped };
}

async function applyInitialSettings(params: Readonly<{
    accountId: string;
    template: Record<string, unknown>;
    env: NodeJS.ProcessEnv;
}>): Promise<KeylessAccountProvisioningStepResult> {
    const step = "settings";
    // Validate protocol-owned keys; a value the schema would silently replace with a default is a template bug.
    const normalized = accountSettingsParse(params.template) as Record<string, unknown>;
    const bindings = params.template.connectedServicesDefaultAuthByAgentIdV1;
    if (bindings !== undefined && !isDeepStrictEqual(normalized.connectedServicesDefaultAuthByAgentIdV1, bindings)) {
        return { step, status: "failed", reason: "invalid_connectedServicesDefaultAuthByAgentIdV1" };
    }

    const filtered = await filterDefaultAuthBindingsToExistingProfiles(params.accountId, params.template);
    // Store only the explicit template keys (clients materialize their own defaults).
    const content = { t: "plain" as const, v: filtered.settings };

    const written = await inTx(async (tx) => {
        const current = await tx.account.findUnique({
            where: { id: params.accountId },
            select: { settings: true, settingsVersion: true, publicKey: true, encryptionMode: true },
        });
        if (!current) return "account_not_found" as const;
        if (resolveEffectiveAccountEncryptionModeFromAccountRow(current) !== "plain") return "account_not_plain" as const;
        if (current.settingsVersion !== 0 || current.settings) return "already_has_settings" as const;

        const nextDbValue = storePlainAccountSettingsDbValue({ accountId: params.accountId, content: content as any });
        const { count } = await tx.account.updateMany({
            where: { id: params.accountId, settingsVersion: 0 },
            data: { settings: nextDbValue, settingsVersion: 1, updatedAt: new Date() },
        });
        if (count === 0) return "already_has_settings" as const;
        await recordAccountSettingsSnapshotsForWrite({
            tx,
            previous: { accountId: params.accountId, version: 0, settingsDbValue: null, encryptionMode: "plain" },
            next: { accountId: params.accountId, version: 1, settingsDbValue: nextDbValue, encryptionMode: "plain" },
            env: params.env,
        });
        await markAccountChanged(tx, { accountId: params.accountId, kind: "account", entityId: "self", hint: { settingsVersion: 1 } });
        return "written" as const;
    });

    if (written === "written") {
        return filtered.dropped.length > 0
            ? { step, status: "applied", reason: `dropped_default_auth_bindings:${filtered.dropped.join(",")}` }
            : { step, status: "applied" };
    }
    return { step, status: "skipped", reason: written };
}

export async function runKeylessAccountProvisioning(params: Readonly<{
    accountId: string;
    env: NodeJS.ProcessEnv;
    config?: KeylessAccountProvisioningConfig | null;
}>): Promise<KeylessAccountProvisioningResult> {
    const config = params.config !== undefined ? params.config : await loadKeylessAccountProvisioningConfig(params.env);
    if (!config) return { status: "disabled", steps: [] };

    const account = await db.account.findUnique({
        where: { id: params.accountId },
        select: { publicKey: true, encryptionMode: true },
    });
    if (!account) return { status: "skipped", reason: "account_not_found", configId: config.id, steps: [] };
    if (resolveEffectiveAccountEncryptionModeFromAccountRow(account) !== "plain") {
        return { status: "skipped", reason: "account_not_plain", configId: config.id, steps: [] };
    }

    const steps: KeylessAccountProvisioningStepResult[] = [];
    // Credentials first so the default-auth binding in settings can be checked against what exists.
    for (const item of config.connectedServiceCredentials ?? []) {
        try {
            steps.push(await copyConnectedServiceCredential({ accountId: params.accountId, item, env: params.env }));
        } catch (error) {
            steps.push({ step: `credential:${item.serviceId}/${item.profileId}`, status: "failed", reason: errorCode(error) });
        }
    }
    if (config.settings) {
        try {
            steps.push(await applyInitialSettings({ accountId: params.accountId, template: config.settings, env: params.env }));
        } catch (error) {
            steps.push({ step: "settings", status: "failed", reason: errorCode(error) });
        }
    }
    const failed = steps.some((s) => s.status === "failed");
    return { status: failed ? "failed" : "completed", configId: config.id, steps };
}

function errorCode(error: unknown): string {
    // Names/codes only: never log messages that could echo template or credential content.
    if (error && typeof error === "object") {
        const code = (error as { code?: unknown }).code;
        if (typeof code === "string" && code) return code;
        const name = (error as { name?: unknown }).name;
        if (typeof name === "string" && name) return name;
    }
    return "error";
}

/** Fail-safe entry point for auth routes: never throws; logs one structured line when enabled. */
export async function runKeylessAccountProvisioningBestEffort(params: Readonly<{
    accountId: string;
    env: NodeJS.ProcessEnv;
    trigger: string;
    log: KeylessAccountProvisioningLogger;
}>): Promise<KeylessAccountProvisioningResult> {
    try {
        const result = await runKeylessAccountProvisioning({ accountId: params.accountId, env: params.env });
        if (result.status !== "disabled") {
            params.log(result.status === "failed" ? "warn" : "info", "keyless account provisioning", {
                accountId: params.accountId,
                trigger: params.trigger,
                ...result,
            });
        }
        return result;
    } catch (error) {
        const result: KeylessAccountProvisioningResult = { status: "failed", reason: errorCode(error), steps: [] };
        try {
            params.log("error", "keyless account provisioning failed", { accountId: params.accountId, trigger: params.trigger, ...result });
        } catch {
            // Logging must not break login either.
        }
        return result;
    }
}
