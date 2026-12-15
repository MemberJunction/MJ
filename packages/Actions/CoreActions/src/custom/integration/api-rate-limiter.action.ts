import { ActionResultSimple, RunActionParams } from "@memberjunction/actions-base";
import { RegisterClass, BaseSingleton, MJLruCache } from "@memberjunction/global";
import { BaseAction } from "@memberjunction/actions";
import { HttpRequest, HttpRequestConfig, HttpResponse, HttpMethod, IsHttpError, SSRFError } from "@memberjunction/network-utils";
import { Subject, Subscription, from, Observable } from "rxjs";
import { concatMap, delay, map, catchError } from "rxjs/operators";

/**
 * Rate limiter singleton for managing API requests across action instances.
 *
 * `limiters` is keyed by the caller-supplied `RateLimitKey` action parameter, so its key
 * space is not bounded at compile time (a dynamic key per record/tenant/timestamp would
 * grow it without bound). Bounded via `MJLruCache` rather than a raw `Map`; the `onEvict`
 * hook disposes the evicted `APIRateLimiter`'s RxJS subscription so it doesn't also leak.
 */
export class APIRateLimiterManager extends BaseSingleton<APIRateLimiterManager> {
    private limiters: MJLruCache<string, APIRateLimiter>;

    public constructor() {
        super();
        this.limiters = new MJLruCache<string, APIRateLimiter>({
            maxSize: 200,
            ttlMs: 60 * 60 * 1000,
            onEvict: (_key, limiter) => limiter.dispose(),
        });
    }

    static get Instance(): APIRateLimiterManager {
        return APIRateLimiterManager.getInstance<APIRateLimiterManager>();
    }

    GetRateLimiter(key: string, config: RateLimitConfig): APIRateLimiter {
        let limiter = this.limiters.Get(key);
        if (!limiter) {
            limiter = new APIRateLimiter(config);
            this.limiters.Set(key, limiter);
        }
        return limiter;
    }

    /** @deprecated Use {@link GetRateLimiter}. */
    getRateLimiter(key: string, config: RateLimitConfig): APIRateLimiter {
        return this.GetRateLimiter(key, config);
    }
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface RateLimitConfig {
    maxRequestsPerMinute: number;
    maxConcurrent: number;
    retryOnRateLimit: boolean;
    backoffMs: number;
    maxRetries: number;
}

interface QueuedRequest {
    config: HttpRequestConfig;
    resolve: (value: HttpResponse) => void;
    reject: (reason?: unknown) => void;
    retryCount: number;
}

export class APIRateLimiter {
    private requestQueue$ = new Subject<QueuedRequest>();
    private queueSubscription: Subscription;
    private requestCount = 0;
    private windowStart = Date.now();
    private activeRequests = 0;

    constructor(private config: RateLimitConfig) {
        // Process queue with rate limiting
        this.queueSubscription = this.requestQueue$.pipe(
            concatMap(request => this.processRequest(request))
        ).subscribe();
    }

    /**
     * Releases this limiter's RxJS subscription and completes its queue Subject.
     * Called by `APIRateLimiterManager`'s `MJLruCache` `onEvict` hook when this limiter
     * ages out or is displaced by LRU pressure — without it, the `concatMap().subscribe()`
     * above stays live (and referenced by the Subject) for the life of the process even
     * after the limiter is no longer reachable from `limiters`.
     */
    public dispose(): void {
        this.queueSubscription.unsubscribe();
        this.requestQueue$.complete();
    }

    async Execute(requestConfig: HttpRequestConfig): Promise<HttpResponse> {
        return new Promise<HttpResponse>((resolve, reject) => {
            this.requestQueue$.next({
                config: requestConfig,
                resolve,
                reject,
                retryCount: 0
            });
        });
    }

    /** @deprecated Use {@link Execute}. */
    async execute(requestConfig: HttpRequestConfig): Promise<HttpResponse> {
        return this.Execute(requestConfig);
    }

