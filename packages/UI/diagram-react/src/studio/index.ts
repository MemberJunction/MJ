/**
 * L2R React 19 Studio entry point (`@memberjunction/diagram-react/studio`).
 * Accepts host-injected resolvers and emits controlled intents — zero Router or singletons.
 */
export {
    MJDiagramStudio,
    type MJDiagramStudioProps,
} from './diagram-studio.js';
export {
    useLiveDiagramBindings,
    type LiveDiagramBindingResolver,
    type UseLiveDiagramBindingsOptions,
    type UseLiveDiagramBindingsResult,
} from './use-live-diagram-bindings.js';
export {
    useErdSchemaDrift,
    type ErdMetadataSnapshotResolver,
    type UseErdSchemaDriftOptions,
    type UseErdSchemaDriftResult,
} from './use-erd-schema-drift.js';
