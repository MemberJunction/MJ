import type { MediaDevice } from '@memberjunction/ai-realtime-client/media';

/** Whether `id` (trimmed) names one of the enumerated devices. */
function isEnumerated(devices: readonly MediaDevice[], id: string | null | undefined): id is string {
  const trimmed = id?.trim();
  return Boolean(trimmed) && devices.some((d) => d.DeviceID === trimmed);
}

/**
 * The device id a Green Room `<select>` should show for one device kind, so the Microphone and Camera dropdowns name
 * the device actually in use instead of rendering blank.
 *
 * A `<select>` bound to an id that none of its options carry renders empty — which is what happens when the user never
 * picked a device (`null` = system default), or a saved device is no longer plugged in. The first candidate that is one
 * of the enumerated devices wins. Callers pass the LIVE track's `deviceId` first (while that track is on), then the
 * preview's requested choice, then the saved choice: a device switch that failed leaves the requested id in the
 * choices while the live track stays on the previous device, and the dropdown must name the device really capturing.
 * With no enumerated candidate it falls back to the first enumerated device — the browser lists the system default
 * first.
 *
 * @param devices The enumerated devices of one kind.
 * @param candidates Preferred device ids, most authoritative first; blank entries are skipped.
 * @returns The id to show, or `null` when nothing is enumerated yet.
 */
export function ResolveShownDeviceId(
  devices: readonly MediaDevice[],
  candidates: ReadonlyArray<string | null | undefined>,
): string | null {
  for (const candidate of candidates) {
    if (isEnumerated(devices, candidate)) {
      return candidate.trim();
    }
  }
  return devices[0]?.DeviceID ?? null;
}

/**
 * The device id the Green Room submits in its join preferences for one device kind.
 *
 * - No explicit choice (`null` / blank) stays `null`: "use the system default", never pinned to whatever concrete
 *   device the default resolved to.
 * - Nothing enumerated yet (permission pending, enumeration not run): the choice is passed through unchanged — there is
 *   no list to judge it against, and the room falls back to the default itself if it cannot open it.
 * - A live track that is on an enumerated device other than the choice means the switch to the choice failed and the
 *   track kept the previous device: submit the device that is really working (the one the dropdown shows).
 * - A choice that is enumerated is submitted as is.
 * - A choice that is NOT enumerated (the saved device was unplugged) is never submitted: `null`, the system default.
 *
 * @param devices The enumerated devices of one kind.
 * @param chosenId The user's requested/saved device id for that kind.
 * @param liveDeviceId The device the live preview track is capturing from, while that track is on.
 */
export function ResolveJoinDeviceId(
  devices: readonly MediaDevice[],
  chosenId: string | null | undefined,
  liveDeviceId: string | null | undefined,
): string | null {
  const chosen = chosenId?.trim();
  if (!chosen) {
    return null;
  }
  if (devices.length === 0) {
    return chosen;
  }
  if (isEnumerated(devices, liveDeviceId) && liveDeviceId.trim() !== chosen) {
    return liveDeviceId.trim();
  }
  return isEnumerated(devices, chosen) ? chosen : null;
}
