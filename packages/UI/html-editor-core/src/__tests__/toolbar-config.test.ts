import { describe, it, expect } from 'vitest';
import {
    DEFAULT_TOOLBAR_ITEMS,
    HTML_EDITOR_COMMAND_DESCRIPTORS,
    AriaKeyShortcuts,
    DescribeCommand,
    NormalizeHref,
} from '../toolbar-config.js';

describe('toolbar-config', () => {
    it('has a descriptor for every command the default toolbar uses', () => {
        for (const item of DEFAULT_TOOLBAR_ITEMS) {
            if (item !== 'separator') {
                expect(HTML_EDITOR_COMMAND_DESCRIPTORS[item].Command).toBe(item);
            }
        }
    });

    it('spells shortcuts for the platform in tooltips', () => {
        const bold = HTML_EDITOR_COMMAND_DESCRIPTORS.bold;
        expect(DescribeCommand(bold, false)).toBe('Bold (Ctrl+B)');
        expect(DescribeCommand(bold, true)).toBe('Bold (\u2318+B)');
        expect(DescribeCommand(HTML_EDITOR_COMMAND_DESCRIPTORS.code, true)).toBe('Inline code');
    });

    it('spells aria-keyshortcuts with ARIA modifier names, or omits them', () => {
        expect(AriaKeyShortcuts(HTML_EDITOR_COMMAND_DESCRIPTORS.redo, false)).toBe('Control+Shift+Z');
        expect(AriaKeyShortcuts(HTML_EDITOR_COMMAND_DESCRIPTORS.redo, true)).toBe('Meta+Shift+Z');
        expect(AriaKeyShortcuts(HTML_EDITOR_COMMAND_DESCRIPTORS.link, true)).toBeNull();
    });

    it('marks only actions as non-toggles', () => {
        const nonToggles = Object.values(HTML_EDITOR_COMMAND_DESCRIPTORS)
            .filter((d) => !d.IsToggle)
            .map((d) => d.Command)
            .sort();
        expect(nonToggles).toEqual(['redo', 'removeFormat', 'undo']);
    });

    it('normalizes link input and rejects unsafe schemes', () => {
        expect(NormalizeHref('example.com')).toBe('https://example.com');
        expect(NormalizeHref('https://example.com/a')).toBe('https://example.com/a');
        expect(NormalizeHref('http://example.com')).toBe('http://example.com');
        expect(NormalizeHref('me@example.com')).toBe('mailto:me@example.com');
        expect(NormalizeHref('mailto:me@example.com')).toBe('mailto:me@example.com');
        expect(NormalizeHref('tel:+15551234')).toBe('tel:+15551234');
        expect(NormalizeHref('/relative/path')).toBe('/relative/path');
        expect(NormalizeHref('#section')).toBe('#section');
        expect(NormalizeHref('?tab=1')).toBe('?tab=1');
        expect(NormalizeHref('')).toBe('');
        // Security: unsafe schemes and obfuscations must never pass through.
        expect(NormalizeHref('javascript:alert(1)')).toBe('');
        expect(NormalizeHref('JAVASCRIPT:alert(1)')).toBe('');
        expect(NormalizeHref('java\tscript:alert(1)')).toBe('');
        expect(NormalizeHref('data:text/html,<script>alert(1)</script>')).toBe('');
        expect(NormalizeHref('vbscript:msgbox(1)')).toBe('');
        expect(NormalizeHref('ftp://files.example.com')).toBe('');
        expect(NormalizeHref('sms:+15551234')).toBe('');
    });

    it('treats bare host:port addresses as HTTPS hosts rather than unknown URI schemes', () => {
        expect(NormalizeHref('localhost:4200')).toBe('https://localhost:4200');
        expect(NormalizeHref('localhost:4200/docs?tab=1#top')).toBe('https://localhost:4200/docs?tab=1#top');
        expect(NormalizeHref('example.com:8080/path')).toBe('https://example.com:8080/path');
        expect(NormalizeHref('127.0.0.1:4142')).toBe('https://127.0.0.1:4142');
        expect(NormalizeHref('http://localhost:4200')).toBe('http://localhost:4200');
    });

    it('handles bare email edge cases and pathological inputs linearly', () => {
        expect(NormalizeHref('a.b+c@sub.example.co.uk')).toBe('mailto:a.b+c@sub.example.co.uk');
        expect(NormalizeHref('user@localhost')).toBe('https://user@localhost');
        expect(NormalizeHref('user@.example.com')).toBe('https://user@.example.com');
        expect(NormalizeHref('user@example..com')).toBe('https://user@example..com');
        expect(NormalizeHref('user@a@b.com')).toBe('https://user@a@b.com');
        const pathological = `!@${'!.'.repeat(5000)}!`;
        expect(NormalizeHref(pathological)).toBe(`mailto:${pathological}`);
    });
});
