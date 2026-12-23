/**
 * @fileoverview Service module for managing scheduled job lifecycle
 * @module MJServer/services
 */

import { LogError, LogStatus, LogStatusEx, UserInfo } from '@memberjunction/core';
import { UserCache } from '@memberjunction/generic-database-provider';
import { SchedulingEngine } from '@memberjunction/scheduling-engine';
import { ScheduledJobsConfig } from '../config.js';

/**
 * Service for managing scheduled jobs lifecycle
 * Handles initialization, starting/stopping polling, and graceful shutdown
 */
export class ScheduledJobsService {
    private engine: SchedulingEngine;
    private systemUser: UserInfo | null = null;
    private isRunning: boolean = false;
    private config: ScheduledJobsConfig;

    constructor(config: ScheduledJobsConfig) {
        this.config = config;
        this.engine = SchedulingEngine.Instance;
    }

    /**
     * Initialize the scheduled jobs service
     * Loads metadata and prepares the engine
     */
    public async Initialize(): Promise<void> {
        if (!this.config.enabled) {
            LogStatus('[ScheduledJobsService] Scheduled jobs are disabled in configuration');
            return;
        }

        try {
            // Get system user for job execution
            this.systemUser = await this.getSystemUser();

            if (!this.systemUser) {
                throw new Error(`System user not found with email: ${this.config.systemUserEmail}`);
            }

            // Pre-load metadata cache
            await this.engine.Config(false, this.systemUser);
        } catch (error) {
            LogError('[ScheduledJobsService] Failed to initialize', undefined, error);
            throw error;
        }
    }

    /**
     * Start the scheduled jobs polling
     */
    public async Start(): Promise<void> {
        if (!this.config.enabled) {
            return;
        }

        if (this.isRunning) {
            LogStatus('[ScheduledJobsService] Already running');
            return;
        }

        if (!this.systemUser) {
            throw new Error('Service not initialized - call Initialize() first');
        }

        try {
            // Wire engine tunables from MJServer's scheduledJobs config block.
            // The fields have schema defaults (maxConcurrentJobs=5, defaultLockTimeout=600000ms, ...),
            // but apply explicitly so the values are visible in startup logs and
            // a future config change is picked up without an engine code change.
            if (this.config.maxConcurrentJobs != null) {
                this.engine.MaxConcurrentJobs = this.config.maxConcurrentJobs;
            }
            if (this.config.defaultLockTimeout != null) {
                this.engine.LeaseTimeoutMs = this.config.defaultLockTimeout;
            }
            if (this.config.routineIndexRefreshMinutes != null) {
                this.engine.WorkGateRefreshMs = this.config.routineIndexRefreshMinutes * 60_000;
            }
            if (this.config.missingDriverGraceMinutes != null) {
                this.engine.MissingDriverGraceMs = this.config.missingDriverGraceMinutes * 60_000;
            }
            if (this.config.jobReconcileIntervalMs != null) {
                this.engine.JobReconcileIntervalMs = this.config.jobReconcileIntervalMs;
            }

            await this.engine.StartPolling(this.systemUser);
            this.isRunning = true;

            // Single consolidated status message — verbose-only (boot cadence detail; the job count is
            // already in the startup summary banner, and actual job runs log their own ▶️/✅ lines).
            const jobCount = this.engine.ScheduledJobs.length;
            if (jobCount === 0) {
                LogStatusEx({ message: `📅 Scheduled Jobs: No active jobs, polling suspended (will auto-start when jobs are added)`, verboseOnly: true });
            } else {
                const interval = this.engine.ActivePollingInterval;
                if (interval !== null) {
                    const intervalDisplay = interval >= 60000
                        ? `${Math.round(interval / 60000)} minute(s)`
                        : `${Math.round(interval / 1000)} second(s)`;
                    LogStatusEx({ message: `📅 Scheduled Jobs: ${jobCount} active job(s), polling every ${intervalDisplay}`, verboseOnly: true });
                } else {
                    // This shouldn't happen if jobCount > 0, but handle it gracefully
                    LogStatusEx({ message: `📅 Scheduled Jobs: ${jobCount} active job(s), polling interval not set`, verboseOnly: true });
                }
            }
        } catch (error) {
            LogError('[ScheduledJobsService] Failed to start polling', undefined, error);
            throw error;
        }
    }

    /**
     * Stop the scheduled jobs polling gracefully
     */
    public async Stop(): Promise<void> {
        if (!this.isRunning) {
            return;
        }

        try {
            LogStatus('[ScheduledJobsService] Stopping scheduled job polling');
            // Graceful shutdown: wait for in-flight dispatched jobs to settle,
            // bounded by 30s so a zombie can't hang the shutdown indefinitely.
            await this.engine.StopPolling({ waitForInflight: true, maxWaitMs: 30_000 });
            this.isRunning = false;
            LogStatus('[ScheduledJobsService] Polling stopped successfully');
        } catch (error) {
            LogError('[ScheduledJobsService] Error stopping polling', undefined, error);
            throw error;
        }
    }

    /**
     * Get the system user for job execution
     * Uses the email configured in scheduledJobs.systemUserEmail
     */
    private async getSystemUser(): Promise<UserInfo | null> {
        const systemUserEmail = this.config.systemUserEmail;

        // Search UserCache for system user
        const user = UserCache.Users.find(u =>
            u.Email?.toLowerCase() === systemUserEmail.toLowerCase()
        );

        if (user) {
            return user;
        }

        LogError(`[ScheduledJobsService] System user not found with email: ${systemUserEmail}`);
        return null;
    }

    /**
     * Get current service status
     */
    public GetStatus(): {
        enabled: boolean;
        running: boolean;
        activeJobs: number;
        pollingInterval: number;
    } {
        return {
            enabled: this.config.enabled,
            running: this.isRunning,
            activeJobs: this.engine?.ScheduledJobs?.length || 0,
            pollingInterval: this.engine?.ActivePollingInterval || 0
        };
    }

    /**
     * Check if service is enabled in configuration
     */
    public get IsEnabled(): boolean {
        return this.config.enabled;
    }

    /**
     * Check if service is currently running
     */
    public get IsRunning(): boolean {
        return this.isRunning;
    }
}
