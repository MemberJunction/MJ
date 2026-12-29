/**
 * @fileoverview Deterministic classifier identifying bots, crawlers, email link-scanners,
 * headless browsers, HTTP clients, and prefetch probes on incoming engagement events.
 *
 * Events classified with `IsMachineEvent = true` are still ingested for audit/visibility
 * when desired, while downstream analytics, split-test statistics, and bandit updates
 * exclude `IsMachineEvent = 1`.
 *
 * @module @memberjunction/server/visitors
 */

/** Coarse machine-event classification category. */
export type BotClassificationCategory =
    | 'Human'
    | 'Crawler'
    | 'LinkScanner'
    | 'HeadlessBrowser'
    | 'HttpClient'
    | 'Prefetch'
    | 'MissingUserAgent'
    | 'ExplicitFlag';

/** Request and client signals inspected by {@link BotEventClassifier}. */
export interface BotClassificationSignals {
    /** Raw HTTP `User-Agent` header value. */
    UserAgent?: string | null;
    /** Optional `Sec-Purpose` or `Purpose` header (e.g., `prefetch`). */
    PurposeHeader?: string | null;
    /** Optional `X-Purpose` header (e.g., `preview`). */
    XPurposeHeader?: string | null;
    /** Optional client-reported `navigator.webdriver` flag. */
    IsWebDriver?: boolean;
    /** Optional caller-provided hint forcing `IsMachineEvent = true`. */
    HintIsMachineEvent?: boolean;
    /** Optional lowercase header map for extra scanner-header inspection. */
    Headers?: Record<string, string | string[] | undefined>;
}

/** Classification output stamped onto `EngagementEvent.IsMachineEvent`. */
export interface BotClassificationResult {
    IsMachineEvent: boolean;
    Category: BotClassificationCategory;
    MatchedRule: string | null;
    Confidence: number;
}

interface ClassificationRule {
    Category: Exclude<BotClassificationCategory, 'Human' | 'MissingUserAgent' | 'ExplicitFlag' | 'Prefetch'>;
    Pattern: RegExp;
    RuleName: string;
    Confidence: number;
}

/** Confidence score when an explicit caller hint or `navigator.webdriver` asserts automation. */
const EXPLICIT_MACHINE_CONFIDENCE = 1.0;

/** Confidence score when User-Agent is completely absent (real browsers always send one). */
const MISSING_UA_CONFIDENCE = 0.85;

/** Confidence score for prefetch / preview headers. */
const PREFETCH_CONFIDENCE = 0.9;

/** Confidence score for known headless automation frameworks. */
const HEADLESS_CONFIDENCE = 0.98;

/** Confidence score for known email security link scanners and unfurlers. */
const LINK_SCANNER_CONFIDENCE = 0.97;

/** Confidence score for known search engine and AI web crawlers. */
const CRAWLER_CONFIDENCE = 0.98;

/** Confidence score for CLI and programmatic HTTP libraries. */
const HTTP_CLIENT_CONFIDENCE = 0.95;

const USER_AGENT_RULES: ReadonlyArray<ClassificationRule> = [
    // Headless browsers and browser-automation harnesses
    {
        Category: 'HeadlessBrowser',
        Pattern: /headlesschrome|phantomjs|playwright|puppeteer|selenium|webdriver|cypress|htmlunit|jsdom|chromedriver|geckodriver|slimerjs|casperjs/i,
        RuleName: 'headless_automation_ua',
        Confidence: HEADLESS_CONFIDENCE,
    },
    // Email security link scanners, corporate gateways, and social/chat link unfurlers
    {
        Category: 'LinkScanner',
        Pattern: /barracuda|proofpoint|mimecast|safelinks|outlook-ios-linkpreview|microsoft office|ms-office|googleimageproxy|slackbot|slack-imgproxy|twitterbot|facebookexternalhit|facebot|linkedinbot|whatsapp|telegrambot|discordbot|skypeuripreview|urlscan|sophos|symantec|fireeye|fortiguard|ironport|trend micro|zscaler|check_http|datadog|pingdom|uptimerobot|statuscake|newrelicpinger/i,
        RuleName: 'link_scanner_or_unfurler_ua',
        Confidence: LINK_SCANNER_CONFIDENCE,
    },
    // Search engine crawlers, SEO bots, and AI scrapers
    {
        Category: 'Crawler',
        Pattern: /googlebot|bingbot|msnbot|slurp|duckduckbot|baiduspider|yandexbot|applebot|semrushbot|ahrefsbot|mj12bot|dotbot|petalbot|gptbot|claudebot|anthropic-ai|bytespider|ccbot|perplexitybot|oai-searchbot|meta-externalagent|amazonbot|rogerbot|screaming frog|crawler|spider|\bbot\b|scrape/i,
        RuleName: 'known_crawler_ua',
        Confidence: CRAWLER_CONFIDENCE,
    },
    // CLI tools and programmatic HTTP libraries
    {
        Category: 'HttpClient',
        Pattern: /\bcurl\/|\bwget\/|python-requests|python-urllib|aiohttp|httpx|go-http-client|java\/|apache-httpclient|okhttp|axios\/|node-fetch|undici|libwww-perl|scrapy|postmanruntime|insomnia\/|httpie/i,
        RuleName: 'http_client_library_ua',
        Confidence: HTTP_CLIENT_CONFIDENCE,
    },
];

