/**
 * @fileoverview Delegates GO-batch SQL migration splitting to the canonical SQL lexer in
 * `@memberjunction/generic-database-provider` so placeholder rewriting and splitting share one lexer.
 */
import { SplitSqlAtTopLevelGo } from '@memberjunction/generic-database-provider/sql-lexical';

/** Splits `sql` at top-level `GO` batch boundaries using the canonical SQL lexer. */
export function SplitMigrationSqlAtGoBatches(sql: string, maxLines: number | undefined): string[] {
  return SplitSqlAtTopLevelGo(sql, maxLines);
}
