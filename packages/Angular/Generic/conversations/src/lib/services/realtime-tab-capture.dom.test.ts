import { TestBed } from '@angular/core/testing';
import { firstValueFrom, of } from 'rxjs';
import { REALTIME_CAPTURE_SOURCE_IDS } from '@memberjunction/realtime-runtime';
import { BrowserRealtimeMediaHost } from './browser-realtime-media-host';
import { RealtimeSessionService } from './realtime-session.service';
import { BrowserTabControlHost, MJ_SHARED_SURFACE_CONTROL_HOST, RealtimeTabControlService } from './realtime-tab-control.service';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DisplayCapture, DisplayCaptureOptions } from '@memberjunction/ai-realtime-client/media';
import { IsCurrentTabTrack, RequestBrowserShare, TabControlRoot } from './realtime-tab-capture';

interface HandleConfig {
    handle: string;
    permittedOrigins: string[];
    exposeOrigin: boolean;
}

const cleared = { handle: '', permittedOrigins: [], exposeOrigin: false };

// Exercise the real display picker adapter and end notifications. Only the browser boundary is fake.
function installPicker() {
    const advertise = vi.fn<(config: HandleConfig) => void>();
    const makeTrack = () => Object.assign(new EventTarget(), {
        readyState: 'live',
        enabled: true,
        muted: false,
        label: 'MemberJunction',
        getSettings: () => ({ displaySurface: 'browser' }),
        getCaptureHandle: vi.fn<() => { handle: string; origin: string } | null>(),
        stop: vi.fn(),
    });
    const tracks: ReturnType<typeof makeTrack>[] = [];
    const pick = vi.fn(async () => {
        const track = makeTrack();
        tracks.push(track);
        const handle = advertise.mock.calls.at(-1)?.[0].handle ?? '';
        track.getCaptureHandle.mockReturnValue({ handle, origin: location.origin });
        return { getVideoTracks: () => [track], getTracks: () => [track] };
    });
    vi.stubGlobal('navigator', { mediaDevices: { getDisplayMedia: pick, setCaptureHandleConfig: advertise } });
    return { advertise, pick, tracks };
}

