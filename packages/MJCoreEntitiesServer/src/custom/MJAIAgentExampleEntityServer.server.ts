import { RegisterClass } from "@memberjunction/global";
import {
    BaseEntity,
    EntityDeleteOptions,
    EntitySaveOptions,
    type IMetadataProvider,
    LogError,
    type PostCommitTask,
    type PostCommitToken,
    SimpleEmbeddingResult,
} from "@memberjunction/core";
import { MJAIAgentExampleEntity } from "@memberjunction/core-entities";
import { EmbedTextLocalHelper, IsLocalEmbeddingStaleHelper } from "./util";
import { AIEngine } from "@memberjunction/aiengine";

interface PostCommitCapableProvider {
    readonly TransactionDepth?: number;
    CapturePostCommitToken?: () => PostCommitToken | undefined;
    RunAfterCommit?: (task: PostCommitTask, description?: string, token?: PostCommitToken) => void;
}

function asPostCommitProvider(provider: unknown): PostCommitCapableProvider | null {
    if (!provider || typeof provider !== 'object') {
        return null;
    }
    const candidate = provider as PostCommitCapableProvider;
    return typeof candidate.RunAfterCommit === 'function' ? candidate : null;
}

/** Returns true only when global `AIEngine.Instance` targets the same database provider as `provider` (Opus R15-H6). */
function isAIEngineBoundToProvider(provider: unknown): boolean {
    if (!provider || typeof provider !== 'object') {
        return true;
    }
    const aiInst = AIEngine.Instance as unknown as {
        readonly ProviderToUse?: { readonly InstanceConnectionString?: string | null } | null;
        readonly Base?: { readonly ProviderToUse?: { readonly InstanceConnectionString?: string | null } | null };
    };
    const bound = aiInst.ProviderToUse ?? aiInst.Base?.ProviderToUse ?? null;
    const reqConn = typeof (provider as { InstanceConnectionString?: unknown }).InstanceConnectionString === 'string'
        ? (provider as { InstanceConnectionString: string }).InstanceConnectionString.trim()
        : '';
    if (!bound) {
        return !reqConn;
    }
    if (bound === provider) {
        return true;
    }
    const boundConn = typeof bound.InstanceConnectionString === 'string' ? bound.InstanceConnectionString.trim() : '';
    return Boolean(boundConn && reqConn && boundConn === reqConn);
}

/**
 * Server-side extension of MJAIAgentExampleEntity that:
 *   1. Auto-generates an embedding when the ExampleInput field is new or dirty.
 *   2. Keeps `AIEngine._exampleVectorService` in sync with the example's persisted Status,
 *      deferring publication until commit when inside a transaction (Astra R15-H9) and
 *      refusing to leak secondary-database examples into the primary vector index (Opus R15-H6).
 */
@RegisterClass(BaseEntity, 'MJ: AI Agent Examples')
export class MJAIAgentExampleEntityServer extends MJAIAgentExampleEntity {
    /**
     * Override EmbedTextLocal to use helper
     */
    protected override async EmbedTextLocal(textToEmbed: string): Promise<SimpleEmbeddingResult> {
        return EmbedTextLocalHelper(this, textToEmbed);
    }

    /** A stored vector from a model other than the default local one is re-embedded on save. */
    protected override async IsEmbeddingStale(embeddingModelID: string | null): Promise<boolean> {
        return IsLocalEmbeddingStaleHelper(this, embeddingModelID);
    }

    override async Save(options?: EntitySaveOptions): Promise<boolean> {
        try {
            // 1. Generate/refresh the embedding. GenerateEmbedding skips it unless the ExampleInput is
            //    new or dirty, or its stored vector is from another model (IsEmbeddingStale).
            if (this.ExampleInput && this.ExampleInput.trim().length > 0) {
                await this.GenerateEmbeddingByFieldName("ExampleInput", "EmbeddingVector", "EmbeddingModelID", "EmbeddingVectorBinary");
            } else if (!this.ExampleInput || this.ExampleInput.trim().length === 0) {
                this.EmbeddingVector = null;
                this.EmbeddingVectorBinary = null;
                this.EmbeddingModelID = null;
            }

            // Capture post-commit token before super.Save() so transactional saves publish only on commit (Astra R15-H9).
            const postCommitProvider = asPostCommitProvider(this.ProviderToUse);
            const inTx = Boolean(postCommitProvider && (postCommitProvider.TransactionDepth ?? 0) > 0);
            const postCommitToken = inTx ? postCommitProvider?.CapturePostCommitToken?.() : undefined;

            // 2. Persist first — only touch the in-memory vector service on a successful save.
            const saved = await super.Save(options);
            if (!saved) return false;

            // 3. Sync the in-memory vector service ONLY when bound to the same DB provider, deferred until commit in a tx.
            if (!isAIEngineBoundToProvider(this.ProviderToUse)) {
                return true;
            }
            const shouldIndex = this.Status === 'Active' && Boolean(this.EmbeddingVectorBinary || this.EmbeddingVector);
            const exampleId = this.ID;
            const syncVector = async (): Promise<void> => {
                await AIEngine.Instance.EnsureLoaded();
                if (shouldIndex) {
                    AIEngine.Instance.AddOrUpdateSingleExampleEmbedding(this);
                } else if (exampleId) {
                    AIEngine.Instance.RemoveSingleExampleEmbedding(exampleId);
                }
            };
            if (inTx && postCommitProvider?.RunAfterCommit) {
                postCommitProvider.RunAfterCommit(syncVector, `AIEngine example vector sync (${exampleId})`, postCommitToken);
            } else {
                await syncVector();
            }
            return true;
        } catch (e) {
            LogError('Failed to save AI Agent Example:', e);
            // Let the parent class handle LatestResult error propagation
            return false;
        }
    }

    override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        const id = this.ID;
        const postCommitProvider = asPostCommitProvider(this.ProviderToUse);
        const inTx = Boolean(postCommitProvider && (postCommitProvider.TransactionDepth ?? 0) > 0);
        const postCommitToken = inTx ? postCommitProvider?.CapturePostCommitToken?.() : undefined;

        const deleted = await super.Delete(options);
        if (deleted && id && isAIEngineBoundToProvider(this.ProviderToUse)) {
            const removeVector = async (): Promise<void> => {
                AIEngine.Instance.RemoveSingleExampleEmbedding(id);
            };
            if (inTx && postCommitProvider?.RunAfterCommit) {
                postCommitProvider.RunAfterCommit(removeVector, `AIEngine example vector removal (${id})`, postCommitToken);
            } else {
                await removeVector();
            }
        }
        return deleted;
    }
}