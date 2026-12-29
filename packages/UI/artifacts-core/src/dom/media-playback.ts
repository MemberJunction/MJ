import { NormalizeMediaPlayback } from '../common/embed-policy.js';
import type { PreparedMediaPlayback } from '../media/prepared-media-playback.js';

/** When a browser declines muted autoplay, leave the viewer a way to start playback. */
export function EnsureMediaPlaybackControls(player: HTMLMediaElement): void {
    if (player.autoplay && !player.controls && player.paused) {
        void player.play()?.catch(() => { player.controls = true; });
    }
}

/** Mount an already authorized source in a same-origin audience document. Never serialize its URL. */
export function MountPreparedMedia(host: HTMLElement, media: PreparedMediaPlayback): void {
    const doc = host.ownerDocument;
    const playback = NormalizeMediaPlayback(media.Playback);
    const label = media.AltText || media.Title || media.Kind;
    let element: HTMLImageElement | HTMLMediaElement;
    if (media.Kind === 'Image') {
        element = doc.createElement('img');
        element.alt = label;
    } else {
        const player = doc.createElement(media.Kind === 'Video' ? 'video' : 'audio');
        if (media.Kind === 'Video') player.setAttribute('playsinline', '');
        player.controls = playback.ShowControls;
        player.muted = player.autoplay = playback.AutoplayMuted;
        player.loop = playback.Loop;
        player.setAttribute('aria-label', label);
        player.addEventListener('canplay', () => EnsureMediaPlaybackControls(player), { once: true });
        element = player;
    }
    element.style.cssText = 'display:block;object-fit:contain;width:100%;max-height:100%;min-height:0;margin:auto';
    element.addEventListener('error', () => {
        if (element.parentElement !== host) return;
        PauseAndDetachMediaElements(host);
        host.textContent = 'Media unavailable or access denied.';
    }, { once: true });
    element.src = media.StreamUrl;
    host.replaceChildren(element);
}

/** Release media in an audience surface, including a player passed as the root.
 * Reloading without sources cancels in-flight requests. The caller owns the DOM nodes. */
export function DetachMediaPlayback(root: ParentNode): void {
    const players = Array.from(root.querySelectorAll<HTMLMediaElement>('video,audio'));
    if ('matches' in root && (root as Element).matches('video,audio')) players.unshift(root as HTMLMediaElement);
    for (const player of players) {
        player.pause();
        player.autoplay = false;
        try { player.currentTime = 0; } catch { /* A live or unloaded stream may not be seekable. */ }
        player.srcObject = null;
        player.removeAttribute('src');
        player.removeAttribute('poster');
        for (const source of player.querySelectorAll('source,track')) source.removeAttribute('src');
        player.load();
    }
}

/** Release all prepared media, including image requests and their transient URL attributes. */
export function PauseAndDetachMediaElements(root: ParentNode): void {
    DetachMediaPlayback(root);
    for (const image of root.querySelectorAll('img')) image.removeAttribute('src');
}