    private processRequest(request: QueuedRequest): Observable<void> {
        return new Observable(observer => {
            const executeRequest = async () => {
                // Check rate limit window
                const now = Date.now();
                const windowElapsed = now - this.windowStart;
                
                if (windowElapsed >= 60000) {
                    // Reset window
                    this.requestCount = 0;
                    this.windowStart = now;
                }

                // Wait if we've hit rate limit
                if (this.requestCount >= this.config.maxRequestsPerMinute) {
                    const waitTime = 60000 - windowElapsed;
                    await new Promise(resolve => setTimeout(resolve, waitTime));
                    // Reset after waiting
                    this.requestCount = 0;
                    this.windowStart = Date.now();
                }

                // Wait if at concurrent limit
                while (this.activeRequests >= this.config.maxConcurrent) {
                    await new Promise(resolve => setTimeout(resolve, 100));
                }

                // Execute request
                this.requestCount++;
                this.activeRequests++;

                try {
                    const response = await HttpRequest(request.config);
                    this.activeRequests--;
                    request.resolve(response);
                    observer.next();
                    observer.complete();
                } catch (error: unknown) {
                    this.activeRequests--;

                    // Check if rate limited
                    const isRateLimited = IsHttpError(error) &&
                                        (error.Status === 429 ||
                                         error.Status === 503 ||
                                         error.Headers['x-ratelimit-remaining'] === '0');

                    if (isRateLimited && this.config.retryOnRateLimit && request.retryCount < this.config.maxRetries) {
                        // Calculate backoff
                        const backoffTime = this.config.backoffMs * Math.pow(2, request.retryCount);
                        
                        // Retry after backoff
                        setTimeout(() => {
                            request.retryCount++;
                            this.requestQueue$.next(request);
                        }, backoffTime);

                        observer.next();
                        observer.complete();
                    } else {
                        request.reject(error);
                        observer.error(error);
                    }
                }
            };

            executeRequest().catch(err => observer.error(err));
        });
    }
}

/**
 * Action that adds rate limiting to any API endpoint
 * 
 * @example
 * ```typescript
 * // Rate limit API calls
 * await runAction({
 *   ActionName: 'API Rate Limiter',
 *   Params: [{
 *     Name: 'URL',
 *     Value: 'https://api.example.com/data'
 *   }, {
 *     Name: 'Method',
 *     Value: 'GET'
 *   }, {
 *     Name: 'RateLimitKey',
 *     Value: 'example-api'
 *   }, {
 *     Name: 'MaxRequestsPerMinute',
 *     Value: 60
 *   }, {
 *     Name: 'MaxConcurrent',
 *     Value: 5
 *   }]
 * });
 * 
 * // With authentication and retry
 * await runAction({
 *   ActionName: 'API Rate Limiter',
 *   Params: [{
 *     Name: 'URL',
 *     Value: 'https://api.example.com/users'
 *   }, {
 *     Name: 'Headers',
 *     Value: { 'Authorization': 'Bearer token' }
 *   }, {
 *     Name: 'RateLimitKey',
 *     Value: 'example-api'
 *   }, {
 *     Name: 'RetryOnRateLimit',
 *     Value: true
 *   }, {
 *     Name: 'BackoffMs',
 *     Value: 1000
 *   }]
 * });
 * ```
 */
@RegisterClass(BaseAction, "API Rate Limiter")
export class APIRateLimiterAction extends BaseAction {
    
