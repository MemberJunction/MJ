import { BaseSingleton } from '@memberjunction/global';

/** Client runtime kind participating in cross-device notification presence tracking. */
export type ClientPresenceKind = 'desktop' | 'browser' | 'mobile';

/** Single active client session heartbeat for a user. */
export interface ClientPresenceSession {
  SessionID: string;
  UserID: string;
  ClientKind: ClientPresenceKind;
  Focused: boolean;
  /** Epoch milliseconds of last user/focus activity reported by the client. */
  LastActivityAt: number;
  /** Epoch milliseconds when this presence record was last refreshed on the server. */
  UpdatedAt: number;
}

/** Point-in-time cross-device presence summary for Decision A5 smart suppression. */
export interface UserPresenceSnapshot {
  /** True when at least one non-stale DesktopApp session is connected for this user. */
  DesktopConnected: boolean;
  /** True when a Desktop or Browser session is focused within the smart-suppression grace window. */
  ActiveFocusedDesktopOrBrowser: boolean;
}

const DEFAULT_SESSION_TTL_MS = 5 * 60 * 1000; // 5 minutes without heartbeat -> considered disconnected

/**
 * Ephemeral per-user active client presence registry backing Decision A5 cross-device
 * smart suppression:
 * - Suppress Browser OS banners whenever DesktopApp is connected on the same account.
 * - Suppress Low/Normal Mobile Push (and defer High/NeedsAction Mobile Push by grace window)
 *   while the user is actively focused on Desktop or Browser.
 *
 * Uses `BaseSingleton` so all packages in the server process share one global registry.
 */
export class NotificationPresenceTracker extends BaseSingleton<NotificationPresenceTracker> {
  private readonly sessionsByUser = new Map<string, Map<string, ClientPresenceSession>>();
  private sessionTtlMs = DEFAULT_SESSION_TTL_MS;
  private lastPruneAt = 0;

  public constructor() {
    super();
  }

  public static get Instance(): NotificationPresenceTracker {
    return super.getInstance<NotificationPresenceTracker>();
  }

  /** Overrides the stale-session expiration window (primarily for testing). */
  public SetSessionTtlMs(ttlMs: number): void {
    this.sessionTtlMs = Math.max(1000, ttlMs);
  }

  /**
   * Records or updates a client session's connection and focus heartbeat.
   *
   * SECURITY: Callers (e.g. GraphQL resolvers or WebSocket handlers) MUST supply `UserID`
   * from the verified authenticated server context — never from untrusted client input.
   * Future `LastActivityAt` timestamps are clamped to `now` to prevent spoofed suppression.
   */
  public RecordActivity(input: {
    UserID: string;
    SessionID: string;
    ClientKind: ClientPresenceKind;
    Focused: boolean;
    LastActivityAt?: number;
    NowMs?: number;
  }): void {
    const userKey = normalizeKey(input.UserID);
    const sessionKey = input.SessionID.trim();
    if (!userKey || !sessionKey) {
      return;
    }
    const now = input.NowMs ?? Date.now();
    if (now - this.lastPruneAt >= this.sessionTtlMs) {
      this.PruneStaleSessions(now);
      this.lastPruneAt = now;
    }
    const clampedActivity = Math.min(input.LastActivityAt ?? now, now);

    let userSessions = this.sessionsByUser.get(userKey);
    if (!userSessions) {
      userSessions = new Map<string, ClientPresenceSession>();
      this.sessionsByUser.set(userKey, userSessions);
    }
    userSessions.set(sessionKey, {
      SessionID: sessionKey,
      UserID: input.UserID,
      ClientKind: input.ClientKind,
      Focused: input.Focused,
      LastActivityAt: clampedActivity,
      UpdatedAt: now,
    });
  }

  /** Removes a disconnected client session immediately (e.g. WebSocket close or sign-out). */
  public RemoveSession(userId: string, sessionId: string): void {
    const userKey = normalizeKey(userId);
    const userSessions = this.sessionsByUser.get(userKey);
    if (!userSessions) {
      return;
    }
    userSessions.delete(sessionId.trim());
    if (userSessions.size === 0) {
      this.sessionsByUser.delete(userKey);
    }
  }

  /** Returns true when the user has at least one fresh connected session of `clientKind`. */
  public HasConnectedClient(
    userId: string,
    clientKind: ClientPresenceKind,
    nowMs: number = Date.now(),
  ): boolean {
    const sessions = this.getFreshUserSessions(userId, nowMs);
    return sessions.some((s) => s.ClientKind === clientKind);
  }

  /**
   * Returns true when the user has a fresh, focused Desktop or Browser session whose last
   * activity falls within `graceWindowSeconds`.
   */
  public HasActiveFocusedDesktopOrBrowser(
    userId: string,
    graceWindowSeconds: number,
    nowMs: number = Date.now(),
  ): boolean {
    const sessions = this.getFreshUserSessions(userId, nowMs);
    const graceMs = Math.max(0, graceWindowSeconds) * 1000;
    return sessions.some(
      (s) =>
        (s.ClientKind === 'desktop' || s.ClientKind === 'browser') &&
        s.Focused &&
        nowMs - s.LastActivityAt <= graceMs,
    );
  }

  /** Returns the combined cross-device presence snapshot for a recipient user. */
  public GetSnapshotForUser(
    userId: string,
    graceWindowSeconds: number,
    nowMs: number = Date.now(),
  ): UserPresenceSnapshot {
    const sessions = this.getFreshUserSessions(userId, nowMs);
    const graceMs = Math.max(0, graceWindowSeconds) * 1000;
    let desktopConnected = false;
    let activeFocusedDesktopOrBrowser = false;

    for (const s of sessions) {
      if (s.ClientKind === 'desktop') {
        desktopConnected = true;
      }
      if (
        (s.ClientKind === 'desktop' || s.ClientKind === 'browser') &&
        s.Focused &&
        nowMs - s.LastActivityAt <= graceMs
      ) {
        activeFocusedDesktopOrBrowser = true;
      }
    }

    return {
      DesktopConnected: desktopConnected,
      ActiveFocusedDesktopOrBrowser: activeFocusedDesktopOrBrowser,
    };
  }

  /** Removes expired sessions across all users. */
  public PruneStaleSessions(nowMs: number = Date.now()): void {
    for (const [userKey, userSessions] of this.sessionsByUser.entries()) {
      for (const [sessionId, session] of userSessions.entries()) {
        if (nowMs - session.UpdatedAt > this.sessionTtlMs) {
          userSessions.delete(sessionId);
        }
      }
      if (userSessions.size === 0) {
        this.sessionsByUser.delete(userKey);
      }
    }
  }

  /** Clears all tracked sessions and restores default TTL (primarily for unit tests). */
  public ClearAll(): void {
    this.sessionsByUser.clear();
    this.sessionTtlMs = DEFAULT_SESSION_TTL_MS;
    this.lastPruneAt = 0;
  }

  private getFreshUserSessions(userId: string, nowMs: number): ClientPresenceSession[] {
    const userKey = normalizeKey(userId);
    const userSessions = this.sessionsByUser.get(userKey);
    if (!userSessions) {
      return [];
    }
    const fresh: ClientPresenceSession[] = [];
    for (const [sessionId, session] of userSessions.entries()) {
      if (nowMs - session.UpdatedAt > this.sessionTtlMs) {
        userSessions.delete(sessionId);
      } else {
        fresh.push(session);
      }
    }
    if (userSessions.size === 0) {
      this.sessionsByUser.delete(userKey);
    }
    return fresh;
  }
}

function normalizeKey(value: string | null | undefined): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}
