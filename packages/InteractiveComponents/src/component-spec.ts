import { ComponentEvent, ComponentProperty } from "./component-props-events";
import { ComponentDataRequirements } from "./data-requirements";
import { ComponentLibraryDependency } from "./library-dependency";
import { ComponentTypeDefinition } from "./component-constraints";
import type { FormContributionSpec } from "./forms/form-contribution-spec";
import type { ComponentLanguage, ComponentTsxMetadata } from "./component-language";

/**
 * Contract a component commits to implementing. Hosts use this to decide how
 * to mount the component and what props/events to wire up. Authoring agents
 * use it to target a known shape.
 */
export type ComponentRole = 'form' | 'form-panel' | 'dashboard' | 'widget' | 'report' | 'detail-pane';

/**
 * Tracks the current change being applied to this component.
 * Populated by Impact Assessor at the start of a modification flow,
 * updated by each agent as it processes the request.
 *
 * This is only used for embedded components - registry components never have changeRequest.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ComponentChangeRequest {
    /**
     * The user's original request that initiated this change
     */
    userRequest: string;

    /**
     * Classification of the change type
     */
    type: 'new' | 'bug_fix' | 'enhancement' | 'data_change' | 'style_change';

    /**
     * Which layers of the spec are affected by this change.
     * Set by the Impact Assessor based on analyzing the user request
     * against the existing spec.
     */
    affectsLayers: {
        prd: boolean;
        data: boolean;
        tdd: boolean;
        code: boolean;
    };

    /**
     * Summary of changes made at each layer, populated as each agent completes.
     * Downstream agents can see what upstream agents modified.
     */
    changeSummary?: {
        prd?: string;
        data?: string;
        tdd?: string;
        code?: string;
    };

    /**
     * For this specific component in the hierarchy: does it need regeneration?
     * Set by Software Architect when analyzing which components are affected.
     */
    componentNeedsUpdate?: boolean;

    /**
     * Explanation of why this component needs (or doesn't need) updating.
     * Helps code generator understand the context.
     */
    componentChangeReason?: string;
}

/**
 * Result of the most recent test harness execution for this component.
 * Only applicable to embedded components (not registry components).
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ComponentTestResult {
    /**
     * Overall result of the test
     */
    status: 'passed' | 'failed';

    /**
     * When the test was run (UTC)
     */
    timestamp: Date;

    /**
     * If failed, a brief description of what went wrong
     */
    errorSummary?: string;
}

/**
 * Styling a user explicitly asked for, carried on the spec as data rather than
 * baked into generated code as color literals.
 *
 * The color slots each target a visualization surface whose colors are data-driven
 * and therefore tolerant of light/dark mode — chart series and intensity ramps.
 * Slots for mode-hostile surfaces (backgrounds, text, borders) are deliberately
 * absent: honoring those safely requires derived per-mode variants.
 *
 * Hosts apply these over the theme-resolved tokens; components never read them.
 * Invalid values are ignored rather than applied: an empty `chartPalette`, a
 * `sequentialScale` with fewer than two stops, or a `divergingScale` missing
 * either endpoint leaves the theme value in place.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface StyleOverrides {
    /**
     * Categorical series colors, replacing `ComponentStyles.chartPalette`.
     * e.g. a request for "blue and gold charts".
     */
    chartPalette?: string[];

    /**
     * Sequential intensity ramp (ordered light-to-dark), replacing
     * `ComponentStyles.sequentialScale`. e.g. "shade the map in blues".
     */
    sequentialScale?: string[];

    /**
     * Diverging ramp, replacing `ComponentStyles.divergingScale`.
     * e.g. "a red-to-green heatmap".
     */
    divergingScale?: {
        low: string;
        mid?: string;
        high: string;
    };

    /**
     * Uniform scale factor for the whole `ComponentStyles.typography.fontSize` ladder
     * — `'small'` tightens it to fit more on screen, `'large'` opens it up for
     * readability. `'normal'` (and omitting the field) leaves the theme ladder alone.
     *
     * Scaling the tokens rather than asking a generator to pick different ones is what
     * makes this reliable: every piece of text moves together, including text inside
     * registry components and libraries the generator never touched.
     */
    fontScale?: 'small' | 'normal' | 'large';

    /**
     * Provenance of these values. Never a generator's own aesthetic choice — either
     * the user asked for these colors explicitly, or they are the organization's
     * standing visualization defaults applied by the generation pipeline.
     *
     * Advisory only: the host applies the color slots identically either way. It
     * exists so tooling and generation gates can tell a specific request apart from
     * a standing default, which are enforced differently.
     */
    source: 'user-request' | 'organization-default';

    /**
     * The wording that produced these values — the user's own words, or the
     * organization setting they came from — for audit and so the intent survives
     * regeneration.
     */
    requestText?: string;
}

