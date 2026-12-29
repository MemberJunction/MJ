import type {
    HarborImportPreviewData,
    HarborPreviewFile,
    HarborPreviewIssue,
    HarborPreviewReward,
    HarborPreviewTestMapping,
} from './harbor-import-preview.component';

/**
 * Browser-safe structural wire shape matching the JSON emitted by
 * `mj harbor import --json` (from `@memberjunction/testing-harbor`).
 *
 * Kept structurally local so `@memberjunction/ng-testing` never pulls in
 * Node-only modules (`node:fs`, `node:zlib`, `node:crypto`).
 */
export interface HarborImportResultPayload {
    SourceFormat: string;
    Validation: {
        IsValid: boolean;
        TaskDigestSha256: string | null;
        Manifest: {
            Task: {
                Id: string;
                Title?: string;
                TimeoutSec?: number;
            };
            Sandbox?: {
                Image?: string;
                NetworkPolicy?: 'none' | 'restricted' | 'allow';
            };
        } | null;
        HasPinnedImage: boolean;
        TotalBytes: number;
        FileCount: number;
        Issues: HarborPreviewIssue[];
        Files: HarborPreviewFile[];
        Reward: HarborPreviewReward | null;
    };
    Mapping: {
        Name: string;
        Description: string;
        MaxExecutionTimeMS: number | null;
        Tags: string;
        Configuration: {
            schemaVersion: number;
            harbor?: {
                taskId: string;
                taskDigestSha256: string;
                imageDigest?: string;
                timeoutSec?: number;
            };
        };
    } | null;
}

/**
 * Adapts a serialized `HarborImportResult` JSON payload (e.g. from `mj harbor import --json`
 * or an RPC response) into the browser-safe {@link HarborImportPreviewData} view model
 * consumed by `<mj-harbor-import-preview>`.
 */
export function AdaptHarborImportResultToPreview(
    payload: HarborImportResultPayload | null | undefined,
): HarborImportPreviewData | null {
    if (!payload || !payload.Validation) {
        return null;
    }
    const validation = payload.Validation;
    const manifest = validation.Manifest;
    const taskId = manifest?.Task.Id ?? payload.Mapping?.Configuration.harbor?.taskId ?? '(unknown)';
    const targetMapping = adaptTargetMapping(payload.Mapping);

    return {
        TaskId: taskId,
        Title: manifest?.Task.Title,
        SourceFormat: payload.SourceFormat,
        IsValid: validation.IsValid,
        TaskDigestSha256: validation.TaskDigestSha256,
        ImageDigest: manifest?.Sandbox?.Image,
        HasPinnedImage: validation.HasPinnedImage,
        NetworkPolicy: manifest?.Sandbox?.NetworkPolicy,
        TimeoutSec: manifest?.Task.TimeoutSec,
        TotalBytes: validation.TotalBytes,
        FileCount: validation.FileCount,
        Issues: validation.Issues,
        Files: validation.Files,
        Reward: validation.Reward,
        TargetMapping: targetMapping,
    };
}

function adaptTargetMapping(
    mapping: HarborImportResultPayload['Mapping'],
): HarborPreviewTestMapping | null {
    const harbor = mapping?.Configuration.harbor;
    if (!mapping || !harbor) {
        return null;
    }
    return {
        Name: mapping.Name,
        Description: mapping.Description,
        MaxExecutionTimeMS: mapping.MaxExecutionTimeMS,
        Tags: parseTagsJson(mapping.Tags),
        SchemaVersion: mapping.Configuration.schemaVersion,
        TaskId: harbor.taskId,
        TaskDigestSha256: harbor.taskDigestSha256,
        ImageDigest: harbor.imageDigest,
        TimeoutSec: harbor.timeoutSec,
    };
}

function parseTagsJson(tagsJson: string): string[] {
    try {
        const parsed = JSON.parse(tagsJson) as unknown;
        if (!Array.isArray(parsed)) {
            return [];
        }
        return parsed.filter((item): item is string => typeof item === 'string');
    } catch {
        return [];
    }
}
