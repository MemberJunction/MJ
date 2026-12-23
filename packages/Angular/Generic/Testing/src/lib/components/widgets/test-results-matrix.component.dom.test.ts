import { describe, expect, it } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { TestingModule } from '../../testing.module';
import {
  TestResultsMatrixComponent,
  type MatrixCellClickEvent,
  type MatrixRowClickEvent,
} from './test-results-matrix.component';
import type { MatrixCellData, TestResultsMatrixData } from '../../models/testing.models';

function makeMatrixData(): TestResultsMatrixData {
  const col1Results = new Map<string, MatrixCellData>([
    [
      't-1',
      {
        testRunId: 'run-1',
        testId: 't-1',
        testName: 'Invoice Extraction',
        status: 'Passed',
        score: 0.94,
        duration: 1.2,
        cost: 0.025,
        retryCount: 1,
        hasDisagreement: true,
        flaggedForCalibration: true,
      },
    ],
    [
      't-2',
      {
        testRunId: 'run-2',
        testId: 't-2',
        testName: 'Refund Policy',
        status: 'Failed',
        score: 0.35,
        duration: 2.1,
        cost: 0.04,
      },
    ],
  ]);

  return {
    columns: [
      {
        suiteRunId: 'sr-1',
        date: new Date('2026-12-20T12:00:00Z'),
        tags: ['candidate-a', 'v4.2'],
        status: 'Completed',
        passRate: 50,
        testResults: col1Results,
      },
    ],
    rows: [
      {
        testId: 't-1',
        testName: 'Invoice Extraction',
        passAtK: { 1: 0.8, 3: 0.98 },
        passHatK: { 1: 0.8, 3: 0.55 },
        totalCostUSD: 0.075,
        medianLatencyMs: 1200,
        p95LatencyMs: 2400,
        retryCount: 1,
        disagreementCount: 1,
      },
      {
        testId: 't-2',
        testName: 'Refund Policy',
        passAtK: { 1: 0.25, 3: 0.5 },
        passHatK: { 1: 0.25, 3: 0.0 },
        totalCostUSD: 0.12,
        medianLatencyMs: 2100,
        p95LatencyMs: 3100,
      },
    ],
  };
}

describe('TestResultsMatrixComponent (DOM)', () => {
  it('renders trial summary columns (pass@k, pass^k, cost, latency) and retry/disagreement badges', () => {
    TestBed.configureTestingModule({
      imports: [TestingModule],
    });
    const fixture = TestBed.createComponent(TestResultsMatrixComponent);
    const comp = fixture.componentInstance;
    comp.Data = makeMatrixData();
    comp.SelectedPassK = 3;
    comp.ShowScores = true;
    fixture.detectChanges();

    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('pass@3');
    expect(text).toContain('pass^3');
    expect(text).toContain('98%');
    expect(text).toContain('55%');
    expect(text).toContain('$0.075');
    expect(text).toContain('1200ms / 2400ms');
    expect(text).toContain('R1');
    expect(fixture.nativeElement.querySelector('.cell-disagree-flag')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('.cell-retry-flag')).not.toBeNull();
  });

  it('emits CellClick and RowClick when cells and row headers are clicked', () => {
    TestBed.configureTestingModule({
      imports: [TestingModule],
    });
    const fixture = TestBed.createComponent(TestResultsMatrixComponent);
    const comp = fixture.componentInstance;
    comp.Data = makeMatrixData();
    fixture.detectChanges();

    const cells: MatrixCellClickEvent[] = [];
    const rows: MatrixRowClickEvent[] = [];
    comp.CellClick.subscribe((e) => cells.push(e));
    comp.RowClick.subscribe((e) => rows.push(e));

    const firstRowHeader = fixture.nativeElement.querySelector('.test-name-cell') as HTMLTableCellElement;
    firstRowHeader.click();
    const firstCell = fixture.nativeElement.querySelector('.result-cell') as HTMLTableCellElement;
    firstCell.click();

    expect(rows).toEqual([{ testId: 't-1', testName: 'Invoice Extraction' }]);
    expect(cells).toEqual([
      {
        testRunId: 'run-1',
        testId: 't-1',
        testName: 'Invoice Extraction',
        suiteRunId: 'sr-1',
        status: 'Passed',
      },
    ]);
  });

  it('omits trial metric columns when legacy callers do not supply trial metrics', () => {
    TestBed.configureTestingModule({
      imports: [TestingModule],
    });
    const fixture = TestBed.createComponent(TestResultsMatrixComponent);
    const data = makeMatrixData();
    data.rows = [{ testId: 't-1', testName: 'Legacy Row' }];
    fixture.componentInstance.Data = data;
    fixture.detectChanges();

    const text = fixture.nativeElement.textContent as string;
    expect(text).not.toContain('pass@1');
    expect(text).toContain('Legacy Row');
  });

  it('renders empty state when Data has no columns', () => {
    TestBed.configureTestingModule({
      imports: [TestingModule],
    });
    const fixture = TestBed.createComponent(TestResultsMatrixComponent);
    fixture.componentInstance.EmptyTitle = 'Nothing Here';
    fixture.componentInstance.Data = { columns: [], rows: [] };
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent as string).toContain('Nothing Here');
  });
});
