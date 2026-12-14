import {
    ConnectedServiceCredentialRecordV1Schema,
    assertConnectedServiceCredentialRecordBinding,
    buildConnectedServiceCredentialMetadata,
    type ConnectedServiceCredentialRecordV1,
} from "@happier-dev/protocol";

import { readEncryptionFeatureEnv } from "@/app/features/catalog/readFeatureEnv";
import { decryptString, encryptString } from "@/modules/encrypt";

import { decodeUtf8String, encodeUtf8Bytes } from "./bytesCodec";
import {
    isConnectedServiceCredentialMetadataV3,
    type ConnectedServiceCredentialMetadataV3,
} from "./credentialMetadataV3";

/**
 * At-rest storage for plain-account (server-readable) connected-service credentials (metadata v3).
 * Shared by the /v3 credential routes and server-side provisioning so both read/write one format.
 */

export function resolvePlainCredentialAtRestStoragePolicy(env: NodeJS.ProcessEnv): "none" | "server_sealed" {
    const encryption = readEncryptionFeatureEnv(env);
    return encryption.plainAccountCredentialsAtRest === "none" ? "none" : "server_sealed";
}

export function buildPlainCredentialAtRestKeyPath(params: { accountId: string; serviceId: string; profileId: string }): string[] {
    return ["storage", "connect_credential", params.accountId, params.serviceId, params.profileId, "v1"];
}

export function buildPlainCredentialMetadataV3(
    record: ConnectedServiceCredentialRecordV1,
    storage: ConnectedServiceCredentialMetadataV3["storage"],
): ConnectedServiceCredentialMetadataV3 {
    const { expiresAt: _expiresAt, ...metadata } = buildConnectedServiceCredentialMetadata(record);
    return { v: 3, storage, ...metadata };
}

/** Seals a credential record for storage on the given account/profile according to the at-rest policy. */
export function sealPlainCredentialRecordForStorage(params: Readonly<{
    accountId: string;
    serviceId: string;
    profileId: string;
    record: ConnectedServiceCredentialRecordV1;
    env: NodeJS.ProcessEnv;
}>): { token: Uint8Array<ArrayBuffer>; metadata: ConnectedServiceCredentialMetadataV3; json: string } {
    const json = JSON.stringify(params.record);
    const atRest = resolvePlainCredentialAtRestStoragePolicy(params.env);
    const keyPath = buildPlainCredentialAtRestKeyPath(params);
    const token = atRest === "server_sealed"
        ? (encryptString(keyPath, json) as Uint8Array<ArrayBuffer>)
        : encodeUtf8Bytes(json);
    const metadata = buildPlainCredentialMetadataV3(params.record, atRest === "server_sealed" ? "server_sealed_json_v1" : "plain_json_v1");
    return { token, metadata, json };
}

export type OpenPlainCredentialRowResult =
    | Readonly<{ ok: true; record: ConnectedServiceCredentialRecordV1 }>
    | Readonly<{ ok: false; reason: "unsupported_format" }>;

/** Opens a stored plain-account credential row (metadata v3) and verifies its service/profile binding. */
export function openPlainCredentialRow(params: Readonly<{
    accountId: string;
    serviceId: string;
    profileId: string;
    token: Uint8Array;
    metadata: unknown;
}>): OpenPlainCredentialRowResult {
    if (!isConnectedServiceCredentialMetadataV3(params.metadata)) return { ok: false, reason: "unsupported_format" };
    let parsed: unknown;
    try {
        const json = params.metadata.storage === "server_sealed_json_v1"
            ? decryptString(buildPlainCredentialAtRestKeyPath(params), params.token as any)
            : decodeUtf8String(params.token);
        parsed = JSON.parse(json);
    } catch {
        return { ok: false, reason: "unsupported_format" };
    }
    const record = ConnectedServiceCredentialRecordV1Schema.safeParse(parsed);
    if (!record.success) return { ok: false, reason: "unsupported_format" };
    try {
        assertConnectedServiceCredentialRecordBinding({
            binding: { serviceId: params.serviceId as any, profileId: params.profileId },
            record: record.data,
        });
    } catch {
        return { ok: false, reason: "unsupported_format" };
    }
    return { ok: true, record: record.data };
}
