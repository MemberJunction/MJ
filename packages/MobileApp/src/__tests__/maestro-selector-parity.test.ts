import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const MOBILE_APP_ROOT = join(__dirname, '../..');

describe('Maestro accessibility selector parity', () => {
    it('does not assert raw inner text "Talk" when Home Pressable overrides accessibilityLabel', () => {
        const homeSrc = readFileSync(join(MOBILE_APP_ROOT, 'app/(tabs)/(home)/index.tsx'), 'utf8');
        const smokeYaml = readFileSync(join(MOBILE_APP_ROOT, '.maestro/01-boot-smoke.yaml'), 'utf8');
        const navYaml = readFileSync(join(MOBILE_APP_ROOT, '.maestro/08-navigation.yaml'), 'utf8');

        const hasShadowingLabel = /accessibilityLabel="Start a voice conversation"[\s\S]{0,250}>Talk<\/Text>/.test(homeSrc);
        expect(hasShadowingLabel).toBe(true);

        // Even when a testID is added on the Pressable, Maestro text match "Talk" still fails on iOS XCUITest
        // because accessibilityLabel replaces the accessible name and hides child <Text>Talk</Text>.
        expect(smokeYaml).not.toContain('assertVisible: "Talk"');
        expect(navYaml).not.toContain('assertVisible: "Talk"');

        // Confirm explicit testID parity between HomeScreen and both Maestro flows.
        expect(homeSrc).toMatch(/testID="home-talk-button"[\s\S]{0,250}accessibilityLabel="Start a voice conversation"/);
        expect(smokeYaml).toContain('id: "home-talk-button"');
        expect(navYaml).toContain('id: "home-talk-button"');
    });

    it('targets SettingRow Appearance via explicit testID instead of shadowed inner text in 06-explorer-and-profile.yaml', () => {
        const profileSrc = readFileSync(join(MOBILE_APP_ROOT, 'app/(tabs)/(you)/profile.tsx'), 'utf8');
        const profileYaml = readFileSync(join(MOBILE_APP_ROOT, '.maestro/06-explorer-and-profile.yaml'), 'utf8');

        // SettingRow wraps label + sub + value inside an accessible Pressable, producing a composite
        // accessibility label that fails full-string Maestro text matching for "Appearance".
        expect(profileYaml).not.toContain('assertVisible: "Appearance"');
        expect(profileYaml).not.toContain('tapOn: "Appearance"');

        expect(profileSrc).toContain('testID="setting-appearance"');
        expect(profileSrc).toMatch(/<Pressable[^>]*testID=\{testID\}/);
        expect(profileYaml).toContain('id: "setting-appearance"');
    });
});
