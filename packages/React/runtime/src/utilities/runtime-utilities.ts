/**
 * @fileoverview The `utilities` prop every interactive component receives — `md`, `rv`, `rq`, `ai`,
 * `geoDataEngine`, `ml` — built over MemberJunction core.
 * @module @memberjunction/react-runtime/utilities
 *
 * ## Why this is not in the Angular package
 *
 * It was, for its whole life, and it imports nothing from `@angular/*`: 450 lines of pure
 * TypeScript over `@memberjunction/core`, `core-entities` and `graphql-dataprovider`. That made it
 * unreachable from any non-Angular host, and `utilities` is not an Angular concept — it is the
 * data surface the component contract promises. A React Native host either reimplemented it or
 * passed `{}` and shipped components that could not read a row.
 *
 * It lives here, beside the compiler and prop-builder that the same components go through, so every
 * host builds the same `utilities` object from the same code. A second implementation would drift
 * the moment either side added a capability — and the components asking for `utilities.rv.RunView`
 * are authored once, for both.
 *
 * ## Overriding
 *
 * `createRuntimeUtilities` resolves through `MJGlobal.ClassFactory`, so a host that registers a
 * higher-priority subclass of {@link RuntimeUtilities} gets it — on every host, browser included.
 *
 * It did not always. The factory used to consult `ClassFactory` only when
 * `typeof window === 'undefined'`, which made the `@RegisterClass` registration below inert on
 * every browser and React Native host: the base class still worked, but nobody could substitute
 * one. Removing the guard changes nothing for an app that registers no subclass — with a null key
 * `CreateInstance` matches the base's own registration and constructs the same class the fallback
 * would have — and makes the documented extension point real for the ones that do.
 */

import {
  BaseRemotableOperation,
  Metadata,
  RunView,
  RunQuery,
  RunViewParams,
  RunQueryParams,
  LogError,
  IMetadataProvider,
  IRemoteOperationProvider,
  IRunQueryProvider,
  UserInfo
} from '@memberjunction/core';

import { MJGlobal, RegisterClass } from '@memberjunction/global';
import { GeoDataEngine } from '@memberjunction/core-entities';
import {
  ComponentUtilities,
  IsValidOperationKey,
  JsonObject,
  JsonValue,
  SimpleAITools,
  SimpleGeoDataEngine,
  SimpleMetadata,
  SimpleMLTools,
  SimpleMLModelInfo,
  SimpleMLListModelsFilter,
  SimpleMLScoreResult,
  SimpleOperationExecuteResult,
  SimpleQueryUtilities,
  SimpleRemoteOperations,
  SimpleRunQuery,
  SimpleRunView,
  SimpleViewingUtilities,
  SimpleExecutePromptParams,
  SimpleExecutePromptResult,
  SimpleEmbedTextParams,
  SimpleEmbedTextResult,
  SimpleDecideParams,
  SimpleDecideResult
} from '@memberjunction/interactive-component-types';
import { CreateInRealmViewingTransport, CreateViewingUtilities } from './viewing-utilities';
import { CreateInRealmQueryingTransport, CreateQueryingUtilities } from './querying-utilities';
import type { GraphQLAIClient } from '@memberjunction/graphql-dataprovider';
import { SimpleVectorService } from '@memberjunction/ai-vectors-memory';
import {
  MJMLModelEntity,
  PredictiveStudioScoreRecordSetOperation,
  PredictiveStudioScoreRecordSetInput
} from '@memberjunction/core-entities';

// Hosts may load a different copy of the provider package. Check only the requested method
// when called, so rendering a data-only component never initializes an optional AI client.
type RuntimeProvider = IMetadataProvider & {
  readonly AI?: Partial<Pick<GraphQLAIClient, 'ExecuteSimplePrompt' | 'EmbedText' | 'RunDecision'>>;
};

/**
 * Optional configuration controlling policy-gated `utilities.ops` execution
 * for in-realm hosts (default-deny when `AllowedOperations` is omitted).
 */
