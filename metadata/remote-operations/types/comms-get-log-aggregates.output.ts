/** Hourly or daily trend bucket returned by `Communications.GetLogAggregates` (`Scope: 'Monitor'`). */
export interface CommsLogTrendBucket {
  TimestampISO: string;
  TotalCount: number;
  FailedCount: number;
}

/** Channel volume summary returned by `Communications.GetLogAggregates` (`Scope: 'Monitor'`). */
export interface CommsChannelVolumeSummary {
  EmailCount: number;
  SmsCount: number;
  PushCount: number;
  TotalCount: number;
}

/** Per-provider log and ingress-event summary returned by `Communications.GetLogAggregates`. */
export interface CommsProviderLogAggregate {
  ProviderID: string;
  SentCount: number;
  FailedCount: number;
  EventCount: number;
}

/** Per-run log status breakdown returned by `Communications.GetLogAggregates` (`Scope: 'Runs'`). */
export interface CommsRunLogAggregate {
  RunID: string;
  Total: number;
  Complete: number;
  Failed: number;
  Pending: number;
}

/** Monitor-scope KPI and engagement funnel metrics returned by `Communications.GetLogAggregates`. */
export interface CommsMonitorLogMetrics {
  OutboundCount: number;
  OutboundFailedCount: number;
  InboundCount: number;
  ComplianceBlockedCount: number;
  ProviderFailedCount: number;
  TotalActivityCount: number;
  MachineEventCount: number;
  DeliveredCount: number;
  OpenedCount: number;
  ClickedCount: number;
  UnsubscribedCount: number;
  SoftBounceCount: number;
  HardBounceCount: number;
  SpamComplaintCount: number;
}

/** Output of `Communications.GetLogAggregates`. */
export interface CommsGetLogAggregatesOutput {
  Success: boolean;
  Scope: 'Monitor' | 'Providers' | 'Runs';
  WindowStartISO?: string;
  MonitorMetrics?: CommsMonitorLogMetrics;
  ChannelVolume?: CommsChannelVolumeSummary;
  TrendBuckets?: CommsLogTrendBucket[];
  ProviderAggregates?: CommsProviderLogAggregate[];
  RunAggregates?: CommsRunLogAggregate[];
  ErrorMessage?: string;
}
