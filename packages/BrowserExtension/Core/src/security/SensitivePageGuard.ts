/**
 * @fileoverview Zero-Trust `SensitivePageGuard` for the MemberJunction Browser Extension.
 *
 * Delegates platform-agnostic domain blocking, wildcard matching, URL scheme validation,
 * sensitive field classification, and Auth/MFA detection to `@memberjunction/ai-control-security-core`
 * ({@link SensitiveTargetGuard}), while adding browser DOM snapshot sanitization (`SanitizePageSnapshot`).
 *
 * @module @memberjunction/browser-extension-core
 */

import {
    DEFAULT_BLOCKED_DOMAINS as CORE_DEFAULT_BLOCKED_DOMAINS,
    IsAllowedNavigationUrlScheme as CoreIsAllowedNavigationUrlScheme,
    MatchesExternallyConnectable as CoreMatchesExternallyConnectable,
    MatchWildcardPattern as CoreMatchWildcardPattern,
    REDACTED_SENTINEL as CORE_REDACTED_SENTINEL,
    SensitiveTargetGuard,
} from '@memberjunction/ai-control-security-core';
import { BoundingBox, InteractiveElement } from '@memberjunction/computer-use/browser-probe';
import type { BrowserInteractiveElement, BrowserPageStateSnapshot } from '../types/extension-types.js';

/** Sentinel string used to mask redacted password, credit-card, and OTP values. */
export const REDACTED_SENTINEL: string = CORE_REDACTED_SENTINEL;

/** Default blocked domain patterns enforced when no custom list is supplied. */
export const DEFAULT_BLOCKED_DOMAINS: readonly string[] = Object.freeze([
    ...CORE_DEFAULT_BLOCKED_DOMAINS,
]);

/**
 * Deterministic linear-time ($O(n)$) wildcard matcher (`*` matches any substring).
 * Delegates to `@memberjunction/ai-control-security-core`.
 */
export function MatchWildcardPattern(pattern: string, candidate: string): boolean {
    return CoreMatchWildcardPattern(pattern, candidate);
}

/**
 * Evaluates a candidate URL against Chrome Manifest V3 `externally_connectable.matches` patterns.
 * Delegates to `@memberjunction/ai-control-security-core`.
 */
export function MatchesExternallyConnectable(
    rawUrl: string,
    patterns: readonly string[]
): boolean {
    return CoreMatchesExternallyConnectable(rawUrl, patterns);
}

/**
 * Returns `true` only when `rawUrl` parses as an absolute `http://` or `https://` URL.
 * Delegates to `@memberjunction/ai-control-security-core`.
 */
export function IsAllowedNavigationUrlScheme(rawUrl: string): boolean {
    return CoreIsAllowedNavigationUrlScheme(rawUrl);
}

/**
 * Options for constructing {@link SensitivePageGuard}.
 */
export interface SensitivePageGuardOptions {
    /** Additional wildcard domain or URL patterns to block. */
    ExtraBlockedDomains?: string[];
}

/**
 * Zero-trust guard protecting sensitive domains, credentials, payment fields, and authentication screens.
 */
export class SensitivePageGuard {
    private readonly targetGuard: SensitiveTargetGuard;

    public constructor(options: SensitivePageGuardOptions = {}) {
        this.targetGuard = new SensitiveTargetGuard({
            ExtraBlockedDomains: options.ExtraBlockedDomains,
        });
    }

    /** Extracts the lowercase hostname from a URL or hostname string. */
    public ExtractHostname(urlOrHostname: string): string {
        return this.targetGuard.ExtractHostname(urlOrHostname);
    }

    /**
     * Returns `true` when the given URL or hostname matches a blocked domain or non-`http(s):` scheme.
     */
    public IsDomainBlocked(url: string): boolean {
        return this.targetGuard.IsDomainBlocked(url);
    }

    /**
     * Masks a form field's value to {@link REDACTED_SENTINEL} if it is a password, credit-card (`cc-*`),
     * OTP (`one-time-code`), or secret field.
     */
    public SanitizeFieldValue(field: {
        TagName: string;
        InputType?: string;
        Autocomplete?: string;
        Name?: string;
        Id?: string;
        AriaLabel?: string;
        Value: string;
    }): string {
        return this.targetGuard.SanitizeFieldValue(field);
    }

    /**
     * Checks whether a field descriptor represents a password, credit-card, OTP, or secret input.
     */
    public IsSensitiveFieldDescriptor(field: {
        TagName?: string;
        InputType?: string;
        Autocomplete?: string;
        Name?: string;
        Id?: string;
        AriaLabel?: string;
    }): boolean {
        return this.targetGuard.IsSensitiveFieldDescriptor(field);
    }

    /**
     * Detects whether a page is currently presenting an authentication, login, SSO, or MFA challenge screen.
     */
    public DetectAuthOrMfaScreen(signals: {
        Url: string;
        Title: string;
        VisibleText: string;
        HasPasswordInput: boolean;
        HasOtpInput: boolean;
    }): boolean {
        return this.targetGuard.DetectAuthOrMfaScreen(signals);
    }

