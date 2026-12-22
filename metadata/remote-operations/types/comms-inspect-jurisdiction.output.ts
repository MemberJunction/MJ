/** One compliance regime that applies to a jurisdiction (directly or via transitive parent rollup). */
export interface CommsJurisdictionEffectiveRegime {
  RegimeID: string;
  RegimeName: string;
  Status: string;
  AppliesBy: string;
  IsDirect: boolean;
  MatchedJurisdictionID: string;
  MatchedJurisdictionCode: string;
  MatchedJurisdictionName: string;
  ActiveRuleCount: number;
}

/** Output of `Communications.InspectJurisdiction`. */
export interface CommsInspectJurisdictionOutput {
  Success: boolean;
  JurisdictionID?: string;
  Code?: string;
  Name?: string;
  Type?: string;
  Status?: string;
  /** Ordered jurisdiction IDs from self upward through transitive parent groups. */
  ExpandedJurisdictionIDs?: string[];
  /** Corresponding jurisdiction codes for ExpandedJurisdictionIDs. */
  ExpandedJurisdictionCodes?: string[];
  /** Authoritative IANA timezones resolved by JurisdictionResolver for QuietHours evaluation. */
  Timezones?: string[];
  /** Compliance regimes applying directly or inherited via parent jurisdictions. */
  EffectiveRegimes?: CommsJurisdictionEffectiveRegime[];
  ErrorMessage?: string;
}
