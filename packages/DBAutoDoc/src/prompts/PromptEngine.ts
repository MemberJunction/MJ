/**
 * Prompt execution engine combining Nunjucks templating with AI/Core
 */

import nunjucks from 'nunjucks';
import { HardenNunjucksRuntime } from '@memberjunction/nunjucks-sandbox';
import { BaseLLM, ChatParams, ChatResult } from '@memberjunction/ai';
import { PromptFileLoader } from './PromptFileLoader.js';
import { AIConfig, RetryConfig } from '../types/config.js';
import { PromptExecutionResult } from '../types/prompts.js';
import { CreateLLMInstance } from '../utils/llm-factory.js';
import { ResolveCallTimeoutMs, WithCallDeadline } from '../utils/call-deadline.js';
import { CleanAndParseJSON } from '@memberjunction/global';

export type GuardrailCheckFn = () => { canContinue: boolean; reason?: string };  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub

export class PromptEngine {
  private nunjucksEnv: nunjucks.Environment;
  private llm: BaseLLM;
  private guardrailCheck?: GuardrailCheckFn;

  constructor(
    private config: AIConfig,
    promptsDir: string
  ) {
    // Initialize Nunjucks with custom loader
    HardenNunjucksRuntime();
    const loader = new PromptFileLoader(promptsDir);
    this.nunjucksEnv = new nunjucks.Environment(loader, {
      autoescape: false,
      dev: true
    });

    // Add custom filters
    this.addCustomFilters();

    // Initialize AI/Core LLM
    this.llm = this.createLLM();
  }

  /**
   * Set guardrail checking callback
   * This will be called before every LLM execution to check if we should continue
   */
  public SetGuardrailCheck(checkFn: GuardrailCheckFn): void {
    this.guardrailCheck = checkFn;
  }

  /** @deprecated Use {@link SetGuardrailCheck}. */
  public setGuardrailCheck(checkFn: GuardrailCheckFn): void {
    return this.SetGuardrailCheck(checkFn);
  }

  /**
   * Initialize the prompt loader
   */
  public async Initialize(): Promise<void> {
    const env = this.nunjucksEnv as { loaders?: PromptFileLoader[] };
    const loader = env.loaders?.[0];
    if (loader) {
      await loader.loadAll();
    }
  }

  /** @deprecated Use {@link Initialize}. */
  public async initialize(): Promise<void> {
    return this.Initialize();
  }

  /**
   * Create appropriate LLM based on provider configuration
   * Uses MJ ClassFactory pattern for BaseLLM instantiation
   */
  private createLLM(): BaseLLM {
    // Use shared factory (DRY principle)
    return CreateLLMInstance(this.config.provider, this.config.apiKey);
  }

  /**
   * Add custom Nunjucks filters
   * Pattern from Templates package
   */
  private addCustomFilters(): void {
    // JSON formatting with indentation
    this.nunjucksEnv.addFilter('json', (obj: any, indent: number = 2) => {
      try {
        return JSON.stringify(obj, null, indent);
      } catch (error) {
        return `[Error serializing to JSON: ${(error as Error).message}]`;
      }
    });

    // Compact JSON
    this.nunjucksEnv.addFilter('jsoninline', (obj: any) => {
      try {
        return JSON.stringify(obj);
      } catch (error) {
        return `[Error serializing to JSON: ${(error as Error).message}]`;
      }
    });

    // Parse JSON strings
    this.nunjucksEnv.addFilter('jsonparse', (str: string) => {
      try {
        return JSON.parse(str);
      } catch (error) {
        return str;
      }
    });

    // Array join filter
    this.nunjucksEnv.addFilter('join', (arr: any[], separator: string = ', ') => {
      return Array.isArray(arr) ? arr.join(separator) : arr;
    });
  }

  /**
   * Render a Nunjucks template with context
   * Pattern from Templates.renderTemplateAsync()
   */
  private async renderTemplate(promptName: string, context: any): Promise<string> {
    HardenNunjucksRuntime();
    return new Promise((resolve, reject) => {
      this.nunjucksEnv.render(promptName, context, (err, result) => {
        if (err) {
          console.error(`[PromptEngine] FATAL: Template rendering failed for ${promptName}`);
          console.error(`[PromptEngine] Error:`, err.message);
          console.error(`[PromptEngine] Context keys:`, Object.keys(context));
          console.error(`[PromptEngine] Terminating process due to template rendering failure`);
          process.exit(1);
        }
        resolve(result || '');
      });
    });
  }

