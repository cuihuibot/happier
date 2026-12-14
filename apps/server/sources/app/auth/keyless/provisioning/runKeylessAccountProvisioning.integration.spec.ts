import Fastify from "fastify";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serializerCompiler, validatorCompiler, ZodTypeProvider } from "fastify-type-provider-zod";
import * as privacyKit from "privacy-kit";
import { buildConnectedServiceCredentialRecord } from "@happier-dev/protocol";

import { db } from "@/storage/db";
import { encryptString } from "@/modules/encrypt";
import { openPlainAccountSettingsDbValue } from "@/app/encryption/accountSettingsStorage";
import { connectRoutes } from "@/app/api/routes/connect/connectRoutes";
import {
    openPlainCredentialRow,
    sealPlainCredentialRecordForStorage,
} from "@/app/api/routes/connect/connectedServicesV3/plainCredentialStorage";
import { createAppCloseTracker } from "@/app/api/testkit/appLifecycle";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";

import { runKeylessAccountProvisioning } from "./runKeylessAccountProvisioning";

const { trackApp, closeTrackedApps } = createAppCloseTracker();

const SETUP_TOKEN = "sk-ant-oat01-test-setup-token";
const DEFAULT_AUTH = {
    v: 1,
    bindingsByAgentId: {
        claude: {
            v: 1,
            bindingsByServiceId: {
                "claude-subscription": { source: "connected", selection: "profile", profileId: "team_ant" },
            },
        },
    },
};

function createTestApp() {
    const app = Fastify({ logger: false });
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    return trackApp(app.withTypeProvider<ZodTypeProvider>() as any);
}

function keylessEnv(extra: Record<string, string> = {}): Record<string, string> {
    return {
        HAPPIER_FEATURE_AUTH_OAUTH__KEYLESS_ENABLED: "1",
        HAPPIER_FEATURE_AUTH_OAUTH__KEYLESS_PROVIDERS: "github",
        HAPPIER_FEATURE_AUTH_OAUTH__KEYLESS_AUTO_PROVISION: "1",
        HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: "1",
        HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
        HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: "e2ee",
        ...extra,
    };
}

async function createPlainSourceAccountWithCredential(profileId: string): Promise<string> {
    const source = await db.account.create({
        data: { publicKey: null, encryptionMode: "plain", username: "provisioning-source" },
        select: { id: true },
    });
    const record = buildConnectedServiceCredentialRecord({
        now: 1,
        serviceId: "claude-subscription",
        profileId,
        kind: "token",
        token: { token: SETUP_TOKEN, providerAccountId: null, providerEmail: null },
    } as any);
    const sealed = sealPlainCredentialRecordForStorage({
        accountId: source.id,
        serviceId: "claude-subscription",
        profileId,
        record,
        env: process.env,
    });
    await db.serviceAccountToken.create({
        data: {
            accountId: source.id,
            vendor: "claude-subscription",
            profileId,
            token: sealed.token,
            metadata: sealed.metadata as any,
        },
    });
    return source.id;
}

async function writeConfig(config: unknown): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), "happier-keyless-provisioning-"));
    const path = join(dir, "provisioning.json");
    await writeFile(path, JSON.stringify(config), "utf8");
    return path;
}

async function seedPending(pendingKey: string, proof: string, githubId: number, login: string): Promise<void> {
    const proofHash = createHash("sha256").update(proof, "utf8").digest("hex");
    const profile = { id: githubId, login, avatar_url: "", name: login };
    await db.repeatKey.create({
        data: {
            key: pendingKey,
            value: JSON.stringify({
                flow: "auth",
                provider: "github",
                authMode: "keyless",
                proofHash,
                profileEnc: privacyKit.encodeBase64(
                    encryptString(["auth", "external", "github", "pending_keyless", pendingKey, "profile"], JSON.stringify(profile)),
                ),
                accessTokenEnc: privacyKit.encodeBase64(
                    encryptString(["auth", "external", "github", "pending_keyless", pendingKey, "token"], "tok"),
                ),
                suggestedUsername: login,
                usernameRequired: false,
                usernameReason: null,
            }),
            expiresAt: new Date(Date.now() + 60_000),
        },
    });
}