describe('Browser tab capture identity', () => {
    let picker: ReturnType<typeof installPicker>;
    const shares: DisplayCapture[] = [];

    async function share(options?: DisplayCaptureOptions): Promise<DisplayCapture> {
        const result = await RequestBrowserShare(options);
        if (result.Status !== 'started') throw new Error(`Unexpected share result: ${result.Status}`);
        shares.push(result.Capture);
        return result.Capture;
    }

    beforeEach(() => {
        document.body.innerHTML = '<main data-mj-tab-control-root></main>';
        picker = installPicker();
    });

    afterEach(() => {
        for (const capture of shares.splice(0)) capture.Stop();
        document.body.replaceChildren();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it.each(['default', 'tab'])('advertises a same-origin handle before the %s picker opens', async choice => {
        const capture = await share(choice === 'tab' ? { PreferredSurface: 'tab' } : undefined);
        expect(picker.advertise).toHaveBeenCalledBefore(picker.pick);
        expect(picker.advertise).toHaveBeenCalledWith({
            handle: expect.stringMatching(/.+/), permittedOrigins: [location.origin], exposeOrigin: true,
        });
        expect(picker.pick).toHaveBeenCalledWith(expect.objectContaining({
            video: { displaySurface: 'browser' }, preferCurrentTab: true,
            selfBrowserSurface: 'include', surfaceSwitching: 'exclude',
        }));
        expect(IsCurrentTabTrack(capture.Track)).toBe(true);
    });

    it('requires actual browser picker support to offer a share', () => {
        const host = new BrowserRealtimeMediaHost();
        expect(host.SupportsCapture('screen')).toBe(true);
        vi.stubGlobal('navigator', { mediaDevices: {} });
        expect(host.SupportsCapture('screen')).toBe(false);
    });

    it('rejects a programmatic checkbox click even while control is available for the current tab', async () => {
        const capture = await share();
        vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
        const session = {
            Active$: of(true),
            Captures$: of({ Camera: { Status: 'off' }, Screen: { Status: 'on', Surface: 'tab', Stream: capture.Stream } }),
            VideoSources$: of([{ SourceID: REALTIME_CAPTURE_SOURCE_IDS.screen, Active: true, Enabled: true, FramesSent: 1 }]),
            CurrentAgentSessionId: 'active-call',
            RegisterAppClientTools: vi.fn(),
            UnregisterAppClientTools: vi.fn(),
            SendContextNote: vi.fn(),
        };
        const host = new BrowserTabControlHost({
            NavigationSelector: '.navigation', CardSelector: '.card', CardTitleSelector: '.title',
        });
        TestBed.configureTestingModule({ providers: [
            RealtimeTabControlService,
            { provide: RealtimeSessionService, useValue: session },
            { provide: MJ_SHARED_SURFACE_CONTROL_HOST, useValue: host },
        ] });
        const service = TestBed.inject(RealtimeTabControlService);
        const available = { Available: true, Enabled: false };
        expect(await firstValueFrom(service.State$)).toMatchObject(available);
        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        document.body.append(checkbox);
        const attempt = vi.fn((event: Event) => service.SetEnabled(checkbox.checked, event));
        checkbox.addEventListener('click', attempt);
        checkbox.click();
        expect(attempt).toHaveBeenCalledWith(expect.objectContaining({ isTrusted: false, defaultPrevented: true }));
        expect(checkbox.checked).toBe(false);
        expect(await firstValueFrom(service.State$)).toMatchObject(available);
        expect(session.RegisterAppClientTools).not.toHaveBeenCalled();
        expect(session.SendContextNote).not.toHaveBeenCalled();
    });

    it('checks both identity fields on every action even when the title and surface are unchanged', async () => {
        const capture = await share();
        const read = picker.tracks[0].getCaptureHandle;
        const handle = picker.advertise.mock.calls[0][0].handle;
        expect(IsCurrentTabTrack(capture.Track)).toBe(true);
        read.mockReturnValue({ handle: 'another-tab', origin: location.origin });
        expect(IsCurrentTabTrack(capture.Track)).toBe(false);
        read.mockReturnValue({ handle, origin: 'https://different.example' });
        expect(IsCurrentTabTrack(capture.Track)).toBe(false);
        read.mockReturnValue(null);
        expect(IsCurrentTabTrack(capture.Track)).toBe(false);
        read.mockImplementation(() => { throw new Error('Capture no longer available'); });
        expect(IsCurrentTabTrack(capture.Track)).toBe(false);
    });

    it('rejects a disabled, muted or ended track even if the browser still reports its original handle', async () => {
        const capture = await share();
        const track = picker.tracks[0];
        track.enabled = false;
        expect(IsCurrentTabTrack(capture.Track)).toBe(false);
        track.enabled = true;
        track.muted = true;
        expect(IsCurrentTabTrack(capture.Track)).toBe(false);
        track.muted = false;
        track.readyState = 'ended';
        expect(IsCurrentTabTrack(capture.Track)).toBe(false);
    });

    it.each(['stop', 'ended'])('clears the advertised and local identity exactly once on %s', async end => {
        const capture = await share();
        if (end === 'stop') capture.Stop();
        else picker.tracks[0].dispatchEvent(new Event('ended'));
        expect(IsCurrentTabTrack(capture.Track)).toBe(false);
        capture.Stop();
        expect(picker.advertise).toHaveBeenCalledTimes(2);
        expect(picker.advertise).toHaveBeenLastCalledWith(cleared);
    });

    it('does not let a previous share ending clear the new identity', async () => {
        const first = await share();
        const second = await share();
        expect(IsCurrentTabTrack(first.Track)).toBe(false);
        first.Stop();
        expect(IsCurrentTabTrack(second.Track)).toBe(true);
        expect(picker.advertise).toHaveBeenCalledTimes(2);
    });

    it('withdraws the handle when the user cancels the picker', async () => {
        picker.pick.mockRejectedValueOnce(Object.assign(new Error('User cancelled'), { name: 'NotAllowedError' }));
        expect(await RequestBrowserShare()).toEqual({ Status: 'cancelled' });
        expect(picker.advertise).toHaveBeenLastCalledWith(cleared);
    });

    it.each(['missing', 'refused', 'no UUID'])('preserves ordinary sharing without identity support (%s)', async reason => {
        if (reason === 'missing') vi.stubGlobal('navigator', { mediaDevices: { getDisplayMedia: picker.pick } });
        if (reason === 'refused') picker.advertise.mockImplementation(() => { throw new Error('Unsupported'); });
        if (reason === 'no UUID') vi.stubGlobal('crypto', {});
        const capture = await share();
        expect(picker.pick).toHaveBeenCalledWith(expect.objectContaining({ selfBrowserSurface: 'exclude' }));
        expect(IsCurrentTabTrack(capture.Track)).toBe(false);
    });

    it('never advertises for window capture or an absent or ambiguous workspace', async () => {
        await share({ PreferredSurface: 'window' });
        document.body.append(document.body.firstElementChild!.cloneNode());
        expect(TabControlRoot()).toBeNull();
        await share();
        document.body.replaceChildren();
        expect(TabControlRoot()).toBeNull();
        await share();
        expect(picker.advertise).not.toHaveBeenCalled();
    });
});
