/**
 * Reusable WCAG 2.1 AA screen-reader data table alternative and polite live region.
 */

import { useCallback, useState } from 'react';

/** Props for {@link ScreenReaderDataTable}. */
export interface ScreenReaderDataTableProps {
  Caption: string;
  Headers: readonly string[];
  Rows: ReadonlyArray<ReadonlyArray<string | number>>;
}

/** Visually hidden semantic data table alternative for chart/graph/map/cluster/gantt/cloud widgets. */
export function ScreenReaderDataTable({ Caption, Headers, Rows }: ScreenReaderDataTableProps) {
  return (
    <table className="mj-sr-only">
      <caption>{Caption}</caption>
      <thead>
        <tr>
          {Headers.map((header, idx) => (
            <th key={`${header}-${idx}`} scope="col">
              {header}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {Rows.map((row, rowIdx) => (
          <tr key={`sr-row-${rowIdx}`}>
            {row.map((cell, cellIdx) => (
              <td key={`sr-cell-${rowIdx}-${cellIdx}`}>{cell}</td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Polite ARIA live region announcing keyboard moves, reschedules, selections, and state changes. */
export function LiveRegion({ Message }: { Message: string }) {
  return (
    <div role="status" aria-live="polite" aria-atomic="true" className="mj-sr-only">
      {Message}
    </div>
  );
}

/** Hook managing polite live-region announcement text and forwarding to `OnAnnouncement`. */
export function UseLiveAnnouncement(onAnnouncement?: (message: string) => void): {
  Announcement: string;
  Announce: (message: string) => void;
} {
  const [announcement, setAnnouncement] = useState<string>('');
  const announce = useCallback(
    (message: string) => {
      setAnnouncement(message);
      onAnnouncement?.(message);
    },
    [onAnnouncement],
  );
  return { Announcement: announcement, Announce: announce };
}
