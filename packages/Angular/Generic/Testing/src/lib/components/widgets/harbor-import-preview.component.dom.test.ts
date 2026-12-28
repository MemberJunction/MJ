import { describe, expect, it, vi } from 'vitest';
import {
    click,
    ExpectNoAxeViolations,
    query,
    queryAll,
    renderComponentFixture,
    text,
} from '@memberjunction/ng-test-utils';
import {
    AdaptHarborImportResultToPreview,
    type HarborImportResultPayload,
} from './harbor-import-preview.adapter';
import {
    HarborImportPreviewComponent,
    type HarborImportPreviewData,
} from './harbor-import-preview.component';

function buildValidPreview(): HarborImportPreviewData {
    return {
        TaskId: 'harbor-mj-sql-fls-017',
        Title: 'Billing FLS CSV Refactor',
        SourceFormat: 'directory',
        IsValid: true,
        TaskDigestSha256: `sha256:${'9f'.repeat(32)}`,
        ImageDigest: `ghcr.io/memberjunction/harbor-runner@sha256:${'a'.repeat(64)}`,
        HasPinnedImage: true,
        NetworkPolicy: 'none',
        TimeoutSec: 180,
        TotalBytes: 2048,
        FileCount: 3,
        Issues: [],
        Files: [
            {
                Path: 'task.toml',
                Role: 'manifest',
                ByteSize: 512,
                Sha256: `sha256:${'1'.repeat(64)}`,
                TextPreview: '[task]\nid = "harbor-mj-sql-fls-017"\n',
            },
            {
                Path: 'instruction.md',
                Role: 'instruction',
                ByteSize: 1024,
                Sha256: `sha256:${'2'.repeat(64)}`,
                TextPreview: '# Fix FLS projection\n',
            },
            {
                Path: 'reward.json',
                Role: 'reward',
                ByteSize: 512,
                Sha256: `sha256:${'3'.repeat(64)}`,
                TextPreview: '{"aggregate": 0.94, "passed": true}',
            },
        ],
        Reward: {
            Format: 'reward.json',
            Aggregate: 0.94,
            Passed: true,
            Subscores: { fls: 1.0, tests: 0.88 },
            Warnings: [],
        },
        TargetMapping: {
            Name: 'Harbor: Billing FLS CSV Refactor',
            Description: 'Billing FLS CSV Refactor',
            MaxExecutionTimeMS: 180_000,
            Tags: ['Harbor', 'FLS', 'SQL'],
            SchemaVersion: 1,
            TaskId: 'harbor-mj-sql-fls-017',
            TaskDigestSha256: `sha256:${'9f'.repeat(32)}`,
            ImageDigest: `ghcr.io/memberjunction/harbor-runner@sha256:${'a'.repeat(64)}`,
            TimeoutSec: 180,
        },
    };
}

