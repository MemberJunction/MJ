export interface ScheduleTimelinePinLayout<T> {
  Item: T;
  Label: string;
  LeftPercent: number;
  Lane: number;
  TopPx: number;
}

export interface ScheduleTimelineLayoutResult<T> {
  Pins: ScheduleTimelinePinLayout<T>[];
  LaneCount: number;
  TrackHeightPx: number;
}

export interface ScheduleTimelineLayoutOptions {
  /** Approximate track pixel width used to detect horizontal pill overlap. */
  EstimatedTrackWidthPx?: number;
  /** Vertical spacing per lane in pixels. */
  LaneHeightPx?: number;
  /** Top and bottom padding inside the timeline track in pixels. */
  VerticalPaddingPx?: number;
  /** Minimum track height in pixels. */
  MinTrackHeightPx?: number;
}

/**
 * Formats a schedule connection name into a concise label for a timeline pin.
 */
export function FormatTimelinePinLabel(name: string): string {
  const first = name.trim().split(/\s+/)[0] || name;
  return first.length > 14 ? `${first.slice(0, 13)}…` : first;
}

/**
 * Places 24-hour schedule pins into non-overlapping horizontal collision lanes
 * and computes the required track height so simultaneous schedules never overlap.
 */
export function ComputeScheduleTimelineLayout<T>(
  items: ReadonlyArray<T>,
  getHour24: (item: T) => number | null | undefined,
  getLabel: (item: T) => string,
  options: ScheduleTimelineLayoutOptions = {}
): ScheduleTimelineLayoutResult<T> {
  const trackWidthPx = options.EstimatedTrackWidthPx ?? 1000;
  const laneHeightPx = options.LaneHeightPx ?? 30;
  const verticalPaddingPx = options.VerticalPaddingPx ?? 10;
  const minTrackHeightPx = options.MinTrackHeightPx ?? 56;

  const entries = items
    .map((item, originalIndex) => {
      const hour = getHour24(item);
      if (hour == null || !Number.isFinite(hour)) return null;
      const clampedHour = Math.min(24, Math.max(0, hour));
      const label = FormatTimelinePinLabel(getLabel(item));
      const pillWidthPx = Math.max(68, Math.min(156, label.length * 7.4 + 22));
      const halfWidthPct = ((pillWidthPx / trackWidthPx) * 100) / 2;
      const rawPct = (clampedHour / 24) * 100;
      const minPct = Math.min(48, Math.max(4, halfWidthPct + 0.8));
      const leftPercent = Math.round(Math.min(100 - minPct, Math.max(minPct, rawPct)) * 10) / 10;
      return {
        item,
        originalIndex,
        clampedHour,
        label,
        leftPercent,
        startPct: leftPercent - halfWidthPct,
        endPct: leftPercent + halfWidthPct,
      };
    })
    .filter((e): e is NonNullable<typeof e> => e !== null)
    .sort((a, b) => (a.clampedHour !== b.clampedHour ? a.clampedHour - b.clampedHour : a.originalIndex - b.originalIndex));

  if (entries.length === 0) {
    return { Pins: [], LaneCount: 0, TrackHeightPx: minTrackHeightPx };
  }

  const gapPct = (8 / trackWidthPx) * 100;
  const laneEnds: number[] = [];
  const placed: Array<{ item: T; label: string; leftPercent: number; lane: number }> = [];

  for (const entry of entries) {
    let assignedLane = -1;
    for (let lane = 0; lane < laneEnds.length; lane++) {
      if (laneEnds[lane] + gapPct <= entry.startPct) {
        assignedLane = lane;
        laneEnds[lane] = entry.endPct;
        break;
      }
    }
    if (assignedLane === -1) {
      assignedLane = laneEnds.length;
      laneEnds.push(entry.endPct);
    }
    placed.push({
      item: entry.item,
      label: entry.label,
      leftPercent: entry.leftPercent,
      lane: assignedLane,
    });
  }

  const laneCount = laneEnds.length;
  const trackHeightPx = Math.max(minTrackHeightPx, laneCount * laneHeightPx + verticalPaddingPx * 2);

  const pins: ScheduleTimelinePinLayout<T>[] = placed.map(p => ({
    Item: p.item,
    Label: p.label,
    LeftPercent: p.leftPercent,
    Lane: p.lane,
    TopPx: laneCount === 1
      ? Math.round(trackHeightPx / 2)
      : verticalPaddingPx + p.lane * laneHeightPx + Math.round(laneHeightPx / 2),
  }));

  return {
    Pins: pins,
    LaneCount: laneCount,
    TrackHeightPx: trackHeightPx,
  };
}
