export * from './generated/action_subclasses.js';

// Communication Actions
export * from './custom/communication/send-single-message.action';
export * from './custom/communication/MessageSendPolicy';
export * from './custom/communication/send-to-audience.action';
export * from './custom/communication/slack-webhook.action';
export * from './custom/communication/teams-webhook.action';
export * from './custom/communication/connected-chat.service';
export * from './custom/communication/connected-chat-read.action';

// CRUD Actions
export * from './custom/crud/create-record.action';
export * from './custom/crud/get-record.action';
// Plural, and genuinely a different action: `Get Record` fetches one row by primary key, `Get
// Records` runs a filtered view. Missing from this list since it was written, which is why every
// agent that reached for it failed with "could not find a class for action Get Records" — the class
// existed and built, but never reached a registration manifest, so nothing could resolve it.
export * from './custom/crud/get-records.action';
export * from './custom/crud/update-record.action';
export * from './custom/crud/delete-record.action';
export * from './custom/crud/write-entity-fields.action';

// Data processing
export * from './custom/data/run-record-process.action';
export * from './custom/record-cloning/clone-record.action';
export * from './custom/record-cloning/clone-records.action';

// Demo Actions
export * from './custom/demo/get-weather.action';
export * from './custom/demo/get-stock-price.action';
export * from './custom/demo/calculate-expression.action';
export * from './custom/demo/color-converter.action';
export * from './custom/demo/text-analyzer.action';
export * from './custom/demo/unit-converter.action';

// Utility Actions
export * from './custom/utilities/vectorize-entity.action';
export * from './custom/utilities/reembed-local-vectors.action';
export * from './custom/utilities/business-days-calculator.action';
export * from './custom/utilities/ip-geolocation.action';
export * from './custom/utilities/census-data-lookup.action';
export * from './custom/utilities/external-change-detection.action';
export * from './custom/utilities/qr-code.action';
export * from './custom/utilities/address-services.action';
export * from './custom/utilities/refresh-and-snapshot-artifact.action';

// Geo Actions
export * from './custom/geo/scheduled-geocoding.action';

// Interactive Forms Actions (Phase C: AI authoring of runtime forms)
export * from './custom/interactive-forms';

// Web Actions
export * from './custom/web/web-search.action';
export * from './custom/web/web-page-content.action';
export * from './custom/web/url-link-validator.action';
export * from './custom/web/url-metadata-extractor.action';
export * from './custom/web/perplexity-search.action';
export * from './custom/web/google-custom-search.action';
export * from './custom/web/tavily-search.action';
export * from './custom/web/brave-search.action';
export * from './custom/web/rss-feed-read.action';
export * from './custom/web/rss-feed-parsing';

// Data Transformation Actions
export * from './custom/data/csv-parser.action';
export * from './custom/data/json-transform.action';
export * from './custom/data/xml-parser.action';
export * from './custom/data/aggregate-data.action';
export * from './custom/data/data-mapper.action';
export * from './custom/data/explore-database-schema.action';
export * from './custom/data/run-adhoc-query.action';
export * from './custom/data/get-entity-details.action';
export * from './custom/data/get-entity-list.action';
export * from './custom/data/get-graph-context.action';
export * from './custom/data/find-graph-path.action';
export * from './custom/data/personal-graph-actions';
export * from './custom/data/document-outline.action';
export * from './custom/data/propose-canon-domains.action';
export * from './custom/data/review-canon-proposals.action';
export * from './custom/data/canon-scorecard.service';
export * from './custom/data/canon-workflow-health.service';
export * from './custom/data/run-canon-scorecard.action';
export * from './custom/data/run-canon-workflow-health.action';
export * from './custom/data/propose-canon-retrospectives.action';
export * from './custom/data/run-canon-dreaming-cycle.action';
export * from './custom/data/run-canon-harness-refiner.action';
export * from './custom/data/agent-learning-sync-memory.action';
export * from './custom/data/agent-learning-cycle-workflow.actions';
export * from './custom/data/duplicate-review-workflow.actions';
export * from './custom/data/governance-artifact-approval-workflow.actions';
export * from './custom/security/connected-account-health-workflow.actions';
export * from './custom/data/run-stored-query.action';
export * from './custom/data/search-query-catalog.action';
export * from './custom/data/search-entity.action';

// Code Execution Actions
export * from './custom/ai/base-find-actions.action';
export * from './custom/code-execution/execute-code.action';

// Cross-App Projects Actions
export * from './custom/projects';

// File Operation Actions
export * from './custom/files/pdf-extractor.action';
export * from './custom/files/excel-reader.action';
export * from './custom/files/file-compress.action';

// File Storage Actions - Granular operations for cloud storage
export * from './custom/files';
export * from './custom/files/get-file-content.action';

// Integration Actions
export * from './custom/integration/http-request.action';
export * from './custom/integration/graphql-query.action';
export * from './custom/integration/oauth-flow.action';
export * from './custom/integration/api-rate-limiter.action';
export * from './custom/integration/gamma-generate-presentation.action';
export * from './custom/integration/integration-action-executor';
export * from './custom/integration/generate-integration-action.action';

