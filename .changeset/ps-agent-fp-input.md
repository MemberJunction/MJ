---
"@memberjunction/ai-agents": minor
"@memberjunction/ai-bridge-livekit-native": minor
"@memberjunction/aiengine": minor
"@memberjunction/cli": minor
"@memberjunction/content-pipeline": minor
"@memberjunction/core": minor
"@memberjunction/core-entities": minor
"@memberjunction/core-entities-server": minor
"@memberjunction/feature-pipelines": minor
"@memberjunction/feature-pipelines-engine": minor
"@memberjunction/graphql-dataprovider": minor
"@memberjunction/ng-base-forms": minor
"@memberjunction/ng-bootstrap": minor
"@memberjunction/ng-bootstrap-lite": minor
"@memberjunction/ng-core-entity-forms": minor
"@memberjunction/ng-dashboards": minor
"@memberjunction/ng-explorer-core": minor
"@memberjunction/predictive-studio": minor
"@memberjunction/predictive-studio-core": minor
"@memberjunction/predictive-studio-sidecar": minor
"@memberjunction/server": minor
"@memberjunction/server-bootstrap": minor
"@memberjunction/server-bootstrap-lite": minor
"@memberjunction/sql-converter": minor
"@memberjunction/sql-parser": minor
"@memberjunction/sqlglot-ts": minor
"@memberjunction/sqlserver-dataprovider": minor
---

Predictive Studio PR 5: the agent as a drafter, and Feature Pipelines as a Predictive Studio input.

Form panels registered in a lazily loaded chunk now load with the form: the entity form host asks the lazy loaders for
`form-panel:<Entity>:*` before it mounts, and the AI Agent Run form hosts a panel slot, so Predictive Studio's decision
log shows on a run's default view.

Deleting or re-indexing a content item now retracts the `Proposed` evidence edges the Graph stage writes, so no
inferred edge keeps pointing at a deleted chunk and a concept left without a source is removed.
