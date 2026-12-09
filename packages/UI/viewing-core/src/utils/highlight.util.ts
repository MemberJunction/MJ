interface MatchRange {
  start: number;
  end: number;
}

/**
 * Utility class for highlighting search matches in text with SQL-style `%` wildcard support.
 */
export class HighlightUtil {
  /**
   * Check if a value matches the search term (supports SQL-style `%` wildcards).
   */
  public static Matches(value: string, searchTerm: string): boolean {
    if (!value || !searchTerm) return false;

    const lowerValue = value.toLowerCase();
    const lowerTerm = searchTerm.toLowerCase().trim();

    if (!lowerTerm.includes('%')) {
      return lowerValue.includes(lowerTerm);
    }

    const fragments = lowerTerm.split('%').filter((s) => s.length > 0);
    if (fragments.length === 0) {
      return true;
    }

    let searchStartIndex = 0;
    for (const fragment of fragments) {
      const foundIndex = lowerValue.indexOf(fragment, searchStartIndex);
      if (foundIndex === -1) {
        return false;
      }
      searchStartIndex = foundIndex + fragment.length;
    }

    return true;
  }

  /** @deprecated Use {@link Matches}. */
  public static matches(value: string, searchTerm: string): boolean {
    return this.Matches(value, searchTerm);
  }

  /**
   * Highlight matching text in a string based on the filter text.
   * Only highlights if the text actually matches the full wildcard pattern.
   */
  public static Highlight(text: string, searchTerm: string, escapeHtml: boolean = true): string {
    if (!text) return '';
    if (!searchTerm || searchTerm.trim() === '') {
      return escapeHtml ? this.EscapeHtml(text) : text;
    }

    const trimmedSearch = searchTerm.trim();

    if (!this.Matches(text, trimmedSearch)) {
      return escapeHtml ? this.EscapeHtml(text) : text;
    }

    if (!trimmedSearch.includes('%')) {
      return this.highlightSimple(text, trimmedSearch, escapeHtml);
    }

    return this.highlightWildcard(text, trimmedSearch, escapeHtml);
  }

  /** @deprecated Use {@link Highlight}. */
  public static highlight(text: string, searchTerm: string, escapeHtml: boolean = true): string {
    return this.Highlight(text, searchTerm, escapeHtml);
  }

  private static highlightSimple(text: string, searchTerm: string, escapeHtml: boolean): string {
    if (escapeHtml) {
      const matches = this.findMatchPositions(text, [searchTerm]);
      return this.buildHighlightedString(text, matches, true);
    }
    const regex = new RegExp(`(${this.escapeRegex(searchTerm)})`, 'gi');
    return text.replace(regex, '<span class="highlight-match">$1</span>');
  }

  private static highlightWildcard(text: string, searchTerm: string, escapeHtml: boolean): string {
    const segments = searchTerm.split('%').filter((s) => s.length > 0);
    if (segments.length === 0) {
      return escapeHtml ? this.EscapeHtml(text) : text;
    }

    const matches = this.findOrderedMatchPositions(text, segments);
    if (matches.length === 0) {
      return escapeHtml ? this.EscapeHtml(text) : text;
    }

    return this.buildHighlightedString(text, matches, escapeHtml);
  }

  private static findMatchPositions(text: string, segments: string[]): MatchRange[] {
    const matches: MatchRange[] = [];
    const lowerText = text.toLowerCase();

    for (const segment of segments) {
      const lowerSegment = segment.toLowerCase();
      let searchStart = 0;
      while (searchStart < lowerText.length) {
        const idx = lowerText.indexOf(lowerSegment, searchStart);
        if (idx === -1) break;
        matches.push({ start: idx, end: idx + segment.length });
        searchStart = idx + 1;
      }
    }

    return this.mergeOverlappingRanges(matches);
  }

  private static findOrderedMatchPositions(text: string, segments: string[]): MatchRange[] {
    const matches: MatchRange[] = [];
    const lowerText = text.toLowerCase();

    let searchStart = 0;
    for (const segment of segments) {
      const lowerSegment = segment.toLowerCase();
      const idx = lowerText.indexOf(lowerSegment, searchStart);
      if (idx === -1) {
        return [];
      }
      matches.push({ start: idx, end: idx + segment.length });
      searchStart = idx + segment.length;
    }

    return this.mergeOverlappingRanges(matches);
  }

  private static mergeOverlappingRanges(matches: MatchRange[]): MatchRange[] {
    if (matches.length === 0) return [];

    matches.sort((a, b) => a.start - b.start);

    const merged: MatchRange[] = [];
    for (const match of matches) {
      if (merged.length === 0 || merged[merged.length - 1].end < match.start) {
        merged.push({ ...match });
      } else {
        merged[merged.length - 1].end = Math.max(merged[merged.length - 1].end, match.end);
      }
    }

    return merged;
  }

  private static buildHighlightedString(text: string, ranges: MatchRange[], escapeHtml: boolean): string {
    let result = '';
    let lastEnd = 0;

    for (const range of ranges) {
      const before = text.substring(lastEnd, range.start);
      result += escapeHtml ? this.EscapeHtml(before) : before;

      const match = text.substring(range.start, range.end);
      result += '<span class="highlight-match">';
      result += escapeHtml ? this.EscapeHtml(match) : match;
      result += '</span>';

      lastEnd = range.end;
    }

    const remaining = text.substring(lastEnd);
    result += escapeHtml ? this.EscapeHtml(remaining) : remaining;

    return result;
  }

  private static escapeRegex(str: string): string {
    return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  /**
   * Escape HTML special characters to prevent XSS.
   */
  public static EscapeHtml(text: string): string {
    if (typeof document !== 'undefined') {
      const div = document.createElement('div');
      div.textContent = text;
      return div.innerHTML;
    }
    return text
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  /** @deprecated Use {@link EscapeHtml}. */
  public static escapeHtml(text: string): string {
    return this.EscapeHtml(text);
  }
}