export interface RuntimeUtilitiesOptions {
  /** Exact allowlisted `BaseRemotableOperation` keys permitted on `utilities.ops.Execute`. */
  AllowedOperations?: readonly string[];
  /** Optional custom executor overriding `MJGlobal.Instance.ClassFactory` lookup. */
  OperationExecutor?: (operationKey: string, input: JsonObject) => Promise<SimpleOperationExecuteResult>;
}

/**
 * Base class for providing runtime utilities to React components in Angular.
 * This class can be extended and registered with MJ's ClassFactory
 * to provide custom implementations of data access methods.
 */
@RegisterClass(RuntimeUtilities, 'RuntimeUtilities')
export class RuntimeUtilities {
  private debug: boolean = false;
  /**
   * Builds the complete utilities object for React components
   * This is the main method that components will use
   *
   * @param provider the host's provider. A React component mounted under a non-default provider
   *        passes its own `ProviderToUse`; omitting it falls back to the global default, named
   *        explicitly rather than reached for via `new Metadata()`.
   */
  public BuildUtilities(
    debug: boolean = false,
    provider?: IMetadataProvider,
    options?: RuntimeUtilitiesOptions
  ): ComponentUtilities {
    this.debug = debug;
    return this.setupUtilities(provider ?? Metadata.Provider, options);
  }

  /** @deprecated Use {@link BuildUtilities}. */
  public buildUtilities(
    debug: boolean = false,
    provider?: IMetadataProvider,
    options?: RuntimeUtilitiesOptions
  ): ComponentUtilities {
    return this.BuildUtilities(debug, provider, options);
  }

  /**
   * Sets up the utilities object - copied from skip-chat implementation
   */
  private setupUtilities(md: IMetadataProvider, options?: RuntimeUtilitiesOptions): ComponentUtilities {
    const rv = RunView.FromMetadataProvider(md);
    const rq = new RunQuery(md as unknown as IRunQueryProvider);
    const u: ComponentUtilities = {
      md: this.createSimpleMetadata(md),
      rv: this.createSimpleRunView(rv),
      rq: this.createSimpleRunQuery(rq),
      ai: this.createSimpleAITools(md),
      geoDataEngine: this.createSimpleGeoDataEngine(),
      ml: this.createSimpleMLTools(md),
      views: this.createSimpleViewingUtilities(md, rv),
      queries: this.createSimpleQueryingUtilities(md, rq),
      ops: this.createSimpleRemoteOperations(md, options)
    };
    return u;
  }

  private createSimpleViewingUtilities(md: IMetadataProvider, rv: RunView): SimpleViewingUtilities {
    const transport = CreateInRealmViewingTransport(md, rv);
    return CreateViewingUtilities(transport, md.CurrentUser);
  }

  private createSimpleQueryingUtilities(md: IMetadataProvider, rq: RunQuery): SimpleQueryUtilities {
    const transport = CreateInRealmQueryingTransport(md, rq);
    return CreateQueryingUtilities(transport);
  }

