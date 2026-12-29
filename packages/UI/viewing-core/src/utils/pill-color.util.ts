import type { PillColorType } from '../types/view-metadata.types.js';

/**
 * Utility class to determine semantic pill colors based on categorical field values.
 */
export class PillColorUtil {
  private static readonly successPatterns = [
    'active', 'approved', 'complete', 'completed', 'success', 'successful',
    'enabled', 'yes', 'true', 'verified', 'confirmed', 'published',
    'accepted', 'valid', 'available', 'open', 'live', 'running', 'healthy',
    'done', 'resolved', 'paid', 'shipped', 'delivered',
  ];

  private static readonly warningPatterns = [
    'pending', 'waiting', 'review', 'in review', 'in progress', 'processing',
    'draft', 'scheduled', 'queued', 'on hold', 'paused', 'partial',
    'incomplete', 'warning', 'attention', 'moderate', 'medium',
  ];

  private static readonly dangerPatterns = [
    'failed', 'failure', 'error', 'rejected', 'declined', 'denied',
    'expired', 'inactive', 'disabled', 'no', 'false', 'invalid',
    'cancelled', 'canceled', 'closed', 'blocked', 'suspended',
    'deleted', 'removed', 'terminated', 'critical', 'high', 'urgent',
    'overdue', 'unpaid', 'refunded', 'returned',
  ];

  private static readonly infoPatterns = [
    'new', 'info', 'information', 'note', 'update', 'updated',
    'created', 'modified', 'changed', 'low', 'minor',
  ];

  /**
   * Determine the semantic pill color type for a given string value.
   */
  public static GetColorType(value: string | null | undefined): PillColorType {
    if (!value) return 'neutral';

    const normalizedValue = value.toLowerCase().trim();

    if (this.matchesAnyPattern(normalizedValue, this.successPatterns)) {
      return 'success';
    }
    if (this.matchesAnyPattern(normalizedValue, this.dangerPatterns)) {
      return 'danger';
    }
    if (this.matchesAnyPattern(normalizedValue, this.warningPatterns)) {
      return 'warning';
    }
    if (this.matchesAnyPattern(normalizedValue, this.infoPatterns)) {
      return 'info';
    }

    return 'neutral';
  }

  /** @deprecated Use {@link GetColorType}. */
  public static getColorType(value: string | null | undefined): PillColorType {
    return this.GetColorType(value);
  }

  private static matchesAnyPattern(value: string, patterns: string[]): boolean {
    return patterns.some(
      (pattern) =>
        value === pattern ||
        value.includes(pattern) ||
        value.replace(/[_-]/g, ' ').includes(pattern)
    );
  }
}
