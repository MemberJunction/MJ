/*
 * Public API Surface of @memberjunction/ng-composer
 */

// Module
export * from './lib/composer.module';

// Components (+ their exported types: PendingAttachment, etc.)
export * from './lib/components/mention/mention-editor.component';
export * from './lib/components/mention/mention-dropdown.component';
// Skill chip fill/label resolution, shared with ng-conversations' saved-message badge
export * from './lib/components/mention/skill-chip-colors';
export * from './lib/components/message/message-input-box.component';

// Pluggable trigger-provider contract (+ MentionSuggestion / MentionSuggestionPreset /
// ComposerSuggestionRequest / DiscoverComposerTriggerProviders)
export * from './lib/composer-trigger-provider';
// Before/After cancelable event args (CancellableComposerEventArgs / BeforeSkillsOpenedEventArgs)
export * from './lib/events/composer-events';
// NOTE: MentionAutocompleteService (the AI-aware suggestion engine) moved to
// @memberjunction/ng-conversations — import it from there directly.
