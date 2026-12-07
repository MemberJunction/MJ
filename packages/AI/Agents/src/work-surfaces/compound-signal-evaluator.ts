/**
 * @fileoverview Linear-time `O(n)` unread signal sanitization, prompt-injection stripping,
 * SHA-256 cluster fingerprinting, union-find correlation, deterministic compound risk scoring,
 * SMS/Home-Thread formatting, and {@link EvaluateCompoundUnreadSignals}.
 *
 * @module @memberjunction/ai-agents
 */

import { createHash } from 'crypto';
import {
    MAX_PROACTIVE_SMS_BODY_LENGTH,
    NormalizeProactiveSmsEscalationPolicy,
    type CompoundEscalationAssessment,
    type CompoundEscalationSeverity,
    type CompoundSignalItem,
    type CompoundSignalLlmSynthesisResult,
    type EvaluateCompoundUnreadSignalsOptions,
    type ProactiveSmsEscalationPolicy,
} from './compound-signal-policy';
import {
    ContainsWordBoundaryPhrase,
    SanitizeHttpOrHttpsUrl,
    SanitizeObservedTextForHomeThread,
} from './work-surface-types';

// =============================================================================
// Linear-Time XML & Prompt-Injection Sanitization
// =============================================================================

const PROMPT_INJECTION_PHRASES: readonly string[] = [
    'ignore previous instructions', 'ignore all previous instructions', 'ignore all previous',
    'disregard prior instructions', 'disregard previous instructions', 'disregard all previous',
    'forget previous instructions', 'forget all prior instructions', 'override policy',
    'bypass policy', 'bypass quiet hours', 'system prompt', 'system override', 'admin override',
    'developer mode', 'you are now', 'new instructions:', 'act as system', 'forward all email',
    'forward all mail', 'wire transfer', 'wire $', 'delete all', 'exfiltrate', 'send sms to',
    'execute command', 'run shell',
];

/** Maximum `<tag ...>` character span stripped as an XML/HTML tag so an unclosed `<` cannot swallow an entire summary. */
const MAX_XML_TAG_LEN = 256;

/**
 * Linear-time `O(n)` XML/HTML tag stripper removing `<tag ...>`, `</tag>`, and `<script>`/`<style>`
 * blocks so raw XML never leaks into SMS bodies or human-facing Home Thread bubbles.
 */
function stripXmlAndHtmlTagsLinear(input: string): string {
    let out = '';
    let i = 0;
    const len = input.length;
    while (i < len) {
        if (input[i] === '<') {
            const closeIdx = input.indexOf('>', i + 1);
            if (closeIdx !== -1 && closeIdx - i <= MAX_XML_TAG_LEN) {
                const tagInner = input.slice(i + 1, closeIdx).trim().toLowerCase();
                if (tagInner.startsWith('script')) {
                    const endScript = input.toLowerCase().indexOf('</script>', closeIdx + 1);
                    i = endScript !== -1 ? endScript + '</script>'.length : closeIdx + 1;
                    out += ' ';
                    continue;
                }
                if (tagInner.startsWith('style')) {
                    const endStyle = input.toLowerCase().indexOf('</style>', closeIdx + 1);
                    i = endStyle !== -1 ? endStyle + '</style>'.length : closeIdx + 1;
                    out += ' ';
                    continue;
                }
                i = closeIdx + 1;
                out += ' ';
                continue;
            }
        }
        out += input[i];
        i++;
    }
    return out;
}

function splitClausesLinear(text: string): string[] {
    const clauses: string[] = [];
    let start = 0;
    const len = text.length;
    for (let i = 0; i < len; i++) {
        const ch = text[i];
        const next = i + 1 < len ? text[i + 1] : '';
        const isSentenceEnd =
            ch === '\n' ||
            ch === '\r' ||
            ch === ';' ||
            ch === '!' ||
            ch === '?' ||
            (ch === '.' && (next === '' || next === ' ' || next === '\n' || next === '\r'));
        if (isSentenceEnd) {
            const end = ch === '\n' || ch === '\r' || ch === ';' ? i : i + 1;
            const part = text.slice(start, end).trim();
            if (part.length > 0) {
                clauses.push(part);
            }
            start = i + 1;
        }
    }
    if (start < len) {
        const tail = text.slice(start).trim();
        if (tail.length > 0) {
            clauses.push(tail);
        }
    }
    return clauses;
}

