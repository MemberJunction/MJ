/**
 * @fileoverview Resolves and executes `Document Parser` models (`BaseDocumentParser`) through
 * `AIEngine`, MJ Credentials, and `ClassFactory`, with vendor failover and cancellation support.
 *
 * Shared by both the content pipeline (`DocumentLayoutExtractor`) and core actions
 * (`Parse Document Layout`, `PDF Extractor` fallback) so neither hard-codes a vendor or
 * invents a separate credential path.
 *
 * @module @memberjunction/ai-prompts
 */

import { MJGlobal, NormalizeUUID, UUIDsEqual } from '@memberjunction/global';
import { AIEngine } from '@memberjunction/aiengine';
import {
    BaseDocumentParser,
    CredentialScopeAllows,
    ErrorAnalyzer,
    IsRequestAborted,
} from '@memberjunction/ai';
import { AIPromptParams, MJAIModelEntityExtended } from '@memberjunction/ai-core-plus';
import { BaseModelRunner, DriverCapabilities } from '../BaseModelRunner';
import { FindVendorDefaultCredential } from '../PlatformCredentialResolver';
import {
    AIDocumentParserRunParams,
    AIDocumentParserRunResult,
    DocumentParserSelectionOptions,
    ResolvedDocumentParser,
} from './document-parser-runner.types';

/** Exact `MJ: AI Model Types.Name` for document layout parser models. */
export const DOCUMENT_PARSER_MODEL_TYPE = 'Document Parser';

interface DocumentParserCandidate {
    Model: MJAIModelEntityExtended;
    VendorID?: string;
    VendorName?: string;
    DriverClass: string;
    APIName?: string;
    Priority: number;
    PowerRank: number;
    RequiresAPIKey: boolean;
    RequiresExplicitVendorOptIn: boolean;
}

/**
 * Resolves and executes `Document Parser` models registered against {@link BaseDocumentParser}.
 *
 * Candidate ordering:
 * 1. Active `MJ: AI Models` whose `AIModelType` is `'Document Parser'` (filtered by `ModelID`,
 *    `ModelName`, and/or `VendorName` when the caller specifies them).
 * 2. Active `Inference Provider` `MJ: AI Model Vendors` rows sorted by `Priority` ascending
 *    (lower = higher priority), then `Model.PowerRank` descending.
 * 3. Credential resolution through the standard MJ hierarchy: per-request `CredentialID` ->
 *    `AICredentialBinding` (ModelVendor -> Vendor -> CredentialType default) -> runtime `APIKeys` ->
 *    `AI_VENDOR_API_KEY__<DriverClass>` -> keyless local drivers (when opted in or configured via
 *    endpoint env var / explicit model selection).
 */
export class AIDocumentParserRunner extends BaseModelRunner {
    /** Document parsing runs only on `Document Parser` models. */
    public override get RequiredModelType(): string {
        return DOCUMENT_PARSER_MODEL_TYPE;
    }

    protected override get DefaultLogCategory(): string {
        return 'AIDocumentParserRunner';
    }

    /**
     * Reads static capability flags off `BaseDocumentParser` registrations rather than `BaseLLM`.
     */
    protected override GetDriverCapabilities(driverClass: string): DriverCapabilities {
        const registration = MJGlobal.Instance.ClassFactory?.GetRegistration?.(BaseDocumentParser, driverClass);
        const subClass = registration?.SubClass as
            | { RequiresAPIKey?: boolean; RequiresExplicitVendorOptIn?: boolean }
            | undefined;
        return {
            RequiresAPIKey: subClass?.RequiresAPIKey !== false,
            RequiresExplicitVendorOptIn: subClass?.RequiresExplicitVendorOptIn === true,
        };
    }