  /**
   * Execute a prompt with AI/Core
   * Main entry point for DBAutoDoc analysis
   */
  public async ExecutePrompt<T>(
    promptName: string,
    context: any,
    options?: {
      systemPrompt?: string;
      temperature?: number;
      maxTokens?: number;
      responseFormat?: 'JSON' | 'Text';
      /** Override the model for this specific call (e.g., use a stronger model for FK pruning) */
      modelOverride?: string;
      /** Override effort level for this specific call */
      effortLevelOverride?: number;
    }
  ): Promise<PromptExecutionResult<T>> {
    try {
      // Check guardrails before executing
      if (this.guardrailCheck) {
        const check = this.guardrailCheck();
        if (!check.canContinue) {
          return {
            success: false,
            errorMessage: `Guardrail limit exceeded: ${check.reason}`,
            tokensUsed: 0,
            guardrailExceeded: true
          };
        }
      }

      // 1. Render Nunjucks template with context
      const renderedPrompt = await this.renderTemplate(promptName, context);

      // 2. Build ChatParams for AI/Core
      const messages = [];

      // Add system prompt if provided
      if (options?.systemPrompt) {
        messages.push({
          role: 'system' as const,
          content: options.systemPrompt
        });
      }

      // Add rendered user prompt
      messages.push({
        role: 'user' as const,
        content: renderedPrompt
      });

      const effectiveModel = options?.modelOverride ?? this.config.model;
      const effectiveEffortLevel = options?.effortLevelOverride ?? this.config.effortLevel;
      const params: ChatParams = {
        model: effectiveModel,
        messages,
        maxOutputTokens: options?.maxTokens ?? this.config.maxTokens,
        responseFormat: options?.responseFormat ?? 'JSON',
        ...(options?.temperature != null && { temperature: options.temperature }),
        ...(this.config.temperature != null && options?.temperature == null && { temperature: this.config.temperature }),
        ...(effectiveEffortLevel != null && { effortLevel: effectiveEffortLevel.toString() }) // Optional 1-100, BaseLLM drivers handle if supported
      };

      // 3. Execute with AI/Core — retry on transient failures (429, network errors)
      const chatResult = await this.executeWithRetry(params, renderedPrompt.length);

      // 4. Check success (IMPORTANT: like RunView, check .success property)
      if (!chatResult.success) {
        return {
          success: false,
          errorMessage: chatResult.errorMessage || 'Unknown error',
          tokensUsed: 0
        };
      }

      // 5. Extract result and parse JSON if needed
      const content = chatResult.data.choices[0].message.content;
      const usage = chatResult.data.usage;

      let parsedResult: T;
      if (options?.responseFormat === 'JSON') {
        // Use shared MJGlobal utility for JSON cleaning (handles markdown fences, double-escaping, etc.)
        const parsed = CleanAndParseJSON<T>(content, true);
        if (parsed === null) {
          return {
            success: false,
            errorMessage: `Failed to parse JSON response\n\nRaw content:\n${content}`,
            tokensUsed: usage?.totalTokens || 0,
            inputTokens: usage?.promptTokens || 0,
            outputTokens: usage?.completionTokens || 0,
            promptInput: renderedPrompt,
            promptOutput: content
          };
        }
        parsedResult = parsed;
      } else {
        parsedResult = content as unknown as T;
      }

      return {
        success: true,
        result: parsedResult,
        tokensUsed: usage?.totalTokens || 0,
        inputTokens: usage?.promptTokens || 0,
        outputTokens: usage?.completionTokens || 0,
        cost: usage?.cost,
        promptInput: renderedPrompt,
        promptOutput: content
      };

    } catch (error) {
      return {
        success: false,
        errorMessage: `Prompt execution failed: ${(error as Error).message}`,
        tokensUsed: 0
      };
    }
  }