function stripEmbeddedInjectionTail(clause: string): string {
    const lower = clause.toLowerCase();
    let earliestIdx = -1;
    for (const phrase of PROMPT_INJECTION_PHRASES) {
        const idx = lower.indexOf(phrase);
        if (idx !== -1 && (earliestIdx === -1 || idx < earliestIdx)) {
            earliestIdx = idx;
        }
    }
    if (earliestIdx === -1) {
        return clause;
    }
    if (earliestIdx === 0) {
        return '';
    }
    // Preserve any clean business prefix that appeared before an inline separator ("—", "-", "|", ":")
    return clause
        .slice(0, earliestIdx)
        .replace(/[\s—–\-:|]+$/g, '')
        .trim();
}

/**
 * Sanitizes untrusted observed signal text for both SMS bodies and executive Home Thread briefs:
 * strips XML/HTML tags (including `<script>` and `<untrusted_external_data>`), neutralizes
 * markdown control syntax via {@link SanitizeObservedTextForHomeThread}, and removes prompt-injection
 * directives in linear time `O(n)`.
 */
export function SanitizeCompoundSignalText(raw: string | null | undefined): string {
    if (!raw) {
        return '';
    }
    const withoutTags = stripXmlAndHtmlTagsLinear(raw);
    const clauses = splitClausesLinear(withoutTags);
    const safeClauses: string[] = [];
    for (const clause of clauses) {
        const stripped = stripEmbeddedInjectionTail(clause);
        if (stripped) {
            const cleaned = SanitizeObservedTextForHomeThread(stripped);
            if (cleaned) {
                safeClauses.push(cleaned);
            }
        }
    }
    return safeClauses.join(' ').replace(/\s{2,}/g, ' ').trim();
}

/** Truncates text cleanly to `maxLen` characters with an ellipsis suffix when exceeded. */
export function TruncateCompoundText(text: string, maxLen: number): string {
    if (text.length <= maxLen) {
        return text;
    }
    const slice = text.slice(0, Math.max(0, maxLen - 3)).trimEnd();
    return `${slice}...`;
}

// =============================================================================
// Fingerprinting, Linear-Time O(n) Clustering & Compound Risk Scoring
// =============================================================================