const PREFETCH_VALUES = new Set(['prefetch', 'preview', 'prerender', 'prefetch;prerender']);

function readSingleHeader(
    headers: Record<string, string | string[] | undefined> | undefined,
    name: string,
): string | undefined {
    if (!headers) {
        return undefined;
    }
    const lower = name.toLowerCase();
    for (const [key, value] of Object.entries(headers)) {
        if (key.toLowerCase() !== lower) {
            continue;
        }
        if (Array.isArray(value)) {
            return value[0];
        }
        return value;
    }
    return undefined;
}

/**
 * Pure classification function evaluating request/client signals to determine whether an
 * engagement event was generated by a bot, link scanner, headless browser, or prefetch probe.
 */
export function ClassifyEngagementEvent(signals: BotClassificationSignals): BotClassificationResult {
    if (signals.HintIsMachineEvent === true) {
        return {
            IsMachineEvent: true,
            Category: 'ExplicitFlag',
            MatchedRule: 'explicit_hint',
            Confidence: EXPLICIT_MACHINE_CONFIDENCE,
        };
    }

    if (signals.IsWebDriver === true) {
        return {
            IsMachineEvent: true,
            Category: 'HeadlessBrowser',
            MatchedRule: 'navigator_webdriver',
            Confidence: EXPLICIT_MACHINE_CONFIDENCE,
        };
    }

    const purpose = (
        signals.PurposeHeader ??
        readSingleHeader(signals.Headers, 'sec-purpose') ??
        readSingleHeader(signals.Headers, 'purpose') ??
        ''
    )
        .trim()
        .toLowerCase();
    const xPurpose = (
        signals.XPurposeHeader ??
        readSingleHeader(signals.Headers, 'x-purpose') ??
        ''
    )
        .trim()
        .toLowerCase();
    if (PREFETCH_VALUES.has(purpose) || PREFETCH_VALUES.has(xPurpose)) {
        return {
            IsMachineEvent: true,
            Category: 'Prefetch',
            MatchedRule: 'prefetch_or_preview_header',
            Confidence: PREFETCH_CONFIDENCE,
        };
    }

    const ua = (signals.UserAgent ?? readSingleHeader(signals.Headers, 'user-agent') ?? '').trim();
    if (!ua) {
        return {
            IsMachineEvent: true,
            Category: 'MissingUserAgent',
            MatchedRule: 'missing_user_agent',
            Confidence: MISSING_UA_CONFIDENCE,
        };
    }

    for (const rule of USER_AGENT_RULES) {
        if (rule.Pattern.test(ua)) {
            return {
                IsMachineEvent: true,
                Category: rule.Category,
                MatchedRule: rule.RuleName,
                Confidence: rule.Confidence,
            };
        }
    }

    return {
        IsMachineEvent: false,
        Category: 'Human',
        MatchedRule: null,
        Confidence: 0,
    };
}

/**
 * Stateless classifier helper for bot, link-scanner, and headless crawler detection.
 */
export class BotEventClassifier {
    /** Evaluates all available HTTP and client signals. */
    public static Classify(signals: BotClassificationSignals): BotClassificationResult {
        return ClassifyEngagementEvent(signals);
    }

    /** Convenience check returning `true` when a User-Agent string matches a known machine client. */
    public static IsMachineUserAgent(userAgent: string | null | undefined): boolean {
        return ClassifyEngagementEvent({ UserAgent: userAgent }).IsMachineEvent;
    }

    /** Instance delegation for dependency-injected callers. */
    public Classify(signals: BotClassificationSignals): BotClassificationResult {
        return ClassifyEngagementEvent(signals);
    }
}