  private createSimpleRemoteOperations(
    provider: IMetadataProvider,
    options?: RuntimeUtilitiesOptions
  ): SimpleRemoteOperations {
    const allowlist = new Set<string>(
      (options?.AllowedOperations ?? []).filter((key) => IsValidOperationKey(key))
    );

    return {
      Execute: async <TInput extends JsonObject = JsonObject, TOutput extends JsonValue = JsonValue>(
        operationKey: string,
        input: TInput
      ): Promise<SimpleOperationExecuteResult<TOutput>> => {
        if (!IsValidOperationKey(operationKey)) {
          return {
            Success: false,
            ResultCode: 'OPERATION_INVALID_KEY',
            ErrorMessage: `Invalid operationKey "${operationKey}": wildcards and empty keys are rejected.`
          };
        }
        if (!allowlist.has(operationKey)) {
          return {
            Success: false,
            ResultCode: 'OPERATION_NOT_ALLOWED',
            ErrorMessage: `Operation "${operationKey}" is not declared in component dataRequirements.operations.`
          };
        }
        if (options?.OperationExecutor) {
          const outcome = await options.OperationExecutor(operationKey, input);
          return outcome as SimpleOperationExecuteResult<TOutput>;
        }
        const started = Date.now();
        try {
          const registration = MJGlobal.Instance.ClassFactory.GetRegistration(BaseRemotableOperation, operationKey);
          if (!registration) {
            const remoteProvider =
              provider &&
              typeof provider === 'object' &&
              'RouteOperation' in provider &&
              typeof (provider as { RouteOperation?: unknown }).RouteOperation === 'function'
                ? (provider as IMetadataProvider & IRemoteOperationProvider)
                : null;
            if (remoteProvider) {
              const routed = await remoteProvider.RouteOperation<JsonObject, TOutput>(operationKey, input, {
                provider,
                user: provider.CurrentUser
              });
              return {
                Success: routed.Success,
                ResultCode: routed.ResultCode ?? (routed.Success ? 'SUCCESS' : 'EXECUTION_ERROR'),
                ErrorMessage: routed.ErrorMessage,
                Output: routed.Output,
                Handle: routed.Handle,
                ExecutionTimeMs: Date.now() - started
              };
            }
            return {
              Success: false,
              ResultCode: 'UNKNOWN_OPERATION',
              ErrorMessage: `No BaseRemotableOperation registered for key "${operationKey}".`,
              ExecutionTimeMs: Date.now() - started
            };
          }
          const op = MJGlobal.Instance.ClassFactory.CreateInstance<BaseRemotableOperation<JsonObject, JsonValue>>(
            BaseRemotableOperation,
            operationKey
          );
          if (!op) {
            return {
              Success: false,
              ResultCode: 'OPERATION_INSTANTIATION_FAILED',
              ErrorMessage: `Failed to instantiate BaseRemotableOperation "${operationKey}".`,
              ExecutionTimeMs: Date.now() - started
            };
          }
          const result = await op.Execute(input, { provider, user: provider.CurrentUser });
          return {
            Success: result.Success,
            ResultCode: result.ResultCode ?? (result.Success ? 'SUCCESS' : 'EXECUTION_ERROR'),
            ErrorMessage: result.ErrorMessage,
            Output: result.Output as TOutput | undefined,
            Handle: result.Handle,
            ExecutionTimeMs: Date.now() - started
          };
        } catch (error) {
          LogError(error);
          return {
            Success: false,
            ResultCode: 'EXECUTION_ERROR',
            ErrorMessage: error instanceof Error ? error.message : String(error),
            ExecutionTimeMs: Date.now() - started
          };
        }
      }
    };
  }

  private createSimpleAITools(provider: RuntimeProvider): SimpleAITools {
    return {
      ExecutePrompt: async (params: SimpleExecutePromptParams): Promise<SimpleExecutePromptResult> => {
        try {
          const ai = provider.AI;
          if (typeof ai?.ExecuteSimplePrompt !== 'function') {
            throw new Error('The current provider does not support ExecuteSimplePrompt.');
          }
          const result = await ai.ExecuteSimplePrompt({
            systemPrompt: params.systemPrompt,
            messages: params.messages,
            preferredModels: params.preferredModels,
            modelPower: params.modelPower
          });

          console.log(`🤖  ExecutePrompt succeeded!`);
          if (this.debug) {
            console.log('     > params', params);
            console.log('     > result:', result);
          }

          return {
            success: result.success,
            result: result.result || '',
            resultObject: result.resultObject,
            modelName: result.modelName || ''
          };
        } catch (error) {
          LogError(error);
          return {
            success: false,
            result: 'Failed to execute prompt: ' + (error instanceof Error ? error.message : String(error)),
            modelName: ''
          };
        }
      },
      
      EmbedText: async (params: SimpleEmbedTextParams): Promise<SimpleEmbedTextResult> => {
        try {
          const ai = provider.AI;
          if (typeof ai?.EmbedText !== 'function') {
            throw new Error('The current provider does not support EmbedText.');
          }
          const result = await ai.EmbedText({
            textToEmbed: params.textToEmbed,
            modelSize: params.modelSize,
            inputType: params.inputType
          });
          
          if (result.error) {
            throw new Error(result.error || 'Failed to generate embeddings');
          }

          const numEmbeddings: number = Array.isArray(params.textToEmbed) ? result.embeddings?.length : 1;
          console.log(`🤖  EmbedText succeeded! ${numEmbeddings} embeddings returned`);
          if (this.debug) {
            console.log('     > params', params);
            console.log('     > result:', result);
          }
          return {
            result: result.embeddings,
            modelName: result.modelName,
            vectorDimensions: result.vectorDimensions
          };
        } catch (error) {
          LogError(error);
          throw error; // Re-throw for embeddings as they're critical
        }
      },
      
      Decide: (params: SimpleDecideParams): Promise<SimpleDecideResult> => this.runDecide(provider, params),

      VectorService: new SimpleVectorService()
    };
  }