// eSignature Actions
export * from './custom/esignature/base-esignature.action';
export * from './custom/esignature/send-document-for-signature.action';
export * from './custom/esignature/get-signature-status.action';
export * from './custom/esignature/download-signed-document.action';
export * from './custom/esignature/void-signature-request.action';

// Security Actions
export * from './custom/security/password-strength.action';
export * from './custom/security/pii/base-pii.action';
export * from './custom/security/pii/detect-pii.action';
export * from './custom/security/pii/redact-text.action';
export * from './custom/security/pii/rehydrate-redacted-text.action';
export * from './custom/security/pii/scrub-structured-data.action';

// Workflow Control Actions
export * from './custom/workflow/conditional.action';
export * from './custom/workflow/loop.action';
export * from './custom/workflow/parallel-execute.action';
export * from './custom/workflow/retry.action';
export * from './custom/workflow/delay.action';
export * from './custom/workflow/workflow-run-scope';

// AI Actions
export * from './custom/ai/betty.action';
export * from './custom/ai/execute-ai-prompt.action';
export * from './custom/ai/run-decision.action';
export * from './custom/ai/execute-agent.action';
export * from './custom/ai/create-runtime-action.action';
export * from './custom/ai/test-runtime-action.action';
export * from './custom/ai/summarize-content.action';
export * from './custom/ai/find-candidate-agents.action';
export * from './custom/ai/find-candidate-actions.action';
// The find-best pair could not be exported until their classes were renamed apart from the
// copy-pasted find-candidate pair (both declared FindBestActionAction/FindBestAgentAction).
// Unexported meant absent from the ServerBootstrap manifest, hence unprotected from
// tree-shaking — and a shaken-out registration silently resolves to BaseAction.
export * from './custom/ai/find-best-action.action';
export * from './custom/ai/find-best-agent.action';
export * from './custom/ai/base-find-skills.action';
export * from './custom/ai/find-candidate-skills.action';
export * from './custom/ai/find-best-skill.action';
export * from './custom/ai/get-skill-details.action';
export * from './custom/ai/load-agent-spec.action';
export * from './custom/ai/generate-image.action';
export * from './custom/ai/generate-video.action';
export * from './custom/ai/run-cluster-analysis.action';
export * from './custom/ai/actionsmith-agent';
export * from './custom/ai/schedule-next-agent-wake.action';
export * from './custom/ai/configure-agent-user-policy.action';
export * from './custom/ai/send-inter-agent-request.action';
export * from './custom/ai/trigger-agent-wake.action';
export * from './custom/ai/prepare-outbound-call-brief.action';
export * from './custom/ai/user-scoped-communication.action';
export * from './custom/ai/user-delegated-oauth-resolver';
export {
    ResolveRequiredScopesForOperation,
    type CommunicationScopeCategory,
} from './custom/ai/communication-structured-error.helper';
export * from './custom/ai/communication-oauth-service';
export * from './custom/ai/chief-of-staff-core-reads.action';
export * from './custom/ai/chief-of-staff-rhythms-suggestions.action';
export * from './custom/ai/field-suggestion.action';
export * from './custom/ai/agent-channel.action';
export * from './custom/ai/manage-my-agent-instance.action';
export * from './custom/ai/reply-to-inbound-message.action';

// User Management Actions
export * from './custom/user-management/check-user-permission.action';
export * from './custom/user-management/create-user.action';
export * from './custom/user-management/create-employee.action';
export * from './custom/user-management/assign-user-roles.action';
export * from './custom/user-management/validate-email-unique.action';

// List Management Actions
export * from './custom/lists';

// Visualization Actions
export * from './custom/visualization/create-svg-chart.action';
export * from './custom/visualization/create-interactive-chart.action';
export * from './custom/visualization/create-svg-diagram.action';
export * from './custom/visualization/create-svg-word-cloud.action';
export * from './custom/visualization/create-svg-network.action';
export * from './custom/visualization/create-svg-infographic.action';
export * from './custom/visualization/create-svg-sketch-diagram.action';
export * from './custom/visualization/create-mermaid-diagram.action';
export * from './custom/visualization/render-architecture-diagram.action';
export * from './custom/visualization/get-architecture-diagram-reference.action';
export * from './custom/visualization/shared/svg-types';
export * from './custom/visualization/shared/svg-utils';
export * from './custom/visualization/shared/svg-theming';
export * from './custom/visualization/shared/mermaid-types';

// MCP Actions
export * from './custom/mcp';

// GitHub Actions & Core Client
export * from './custom/github';

export * from './custom/search/search.action';
export * from './custom/search/scoped-search.action';
export * from './custom/search/search-query.util';
export * from './custom/search/document-outline-hint.helper';

// Governed Artifact Actions
export * from './custom/artifacts';

// Canon Wave 8 Importers, Bundles & Metric Triggers
export * from './custom/data/export-canon-bundle.action';
export * from './custom/data/import-canon-taxonomy.action';
export * from './custom/data/canon-metric-trigger.service';
export * from './custom/data/evaluate-canon-metric-triggers.action';

// Meeting Transcript Sources & Actions
export * from './custom/meetings';

// User View Actions
export * from './custom/views';

// Dashboard Actions
export * from './custom/dashboards';

// Saved Query Actions
export * from './custom/queries';

// User Onboarding Workflow Actions (C4)
export * from './custom/user-management/user-onboarding-workflow.actions';



