import { MJRecordDigestWorkspace } from '@memberjunction/record-digests-react';
import type { ShowcaseEventRecord } from './DisplayStage.js';

/** Live L5R showcase tab exercising the Record Digests & Record Processes React L1R/L2R surfaces. */
export function RecordDigestsShowcaseTab({
  OnRecordEvent,
}: {
  OnRecordEvent: (entry: ShowcaseEventRecord) => void;
}) {
  function logEvent(name: string, detail: string): void {
    OnRecordEvent({
      ID: crypto.randomUUID(),
      Timestamp: new Date().toLocaleTimeString(),
      Widget: 'RecordDigests',
      EventName: name,
      Cancelable: false,
      Canceled: false,
      Detail: detail,
    });
  }

  return (
    <MJRecordDigestWorkspace
      Callbacks={{
        OnTabChanged: (tab) => logEvent('TabChanged', tab),
        OnRefreshDigest: (key) => logEvent('RefreshDigest', key),
        OnToggleDiff: (show) => logEvent('ToggleDiff', String(show)),
        OnCitationSelected: (cit) => logEvent('CitationSelected', cit.Label),
        OnResolveDisambiguation: (id, dec) => logEvent('ResolveDisambiguation', `${id}:${dec}`),
        OnQueueControlAction: (action) => logEvent('QueueControlAction', action),
      }}
    />
  );
}