  /**
   * Runs a typed decision through the `RunDecision` mutation. Never throws: a failure, including a
   * transport error, comes back as `Success: false` with empty answers, so a component never acts on
   * a partial result.
   */
  private async runDecide(provider: RuntimeProvider, params: SimpleDecideParams): Promise<SimpleDecideResult> {
    try {
      const ai = provider.AI;
      if (typeof ai?.RunDecision !== 'function') {
        throw new Error('The current provider does not support RunDecision.');
      }
      const result = await ai.RunDecision({
        State: params.State,
        Questions: params.Questions,
        PromptName: params.PromptName,
        TimeoutMS: params.TimeoutMS
      });
      if (this.debug) {
        console.log('🤖  Decide', { params, result });
      }
      return {
        Success: result.Success,
        ErrorMessage: result.ErrorMessage,
        Answers: result.Success ? result.Answers : {},
        ModelName: result.ModelName,
        ResolvedModel: result.ResolvedModel,
        ExecutionTimeMs: result.ExecutionTimeMs
      };
    } catch (error) {
      LogError(error);
      return {
        Success: false,
        ErrorMessage: 'Failed to run decision: ' + (error instanceof Error ? error.message : String(error)),
        Answers: {}
      };
    }
  }

  /**
   * Creates the ML tools surface for components — listing trained models and scoring records.
   * `listModels` reads the `MJ: ML Models` catalog via RunView; `score` marshals the
   * `PredictiveStudio.ScoreRecordSet` Remote Operation through that same provider. The operation
   * checks RouteOperation at execution time and returns NO_PROVIDER when routing is unavailable.
   */
  private createSimpleMLTools(provider: IMetadataProvider): SimpleMLTools {
    return {
      listModels: (filter?: SimpleMLListModelsFilter, contextUser?: UserInfo): Promise<SimpleMLModelInfo[]> =>
        this.listMLModels(provider, filter, contextUser),

      score: (
        modelId: string,
        records: Array<Record<string, unknown> | string>,
        options?: { primaryKeyField?: string; contextUser?: UserInfo }
      ): Promise<SimpleMLScoreResult> => this.scoreMLRecords(provider, modelId, records, options)
    };
  }

  /**
   * Loads the trained-model catalog from `MJ: ML Models`, newest version first, mapping each row
   * to a {@link SimpleMLModelInfo}. Resilient — logs and returns `[]` on any failure.
   */
  private async listMLModels(provider: IMetadataProvider, filter?: SimpleMLListModelsFilter, contextUser?: UserInfo): Promise<SimpleMLModelInfo[]> {
    try {
      const rv = RunView.FromMetadataProvider(provider);
      const result = await rv.RunView<MJMLModelEntity>(
        {
          EntityName: 'MJ: ML Models',
          ExtraFilter: this.buildMLModelsFilter(filter),
          OrderBy: 'Version DESC',
          MaxRows: filter?.maxResults,
          ResultType: 'entity_object'
        },
        contextUser
      );
      if (!result.Success) {
        console.error(`❌ listModels failed for MJ: ML Models: ${result.ErrorMessage}`);
        return [];
      }
      return result.Results.map((m) => this.mapMLModel(m));
    } catch (error) {
      LogError(error);
      return [];
    }
  }