describe('HarborImportPreviewComponent (DOM)', () => {
    it('renders empty state when Preview is null', () => {
        const fixture = renderComponentFixture(HarborImportPreviewComponent, {
            imports: [HarborImportPreviewComponent],
            inputs: { Preview: null },
        });
        expect(query(fixture, 'mj-empty-state')).not.toBeNull();
    });

    it('renders bundle metadata, taskDigestSha256, target mapping, reward summary, and confirms LEFT of cancel', () => {
        const preview = buildValidPreview();
        const fixture = renderComponentFixture(HarborImportPreviewComponent, {
            imports: [HarborImportPreviewComponent],
            inputs: { Preview: preview },
        });

        expect(text(fixture, '.hip-title')).toContain('Billing FLS CSV Refactor');
        expect(text(fixture, '.hip-task-id')).toContain('harbor-mj-sql-fls-017');
        expect(text(fixture, '.hip-digest')).toContain(preview.TaskDigestSha256!);
        expect(text(fixture, '.hip-badge--success')).toContain('Schema Valid');
        expect(text(fixture, '.hip-reward-score')).toBe('0.94');
        expect(text(fixture, '.hip-mapping-val')).toContain('Harbor: Billing FLS CSV Refactor');

        const footerButtons = Array.from(queryAll(fixture, '.hip-footer button')) as HTMLButtonElement[];
        expect(footerButtons.length).toBe(2);
        expect(footerButtons[0].textContent).toContain('Import Bundle');
        expect(footerButtons[1].textContent).toContain('Cancel');
        expect(footerButtons[0].disabled).toBe(false);
    });

    it('displays validation errors and warnings with role="alert" and disables Confirm', () => {
        const preview: HarborImportPreviewData = {
            ...buildValidPreview(),
            IsValid: false,
            TaskDigestSha256: null,
            HasPinnedImage: false,
            ImageDigest: 'ubuntu:latest',
            Issues: [
                {
                    Severity: 'error',
                    Code: 'PATH_TRAVERSAL',
                    Message: 'Path traversal segment is forbidden.',
                    Path: '../escape.txt',
                },
                {
                    Severity: 'warning',
                    Code: 'IMAGE_NOT_DIGEST_PINNED',
                    Message: 'Image is not pinned with @sha256.',
                    Path: 'task.toml',
                },
            ],
        };
        const fixture = renderComponentFixture(HarborImportPreviewComponent, {
            imports: [HarborImportPreviewComponent],
            inputs: { Preview: preview },
        });

        const alerts = queryAll(fixture, '[role="alert"]');
        expect(alerts.length).toBe(1);
        expect(alerts[0].textContent).toContain('PATH_TRAVERSAL');
        expect(queryAll(fixture, '.hip-issue--warning').length).toBe(1);
        const confirmBtn = query(fixture, '.hip-confirm-btn') as HTMLButtonElement | null;
        expect(confirmBtn?.disabled).toBe(true);
    });

    it('emits FileSelected, CopyDigest, ConfirmImport, and CancelImport events', () => {
        const preview = buildValidPreview();
        const fixture = renderComponentFixture(HarborImportPreviewComponent, {
            imports: [HarborImportPreviewComponent],
            inputs: { Preview: preview },
        });
        const comp = fixture.componentInstance;
        const onFile = vi.fn();
        const onCopy = vi.fn();
        const onConfirm = vi.fn();
        const onCancel = vi.fn();
        comp.FileSelected.subscribe(onFile);
        comp.CopyDigest.subscribe(onCopy);
        comp.ConfirmImport.subscribe(onConfirm);
        comp.CancelImport.subscribe(onCancel);

        click(fixture, '.hip-file-item:nth-child(2) .hip-file-btn');
        fixture.detectChanges();
        expect(onFile).toHaveBeenCalledWith('instruction.md');
        expect(text(fixture, '.hip-code-box')).toContain('Fix FLS projection');

        click(fixture, '.hip-digest-row button');
        expect(onCopy).toHaveBeenCalledWith(preview.TaskDigestSha256);

        click(fixture, '.hip-confirm-btn');
        expect(onConfirm).toHaveBeenCalledWith(preview);

        click(fixture, '.hip-cancel-btn');
        expect(onCancel).toHaveBeenCalledTimes(1);
    });

    it('passes axe accessibility checks in jsdom', async () => {
        const fixture = renderComponentFixture(HarborImportPreviewComponent, {
            imports: [HarborImportPreviewComponent],
            inputs: { Preview: buildValidPreview() },
        });
        await ExpectNoAxeViolations(fixture);
    });

    it('adapts serialized mj harbor import --json payloads into preview view models (F9)', () => {
        expect(AdaptHarborImportResultToPreview(null)).toBeNull();

        const payload: HarborImportResultPayload = {
            SourceFormat: 'tar.gz',
            Validation: {
                IsValid: true,
                TaskDigestSha256: `sha256:${'c'.repeat(64)}`,
                Manifest: {
                    Task: { Id: 'adapted-task', Title: 'Adapted Preview', TimeoutSec: 90 },
                    Sandbox: { Image: 'ubuntu:latest', NetworkPolicy: 'none' },
                },
                HasPinnedImage: false,
                TotalBytes: 120,
                FileCount: 2,
                Issues: [{ Severity: 'warning', Code: 'IMAGE_NOT_DIGEST_PINNED', Message: 'Unpinned image.' }],
                Files: [
                    { Path: 'task.toml', Role: 'manifest', ByteSize: 80, Sha256: `sha256:${'1'.repeat(64)}`, TextPreview: '[task]' },
                    { Path: 'instruction.md', Role: 'instruction', ByteSize: 40, Sha256: `sha256:${'2'.repeat(64)}`, TextPreview: '# Hi' },
                ],
                Reward: null,
            },
            Mapping: {
                Name: 'Harbor: Adapted Preview',
                Description: 'Adapted Preview (Harbor task adapted-task)',
                MaxExecutionTimeMS: 90_000,
                Tags: '["Harbor","Eval"]',
                Configuration: {
                    schemaVersion: 1,
                    harbor: {
                        taskId: 'adapted-task',
                        taskDigestSha256: `sha256:${'c'.repeat(64)}`,
                        timeoutSec: 90,
                    },
                },
            },
        };

        const adapted = AdaptHarborImportResultToPreview(payload);
        expect(adapted).not.toBeNull();
        expect(adapted?.ImageDigest).toBe('ubuntu:latest');
        expect(adapted?.HasPinnedImage).toBe(false);
        expect(adapted?.TargetMapping?.ImageDigest).toBeUndefined();
        expect(adapted?.TargetMapping?.Tags).toEqual(['Harbor', 'Eval']);

        const fixture = renderComponentFixture(HarborImportPreviewComponent, {
            imports: [HarborImportPreviewComponent],
            inputs: { Preview: adapted },
        });
        expect(text(fixture, '.hip-title')).toContain('Adapted Preview');
        expect(text(fixture, '.hip-image-row')).toContain('Unpinned');
    });
});
