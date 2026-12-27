import { BaseExporter } from './base-exporter.js';
import { ExportOptions, ExportResult, ExportData, ExportColumn } from './types.js';

/**
 * CSV exporter - lightweight, no external dependencies
 * Properly handles escaping, quotes, and special characters
 */
export class CSVExporter extends BaseExporter {
  private delimiter: string;
  private lineEnding: string;

  constructor(options: Partial<ExportOptions> & { delimiter?: string; lineEnding?: string } = {}) {
    super({ ...options, format: 'csv' });
    this.delimiter = options.delimiter || ',';
    this.lineEnding = options.lineEnding || '\r\n';
  }

  getMimeType(): string {
    return 'text/csv;charset=utf-8';
  }

  getFileExtension(): string {
    return 'csv';
  }

  async export(data: ExportData): Promise<ExportResult> {
    try {
      const sample = this.applySampling(data);
      const sampledData = this.options.piiPolicy ? await this.ScrubRows(sample, this.options.piiPolicy) : sample;

      // Derive columns
      const columns = this.deriveColumns(sampledData);

      if (columns.length === 0) {
        return {
          success: false,
          error: 'No columns to export'
        };
      }

      const lines: string[] = [];

      // Add headers
      if (this.options.includeHeaders !== false) {
        const headerLine = columns
          .map(col => this.escapeCSVValue(col.displayName || col.name))
          .join(this.delimiter);
        lines.push(headerLine);
      }

      // Add data rows
      for (const row of sampledData) {
        const values = this.extractRowValues(row, columns);
        const line = values
          .map((value, index) => this.escapeCSVValue(this.formatCSVValue(value, columns[index])))
          .join(this.delimiter);
        lines.push(line);
      }

      // Join lines and convert to bytes
      const csvContent = lines.join(this.lineEnding);
      // Add BOM for Excel compatibility with UTF-8
      const bom = '\uFEFF';
      const contentWithBom = bom + csvContent;
      const encoder = new TextEncoder();
      const bytes = encoder.encode(contentWithBom);

      return {
        success: true,
        data: bytes,
        mimeType: this.getMimeType(),
        fileName: this.getFullFileName(),
        rowCount: sampledData.length,
        columnCount: columns.length
      };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error)
      };
    }
  }

  /**
   * Escape a value for CSV format
   * Handles quotes, commas, newlines
   */
  private escapeCSVValue(value: string): string {
    // If value contains delimiter, newline, or quote, wrap in quotes
    const needsQuotes = value.includes(this.delimiter) ||
                        value.includes('\n') ||
                        value.includes('\r') ||
                        value.includes('"');

    if (needsQuotes) {
      // Escape quotes by doubling them
      const escaped = value.replace(/"/g, '""');
      return `"${escaped}"`;
    }

    return value;
  }

  /**
   * Format a value for CSV output
   */
  private formatCSVValue(value: unknown, column?: ExportColumn): string {
    if (value === null || value === undefined) {
      return '';
    }

    // A calendar day is written as ISO 8601 `YYYY-MM-DD`: no time to invent, and no zone to shift it.
    if (column?.dataType === 'dateonly') {
      return this.calendarDay(value) ?? String(value);
    }

    if (value instanceof Date) {
      return value.toISOString();
    }

    if (typeof value === 'boolean') {
      return value ? 'TRUE' : 'FALSE';
    }

    if (typeof value === 'object') {
      return JSON.stringify(value);
    }

    // Numbers/bigints are never formula vectors — a leading '-' here is a negative number.
    if (typeof value === 'number' || typeof value === 'bigint') {
      return String(value);
    }

    return this.neutralizeSpreadsheetFormula(String(value));
  }

  /**
   * CSV/formula-injection defense (OWASP): a text cell beginning with `=`, `+`, `-`, `@`,
   * tab or CR is executed as a formula when the export is opened in Excel/Sheets, so data
   * authored by one user could run as a formula on another user's machine. Prefix such
   * values with a single quote, which spreadsheets treat as a text marker.
   *
   * A signed number that arrives as text (PostgreSQL returns `numeric` columns as strings) is
   * left alone: `-12.50` is a value, not a formula, and the quote would turn it into text.
   */
  private neutralizeSpreadsheetFormula(value: string): string {
    if (!/^[=+\-@\t\r]/.test(value) || CSVExporter.SIGNED_NUMBER.test(value)) {
      return value;
    }
    return `'${value}`;
  }

  private static readonly SIGNED_NUMBER = /^[+-](\d+(\.\d*)?|\.\d+)(e[+-]?\d+)?$/i;
}