  /**
   * Builds the ExtraFilter clause for {@link listMLModels}. Defaults to `Status='Published'` so
   * components only see promoted models unless the caller overrides the status.
   */
  private buildMLModelsFilter(filter?: SimpleMLListModelsFilter): string {
    const clauses: string[] = [];
    const status = filter?.status ?? 'Published';
    clauses.push(`Status='${this.escapeSqlLiteral(status)}'`);
    if (filter?.targetVariable) {
      clauses.push(`TargetVariable='${this.escapeSqlLiteral(filter.targetVariable)}'`);
    }
    return clauses.join(' AND ');
  }

  /** Maps a single `MJ: ML Models` row to the component-facing {@link SimpleMLModelInfo} shape. */
  private mapMLModel(m: MJMLModelEntity): SimpleMLModelInfo {
    return {
      id: m.ID,
      pipeline: m.Pipeline ?? '',
      version: m.Version,
      targetVariable: m.TargetVariable,
      problemType: m.ProblemType,
      status: m.Status,
      metrics: this.parseMLMetrics(m.Metrics),
      holdoutMetrics: this.parseMLMetrics(m.HoldoutMetrics)
    };
  }

  /** Defensively parses a JSON metrics blob; returns `undefined` for null/empty/invalid JSON. */
  private parseMLMetrics(raw: string | null): Record<string, unknown> | undefined {
    if (!raw) {
      return undefined;
    }
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * Scores records with a trained model by invoking the `PredictiveStudio.ScoreRecordSet` Remote
   * Operation. Normalizes `records` to primary-key strings, scores them with no binding (the model
   * predicts and nothing is written), and maps the completed run: every record in its scope scored.
   * Resilient — logs and returns a zeroed result with the input records counted as failed on a
   * refused or failed run (its code and message name the refusal and the scoring run) or any error.
   */
  private async scoreMLRecords(
    provider: IMetadataProvider,
    modelId: string,
    records: Array<Record<string, unknown> | string>,
    options?: { primaryKeyField?: string; contextUser?: UserInfo }
  ): Promise<SimpleMLScoreResult> {
    const keys = this.normalizeRecordKeys(records, options?.primaryKeyField ?? 'ID');
    try {
      const input: PredictiveStudioScoreRecordSetInput = {
        modelId,
        scope: { records: keys }
        // No bindingId → the model predicts; the predictions are returned and nothing is written.
      };
      const op = new PredictiveStudioScoreRecordSetOperation();
      const result = await op.Execute(input, { provider, user: options?.contextUser });
      if (!result.Success || !result.Output) {
        console.error(`❌ score failed for model ${modelId} (${result.ResultCode}): ${result.ErrorMessage}`);
        return { scoredCount: 0, failedCount: keys.length, skippedCount: 0, predictions: [] };
      }
      const out = result.Output;
      return {
        scoredCount: out.total,
        failedCount: 0,
        skippedCount: 0,
        predictions: (out.predictions ?? []).map((p) => ({
          recordId: p.recordId,
          score: p.score,
          class: p.class
        }))
      };
    } catch (error) {
      LogError(error);
      return { scoredCount: 0, failedCount: keys.length, skippedCount: 0, predictions: [] };
    }
  }

  /**
   * Normalizes a mixed array of primary-key strings and row objects into an array of primary-key
   * strings, reading `primaryKeyField` from objects. Drops entries without a resolvable key.
   */
  private normalizeRecordKeys(records: Array<Record<string, unknown> | string>, primaryKeyField: string): string[] {
    const keys: string[] = [];
    for (const r of records) {
      if (typeof r === 'string') {
        keys.push(r);
      } else if (r != null) {
        const value = r[primaryKeyField];
        if (value != null) {
          keys.push(String(value));
        }
      }
    }
    return keys;
  }

  /** Escapes single quotes for safe inlining into a RunView ExtraFilter SQL string literal. */
  private escapeSqlLiteral(value: string): string {
    return value.replace(/'/g, "''");
  }

  private createSimpleMetadata(md: IMetadataProvider): SimpleMetadata {
    return {
      Entities: md.Entities,
      GetEntityObject: (entityName: string) => {
        return md.GetEntityObject(entityName)
      }
    }
  }

  private createSimpleGeoDataEngine(): SimpleGeoDataEngine | undefined {
    try {
      const geo = GeoDataEngine.Instance;
      if (!geo) return undefined;
      return {
        ResolvePointToLocation: (lat: number, lng: number) => {
          return geo.ResolvePointToLocation(lat, lng);
        },
        // GeoDataEngine is on-demand load — callers must await before ResolvePointToLocation works.
        EnsureLoaded: () => geo.EnsureLoaded(),
        get Loaded() {
          return geo.Loaded;
        }
      };
    } catch {
      // GeoDataEngine may not be configured yet — return undefined
      return undefined;
    }
  }

  private createSimpleRunQuery(rq: RunQuery): SimpleRunQuery {
    return {
      RunQuery: async (params: RunQueryParams) => {
        // Run a single query and return the results
        try {
          const result = await rq.RunQuery(params);
          if (result.Success) {
            console.log(`✅ RunQuery "${params.QueryName}" succeeded: ${result.RowCount} rows returned`);
            if (this.debug) {
              console.log('     > params', params);
              console.log('     > result:', result);
            }
          } else {
            console.error(`❌ RunQuery failed: ${result.ErrorMessage}`);
          }
          return result;
        } catch (error) {
          console.error(`❌ RunQuery threw exception:`, error);
          LogError(error);
          throw error; // Re-throw to handle it in the caller
        }
      }
    }
  }

  private createSimpleRunView(rv: RunView): SimpleRunView {
    return {
      RunView: async (params: RunViewParams) => {
        // Run a single view and return the results
        try {
          const result = await rv.RunView(params);
          if (result.Success) {
            console.log(`✅ RunView succeeded for ${params.EntityName}: ${result.TotalRowCount} rows returned`);
            if (this.debug) {
              console.log('     > params', params);
              console.log('     > result:', result);
            }
          } else {
            console.error(`❌ RunView failed for ${params.EntityName}: ${result.ErrorMessage}`);
          }
          return result;
        } catch (error) {
          console.error(`❌ RunView threw exception:`, error);
          LogError(error);
          throw error; // Re-throw to handle it in the caller
        }
      },
      RunViews: async (params: RunViewParams[]) => {
        // Runs multiple views and returns the results
        try {
          const results = await rv.RunViews(params);
          const entityNames = params.map(p => p.EntityName).join(', ');
          const totalRows = results.reduce((sum, r) => sum + (r.TotalRowCount || 0), 0);
          console.log(`✅ RunViews succeeded for [${entityNames}]: ${totalRows} total rows returned`);
          if (this.debug) {
            console.log('     > params', params);
            console.log('     > results:', results);
          }
          return results;
        } catch (error) {
          console.error(`❌ RunViews threw exception:`, error);
          LogError(error);
          throw error; // Re-throw to handle it in the caller
        }
      }
    }
  }
}

/**
 * Factory function to create RuntimeUtilities
 * In a Node.js environment, this will use MJ's ClassFactory for runtime substitution
 * In a browser environment, it will use the base class directly
 */
export function CreateRuntimeUtilities(): RuntimeUtilities {
  try {
    // Resolve through ClassFactory so a host that registers a higher-priority subclass gets it.
    // `CreateInstance` with a null key matches any registration for this root class, and the
    // decorator below registers the base itself, so an app with no override still gets a plain
    // `RuntimeUtilities` — the resolution is the same object either way.
    const obj = MJGlobal.Instance.ClassFactory.CreateInstance<RuntimeUtilities>(RuntimeUtilities);
    if (obj) {
      return obj;
    }
  } catch {
    // ClassFactory throws when a base is declared as unable to stand alone. That is not this
    // class — it is perfectly usable on its own — so fall through rather than fail the component.
  }

  return new RuntimeUtilities();
}

/** @deprecated Use {@link CreateRuntimeUtilities}. */
export function createRuntimeUtilities(): RuntimeUtilities {
  return CreateRuntimeUtilities();
}