    /**
     * Document parser drivers are HTTP endpoints (never local host CLI binaries), so keyless drivers
     * such as `OpenAICompatibleDocumentParser` and `OllamaDocumentParser` may still run under
     * `PlatformOnly` or `RuntimeOnly` when an explicit credential (`credentialId`, platform binding,
     * or runtime `apiKeys` entry carrying the endpoint) is supplied. Only keyless environment
     * fallthrough requires `Environment` scope.
     */
    protected override HasCredentialsAvailable(
        driverClass: string,
        promptId: string | undefined,
        modelId: string | undefined,
        vendorId: string | undefined,
        params?: AIPromptParams,
    ): boolean {
        if (params?.credentialId) {
            return true;
        }
        if (
            CredentialScopeAllows(params?.CredentialScope, 'PlatformCredential') &&
            modelId &&
            this.hasVendorOrModelBinding(modelId, vendorId)
        ) {
            return true;
        }
        if (params?.apiKeys?.some((k) => k.driverClass === driverClass && Boolean(k.apiKey?.trim()))) {
            return true;
        }
        return super.HasCredentialsAvailable(driverClass, promptId, modelId, vendorId, params);
    }

    /**
     * Resolves all credentialed `Document Parser` candidates matching `options`, ordered by priority.
     * Returns an empty list when no matching parser model has credentials/configuration available.
     */
    public async ResolveCandidates(options: DocumentParserSelectionOptions): Promise<ResolvedDocumentParser[]> {
        if (!options?.ContextUser) {
            throw new Error('AIDocumentParserRunner requires ContextUser');
        }
        await AIEngine.Instance.Config(false, options.ContextUser, options.Provider ?? this._provider);

        const candidates = this.collectCandidates(options);
        if (candidates.length === 0) {
            return [];
        }

        const promptParams = this.buildCredentialParams(options);
        const explicitTarget = Boolean(options.ModelID || options.ModelName || options.VendorName);
        const resolved: ResolvedDocumentParser[] = [];

        for (const candidate of candidates) {
            if (!this.isCandidateAvailable(candidate, promptParams, explicitTarget)) {
                continue;
            }
            const apiKey = await this.resolveCandidateKey(candidate, promptParams);
            if (apiKey === null) {
                continue;
            }
            const created = MJGlobal.Instance.ClassFactory.TryCreateInstance<BaseDocumentParser>(
                BaseDocumentParser,
                candidate.DriverClass,
                apiKey,
                candidate.APIName,
            );
            if (!created.Resolved || !created.Instance) {
                continue;
            }
            resolved.push({
                Driver: created.Instance,
                ModelID: candidate.Model.ID,
                ModelName: candidate.Model.Name,
                VendorID: candidate.VendorID,
                VendorName: candidate.VendorName,
                DriverClass: candidate.DriverClass,
                APIName: candidate.APIName,
            });
        }

        return resolved;
    }

    /**
     * Resolves the highest-priority available `Document Parser` driver matching `options`, or `null`
     * when none is configured.
     */
    public async ResolveParser(options: DocumentParserSelectionOptions): Promise<ResolvedDocumentParser | null> {
        const candidates = await this.ResolveCandidates(options);
        return candidates[0] ?? null;
    }

