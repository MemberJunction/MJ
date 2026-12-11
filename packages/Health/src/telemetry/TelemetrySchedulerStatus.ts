import { MJGlobal } from '@memberjunction/global';

/** Tells whether this server runs scheduled jobs. Register a subclass with `@RegisterClass(BaseTelemetrySchedulerStatus)`. */
export abstract class BaseTelemetrySchedulerStatus {
    public abstract IsRunning(): boolean;
}

/** True when a registered status class says this server runs scheduled jobs. False when none is registered. */
export function TelemetrySchedulerRunning(): boolean {
    const factory = MJGlobal.Instance.ClassFactory;
    if (factory.GetAllRegistrations(BaseTelemetrySchedulerStatus).length === 0) return false;
    const result = factory.TryCreateInstance<BaseTelemetrySchedulerStatus>(BaseTelemetrySchedulerStatus);
    return result.Resolved && result.Instance ? result.Instance.IsRunning() : false;
}