/**
 * Specification for an interactive component
 */
export class ComponentSpec {
    name: string;  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply

    /**
     * Optional: Custom type definitions for complex prop types (e.g., ColumnDef, FieldDefinition).
     * Similar to TypeScript interfaces, used for lint-time validation of object literals.
     */
    typeDefinitions?: Record<string, ComponentTypeDefinition>;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member

    /**
     * Components can be embedded or registry. Registry means we don't have the
     * code directly here nor do we generate the code, we simply use the component from its registry
     */
    location: "embedded" | "registry";  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply

    /**
     * Used when location === 'registry' - the unique name of a given registry without the @ sign
     * for example MJ or Skip would be valid globally unique registry names (as registered with MemberJunction.org)
     * You would not include @ here. Fully qualified component identifiers would be
     * @Registry/Namespace/Name/Version but in the context of this field it is just the registry name.
     */
    registry?: string;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member

    /**
     * Used when location === "registry", a hierarchical namespace such as "crm/analytics/accounts". The combination of the 
     * namespace and name are how a registry component is loaded. Registry components might have
     * a root level segment that starts with @ such as "@memberjunction/examples/entities" or if the root
     * segment doesn't have @ that means the component is local to that registry
     */
    namespace?: string;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member

    /**
     * Used when location === "registry", a semantic versioning string such as
     * "1.0.0"
     * "^1.0.0"
     * "~1.0.0"
     * Follows conventions documented here: https://semver.org/ and https://docs.npmjs.com/about-semantic-versioning 
     */
    version?: string;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member

    /**
     * Only used when location === 'registry', logic explaining why this component is being selected
     * to serve a specific use case or requirement
     */
    selectionReasoning?: string;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member

    /**
     * When an architect decides to use an existing component as a base for a new version,
     * they can set this flag to true. This indicates that the new version will be created
     * based on the existing component based on the namespace/name/version specified above
     */
    createNewVersion?: boolean;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member

    /**
     * End-user friendly description of what the component does
     */
    description: string;  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply
    
    /**
     * User-friendly name
     */
    title: string;  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply
    
    /**
     * Self-declared type - some common options below, can be any string if the standard ones aren't sufficient.
     * Use `'utility'` for non-visual pure TypeScript helper modules (`language: 'ts'`).
     */
    type: "report" | "dashboard" | "form" | "table" | "chart" | "navigation" | "search" | "utility" | string;  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply

    /**
     * Declares the contract this component implements.
     *
     * Distinct from `type` (which is descriptive): `componentRole` is a *commitment* that the
     * component's props, events, and methods conform to a role-specific contract, letting hosts
     * mount it generically and letting authoring agents target a known shape.
     *
     * - `form`: implements `FormHostProps` + standard form events/methods (see `@memberjunction/interactivecomponents/forms`).
     *   Hosted by `InteractiveFormComponent` against a `BaseEntity` record.
     * - `form-panel`: one contribution on an entity form (hero, pane, related-grid claim). Implements
     *   `FormPanelHostProps` + `FormPanelEventNames` / `FormPanelMethodNames`; hosted by
     *   `InteractiveFormPanelComponent` inside `<mj-form-panel-slot>`.
     * - `dashboard` | `widget` | `report` | `detail-pane`: reserved for future role contracts.
     *
     * Unset = a generic component, mounted directly. No behavior change for existing components.
     */
    componentRole?: ComponentRole;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member