    /**
     * Parses a single page image with automatic failover across configured `Document Parser` candidates.
     * Never throws; returns `ErrorCode: 'NO_PARSER_CONFIGURED'` when no parser is available.
     */
    public async ParsePage(params: AIDocumentParserRunParams): Promise<AIDocumentParserRunResult> {
        const startMs = Date.now();
        if (params.Signal?.aborted) {
            return {
                Success: false,
                ErrorCode: 'CANCELLED',
                ErrorMessage: 'Document layout parsing was cancelled before starting',
                ExecutionTimeMS: Date.now() - startMs,
            };
        }

        let candidates: readonly ResolvedDocumentParser[];
        if (params.PreResolvedCandidates !== undefined) {
            candidates = params.PreResolvedCandidates;
        } else {
            try {
                candidates = await this.ResolveCandidates(params);
            } catch (error: unknown) {
                return {
                    Success: false,
                    ErrorCode: 'PARSER_ERROR',
                    ErrorMessage: error instanceof Error ? error.message : String(error),
                    ExecutionTimeMS: Date.now() - startMs,
                };
            }
        }

        if (candidates.length === 0) {
            return {
                Success: false,
                ErrorCode: 'NO_PARSER_CONFIGURED',
                ErrorMessage: this.noParserMessage(params),
                ExecutionTimeMS: Date.now() - startMs,
            };
        }

        let lastErrorMessage = 'Document parser failed';
        let lastCandidate: ResolvedDocumentParser = candidates[0];

        for (const candidate of candidates) {
            if (params.Signal?.aborted) {
                return {
                    Success: false,
                    ErrorCode: 'CANCELLED',
                    ErrorMessage: 'Document layout parsing was cancelled',
                    ModelID: candidate.ModelID,
                    ModelName: candidate.ModelName,
                    VendorName: candidate.VendorName,
                    DriverClass: candidate.DriverClass,
                    ExecutionTimeMS: Date.now() - startMs,
                };
            }

            lastCandidate = candidate;
            const attempt = await this.runCandidate(candidate, params);
            if (attempt.Success && attempt.Result) {
                return {
                    Success: true,
                    Result: attempt.Result,
                    ModelID: candidate.ModelID,
                    ModelName: candidate.ModelName,
                    VendorName: candidate.VendorName,
                    DriverClass: candidate.DriverClass,
                    ExecutionTimeMS: Date.now() - startMs,
                };
            }

            lastErrorMessage = attempt.ErrorMessage ?? lastErrorMessage;
            if (attempt.Cancelled) {
                return {
                    Success: false,
                    ErrorCode: 'CANCELLED',
                    ErrorMessage: lastErrorMessage,
                    ModelID: candidate.ModelID,
                    ModelName: candidate.ModelName,
                    VendorName: candidate.VendorName,
                    DriverClass: candidate.DriverClass,
                    ExecutionTimeMS: Date.now() - startMs,
                };
            }
            if (!attempt.CanFailover) {
                break;
            }
        }

        return {
            Success: false,
            ErrorCode: 'PARSER_ERROR',
            ErrorMessage: lastErrorMessage,
            ModelID: lastCandidate.ModelID,
            ModelName: lastCandidate.ModelName,
            VendorName: lastCandidate.VendorName,
            DriverClass: lastCandidate.DriverClass,
            ExecutionTimeMS: Date.now() - startMs,
        };
    }

    private async runCandidate(
        candidate: ResolvedDocumentParser,
        params: AIDocumentParserRunParams,
    ): Promise<{ Success: boolean; Result?: import('@memberjunction/ai').ParsePageResult; ErrorMessage?: string; Cancelled?: boolean; CanFailover: boolean }> {
        const hasTimeout = typeof params.TimeoutMS === 'number' && params.TimeoutMS > 0;
        const scopedController = params.Signal || hasTimeout ? new AbortController() : undefined;
        let timedOut = false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        let onParentAbort: (() => void) | undefined;

        if (scopedController) {
            if (params.Signal) {
                if (params.Signal.aborted) {
                    scopedController.abort(params.Signal.reason);
                } else {
                    onParentAbort = () => scopedController.abort(params.Signal?.reason);
                    params.Signal.addEventListener('abort', onParentAbort, { once: true });
                }
            }
            if (hasTimeout) {
                timer = setTimeout(() => {
                    timedOut = true;
                    scopedController.abort(new Error(`Document parser timed out after ${params.TimeoutMS}ms`));
                }, params.TimeoutMS);
            }
        }

        try {
            const parsed = await candidate.Driver.ParsePage({
                Image: params.Image,
                MimeType: params.MimeType,
                PageNumber: params.PageNumber,
                Model: candidate.APIName,
                Signal: scopedController?.signal,
                Options: params.Options,
            });
            return { Success: true, Result: parsed, CanFailover: false };
        } catch (error: unknown) {
            if (!timedOut && IsRequestAborted(error, params.Signal)) {
                return {
                    Success: false,
                    Cancelled: true,
                    ErrorMessage: error instanceof Error ? error.message : 'Document layout parsing was cancelled',
                    CanFailover: false,
                };
            }
            const errorInfo = ErrorAnalyzer.AnalyzeError(error, candidate.VendorName);
            const message = error instanceof Error ? error.message : String(error);
            return {
                Success: false,
                ErrorMessage: message,
                CanFailover: timedOut || errorInfo.canFailover !== false,
            };
        } finally {
            if (timer) {
                clearTimeout(timer);
            }
            if (params.Signal && onParentAbort) {
                params.Signal.removeEventListener('abort', onParentAbort);
            }
        }
    }

