import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MJRecordDigestWorkspace } from '../MJRecordDigestWorkspace.js';

describe('@memberjunction/record-digests-react', () => {
    it('mounts the shared L1 RecordDigestWorkspaceController cleanly in React 19', () => {
        render(<MJRecordDigestWorkspace />);
        const host = screen.getByTestId('mj-record-digest-workspace');
        expect(host.textContent).toContain('Claire Dubois');
        expect(host.textContent).toContain('Refresh Digest');
        expect(host.textContent).toContain('Record Processes Work Queue');
    });
});
