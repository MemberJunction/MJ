/** Input for `Inbox.SaveRule`. */
export interface InboxSaveRuleInput {
  RuleID?: string;
  Name: string;
  Description?: string;
  Scope?: string;
  Priority?: number;
  ConditionsJSON: string;
  ActionsJSON: string;
  IsActive?: boolean;
}