    private collectCandidates(options: DocumentParserSelectionOptions): DocumentParserCandidate[] {
        const models = AIEngine.Instance.Models.filter((m) => this.isDocumentParserModel(m, options));
        const candidates: DocumentParserCandidate[] = [];

        for (const model of models) {
            const modelVendors = AIEngine.Instance.ModelVendorsByModelID.get(NormalizeUUID(model.ID)) ?? [];
            const activeInferenceVendors = modelVendors.filter((mv) =>
                mv.Status === 'Active' &&
                mv.DriverClass &&
                mv.DriverClass.trim().length > 0 &&
                this.IsInferenceProvider(mv),
            );

            for (const mv of activeInferenceVendors) {
                const vendor = mv.VendorID ? AIEngine.Instance.VendorsByID.get(NormalizeUUID(mv.VendorID)) : undefined;
                const vendorName = vendor?.Name ?? mv.Vendor ?? undefined;
                if (options.VendorName && vendorName?.trim().toLowerCase() !== options.VendorName.trim().toLowerCase()) {
                    continue;
                }
                const driverClass = mv.DriverClass!.trim();
                const caps = this.GetDriverCapabilities(driverClass);
                candidates.push({
                    Model: model,
                    VendorID: mv.VendorID ?? undefined,
                    VendorName: vendorName,
                    DriverClass: driverClass,
                    APIName: mv.APIName?.trim() || model.APIName?.trim() || undefined,
                    Priority: mv.Priority ?? Number.MAX_SAFE_INTEGER,
                    PowerRank: model.PowerRank ?? 0,
                    RequiresAPIKey: caps.RequiresAPIKey,
                    RequiresExplicitVendorOptIn: caps.RequiresExplicitVendorOptIn,
                });
            }
        }

        // Priority ascending (lower = higher priority); break ties by PowerRank descending
        candidates.sort((a, b) => {
            if (a.Priority !== b.Priority) {
                return a.Priority - b.Priority;
            }
            return b.PowerRank - a.PowerRank;
        });

        return candidates;
    }

    private isDocumentParserModel(model: MJAIModelEntityExtended, options: DocumentParserSelectionOptions): boolean {
        if (!model.IsActive) {
            return false;
        }
        const modelType = model.AIModelType?.trim().toLowerCase();
        if (modelType !== DOCUMENT_PARSER_MODEL_TYPE.toLowerCase()) {
            const typeRow = model.AIModelTypeID
                ? AIEngine.Instance.ModelTypesByID.get(NormalizeUUID(model.AIModelTypeID))
                : undefined;
            if (typeRow?.Name?.trim().toLowerCase() !== DOCUMENT_PARSER_MODEL_TYPE.toLowerCase()) {
                return false;
            }
        }
        if (options.ModelID && !UUIDsEqual(model.ID, options.ModelID)) {
            return false;
        }
        if (options.ModelName && model.Name?.trim().toLowerCase() !== options.ModelName.trim().toLowerCase()) {
            return false;
        }
        return true;
    }