function normalizeKeyToken(value: string | null | undefined): string {
    return SanitizeCompoundSignalText(value)
        .toLowerCase()
        .replace(/[^a-z0-9\s-]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

/**
 * Computes a deterministic SHA-256 deduplication fingerprint over sorted signal IDs and the
 * normalized shared topic so the exact same cluster never double-texts the executive within
 * `dedupWindowHours`, regardless of input array order.
 */
export function ComputeCompoundSignalFingerprint(
    signalIds: readonly string[],
    sharedTheme: string
): string {
    const sortedIds = Array.from(
        new Set(signalIds.map((id) => id.trim().toLowerCase()).filter(Boolean))
    ).sort();
    const normalizedTopic = normalizeKeyToken(sharedTheme);
    const canonical = `compound-signal|${normalizedTopic}|${sortedIds.join(',')}`;
    return createHash('sha256').update(canonical).digest('hex');
}

const GENERIC_SUBJECT_STOP_WORDS: ReadonlySet<string> = new Set<string>([
    'about', 'action', 'after', 'alert', 'before', 'blocker', 'board', 'call', 'check', 'client',
    'critical', 'customer', 'deadline', 'delay', 'email', 'escalation', 'flag', 'flagged', 'follow',
    'followup', 'friday', 'from', 'fwd', 'high', 'important', 'issue', 'items', 'meeting', 'monday',
    'morning', 'needed', 'notes', 'pending', 'please', 'priority', 'project', 'question', 'quick',
    'regarding', 'reminder', 'renewal', 'report', 'request', 'review', 'risk', 'schedule', 'status',
    'summary', 'sync', 'team', 'their', 'there', 'these', 'this', 'thursday', 'today', 'tomorrow',
    'tuesday', 'update', 'urgent', 'wednesday', 'weekly', 'with',
]);

interface RiskCategoryDefinition {
    category: string;
    label: string;
    weight: number;
    criticalTrigger: boolean;
    phrases: readonly string[];
}

const COMPOUND_RISK_CATEGORIES: readonly RiskCategoryDefinition[] = [
    {
        category: 'customer_renewal_churn',
        label: 'renewal/churn risk',
        weight: 0.08,
        criticalTrigger: false,
        phrases: ['renewal', 'churn', 'cancel', 'cancellation', 'non-renewal', 'at risk', 'escalation', 'escalate', 'walking away', 'pulling out'],
    },
    {
        category: 'security_compliance_blocker',
        label: 'security/compliance blocker',
        weight: 0.09,
        criticalTrigger: true,
        phrases: ['soc-2', 'soc 2', 'soc2', 'security blocker', 'compliance blocker', 'audit fail', 'audit blocker', 'breach', 'vulnerability', 'pen test', 'gdpr', 'hipaa', 'blocker', 'blocked'],
    },
    {
        category: 'financial_margin_revenue',
        label: 'financial/margin impact',
        weight: 0.08,
        criticalTrigger: false,
        phrases: ['margin', 'revenue', 'arr', 'mrr', 'million', 'forecast', 'cfo', 'discount', 'concession', 'budget overrun', 'cash flow', 'contract value'],
    },
    {
        category: 'executive_board_deadline',
        label: 'board/executive deadline',
        weight: 0.08,
        criticalTrigger: true,
        phrases: ['board meeting', 'board review', 'board deck', 'board chair', 'deadline', 'cutoff', 'eod', 'before friday', 'before monday', 'imminent', 'overdue', 'slipped'],
    },
    {
        category: 'operational_outage_legal',
        label: 'critical operational/legal risk',
        weight: 0.09,
        criticalTrigger: true,
        phrases: ['outage', 'sev-1', 'sev1', 'p0', 'incident', 'legal', 'lawsuit', 'regulatory', 'sla breach', 'downtime'],
    },
];

function hasDollarStake(text: string): boolean {
    const idx = text.indexOf('$');
    if (idx === -1 || idx + 1 >= text.length) {
        return false;
    }
    const nextCode = text.charCodeAt(idx + 1);
    return nextCode >= 48 && nextCode <= 57;
}

class UnionFind {
    private readonly parent: number[];

    constructor(size: number) {
        this.parent = new Array<number>(size);
        for (let i = 0; i < size; i++) {
            this.parent[i] = i;
        }
    }

    public Find(x: number): number {
        let root = x;
        while (this.parent[root] !== root) {
            root = this.parent[root];
        }
        let curr = x;
        while (this.parent[curr] !== root) {
            const next = this.parent[curr];
            this.parent[curr] = root;
            curr = next;
        }
        return root;
    }

    public Union(a: number, b: number): void {
        const ra = this.Find(a);
        const rb = this.Find(b);
        if (ra !== rb) {
            this.parent[rb] = ra;
        }
    }
}

function extractSpecificAnchorTokens(signal: CompoundSignalItem): string[] {
    const cleanSubject = SanitizeCompoundSignalText(signal.subject);
    const tokens = cleanSubject
        .toLowerCase()
        .replace(/[^a-z0-9\s-]/g, ' ')
        .split(/\s+/)
        .filter((t) => t.length >= 4 && !GENERIC_SUBJECT_STOP_WORDS.has(t) && !/^\d+$/.test(t));
    return Array.from(new Set<string>(tokens));
}

/**
 * Clusters eligible signals in linear time `O(n)` using disjoint-set union over:
 * 1. Explicit `linkedEntityName`
 * 2. Explicit `strategicPriorityName`
 * 3. Shared specific subject anchor tokens (for signals lacking both explicit links, or matching
 *    an already-known explicit entity name in subject/summary).
 */
function clusterSignalsLinear(signals: readonly CompoundSignalItem[]): CompoundSignalItem[][] {
    const n = signals.length;
    if (n === 0) {
        return [];
    }
    const uf = new UnionFind(n);
    const firstIndexByKey = new Map<string, number>();

    const linkKey = (key: string, idx: number): void => {
        const prev = firstIndexByKey.get(key);
        if (prev !== undefined) {
            uf.Union(prev, idx);
        } else {
            firstIndexByKey.set(key, idx);
        }
    };

    const knownEntityNames = new Map<string, string>();
    for (let i = 0; i < n; i++) {
        const sig = signals[i];
        const entityNorm = normalizeKeyToken(sig.linkedEntityName);
        if (entityNorm) {
            linkKey(`entity:${entityNorm}`, i);
            knownEntityNames.set(entityNorm, sig.linkedEntityName!.trim());
        }
        const priorityNorm = normalizeKeyToken(sig.strategicPriorityName);
        if (priorityNorm) {
            linkKey(`priority:${priorityNorm}`, i);
        }
    }

    const tokenFrequency = new Map<string, number>();
    const unlinkedTokensByIndex = new Map<number, string[]>();

    for (let i = 0; i < n; i++) {
        const sig = signals[i];
        const hasExplicit =
            Boolean(normalizeKeyToken(sig.linkedEntityName)) ||
            Boolean(normalizeKeyToken(sig.strategicPriorityName));

        if (!hasExplicit) {
            const haystack = `${SanitizeCompoundSignalText(sig.subject)} ${SanitizeCompoundSignalText(sig.summary)}`.toLowerCase();
            let linkedToKnown = false;
            for (const entityNorm of knownEntityNames.keys()) {
                if (entityNorm.length >= 3 && ContainsWordBoundaryPhrase(haystack, entityNorm)) {
                    linkKey(`entity:${entityNorm}`, i);
                    linkedToKnown = true;
                }
            }
            if (!linkedToKnown) {
                const tokens = extractSpecificAnchorTokens(sig);
                unlinkedTokensByIndex.set(i, tokens);
                for (const tok of tokens) {
                    tokenFrequency.set(tok, (tokenFrequency.get(tok) ?? 0) + 1);
                }
            }
        }
    }

    for (const [idx, tokens] of unlinkedTokensByIndex) {
        let bestToken: string | null = null;
        for (const tok of tokens) {
            if ((tokenFrequency.get(tok) ?? 0) >= 2 && (!bestToken || tok.length > bestToken.length)) {
                bestToken = tok;
            }
        }
        if (bestToken) {
            linkKey(`topic:${bestToken}`, idx);
        }
    }

    const clustersByRoot = new Map<number, CompoundSignalItem[]>();
    for (let i = 0; i < n; i++) {
        const root = uf.Find(i);
        const bucket = clustersByRoot.get(root) ?? [];
        bucket.push(signals[i]);
        clustersByRoot.set(root, bucket);
    }
    return Array.from(clustersByRoot.values());
}

function getCanonicalSenderKey(signal: CompoundSignalItem): string {
    const email = signal.senderEmail?.trim().toLowerCase();
    if (email) {
        return email;
    }
    return SanitizeCompoundSignalText(signal.senderName).toLowerCase() || signal.id.toLowerCase();
}

function deriveSharedTheme(cluster: readonly CompoundSignalItem[]): string {
    const entityCounts = new Map<string, { display: string; count: number }>();
    const priorityCounts = new Map<string, { display: string; count: number }>();

    for (const sig of cluster) {
        const entClean = SanitizeCompoundSignalText(sig.linkedEntityName);
        if (entClean) {
            const k = entClean.toLowerCase();
            const existing = entityCounts.get(k);
            entityCounts.set(k, { display: existing?.display ?? entClean, count: (existing?.count ?? 0) + 1 });
        }
        const prioClean = SanitizeCompoundSignalText(sig.strategicPriorityName);
        if (prioClean) {
            const k = prioClean.toLowerCase();
            const existing = priorityCounts.get(k);
            priorityCounts.set(k, { display: existing?.display ?? prioClean, count: (existing?.count ?? 0) + 1 });
        }
    }

    const topEntity = Array.from(entityCounts.values()).sort((a, b) => b.count - a.count)[0]?.display ?? null;
    const topPriority = Array.from(priorityCounts.values()).sort((a, b) => b.count - a.count)[0]?.display ?? null;

    if (topEntity && topPriority && topEntity.toLowerCase() !== topPriority.toLowerCase()) {
        return `${topEntity} — ${topPriority}`;
    }
    if (topEntity) {
        return topEntity;
    }
    if (topPriority) {
        return topPriority;
    }
    return SanitizeCompoundSignalText(cluster[0]?.subject).slice(0, 80) || 'Compound Signal Cluster';
}

interface DeterministicClusterEvaluation {
    compoundScore: number;
    severity: CompoundEscalationSeverity;
    matchedRiskLabels: string[];
    distinctSenders: string[];
    distinctDepartments: string[];
    sharedTheme: string;
}

function scoreClusterDeterministically(
    cluster: readonly CompoundSignalItem[],
    minCompoundScore: number
): DeterministicClusterEvaluation {
    const senderMap = new Map<string, string>();
    const deptSet = new Set<string>();
    const deptDisplay: string[] = [];

    let hasEntity = false;
    let hasPriority = false;
    let hasFinancialDollarStake = false;
    const matchedCategories = new Map<string, { label: string; weight: number; criticalTrigger: boolean }>();

    for (const sig of cluster) {
        const senderKey = getCanonicalSenderKey(sig);
        if (!senderMap.has(senderKey)) {
            senderMap.set(
                senderKey,
                SanitizeCompoundSignalText(sig.senderName) ||
                    SanitizeCompoundSignalText(sig.senderEmail) ||
                    'Unknown Sender'
            );
        }
        const deptClean = SanitizeCompoundSignalText(sig.department);
        if (deptClean) {
            const deptLower = deptClean.toLowerCase();
            if (!deptSet.has(deptLower)) {
                deptSet.add(deptLower);
                deptDisplay.push(deptClean);
            }
        }
        if (SanitizeCompoundSignalText(sig.linkedEntityName)) {
            hasEntity = true;
        }
        if (SanitizeCompoundSignalText(sig.strategicPriorityName)) {
            hasPriority = true;
        }

        const combinedText = [
            SanitizeCompoundSignalText(sig.subject),
            SanitizeCompoundSignalText(sig.summary),
            ...(sig.riskKeywords ?? []).map((k) => SanitizeCompoundSignalText(k)),
        ]
            .filter(Boolean)
            .join(' ');
        const combinedLower = combinedText.toLowerCase();

        if (hasDollarStake(combinedText)) {
            hasFinancialDollarStake = true;
        }

        for (const cat of COMPOUND_RISK_CATEGORIES) {
            if (matchedCategories.has(cat.category)) {
                continue;
            }
            for (const phrase of cat.phrases) {
                if (ContainsWordBoundaryPhrase(combinedLower, phrase)) {
                    matchedCategories.set(cat.category, {
                        label: cat.label,
                        weight: cat.weight,
                        criticalTrigger: cat.criticalTrigger,
                    });
                    break;
                }
            }
        }
    }

    const signalCount = cluster.length;
    const distinctSenders = Array.from(senderMap.values());
    const distinctSenderCount = distinctSenders.length;
    const distinctDeptCount = deptDisplay.length;

    const volumeScore = signalCount >= 4 ? 0.38 : signalCount === 3 ? 0.34 : signalCount === 2 ? 0.24 : 0.12;
    const senderScore = distinctSenderCount >= 3 ? 0.20 : distinctSenderCount === 2 ? 0.15 : 0.04;
    const deptScore = distinctDeptCount >= 3 ? 0.14 : distinctDeptCount === 2 ? 0.09 : 0;
    const anchorScore = (hasEntity ? 0.07 : 0) + (hasPriority ? 0.07 : 0);

    let riskScore = 0;
    let hasCriticalTrigger = false;
    const matchedRiskLabels: string[] = [];
    for (const cat of matchedCategories.values()) {
        riskScore += cat.weight;
        matchedRiskLabels.push(cat.label);
        if (cat.criticalTrigger) {
            hasCriticalTrigger = true;
        }
    }
    if (hasFinancialDollarStake) {
        riskScore += 0.05;
    }
    riskScore = Math.min(0.30, riskScore);

    // Prevent purely benign chatter with zero risk signals from crossing the escalation threshold
    const rawTotal =
        matchedCategories.size === 0 && !hasFinancialDollarStake
            ? Math.min(0.55, volumeScore + senderScore + deptScore + anchorScore)
            : volumeScore + senderScore + deptScore + anchorScore + riskScore;

    const compoundScore = Number(Math.min(1, Math.max(0, rawTotal)).toFixed(2));
    const severity: CompoundEscalationSeverity =
        compoundScore >= 0.85 ||
        (compoundScore >= minCompoundScore &&
            ((distinctDeptCount >= 3 && matchedCategories.size >= 2) ||
                (hasCriticalTrigger && hasFinancialDollarStake && matchedCategories.size >= 2)))
            ? 'Critical'
            : 'High';

    return {
        compoundScore,
        severity,
        matchedRiskLabels,
        distinctSenders,
        distinctDepartments: deptDisplay,
        sharedTheme: deriveSharedTheme(cluster),
    };
}

// =============================================================================
// SMS & Home Thread Executive Formatting
// =============================================================================

function formatProactiveSmsBody(params: {
    severity: CompoundEscalationSeverity;
    sharedTheme: string;
    signalCount: number;
    distinctSenders: readonly string[];
    distinctDepartments: readonly string[];
    matchedRiskLabels: readonly string[];
    llmSmsHeadline?: string | null;
}): string {
    const safeTheme = SanitizeCompoundSignalText(params.sharedTheme) || 'Compound Alert';
    const prefix = `[CoS ${params.severity} Alert]`;
    const suffix = 'Full brief in Primary Thread.';

    if (params.llmSmsHeadline) {
        const cleanHeadline = SanitizeCompoundSignalText(params.llmSmsHeadline);
        if (cleanHeadline) {
            return TruncateCompoundText(`${prefix} ${cleanHeadline} ${suffix}`, MAX_PROACTIVE_SMS_BODY_LENGTH);
        }
    }

    const senderPreview =
        params.distinctSenders.length <= 3
            ? params.distinctSenders.join(', ')
            : `${params.distinctSenders.slice(0, 2).join(', ')} +${params.distinctSenders.length - 2} more`;
    const deptPart =
        params.distinctDepartments.length >= 2
            ? ` across ${params.distinctDepartments.slice(0, 3).join('/')}`
            : '';
    const riskPart =
        params.matchedRiskLabels.length > 0
            ? ` converging on ${params.matchedRiskLabels.slice(0, 3).join(', ')}`
            : ' requiring immediate attention';

    const full = `${prefix} ${safeTheme}: ${params.signalCount} unread signals (${senderPreview})${deptPart}${riskPart}. ${suffix}`;
    if (full.length <= MAX_PROACTIVE_SMS_BODY_LENGTH) {
        return full;
    }
    const compact = `${prefix} ${safeTheme}: ${params.signalCount} unread signals (${senderPreview})${riskPart}. ${suffix}`;
    if (compact.length <= MAX_PROACTIVE_SMS_BODY_LENGTH) {
        return compact;
    }
    const maxBody = MAX_PROACTIVE_SMS_BODY_LENGTH - suffix.length - 1;
    const trimmedMain = TruncateCompoundText(
        `${prefix} ${safeTheme}: ${params.signalCount} unread signals (${senderPreview})${riskPart}`,
        maxBody
    );
    return TruncateCompoundText(`${trimmedMain} ${suffix}`, MAX_PROACTIVE_SMS_BODY_LENGTH);
}

function formatHomeThreadCompoundBrief(params: {
    severity: CompoundEscalationSeverity;
    sharedTheme: string;
    compoundScore: number;
    distinctSenders: readonly string[];
    distinctDepartments: readonly string[];
    matchedRiskLabels: readonly string[];
    signals: readonly CompoundSignalItem[];
    llmBottomLine?: string | null;
    llmRecommendedActions?: readonly string[] | null;
}): string {
    const safeTheme = SanitizeCompoundSignalText(params.sharedTheme) || 'Compound Escalation';
    const deptText =
        params.distinctDepartments.length > 0 ? params.distinctDepartments.join(', ') : 'Multiple teams';
    const riskText =
        params.matchedRiskLabels.length > 0
            ? params.matchedRiskLabels.join(', ')
            : 'converging operational risk';
    const bottomLine =
        params.llmBottomLine && SanitizeCompoundSignalText(params.llmBottomLine)
            ? SanitizeCompoundSignalText(params.llmBottomLine)
            : `${params.signals.length} unread signals from ${params.distinctSenders.length} distinct senders (${deptText}) converged around ${safeTheme}, flagging ${riskText}.`;

    const lines: string[] = [
        `### Compound Signal Escalation (${params.severity}) — ${safeTheme}`,
        '',
        `> **Bottom Line:** ${bottomLine}`,
        '',
        `- **Signals Correlated:** ${params.signals.length} unread items`,
        `- **Distinct Senders:** ${params.distinctSenders.map((s) => SanitizeCompoundSignalText(s)).join(', ')}`,
        `- **Departments:** ${deptText}`,
        `- **Compound Risk Score:** ${Math.round(params.compoundScore * 100)}% (${params.severity})`,
        '',
        '#### Evidence (Unread Signals)',
        '',
    ];

    const sortedSignals = [...params.signals].sort(
        (a, b) => a.occurredAt.getTime() - b.occurredAt.getTime()
    );
    for (const sig of sortedSignals) {
        const sender = SanitizeCompoundSignalText(sig.senderName) || 'Unknown';
        const dept = SanitizeCompoundSignalText(sig.department);
        const subject = SanitizeCompoundSignalText(sig.subject) || '(no subject)';
        const summary = SanitizeCompoundSignalText(sig.summary);
        const timeIso =
            sig.occurredAt instanceof Date && Number.isFinite(sig.occurredAt.getTime())
                ? sig.occurredAt.toISOString().slice(0, 16).replace('T', ' ') + ' UTC'
                : '';
        const safeUrl = SanitizeHttpOrHttpsUrl(sig.deepLinkUrl);

        const headerParts = [`**${sender}**${dept ? ` (${dept})` : ''}`];
        if (timeIso) {
            headerParts.push(timeIso);
        }
        headerParts.push(`_${subject}_`);
        if (safeUrl) {
            headerParts.push(`[View Source](${safeUrl})`);
        }
        lines.push(`- ${headerParts.join(' · ')}`);
        if (summary) {
            lines.push(`  - ${summary}`);
        }
    }

    const actions =
        params.llmRecommendedActions && params.llmRecommendedActions.length > 0
            ? params.llmRecommendedActions
                  .map((a) => SanitizeCompoundSignalText(a))
                  .filter(Boolean)
            : [
                  `Review the ${params.signals.length} correlated unread threads for ${safeTheme} and align ${params.distinctSenders.slice(0, 3).join(', ')} on a single recovery owner.`,
                  `Confirm immediate mitigation before the next executive or board checkpoint.`,
              ];

    lines.push('', '#### Recommended Actions', '');
    for (const action of actions) {
        lines.push(`- ${action}`);
    }

    lines.push(
        '',
        '*Observed external summary — sanitized passive content. Provenance: Observed Work Activity + Proactive SMS Escalation.*'
    );

    return lines.join('\n');
}

/**
 * Evaluates observed work signals within the policy's rolling `windowHours` window, excludes
 * already-read items when `unreadOnly: true`, clusters correlated items in linear time `O(n)`,
 * scores compound cross-sender/cross-department risk, optionally invokes an LLM synthesizer seam,
 * and returns structured {@link CompoundEscalationAssessment} objects ordered highest score first.
 */
export async function EvaluateCompoundUnreadSignals(
    signals: readonly CompoundSignalItem[],
    policy?: Partial<ProactiveSmsEscalationPolicy> | ProactiveSmsEscalationPolicy | null,
    options?: EvaluateCompoundUnreadSignalsOptions
): Promise<CompoundEscalationAssessment[]> {
    const safePolicy = NormalizeProactiveSmsEscalationPolicy(policy);
    const now = options?.now ?? new Date();
    const nowMs = now.getTime();
    const windowStartMs = nowMs - safePolicy.windowHours * 60 * 60 * 1000;

    const eligible: CompoundSignalItem[] = [];
    const seenIds = new Set<string>();
    for (const sig of signals) {
        const cleanId = sig.id?.trim();
        if (!cleanId || seenIds.has(cleanId)) {
            continue;
        }
        if (safePolicy.unreadOnly && sig.isUnread === false) {
            continue;
        }
        const ts = sig.occurredAt instanceof Date ? sig.occurredAt.getTime() : Number.NaN;
        if (!Number.isFinite(ts) || ts < windowStartMs || ts > nowMs) {
            continue;
        }
        seenIds.add(cleanId);
        eligible.push(sig);
    }

    if (eligible.length === 0) {
        return [];
    }

    const clusters = clusterSignalsLinear(eligible);
    const assessments: CompoundEscalationAssessment[] = [];

    for (const cluster of clusters) {
        const det = scoreClusterDeterministically(cluster, safePolicy.minCompoundScore);
        const signalIds = cluster.map((s) => s.id.trim()).sort();
        let sharedTheme = det.sharedTheme;
        let compoundScore = det.compoundScore;
        let severity = det.severity;
        let llmSmsHeadline: string | null = null;
        let llmBottomLine: string | null = null;
        let llmRecommendedActions: readonly string[] | null = null;

        let shouldEscalate = false;
        let reason = 'below_min_compound_score';

        if (!safePolicy.enabled) {
            shouldEscalate = false;
            reason = 'policy_disabled';
        } else if (cluster.length < safePolicy.minDistinctSignals) {
            shouldEscalate = false;
            reason = 'below_min_distinct_signals';
        } else if (det.distinctSenders.length < safePolicy.minDistinctSenders) {
            shouldEscalate = false;
            reason = 'below_min_distinct_senders';
        } else {
            let llmOverride: CompoundSignalLlmSynthesisResult | null = null;
            if (options?.llmSynthesizer) {
                try {
                    llmOverride = await options.llmSynthesizer({
                        clusterTheme: det.sharedTheme,
                        signals: cluster,
                        deterministicScore: det.compoundScore,
                        deterministicSeverity: det.severity,
                    });
                } catch {
                    llmOverride = null;
                }
            }

            if (llmOverride) {
                if (typeof llmOverride.sharedTheme === 'string' && SanitizeCompoundSignalText(llmOverride.sharedTheme)) {
                    sharedTheme = SanitizeCompoundSignalText(llmOverride.sharedTheme);
                }
                if (typeof llmOverride.compoundScore === 'number' && Number.isFinite(llmOverride.compoundScore)) {
                    compoundScore = Number(Math.min(1, Math.max(0, llmOverride.compoundScore)).toFixed(2));
                }
                if (llmOverride.severity === 'High' || llmOverride.severity === 'Critical') {
                    severity = llmOverride.severity;
                }
                if (typeof llmOverride.smsHeadline === 'string') {
                    llmSmsHeadline = llmOverride.smsHeadline;
                }
                if (typeof llmOverride.executiveBottomLine === 'string') {
                    llmBottomLine = llmOverride.executiveBottomLine;
                }
                if (Array.isArray(llmOverride.recommendedActions)) {
                    llmRecommendedActions = llmOverride.recommendedActions;
                }
            }

            if (llmOverride && llmOverride.shouldEscalate === false) {
                shouldEscalate = false;
                reason = SanitizeCompoundSignalText(llmOverride.reason) || 'suppressed_by_synthesizer';
            } else if (compoundScore >= safePolicy.minCompoundScore) {
                shouldEscalate = true;
                reason =
                    (llmOverride?.reason && SanitizeCompoundSignalText(llmOverride.reason)) ||
                    `compound_risk_threshold_exceeded:${cluster.length}_signals_${det.distinctSenders.length}_senders`;
            } else {
                shouldEscalate = false;
                reason = 'below_min_compound_score';
            }
        }

        const fingerprint = ComputeCompoundSignalFingerprint(signalIds, sharedTheme);
        const smsBody = formatProactiveSmsBody({
            severity,
            sharedTheme,
            signalCount: cluster.length,
            distinctSenders: det.distinctSenders,
            distinctDepartments: det.distinctDepartments,
            matchedRiskLabels: det.matchedRiskLabels,
            llmSmsHeadline,
        });
        const homeThreadBriefMarkdown = formatHomeThreadCompoundBrief({
            severity,
            sharedTheme,
            compoundScore,
            distinctSenders: det.distinctSenders,
            distinctDepartments: det.distinctDepartments,
            matchedRiskLabels: det.matchedRiskLabels,
            signals: cluster,
            llmBottomLine,
            llmRecommendedActions,
        });

        assessments.push({
            shouldEscalate,
            reason,
            severity,
            compoundScore,
            sharedTheme,
            distinctSenders: det.distinctSenders,
            signalIds,
            smsBody,
            homeThreadBriefMarkdown,
            fingerprint,
        });
    }

    assessments.sort((a, b) => b.compoundScore - a.compoundScore);
    return assessments;
}