    /**
     * Canonical entity name a `form` or `form-panel` component binds to. For a `form`, hosts
     * resolve the entity from this first, then `dataRequirements.entities[0].name`. A
     * `form-panel` must set it: a related-grid panel usually lists the child entity first, so
     * the fallback would name the wrong form.
     */
    entityName?: string;  // case-violation-ok-legacy-back-compat: ComponentSpec JSON wire format, written by Skip and stored in component specs

    /**
     * Registration intent for `componentRole: 'form-panel'` — where the panel mounts and
     * what it claims. Consumers (Skip apply flow, Form Builder, `mj sync`) turn this into a
     * `MJ: Entity Form Contributions` row. Never carries precedence; that is a host decision.
     */
    formContribution?: FormContributionSpec;  // case-violation-ok-legacy-back-compat: ComponentSpec JSON wire format, written by Skip and stored in component specs

    /**
     * JavaScript or TypeScript JSX source code for the component.
     */
    code: string;  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply

    /**
     * Source language of `code` (`'jsx'`, `'tsx'`, or `'ts'` for pure TypeScript utility modules).
     * Defaults to `'jsx'` when omitted so all legacy ComponentSpec payloads remain compatible (G9).
     */
    language?: ComponentLanguage;  // case-violation-ok-legacy-back-compat: ComponentSpec JSON wire format

    /**
     * Whether `code` uses only TypeScript syntax that can be erased without semantic emit
     * (no runtime `enum`, value `namespace`, or constructor parameter properties) (P6).
     */
    erasableSyntaxOnly?: boolean;  // case-violation-ok-legacy-back-compat: ComponentSpec JSON wire format

    /**
     * Optional detailed compilation & syntax-constraint metadata for TSX components (P6).
     */
    tsxMetadata?: ComponentTsxMetadata;  // case-violation-ok-legacy-back-compat: ComponentSpec JSON wire format

    /**
     * A functional description of what the component should do in markdown. 
     * 
     * Describes:
     * - Core functionality
     * - Any business rules
     * - Expected outcomes
     * - UX considerations
     */
    functionalRequirements: string;  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply
    
    /**
     * Describes the entities and queries a component requires to function.
     */
    dataRequirements?: ComponentDataRequirements;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member
    
    /**
     * Technical explanation of the component in markdown.
     */
    technicalDesign: string;  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply

    /**
     * Optional array of diagrams that use Mermaid syntax to illustrate component design. 
     * When provided each entry in the array specifies a title, optional description and the mermaid content itself.
     * Examples of diagrams include:
     * - Flowcharts of the process the component implements
     * - Entity-relationship diagrams of the data model the component uses
     * - Sequence diagrams illustrating interactions between the components various parts
     */
    diagrams?: Array<{ title: string; description?: string, content: string; }>;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member
    
    /**
     * Properties the component accepts, if any 
     */
    properties?: ComponentProperty[];  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member

    /**
     * Events that the component emits, if any
     */
    events?: ComponentEvent[];  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member

    /**
     * Metadata about methods the component supports, if any
     */
    methods?: ComponentMethodInfo;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member

    /**
     * Example of the component being used in JSX format. This is used to provide a clear example on the properties and 
     * event handling that the component supports.
     */
    exampleUsage: string;  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply

    /**
     * Describes any other components this one depends on, if any
     */
    dependencies?: ComponentSpec[];  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member