    private isCandidateAvailable(
        candidate: DocumentParserCandidate,
        promptParams: AIPromptParams,
        explicitTarget: boolean,
    ): boolean {
        const hasCreds = this.HasCredentialsAvailable(
            candidate.DriverClass,
            undefined,
            candidate.Model.ID,
            candidate.VendorID,
            promptParams,
        );
        if (!hasCreds) {
            return false;
        }
        // Keyless drivers marked RequiresExplicitVendorOptIn (e.g. OllamaDocumentParser) are only
        // auto-selected when explicitly requested, bound to a platform credential, or configured via
        // an explicit driver/endpoint environment variable — preventing accidental localhost probes
        // in environments expecting NO_PARSER_CONFIGURED.
        if (candidate.RequiresExplicitVendorOptIn && !explicitTarget) {
            const envAllowed = CredentialScopeAllows(promptParams.CredentialScope, 'Environment');
            const hasExplicitKey = Boolean(
                promptParams.credentialId ||
                promptParams.apiKeys?.some((k) => k.driverClass === candidate.DriverClass) ||
                (envAllowed && process.env[`AI_VENDOR_API_KEY__${candidate.DriverClass}`]),
            );
            const hasEndpointEnv = envAllowed && this.hasEndpointEnvForDriver(candidate.DriverClass);
            const hasPlatformBinding = CredentialScopeAllows(promptParams.CredentialScope, 'PlatformCredential') &&
                this.hasVendorOrModelBinding(candidate.Model.ID, candidate.VendorID);
            if (!hasExplicitKey && !hasEndpointEnv && !hasPlatformBinding) {
                return false;
            }
        }
        return true;
    }

    private hasVendorOrModelBinding(modelId: string, vendorId: string | undefined): boolean {
        const activeRows = (AIEngine.Instance.ModelVendorsByModelID.get(NormalizeUUID(modelId)) ?? []).filter(
            (mv) => mv.Status === 'Active' && vendorId && mv.VendorID && UUIDsEqual(mv.VendorID, vendorId),
        );
        if (activeRows.some((mv) => AIEngine.Instance.HasCredentialBindings('ModelVendor', mv.ID))) {
            return true;
        }
        if (vendorId && AIEngine.Instance.HasCredentialBindings('Vendor', vendorId)) {
            return true;
        }
        return Boolean(vendorId && FindVendorDefaultCredential(vendorId) !== null);
    }

    private hasEndpointEnvForDriver(driverClass: string): boolean {
        const env = process.env;
        if (driverClass === 'OllamaDocumentParser') {
            return Boolean(env['OLLAMA_BASE_URL']?.trim() || env['OLLAMA_HOST']?.trim());
        }
        if (driverClass === 'OpenAICompatibleDocumentParser') {
            return Boolean(env['VLLM_BASE_URL']?.trim() || env['OPENAI_COMPATIBLE_DOCUMENT_PARSER_BASE_URL']?.trim());
        }
        if (driverClass === 'NvidiaNimDocumentParser') {
            return Boolean(env['NVIDIA_NIM_BASE_URL']?.trim());
        }
        return false;
    }

    private async resolveCandidateKey(
        candidate: DocumentParserCandidate,
        promptParams: AIPromptParams,
    ): Promise<string | null> {
        try {
            return await this.ResolveCredentialForExecution(
                candidate.DriverClass,
                undefined,
                candidate.Model.ID,
                candidate.VendorID,
                promptParams,
            );
        } catch {
            if (!candidate.RequiresAPIKey && CredentialScopeAllows(promptParams.CredentialScope, 'Environment')) {
                return '';
            }
            return null;
        }
    }

    private buildCredentialParams(options: DocumentParserSelectionOptions): AIPromptParams {
        const promptParams = new AIPromptParams();
        promptParams.contextUser = options.ContextUser;
        promptParams.apiKeys = options.APIKeys;
        promptParams.CredentialScope = options.CredentialScope;
        promptParams.credentialId = options.CredentialID;
        if (options.Provider ?? this._provider) {
            promptParams.provider = options.Provider ?? this._provider;
        }
        return promptParams;
    }

    private noParserMessage(options: DocumentParserSelectionOptions): string {
        const filters: string[] = [];
        if (options.ModelName) {
            filters.push(`model '${options.ModelName}'`);
        }
        if (options.ModelID) {
            filters.push(`model ID '${options.ModelID}'`);
        }
        if (options.VendorName) {
            filters.push(`vendor '${options.VendorName}'`);
        }
        const suffix = filters.length > 0 ? ` matching ${filters.join(', ')}` : '';
        return `No active '${DOCUMENT_PARSER_MODEL_TYPE}' model${suffix} has credentials or endpoint configuration available.`;
    }
}