async function finalizeKeyless(pendingKey: string, proof: string) {
    const app = createTestApp();
    connectRoutes(app as any);
    await app.ready();
    return await app.inject({
        method: "POST",
        url: "/v1/auth/external/github/finalize-keyless",
        headers: { "content-type": "application/json" },
        payload: { pending: pendingKey, proof },
    });
}

async function readSettings(accountId: string) {
    const row = await db.account.findUniqueOrThrow({ where: { id: accountId }, select: { settings: true, settingsVersion: true } });
    return { version: row.settingsVersion, content: openPlainAccountSettingsDbValue({ accountId, dbValue: row.settings }) };
}

async function readCredential(accountId: string, profileId: string) {
    const row = await db.serviceAccountToken.findUnique({
        where: { accountId_vendor_profileId: { accountId, vendor: "claude-subscription", profileId } },
        select: { token: true, metadata: true },
    });
    if (!row) return null;
    return openPlainCredentialRow({ accountId, serviceId: "claude-subscription", profileId, token: row.token, metadata: row.metadata });
}

describe("keyless account provisioning (integration)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-keyless-provisioning-",
            initAuth: true,
            initEncrypt: true,
            initFiles: true,
        });
    }, 120_000);

    afterEach(async () => {
        await closeTrackedApps();
        harness.resetEnv();
        await db.serviceAccountToken.deleteMany();
        await db.accountSettingsSnapshot.deleteMany();
        await db.userFeedItem.deleteMany();
        await db.userRelationship.deleteMany();
        await db.repeatKey.deleteMany();
        await db.accountIdentity.deleteMany();
        await db.account.deleteMany();
    });

    afterAll(async () => {
        await harness.close();
    });

    it("applies the template and copies the credential exactly once when finalize-keyless auto-provisions an account", async () => {
        const sourceId = await createPlainSourceAccountWithCredential("team_setup");
        const configPath = await writeConfig({
            v: 1,
            id: "company-defaults-test",
            settings: {
                schemaVersion: 8,
                experiments: true,
                featureToggles: { voice: true, automations: true },
                voice: { providerId: "local_conversation", adapters: { local_conversation: { stt: { openaiCompat: { baseUrl: "https://stt.example/v1" } } } } },
                connectedServicesDefaultAuthByAgentIdV1: DEFAULT_AUTH,
            },
            connectedServiceCredentials: [
                { serviceId: "claude-subscription", profileId: "team_ant", copyFrom: { username: "provisioning-source", profileId: "team_setup" } },
            ],
        });
        harness.resetEnv(keylessEnv({ HAPPIER_KEYLESS_ACCOUNT_PROVISIONING_FILE: configPath }));

        await seedPending("oauth_pending_provisioningTest1", "proof_1", 501, "newuser");
        const res = await finalizeKeyless("oauth_pending_provisioningTest1", "proof_1");
        expect(res.statusCode).toBe(200);
        expect(res.json()).toMatchObject({ success: true });

        const created = await db.account.findFirstOrThrow({ where: { id: { not: sourceId } }, select: { id: true, encryptionMode: true } });
        expect(created.encryptionMode).toBe("plain");

        const settings = await readSettings(created.id);
        expect(settings.version).toBe(1);
        expect(settings.content).toEqual({
            t: "plain",
            v: expect.objectContaining({
                experiments: true,
                featureToggles: { voice: true, automations: true },
                connectedServicesDefaultAuthByAgentIdV1: DEFAULT_AUTH,
            }),
        });
        expect((settings.content as any).v.voice.adapters.local_conversation.stt.openaiCompat.baseUrl).toBe("https://stt.example/v1");

        const credential = await readCredential(created.id, "team_ant");
        expect(credential).toMatchObject({ ok: true, record: { kind: "token", profileId: "team_ant", serviceId: "claude-subscription" } });
        expect((credential as any).record.token.token).toBe(SETUP_TOKEN);

        // Source account is untouched.
        expect(await readCredential(sourceId, "team_setup")).toMatchObject({ ok: true });
        expect(await db.serviceAccountToken.count({ where: { accountId: sourceId } })).toBe(1);

        // A later login of the same identity takes the existing-identity path and does not re-run
        // provisioning (reset settings to prove nothing is re-applied).
        await db.account.update({ where: { id: created.id }, data: { settings: null, settingsVersion: 0 } });
        await seedPending("oauth_pending_provisioningTest2", "proof_2", 501, "newuser");
        const second = await finalizeKeyless("oauth_pending_provisioningTest2", "proof_2");
        expect(second.statusCode).toBe(200);
        expect((await readSettings(created.id)).version).toBe(0);
    });

    it("is idempotent: never overwrites existing settings or an existing credential profile", async () => {
        await createPlainSourceAccountWithCredential("team_setup");
        const target = await db.account.create({ data: { publicKey: null, encryptionMode: "plain" }, select: { id: true } });
        const config = {
            v: 1 as const,
            settings: { experiments: true, connectedServicesDefaultAuthByAgentIdV1: DEFAULT_AUTH },
            connectedServiceCredentials: [
                { serviceId: "claude-subscription" as const, profileId: "team_ant", copyFrom: { username: "provisioning-source", profileId: "team_setup" } },
            ],
        };
        const first = await runKeylessAccountProvisioning({ accountId: target.id, env: process.env, config });
        expect(first.status).toBe("completed");
        const second = await runKeylessAccountProvisioning({ accountId: target.id, env: process.env, config });
        expect(second).toMatchObject({
            status: "completed",
            steps: [
                { step: "credential:claude-subscription/team_ant", status: "skipped", reason: "target_profile_exists" },
                { step: "settings", status: "skipped", reason: "already_has_settings" },
            ],
        });
        expect((await readSettings(target.id)).version).toBe(1);
    });

    it("fails safe: login still succeeds and dangling default-auth bindings are dropped when the source is unavailable", async () => {
        const configPath = await writeConfig({
            v: 1,
            settings: { experiments: true, connectedServicesDefaultAuthByAgentIdV1: DEFAULT_AUTH },
            connectedServiceCredentials: [
                { serviceId: "claude-subscription", profileId: "team_ant", copyFrom: { username: "does-not-exist" } },
            ],
        });
        harness.resetEnv(keylessEnv({ HAPPIER_KEYLESS_ACCOUNT_PROVISIONING_FILE: configPath }));
        await seedPending("oauth_pending_provisioningTest3", "proof_3", 777, "anotheruser");
        const res = await finalizeKeyless("oauth_pending_provisioningTest3", "proof_3");
        expect(res.statusCode).toBe(200);

        const created = await db.account.findFirstOrThrow({ select: { id: true } });
        const settings = await readSettings(created.id);
        expect(settings.version).toBe(1);
        expect((settings.content as any).v.experiments).toBe(true);
        expect((settings.content as any).v.connectedServicesDefaultAuthByAgentIdV1).toEqual({ v: 1, bindingsByAgentId: {} });
        expect(await readCredential(created.id, "team_ant")).toBeNull();
    });

    it("fails safe on an unreadable config file and refuses e2ee sources", async () => {
        harness.resetEnv(keylessEnv({ HAPPIER_KEYLESS_ACCOUNT_PROVISIONING_FILE: "/nonexistent/provisioning.json" }));
        await seedPending("oauth_pending_provisioningTest4", "proof_4", 888, "thirduser");
        const res = await finalizeKeyless("oauth_pending_provisioningTest4", "proof_4");
        expect(res.statusCode).toBe(200);
        const created = await db.account.findFirstOrThrow({ select: { id: true } });
        expect((await readSettings(created.id)).version).toBe(0);

        const e2eeSource = await db.account.create({ data: { publicKey: "pk_hex", encryptionMode: "e2ee" }, select: { id: true } });
        const result = await runKeylessAccountProvisioning({
            accountId: created.id,
            env: process.env,
            config: {
                v: 1,
                connectedServiceCredentials: [
                    { serviceId: "claude-subscription", profileId: "team_ant", copyFrom: { accountId: e2eeSource.id } },
                ],
            },
        });
        expect(result).toMatchObject({ status: "failed", steps: [{ status: "failed", reason: "source_account_not_plain" }] });
    });
});
