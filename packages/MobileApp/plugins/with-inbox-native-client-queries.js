/**
 * Expo config plugin declaring Android 11+ (API 30+) `<queries>` package-visibility
 * intent entries for the Unified Inbox "Open in Native Client" URI schemes so
 * `Linking.canOpenURL()` and `Linking.openURL()` can discover installed native clients.
 */
const { withAndroidManifest } = require('expo/config-plugins');

const DEFAULT_INBOX_NATIVE_CLIENT_SCHEMES = [
    'msteams',
    'slack',
    'ms-outlook',
    'googlegmail',
    'gchat',
];

function withInboxNativeClientQueries(config, props) {
    const schemes =
        props && Array.isArray(props.schemes) && props.schemes.length > 0
            ? props.schemes.filter((s) => typeof s === 'string' && s.trim().length > 0)
            : DEFAULT_INBOX_NATIVE_CLIENT_SCHEMES;

    return withAndroidManifest(config, (modConfig) => {
        const manifest = modConfig.modResults.manifest;
        if (!Array.isArray(manifest.queries)) {
            manifest.queries = [];
        }
        if (manifest.queries.length === 0) {
            manifest.queries.push({ intent: [] });
        }
        const queriesBlock = manifest.queries[0];
        if (!Array.isArray(queriesBlock.intent)) {
            queriesBlock.intent = [];
        }

        const existingSchemes = new Set();
        for (const intent of queriesBlock.intent) {
            const dataEntries = Array.isArray(intent.data) ? intent.data : [];
            for (const entry of dataEntries) {
                const scheme = entry && entry.$ && entry.$['android:scheme'];
                if (typeof scheme === 'string' && scheme.trim()) {
                    existingSchemes.add(scheme.trim().toLowerCase());
                }
            }
        }

        for (const rawScheme of schemes) {
            const scheme = rawScheme.trim().toLowerCase();
            if (!scheme || existingSchemes.has(scheme)) {
                continue;
            }
            queriesBlock.intent.push({
                action: [{ $: { 'android:name': 'android.intent.action.VIEW' } }],
                data: [{ $: { 'android:scheme': scheme } }],
            });
            existingSchemes.add(scheme);
        }

        return modConfig;
    });
}

module.exports = withInboxNativeClientQueries;
module.exports.DEFAULT_INBOX_NATIVE_CLIENT_SCHEMES = DEFAULT_INBOX_NATIVE_CLIENT_SCHEMES;
