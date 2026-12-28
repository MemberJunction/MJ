/**
 * @fileoverview Canonical L0-rooted event args for `@memberjunction/ng-map`.
 */

import { MJCancellableEventArgs, MJEventArgs } from '@memberjunction/display-core';
import type { StandaloneChoroplethGroupBy, StandaloneMapRenderMode, StandaloneMapState } from './map.types';

/** Base event args carrying the originating map component instance or identifier. */
export class MapEventArgs<TSource = unknown> extends MJEventArgs<TSource> {
  constructor(source: TSource) {
    super(source);
  }
}

/** Emitted before a marker is selected. Set `args.Cancel = true` to prevent selection. */
export class BeforeMarkerSelectEventArgs<TSource = unknown> extends MJCancellableEventArgs<TSource> {
  public readonly RecordID: string;
  public readonly Latitude: number;
  public readonly Longitude: number;
  public readonly Record: Record<string, unknown>;

  constructor(
    source: TSource,
    recordId: string,
    latitude: number,
    longitude: number,
    record: Record<string, unknown>,
  ) {
    super(source);
    this.RecordID = recordId;
    this.Latitude = latitude;
    this.Longitude = longitude;
    this.Record = record;
  }
}

/** Emitted after a marker is selected. */
export class AfterMarkerSelectEventArgs<TSource = unknown> extends MJEventArgs<TSource> {
  public readonly RecordID: string;
  public readonly Latitude: number;
  public readonly Longitude: number;
  public readonly Record: Record<string, unknown>;

  constructor(
    source: TSource,
    recordId: string,
    latitude: number,
    longitude: number,
    record: Record<string, unknown>,
  ) {
    super(source);
    this.RecordID = recordId;
    this.Latitude = latitude;
    this.Longitude = longitude;
    this.Record = record;
  }
}

/** Emitted before a choropleth region is selected. Set `args.Cancel = true` to prevent selection. */
export class BeforeRegionSelectEventArgs<TSource = unknown> extends MJCancellableEventArgs<TSource> {
  public readonly RegionName: string;
  public readonly GroupBy: StandaloneChoroplethGroupBy;
  public readonly RecordCount: number;
  public readonly Records: Record<string, unknown>[];

  constructor(
    source: TSource,
    regionName: string,
    groupBy: StandaloneChoroplethGroupBy,
    recordCount: number,
    records: Record<string, unknown>[],
  ) {
    super(source);
    this.RegionName = regionName;
    this.GroupBy = groupBy;
    this.RecordCount = recordCount;
    this.Records = records;
  }
}

/** Emitted after a choropleth region is selected. */
export class AfterRegionSelectEventArgs<TSource = unknown> extends MJEventArgs<TSource> {
  public readonly RegionName: string;
  public readonly GroupBy: StandaloneChoroplethGroupBy;
  public readonly RecordCount: number;
  public readonly Records: Record<string, unknown>[];

  constructor(
    source: TSource,
    regionName: string,
    groupBy: StandaloneChoroplethGroupBy,
    recordCount: number,
    records: Record<string, unknown>[],
  ) {
    super(source);
    this.RegionName = regionName;
    this.GroupBy = groupBy;
    this.RecordCount = recordCount;
    this.Records = records;
  }
}

/** Emitted before render mode switches. Set `args.Cancel = true` to keep the current mode. */
export class BeforeRenderModeChangeEventArgs<TSource = unknown> extends MJCancellableEventArgs<TSource> {
  public readonly PreviousMode: StandaloneMapRenderMode;
  public readonly NextMode: StandaloneMapRenderMode;

  constructor(source: TSource, previousMode: StandaloneMapRenderMode, nextMode: StandaloneMapRenderMode) {
    super(source);
    this.PreviousMode = previousMode;
    this.NextMode = nextMode;
  }
}

/** Emitted after render mode switches. */
export class AfterRenderModeChangeEventArgs<TSource = unknown> extends MJEventArgs<TSource> {
  public readonly PreviousMode: StandaloneMapRenderMode;
  public readonly NextMode: StandaloneMapRenderMode;

  constructor(source: TSource, previousMode: StandaloneMapRenderMode, nextMode: StandaloneMapRenderMode) {
    super(source);
    this.PreviousMode = previousMode;
    this.NextMode = nextMode;
  }
}

/** Emitted after the map viewport moves or zooms. */
export class MapViewportChangeEventArgs<TSource = unknown> extends MJEventArgs<TSource> {
  public readonly State: StandaloneMapState;

  constructor(source: TSource, state: StandaloneMapState) {
    super(source);
    this.State = state;
  }
}