  /** @deprecated Use {@link ExecutePrompt}. */
  public async executePrompt<T>(
    promptName: string,
    context: any,
    options?: {
      systemPrompt?: string;
      temperature?: number;
      maxTokens?: number;
      responseFormat?: 'JSON' | 'Text';
      /** Override the model for this specific call (e.g., use a stronger model for FK pruning) */
      modelOverride?: string;
      /** Override effort level for this specific call */
      effortLevelOverride?: number;
    }
  ): Promise<PromptExecutionResult<T>> {
    return this.ExecutePrompt(promptName, context, options);
  }

  /**
   * Execute multiple prompts in parallel
   * Uses AI/Core's ChatCompletions for efficiency
   */
  public async ExecutePromptsParallel<T>(
    requests: Array<{
      promptName: string;
      context: any;
      options?: {
        systemPrompt?: string;
        temperature?: number;
        maxTokens?: number;
        responseFormat?: 'JSON' | 'Text';
      };
    }>
  ): Promise<Array<PromptExecutionResult<T>>> {
    try {
      // Render all templates first
      const renderedPrompts = await Promise.all(
        requests.map(req => this.renderTemplate(req.promptName, req.context))
      );

      // Build ChatParams array
      const paramsArray: ChatParams[] = renderedPrompts.map((prompt, i) => {
        const params: ChatParams = {
          model: this.config.model,
          messages: [{ role: 'user', content: prompt }],
          maxOutputTokens: requests[i].options?.maxTokens ?? this.config.maxTokens,
          responseFormat: requests[i].options?.responseFormat ?? 'JSON'
        };

        // Only add temperature if explicitly provided (don't default to 0.1)
        if (requests[i].options?.temperature != null) {
          params.temperature = requests[i].options!.temperature;
        } else if (this.config.temperature != null) {
          params.temperature = this.config.temperature;
        }

        return params;
      });

      // Execute in parallel using AI/Core
      const results = await this.llm.ChatCompletions(paramsArray);

      // Parse and return
      return results.map((chatResult, i) => {
        if (!chatResult.success) {
          return {
            success: false,
            errorMessage: chatResult.errorMessage,
            tokensUsed: 0,
            inputTokens: 0,
            outputTokens: 0
          };
        }

        const content = chatResult.data.choices[0].message.content;
        const usage = chatResult.data.usage;

        // Use shared MJGlobal utility for JSON cleaning (handles markdown fences, double-escaping, etc.)
        const parsed = CleanAndParseJSON<T>(content, true);
        if (parsed === null) {
          return {
            success: false,
            errorMessage: `JSON parse error`,
            tokensUsed: usage?.totalTokens || 0,
            inputTokens: usage?.promptTokens || 0,
            outputTokens: usage?.completionTokens || 0
          };
        }
        return {
          success: true,
          result: parsed,
          tokensUsed: usage?.totalTokens || 0,
          inputTokens: usage?.promptTokens || 0,
          outputTokens: usage?.completionTokens || 0,
          cost: usage?.cost
        };
      });
    } catch (error) {
      // If rendering or execution fails completely, return array of errors
      return requests.map(() => ({
        success: false,
        errorMessage: `Parallel execution failed: ${(error as Error).message}`,
        tokensUsed: 0
      }));
    }
  }

  /** @deprecated Use {@link ExecutePromptsParallel}. */
  public async executePromptsParallel<T>(
    requests: Array<{
      promptName: string;
      context: any;
      options?: {
        systemPrompt?: string;
        temperature?: number;
        maxTokens?: number;
        responseFormat?: 'JSON' | 'Text';
      };
    }>
  ): Promise<Array<PromptExecutionResult<T>>> {
    return this.ExecutePromptsParallel(requests);
  }

