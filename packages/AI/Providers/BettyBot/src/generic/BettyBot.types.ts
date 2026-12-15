// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export type SettingsResponse = {
    status: string;
    errorMessage: string;
    enabledFeatures: unknown[];
    token: string;
};

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export type BettyResponse = {
    status: string;
    errorMessage: string;
    conversationId: number;
    response: string;
    references: BettyReference[];
};

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export type BettyReference = {
    link: string;
    title: string;
    type: string;
};