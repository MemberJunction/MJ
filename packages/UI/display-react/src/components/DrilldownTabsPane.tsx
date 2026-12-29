/**
 * Pure L1R `<DrilldownTabsPane />` containment wrapper over `@memberjunction/display-core/dom`
 * `MJDrilldownTabsPaneController`.
 */

import { useEffect, useRef } from 'react';
import type {
  DisplayRecord,
  HydratedDrilldownTab,
  IDatasetSchema,
  PersistedDrilldownTab,
} from '@memberjunction/display-core';
import { MJDrilldownTabsPaneController } from '@memberjunction/display-core/dom';

/** Strict-PascalCase props for {@link DrilldownTabsPane}. */
export interface DrilldownTabsPaneProps {
  Tabs: readonly HydratedDrilldownTab[];
  ActiveTabId?: string | null;
  Schema?: IDatasetSchema | null;
  KeyField?: string;
  DeniedFields?: readonly string[];
  TestIdPrefix?: string;
  OnTabSelect?: (tabId: string) => void;
  OnTabClose?: (tabId: string) => void;
  OnCloseAll?: () => void;
  OnOpenAsGridFilter?: (tab: PersistedDrilldownTab) => void;
  OnRowSelect?: (record: DisplayRecord, rowKey: string) => void;
  OnRowOpen?: (record: DisplayRecord, rowKey: string) => void;
}

/** Thin L1R React wrapper mounting `MJDrilldownTabsPaneController`. */
export function DrilldownTabsPane(props: DrilldownTabsPaneProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const ctrlRef = useRef<MJDrilldownTabsPaneController | null>(null);
  const propsRef = useRef(props);
  propsRef.current = props;

  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    const ctrl = new MJDrilldownTabsPaneController({
      Container: el,
      Tabs: propsRef.current.Tabs,
      ActiveTabId: propsRef.current.ActiveTabId,
      Schema: propsRef.current.Schema,
      KeyField: propsRef.current.KeyField,
      DeniedFields: propsRef.current.DeniedFields,
      TestIdPrefix: propsRef.current.TestIdPrefix,
      OnTabSelect: (id) => propsRef.current.OnTabSelect?.(id),
      OnTabClose: (id) => propsRef.current.OnTabClose?.(id),
      OnCloseAll: () => propsRef.current.OnCloseAll?.(),
      OnOpenAsGridFilter: (tab) => propsRef.current.OnOpenAsGridFilter?.(tab),
      OnRowSelect: (rec, key) => propsRef.current.OnRowSelect?.(rec, key),
      OnRowOpen: (rec, key) => propsRef.current.OnRowOpen?.(rec, key),
    });
    ctrlRef.current = ctrl;
    return () => {
      ctrl.Destroy();
      ctrlRef.current = null;
    };
  }, []);

  useEffect(() => {
    ctrlRef.current?.Update({
      Tabs: props.Tabs,
      ActiveTabId: props.ActiveTabId,
      Schema: props.Schema,
      KeyField: props.KeyField,
      DeniedFields: props.DeniedFields,
      TestIdPrefix: props.TestIdPrefix,
    });
  }, [props.Tabs, props.ActiveTabId, props.Schema, props.KeyField, props.DeniedFields, props.TestIdPrefix]);

  return <div ref={hostRef} className="mj-drilldown-react-host" style={{ width: '100%', height: '100%' }} />;
}