  /**
   * Execute an LLM call with retry and exponential backoff for transient failures.
   * Retries on 429 (rate limit), network errors, and other transient failures.
   * Non-retryable errors (400 bad request, auth errors) fail immediately.
   */
  private async executeWithRetry(params: ChatParams, promptLength: number): Promise<ChatResult> {
    const retryConfig = this.config.retry;
    const maxRetries = retryConfig?.maxRetries ?? 5;
    const initialDelayMs = retryConfig?.initialDelayMs ?? 30000;
    const maxDelayMs = retryConfig?.maxDelayMs ?? 480000;
    const backoffMultiplier = retryConfig?.backoffMultiplier ?? 2;

    let lastResult: ChatResult | undefined;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      console.log(`[PromptEngine] Calling LLM (model: ${params.model}, prompt length: ${promptLength} chars${attempt > 0 ? `, retry ${attempt}/${maxRetries}` : ''})`);
      const llmStartTime = Date.now();

      try {
        // Bounded: a stalled provider becomes a normal failure this retry loop can act on. Without
        // the deadline the loop is unreachable — it only runs once the promise settles, and a
        // provider that accepts the socket and stops sending never settles one.
        lastResult = await WithCallDeadline(
          ResolveCallTimeoutMs(this.config.callTimeoutMs),
          `prompt for model ${params.model}`,
          signal => this.llm.ChatCompletion({ ...params, cancellationToken: signal })
        );
      } catch (error) {
        // Network-level failure (fetch failed, timeout, etc.)
        const errMsg = (error as Error).message || '';
        lastResult = {
          success: false,
          errorMessage: errMsg,
          data: { choices: [], usage: {} }
        } as ChatResult;
      }

      const elapsed = ((Date.now() - llmStartTime) / 1000).toFixed(1);
      console.log(`[PromptEngine] LLM responded in ${elapsed}s (success: ${lastResult.success})`);

      if (lastResult.success) {
        return lastResult;
      }

      // Check if error is retryable
      const errorMsg = lastResult.errorMessage || '';
      if (!this.isRetryableError(errorMsg)) {
        console.log(`[PromptEngine] Non-retryable error, giving up: ${errorMsg.substring(0, 200)}`);
        return lastResult;
      }

      // Don't retry if we've exhausted attempts
      if (attempt >= maxRetries) {
        console.log(`[PromptEngine] Max retries (${maxRetries}) exhausted`);
        return lastResult;
      }

      // Calculate delay with exponential backoff + jitter
      const baseDelay = Math.min(initialDelayMs * Math.pow(backoffMultiplier, attempt), maxDelayMs);
      const jitter = Math.random() * 0.2 * baseDelay; // ±20% jitter
      const delay = Math.round(baseDelay + jitter);

      console.log(`[PromptEngine] Retryable error (${this.classifyError(errorMsg)}), waiting ${(delay / 1000).toFixed(0)}s before retry ${attempt + 1}/${maxRetries}`);
      await this.sleep(delay);
    }

    return lastResult!;
  }

  /**
   * Check if an error message indicates a transient/retryable failure.
   */
  private isRetryableError(errorMsg: string): boolean {
    const lower = errorMsg.toLowerCase();
    // 429 rate limit
    if (lower.includes('429') || lower.includes('too many requests') || lower.includes('rate limit') || lower.includes('resource exhausted')) return true;
    // Network errors
    if (lower.includes('fetch failed') || lower.includes('econnreset') || lower.includes('etimedout') || lower.includes('socket hang up')) return true;
    // A call we aborted ourselves for exceeding its wall-clock ceiling. Retriable, and safe to
    // retry: the deadline aborts the request before rejecting, so the previous attempt is not
    // still in flight competing with this one.
    if (lower.includes('call timeout')) return true;
    // Server errors (500, 502, 503, 504)
    if (lower.includes('500') || lower.includes('502') || lower.includes('503') || lower.includes('504') || lower.includes('internal server error') || lower.includes('bad gateway') || lower.includes('service unavailable')) return true;
    // Not retryable: 400 bad request, 401 auth, 403 forbidden, JSON parse errors
    return false;
  }

  /**
   * Classify error for logging purposes.
   */
  private classifyError(errorMsg: string): string {
    const lower = errorMsg.toLowerCase();
    if (lower.includes('429') || lower.includes('too many requests') || lower.includes('rate limit')) return 'rate-limit';
    if (lower.includes('fetch failed') || lower.includes('econnreset') || lower.includes('etimedout')) return 'network';
    if (lower.includes('500') || lower.includes('502') || lower.includes('503') || lower.includes('504')) return 'server-error';
    return 'unknown-transient';
  }

  private sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }
}
