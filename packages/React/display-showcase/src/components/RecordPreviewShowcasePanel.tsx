import { useState } from 'react';
import {
  BuildRecordPreviewData,
  type AfterRecordPreviewSavedEvent, type RecordPreviewEntityDescriptor, type RecordPreviewFieldDescriptor,
} from '@memberjunction/record-preview-core';
import { MJRecordPreviewPopover, useRecordPreviewPopover } from '@memberjunction/record-preview-react';
import type { ShowcaseEventRecord } from './DisplayStage.js';

interface Example {
  Entity: RecordPreviewEntityDescriptor;
  RecordID: string;
  Row: Record<string, string | number | boolean | null>;
}

function field(name: string, type = 'string'): RecordPreviewFieldDescriptor {
  return { Name: name, DisplayNameOrName: name, TSType: type };
}

function entity(name: string, icon: string, fields: RecordPreviewFieldDescriptor[], statuses: string[]): RecordPreviewEntityDescriptor {
  const nameField = field('Name');
  const status = { ...field('Status'), EntityFieldValues: statuses.map(Value => ({ Value })) };
  return { Name: name, Icon: 'fa-solid ' + icon, DisplayNameOrName: name, NameField: nameField, Fields: [nameField, ...fields, status] };
}

const examples: Example[] = [
  {
    Entity: entity('Person', 'fa-user', [field('Email'), field('Role'), field('City')], ['Active', 'Inactive']),
    RecordID: '187c5126-6543-4741-9397-1a7bdf87320d',
    Row: { Name: 'Mathieu Grantham', Email: 'mathieu@artisan.example', Role: 'Buyer', City: 'Madison', Status: 'Active' },
  },
  {
    Entity: entity('Organization', 'fa-building', [field('Website'), field('City'), field('Employees', 'number')], ['Partner', 'Prospect']),
    RecordID: '42b40184-9219-40da-a99c-125aac05af7c',
    Row: { Name: 'Artisan Creamery Collective', Website: 'https://artisan.example', City: 'Madison', Employees: 38, Status: 'Partner' },
  },
  {
    Entity: entity('Order', 'fa-receipt', [field('Customer'), field('Units', 'number'), field('Paid', 'boolean')], ['Processing', 'Shipped', 'Delivered']),
    RecordID: 'cf84c680-99f8-463e-89cc-9a8486210689',
    Row: { Name: 'ORD-2026-1042', Customer: 'Artisan Creamery Collective', Units: 120, Paid: true, Status: 'Processing' },
  },
];

/** A local, editable sample, isolated from the live MJAPI dataset. */
export function RecordPreviewShowcasePanel({ OnRecordEvent }: { OnRecordEvent: (entry: ShowcaseEventRecord) => void }) {
  const [records, setRecords] = useState(examples);
  const { GetTriggerProps, PopoverProps, ActiveSourceID } = useRecordPreviewPopover({ HoverDelayMs: 180 });
  const summaries = records.map(({ Entity, RecordID, Row }) => BuildRecordPreviewData(Entity, RecordID, Row));
  const active = summaries.find(item => item.EntityName === ActiveSourceID);

  function log(name: string, detail: string) {
    OnRecordEvent({
      ID: crypto.randomUUID(), Timestamp: new Date().toLocaleTimeString(),
      Widget: 'RecordPreview', EventName: name, Cancelable: false, Canceled: false, Detail: detail,
    });
  }

  function saved({ Summary, UpdatedFields }: AfterRecordPreviewSavedEvent) {
    setRecords(previous => previous.map(item => item.Entity.Name === Summary.EntityName
      ? { ...item, Row: { ...item.Row, ...UpdatedFields } }
      : item));
    log('AfterQuickEditSaved', JSON.stringify({ EntityName: Summary.EntityName, UpdatedFields }));
  }

  return (
    <section className="showcase-previews" aria-label="Record previews">
      <div className="showcase-preview-intro">
        <strong>Record previews</strong>
        <small>Hover or focus a sample to edit it locally.</small>
      </div>
      {summaries.map(summary => (
        <button key={summary.EntityName} type="button" className="showcase-preview-chip" {...GetTriggerProps(summary.EntityName)}>
          <i className={summary.EntityIcon} aria-hidden="true" />
          <span><small>{summary.EntityDisplayName}</small>{summary.Title}</span>
        </button>
      ))}
      <MJRecordPreviewPopover
        {...PopoverProps}
        Summary={active ?? null}
        AllowQuickEdit
        AfterQuickEditSaved={saved}
        OnNavigate={event => log('Navigate', JSON.stringify(event))}
      />
    </section>
  );
}