    /**
     * 3rd party lib dependencies, if any
     */
    libraries?: ComponentLibraryDependency[];  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member

    /**
     * Relevant examples of components intended to inspire this component's creation
     */
    relevantExamples?: ComponentExample[];  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member

    /**
     * Explicitly user-requested styling, captured by the generation pipeline as data.
     *
     * Component code MUST NOT read this directly — it exists so that a user asking for
     * "blue charts" or "a red-to-green heatmap" never results in a hardcoded color
     * literal in generated code. Hosts merge these values onto the theme-resolved
     * `ComponentStyles` tokens (see `ApplyStyleOverrides` in `@memberjunction/react-runtime`),
     * so components keep reading `styles.chartPalette` / `styles.sequentialScale` /
     * `styles.divergingScale` as usual and the override is resolved above them.
     */
    styleOverrides?: StyleOverrides;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member

    /**
     * Self-declared maturity level of the component. When a component is "in progress" and is not
     * yet complete but is partially done, it can be marked as "incomplete". When it is functionally complete
     * but not yet widely tested, it can be marked as "beta". When it is fully complete and tested, it can be marked
     * as "production". This is intended to help architects and developers understand the readiness of a component
     * for use in production systems.
     */
    readinessLevel?: "incomplete" | "beta" | "production";  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member

    /**
     * If a component isn't complete or encounters problems in testing, this field can be used to
     * track a work plan for completing or fixing the component. Generally this work plan string will contain
     * a markdown formatted list of tasks to be done with rich explanations to allow developers (human+AI) to
     * collaborate on completing the component.
     */
    workPlan?: string;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member

    /**
     * Current change request being processed, if any.
     * Populated by Impact Assessor at the start of a modification flow.
     * Updated by each agent as it processes the request.
     *
     * This field is only present during active modification flows and
     * for embedded components (never on registry components).
     */
    changeRequest?: ComponentChangeRequest;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member

    /**
     * Result of the most recent test harness execution.
     * Tells downstream agents whether the current code is working or broken.
     *
     * Only populated for embedded components after code generation completes.
     * Registry components do not have test results as they are pre-tested.
     */
    latestTestResult?: ComponentTestResult;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member
};

/**
 * Defines standard and custom methods a component implements
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ComponentMethodInfo {
    standardMethodsSupported: {
        print?: boolean;
        refresh?: boolean;
        getCurrentDataState?: boolean;
        getDataStateHistory?: boolean;
        validate?: boolean;
        isDirty?: boolean;
        reset?: boolean;
        scrollTo?: boolean;
        focus?: boolean;
        invokeMethod?: boolean;
        hasMethod?: boolean;
    }
    customMethods: CustomComponentMethod[]
}

/**
 * Defines a single custom component method
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface CustomComponentMethod {
    name: string;
    description: string;
    parameters: Array<{name: string, type: string, description?: string }>;
    returnType: string;
}

/**
 * Type that defines an example component used to inspire the creation
 * of a new component. By definition these examples are located in a registry
 * and can be found via the combination of their name and namespace. The optional
 * properties can be used at runtime to store additional information as required
 * for generation/inference needs
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export type ComponentExample = {
    name: string;
    namespace: string;
    version?: string;
    registry?: string;
    description?: string;
    functionalRequirements?: string;
    technicalDesign?: string;

    /**
     * Tracks a 0-1 number that indicates the relevance of this example to the containing ComponentSpec, can be used
     * for ranking examples by importance/relevance
     */
    relevance?: number;

    code?: string;

    /**
     * Optional runtime embedding vector calculated for description
     */
    descriptionVector?: number[];
    /**
     * Optional runtime embedding vector calculated for functional requirements
     */
    functionalRequirementsVector?: number[];
    /**
     * Optional runtime embedding vector calculated for technical design
     */
    technicalDesignVector?: number[];

    /**
     * Bag to hold any number of other runtime attributes
     */
    other?: any;
};