    /**
     * Execute API request with rate limiting
     * 
     * @param params - The action parameters containing:
     *   - URL: API endpoint URL (required)
     *   - Method: HTTP method (default: GET)
     *   - Headers: Request headers
     *   - Body: Request body
     *   - RateLimitKey: Unique key for rate limiter instance (required)
     *   - MaxRequestsPerMinute: Max requests per minute (default: 60)
     *   - MaxConcurrent: Max concurrent requests (default: 5)
     *   - RetryOnRateLimit: Retry on 429 errors (default: true)
     *   - BackoffMs: Initial backoff in ms (default: 1000)
     *   - MaxRetries: Max retry attempts (default: 3)
     *   - Timeout: Request timeout in ms (default: 30000)
     * 
     * @returns API response with rate limit info
     */
    protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        try {
            const url = this.getParamValue(params, 'url');
            const method = (this.getParamValue(params, 'method') || 'GET').toUpperCase();
            const headers = this.getParamValue(params, 'headers') || {};
            const body = this.getParamValue(params, 'body');
            const rateLimitKey = this.getParamValue(params, 'ratelimitkey');
            const maxRequestsPerMinute = this.getNumericParam(params, 'maxrequestsperminute', 60);
            const maxConcurrent = this.getNumericParam(params, 'maxconcurrent', 5);
            const retryOnRateLimit = this.getBooleanParam(params, 'retryonratelimit', true);
            const backoffMs = this.getNumericParam(params, 'backoffms', 1000);
            const maxRetries = this.getNumericParam(params, 'maxretries', 3);
            const timeout = this.getNumericParam(params, 'timeout', 30000);

            // Validate required parameters
            if (!url) {
                return {
                    Success: false,
                    Message: "URL parameter is required",
                    ResultCode: "MISSING_URL"
                };
            }

            if (!rateLimitKey) {
                return {
                    Success: false,
                    Message: "RateLimitKey parameter is required",
                    ResultCode: "MISSING_RATE_LIMIT_KEY"
                };
            }

            // Validate rate limit config
            if (maxRequestsPerMinute < 1) {
                return {
                    Success: false,
                    Message: "MaxRequestsPerMinute must be at least 1",
                    ResultCode: "INVALID_RATE_LIMIT"
                };
            }

            if (maxConcurrent < 1) {
                return {
                    Success: false,
                    Message: "MaxConcurrent must be at least 1",
                    ResultCode: "INVALID_CONCURRENT_LIMIT"
                };
            }

            // Get or create rate limiter
            const rateLimiterManager = APIRateLimiterManager.Instance;
            const rateLimiter = rateLimiterManager.getRateLimiter(rateLimitKey, {
                maxRequestsPerMinute,
                maxConcurrent,
                retryOnRateLimit,
                backoffMs,
                maxRetries
            });

            // Build request config. The URL is caller-controlled, so this request is SSRF-guarded
            // (every redirect hop re-validated) — unlike the fixed-provider actions in this package.
            const config: HttpRequestConfig = {
                Url: url,
                Method: method as HttpMethod,
                Headers: headers,
                Timeout: timeout,
                ValidateUrl: true,
                ThrowOnError: false // Handle all status codes
            };

            if (body && ['POST', 'PUT', 'PATCH'].includes(method)) {
                config.Body = body;
            }

            // Execute with rate limiting
            const startTime = Date.now();
            const response = await rateLimiter.execute(config);
            const duration = Date.now() - startTime;

            // Extract rate limit headers
            const rateLimitHeaders: Record<string, string> = {};
            const headerNames = [
                'x-ratelimit-limit',
                'x-ratelimit-remaining',
                'x-ratelimit-reset',
                'x-rate-limit-limit',
                'x-rate-limit-remaining',
                'x-rate-limit-reset',
                'ratelimit-limit',
                'ratelimit-remaining',
                'ratelimit-reset'
            ];

            for (const header of headerNames) {
                if (response.Headers[header]) {
                    rateLimitHeaders[header] = response.Headers[header];
                }
            }

            // Add output parameters
            params.Params.push({
                Name: 'ResponseStatus',
                Type: 'Output',
                Value: response.Status
            });

            params.Params.push({
                Name: 'ResponseHeaders',
                Type: 'Output',
                Value: response.Headers
            });

            params.Params.push({
                Name: 'ResponseData',
                Type: 'Output',
                Value: response.Data
            });

            params.Params.push({
                Name: 'RateLimitInfo',
                Type: 'Output',
                Value: rateLimitHeaders
            });

            params.Params.push({
                Name: 'RequestDuration',
                Type: 'Output',
                Value: duration
            });

            // Check if request was successful
            const isSuccess = response.Status >= 200 && response.Status < 300;

            return {
                Success: true,
                ResultCode: isSuccess ? "SUCCESS" : `HTTP_${response.Status}`,
                Message: JSON.stringify({
                    message: "API request completed with rate limiting",
                    status: response.Status,
                    statusText: response.StatusText,
                    duration: duration,
                    rateLimitInfo: rateLimitHeaders,
                    rateLimitKey: rateLimitKey,
                    data: response.Data
                }, null, 2)
            };

        } catch (error) {
            if (error instanceof SSRFError) {
                return {
                    Success: false,
                    Message: "URL resolves to a private or reserved address and was blocked",
                    ResultCode: "SSRF_BLOCKED"
                };
            }

            return {
                Success: false,
                Message: `Rate limited API request failed: ${error instanceof Error ? error.message : String(error)}`,
                ResultCode: "REQUEST_FAILED"
            };
        }
    }

    /**
     * Get numeric parameter with default
     */
    private getNumericParam(params: RunActionParams, name: string, defaultValue: number): number {
        const value = this.getParamValue(params, name);
        if (value === undefined || value === null) return defaultValue;
        const num = Number(value);
        return isNaN(num) ? defaultValue : num;
    }

    /**
     * Get boolean parameter with default
     */
    private getBooleanParam(params: RunActionParams, name: string, defaultValue: boolean): boolean {
        const value = this.getParamValue(params, name);
        if (value === undefined || value === null) return defaultValue;
        if (typeof value === 'boolean') return value;
        if (typeof value === 'string') {
            return value.toLowerCase() === 'true';
        }
        return defaultValue;
    }

    /**
     * Get parameter value by name (case-insensitive)
     */
    private getParamValue(params: RunActionParams, name: string): any {
        const param = params.Params.find(p => p.Name.toLowerCase() === name.toLowerCase());
        return param?.Value;
    }
}