    /**
     * Returns a sanitized copy of a {@link BrowserPageStateSnapshot} with sensitive element values
     * and leaked sensitive `<textarea>` names masked, sensitive values scrubbed from
     * `VisibleTextExcerpt`, and `VisibleTextExcerpt` / `CapturedSignals` cleared on Auth/MFA screens.
     */
    public SanitizePageSnapshot(snapshot: BrowserPageStateSnapshot): BrowserPageStateSnapshot {
        const sensitiveValues: string[] = [];
        let hasPasswordElement = false;
        let hasOtpElement = false;

        const sanitizedElements: BrowserInteractiveElement[] = snapshot.InteractiveElements.map((el) => {
            const clone = cloneInteractiveElement(el);
            const flags = detectElementAuthInputFlags(el);
            if (flags.HasPassword) {
                hasPasswordElement = true;
            }
            if (flags.HasOtp) {
                hasOtpElement = true;
            }

            const isSensitive = this.IsSensitiveFieldDescriptor({
                TagName: el.TagName,
                InputType: el.InputType,
                Autocomplete: el.Autocomplete,
                Name: el.ElementName ?? el.Name,
                Id: el.ElementId,
                AriaLabel: [el.Name, el.Scope].filter(Boolean).join(' '),
            });

            if (isSensitive) {
                redactSensitiveElement(el, clone, sensitiveValues);
            } else {
                clone.Value = el.Value;
            }
            return clone;
        });

        const isAuthOrMfa =
            Boolean(snapshot.IsAuthOrMfaScreen) ||
            this.DetectAuthOrMfaScreen({
                Url: snapshot.Url,
                Title: snapshot.Title,
                VisibleText: '',
                HasPasswordInput: hasPasswordElement,
                HasOtpInput: hasOtpElement,
            });

        const sanitizedVisibleText = isAuthOrMfa
            ? ''
            : this.scrubSensitiveValuesFromText(snapshot.VisibleTextExcerpt ?? '', sensitiveValues);

        return {
            ...snapshot,
            IsAuthOrMfaScreen: isAuthOrMfa,
            VisibleTextExcerpt: sanitizedVisibleText,
            CapturedSignals: isAuthOrMfa ? {} : snapshot.CapturedSignals,
            InteractiveElements: sanitizedElements,
        };
    }

    private scrubSensitiveValuesFromText(text: string, sensitiveValues: string[]): string {
        if (!text || sensitiveValues.length === 0) {
            return text;
        }
        const uniqueSorted = Array.from(
            new Set(sensitiveValues.map((v) => v.trim()).filter((v) => v.length >= 4 && v !== REDACTED_SENTINEL))
        ).sort((a, b) => b.length - a.length);
        let result = text;
        for (const secret of uniqueSorted) {
            if (result.includes(secret)) {
                result = result.split(secret).join(REDACTED_SENTINEL);
            }
        }
        return result;
    }
}

function cloneInteractiveElement(el: BrowserInteractiveElement): BrowserInteractiveElement {
    const clone = new InteractiveElement() as BrowserInteractiveElement;
    clone.Index = el.Index;
    clone.Role = el.Role;
    clone.Name = el.Name;
    clone.Selector = el.Selector;
    clone.Scope = el.Scope;
    clone.Scrollable = el.Scrollable;
    clone.Disabled = el.Disabled;
    if (el.TagName !== undefined) {
        clone.TagName = el.TagName;
    }
    if (el.InputType !== undefined) {
        clone.InputType = el.InputType;
    }
    if (el.Autocomplete !== undefined) {
        clone.Autocomplete = el.Autocomplete;
    }
    if (el.ElementId !== undefined) {
        clone.ElementId = el.ElementId;
    }
    if (el.ElementName !== undefined) {
        clone.ElementName = el.ElementName;
    }
    if (el.BoundingBox) {
        const box = new BoundingBox();
        box.XMin = el.BoundingBox.XMin;
        box.YMin = el.BoundingBox.YMin;
        box.XMax = el.BoundingBox.XMax;
        box.YMax = el.BoundingBox.YMax;
        clone.BoundingBox = box;
    }
    return clone;
}

function detectElementAuthInputFlags(el: BrowserInteractiveElement): { HasPassword: boolean; HasOtp: boolean } {
    const inputTypeLower = (el.InputType ?? '').trim().toLowerCase();
    const autoTokens = (el.Autocomplete ?? '')
        .trim()
        .toLowerCase()
        .split(/\s+/)
        .filter(Boolean);
    return {
        HasPassword:
            inputTypeLower === 'password' ||
            autoTokens.includes('current-password') ||
            autoTokens.includes('new-password'),
        HasOtp: autoTokens.includes('one-time-code'),
    };
}

function redactSensitiveElement(
    el: BrowserInteractiveElement,
    clone: BrowserInteractiveElement,
    sensitiveValues: string[]
): void {
    const rawVal = typeof el.Value === 'string' ? el.Value.trim() : '';
    if (rawVal && rawVal !== REDACTED_SENTINEL) {
        if (rawVal.length >= 4) {
            sensitiveValues.push(rawVal);
        }
        if (clone.Name && clone.Name.includes(rawVal)) {
            clone.Name = clone.Name.split(rawVal).join(REDACTED_SENTINEL);
        }
    }
    const tagLower = (el.TagName ?? '').trim().toLowerCase();
    if (tagLower === 'textarea' && clone.Name) {
        const nameTrimmed = clone.Name.trim();
        const matchesExplicitIdentity =
            (el.ElementName && nameTrimmed.toLowerCase() === el.ElementName.trim().toLowerCase()) ||
            (el.ElementId && nameTrimmed.toLowerCase() === el.ElementId.trim().toLowerCase());
        if (
            !matchesExplicitIdentity &&
            (!rawVal || rawVal === REDACTED_SENTINEL || nameTrimmed === rawVal)
        ) {
            if (nameTrimmed.length >= 4 && nameTrimmed !== REDACTED_SENTINEL) {
                sensitiveValues.push(nameTrimmed);
            }
            clone.Name = REDACTED_SENTINEL;
        }
    }
    clone.Value = el.Value ? REDACTED_SENTINEL : el.Value;
}
