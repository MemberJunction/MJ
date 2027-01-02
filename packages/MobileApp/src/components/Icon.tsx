/**
 * Hand-rolled SVG icon set (Feather-style line icons) drawn with
 * `react-native-svg`. Keeping the glyphs inline avoids pulling in an icon-font
 * dependency and lets every icon share one consistent 24x24 stroke grid.
 * Consume via the {@link Icons} map, e.g. `<Icons.Send size={20} />`.
 */
import Svg, { Circle, Path, Polyline, Rect } from 'react-native-svg';
import type { ColorValue } from 'react-native';

/** Shared props accepted by every icon in {@link Icons}. */
type IconProps = {
    /** Width and height of the square icon in px. Default 22. */
    size?: number;
    /** Stroke (or fill, for solid icons) color. Default near-black `#0d0d10`. */
    color?: ColorValue;
    /** Stroke thickness for outline icons. Default 2. */
    strokeWidth?: number;
};

/**
 * Internal wrapper that renders a stroked 24x24 SVG canvas with rounded caps/joins.
 * Icon definitions pass their `<Path>`/`<Circle>`/etc. children into it so they
 * don't each repeat the `<Svg>` boilerplate.
 */
const D = (props: IconProps & { children: React.ReactNode }) => {
    const { size = 22, color = '#0d0d10', children } = props;
    return (
        <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color as string} strokeWidth={(props.strokeWidth ?? 2) as number} strokeLinecap="round" strokeLinejoin="round">
            {children}
        </Svg>
    );
};

/**
 * Named icon components used across the app's chrome (nav, composer, list rows).
 * Most are outline icons; `Pin` and `Star` are solid (filled) variants that use
 * `color` as their fill rather than stroke.
 */
export const Icons = {
    Robot: (p: IconProps) => (
        <D {...p}>
            <Rect x={3} y={6} width={18} height={15} rx={4} />
            <Path d="M12 6V2H9M8 11v2m8-2v2m-6 4h4" />
        </D>
    ),
    Menu: (p: IconProps) => (<D {...p}><Path d="M3 6h18M3 12h18M3 18h18" /></D>),
    Plus: (p: IconProps) => (<D {...p}><Path d="M12 5v14M5 12h14" /></D>),
    Search: (p: IconProps) => (<D {...p}><Circle cx={11} cy={11} r={7} /><Path d="M21 21l-4-4" /></D>),
    ChevronLeft: (p: IconProps) => (<D {...p}><Polyline points="15 6 9 12 15 18" /></D>),
    Edit: (p: IconProps) => (<D {...p}><Path d="M11 4H4a2 2 0 00-2 2v14a2 2 0 002 2h14a2 2 0 002-2v-7" /><Path d="M18.5 2.5a2.12 2.12 0 013 3L12 15l-4 1 1-4 9.5-9.5z" /></D>),
    ChevronRight: (p: IconProps) => (<D {...p}><Polyline points="9 6 15 12 9 18" /></D>),
    ChevronUp: (p: IconProps) => (<D {...p}><Polyline points="6 15 12 9 18 15" /></D>),
    /** `@` — the mention trigger. Distinct from {@link Send}, which the mention button wrongly shared. */
    AtSign: (p: IconProps) => (<D {...p}><Circle cx="12" cy="12" r="4" /><Path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-3.92 7.94" /></D>),
    ChevronDown: (p: IconProps) => (<D {...p}><Polyline points="6 9 12 15 18 9" /></D>),
    /** Home — the Home tab. */
    Home: (p: IconProps) => (<D {...p}><Path d="M3 10.5L12 3l9 7.5" /><Path d="M5 9.5V20a1 1 0 0 0 1 1h4v-6h4v6h4a1 1 0 0 0 1-1V9.5" /></D>),
    /** Speech bubble — the Chats tab. */
    MessageSquare: (p: IconProps) => (<D {...p}><Path d="M21 11.5a8.4 8.4 0 0 1-9 8.4 9 9 0 0 1-3.9-.9L3 21l1.9-4.1A8.4 8.4 0 0 1 4 12.5a8.4 8.4 0 0 1 8.5-8.4h.5a8.4 8.4 0 0 1 8 8.4z" /></D>),
    /** Four-square grid — the Apps tab. */
    Grid: (p: IconProps) => (<D {...p}><Rect x={3} y={3} width={7} height={7} rx={1.5} /><Rect x={14} y={3} width={7} height={7} rx={1.5} /><Rect x={3} y={14} width={7} height={7} rx={1.5} /><Rect x={14} y={14} width={7} height={7} rx={1.5} /></D>),
    /** Person — the You tab. */
    User: (p: IconProps) => (<D {...p}><Circle cx={12} cy={8} r={4} /><Path d="M4 21a8 8 0 0 1 16 0" /></D>),
    /** Broadcast tower — the realtime-session card, matching the web's `fa-tower-broadcast`. */
    Broadcast: (p: IconProps) => (<D {...p}><Circle cx={12} cy={9} r={2} /><Path d="M12 11v10" /><Path d="M8.5 5.5a5 5 0 0 0 0 7M15.5 5.5a5 5 0 0 1 0 7" /><Path d="M5.5 2.5a9 9 0 0 0 0 13M18.5 2.5a9 9 0 0 1 0 13" /></D>),
    Mic: (p: IconProps) => (<D {...p}><Path d="M12 1a3 3 0 00-3 3v8a3 3 0 006 0V4a3 3 0 00-3-3z" /><Path d="M19 10v2a7 7 0 01-14 0v-2M12 19v4M8 23h8" /></D>),
    MicOff: (p: IconProps) => (<D {...p}><Path d="M1 1l22 22M9 9v3a3 3 0 005.12 2.12M15 9.34V4a3 3 0 00-5.94-.6" /><Path d="M17 16.95A7 7 0 015 12v-2m14 0v2a7 7 0 01-.11 1.23M12 19v4M8 23h8" /></D>),
    Volume2: (p: IconProps) => (<D {...p}><Path d="M11 5L6 9H2v6h4l5 4V5z" /><Path d="M15.54 8.46a5 5 0 010 7.07M19.07 4.93a10 10 0 010 14.14" /></D>),
    VolumeX: (p: IconProps) => (<D {...p}><Path d="M11 5L6 9H2v6h4l5 4V5z" /><Path d="M23 9l-6 6M17 9l6 6" /></D>),
    Phone: (p: IconProps) => (<D {...p}><Path d="M22 16.92v3a2 2 0 01-2.18 2 19.79 19.79 0 01-8.63-3.07 19.5 19.5 0 01-6-6 19.79 19.79 0 01-3.07-8.67A2 2 0 014.11 2h3a2 2 0 012 1.72 12.84 12.84 0 00.7 2.81 2 2 0 01-.45 2.11L8.09 9.91a16 16 0 006 6l1.27-1.27a2 2 0 012.11-.45 12.84 12.84 0 002.81.7A2 2 0 0122 16.92z" /></D>),
    Video: (p: IconProps) => (<D {...p}><Path d="M23 7l-7 5 7 5V7z" /><Rect x={1} y={5} width={15} height={14} rx={2} /></D>),
    Users: (p: IconProps) => (<D {...p}><Path d="M17 21v-2a4 4 0 00-4-4H5a4 4 0 00-4 4v2" /><Circle cx={9} cy={7} r={4} /><Path d="M23 21v-2a4 4 0 00-3-3.87M16 3.13a4 4 0 010 7.75" /></D>),
    Send: (p: IconProps) => (<D {...p}><Path d="M22 2L11 13" /><Path d="M22 2l-7 20-4-9-9-4 20-7z" /></D>),
    Pin: (p: IconProps) => {
        const { size = 22, color = '#0d0d10' } = p;
        return (
            <Svg width={size} height={size} viewBox="0 0 24 24" fill={color as string}>
                <Path d="M16 2H8L4 6v16l8-4 8 4V6l-4-4z" />
            </Svg>
        );
    },
    Star: (p: IconProps) => {
        const { size = 22, color = '#d4a25e' } = p;
        return (
            <Svg width={size} height={size} viewBox="0 0 24 24" fill={color as string}>
                <Path d="M12 2l3 6 7 1-5 5 1 7-6-3-6 3 1-7-5-5 7-1z" />
            </Svg>
        );
    },
    Database: (p: IconProps) => (<D {...p}><Rect x={3} y={3} width={18} height={18} rx={2} /><Path d="M3 9h18M3 15h18M9 3v18M15 3v18" /></D>),
    Sliders: (p: IconProps) => (<D {...p}><Path d="M3 6h18M6 12h12M10 18h4" /></D>),
    Paperclip: (p: IconProps) => (<D {...p}><Path d="M21.44 11.05l-9.19 9.19a6 6 0 01-8.49-8.49l9.19-9.19a4 4 0 015.66 5.66l-9.2 9.19a2 2 0 01-2.83-2.83l8.49-8.48" /></D>),
    Camera: (p: IconProps) => (<D {...p}><Path d="M23 19a2 2 0 01-2 2H3a2 2 0 01-2-2V8a2 2 0 012-2h4l2-3h6l2 3h4a2 2 0 012 2z" /><Circle cx={12} cy={13} r={4} /></D>),
    VideoOff: (p: IconProps) => (<D {...p}><Path d="M16 16v1a2 2 0 01-2 2H3a2 2 0 01-2-2V7a2 2 0 012-2h2m5.66 0H14a2 2 0 012 2v3.34l1 1L23 7v10" /><Path d="M1 1l22 22" /></D>),
    Image: (p: IconProps) => (<D {...p}><Rect x={3} y={3} width={18} height={18} rx={2} /><Circle cx={8.5} cy={8.5} r={1.5} /><Path d="M21 15l-5-5L5 21" /></D>),
    FileText: (p: IconProps) => (<D {...p}><Path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z" /><Path d="M14 2v6h6M16 13H8M16 17H8M10 9H8" /></D>),
    X: (p: IconProps) => (<D {...p}><Path d="M18 6L6 18M6 6l12 12" /></D>),
    Sparkle: (p: IconProps) => (<D {...p}><Path d="M12 2l1.8 5.5L19 9l-5.2 1.5L12 16l-1.8-5.5L5 9l5.2-1.5z" /><Path d="M19 16l.9 2.7L22 19l-2.1.3L19 22l-.9-2.7L16 19l2.1-.3z" /></D>),
    ArrowUp: (p: IconProps) => (<D {...p}><Path d="M12 19V5" /><Polyline points="5 12 12 5 19 12" /></D>),
    ArrowUpCircle: (p: IconProps) => (<D {...p}><Circle cx={12} cy={12} r={10} /><Polyline points="16 12 12 8 8 12" /><Path d="M12 16V8" /></D>),
    /** Pause — two vertical bars for pausing live capture. */
    Pause: (p: IconProps) => (<D {...p}><Rect x={6} y={4} width={4} height={16} rx={1} /><Rect x={14} y={4} width={4} height={16} rx={1} /></D>),
    /** Play — right-pointing triangle for resuming capture. */
    Play: (p: IconProps) => (<D {...p}><Path d="M6 4l14 8-14 8V4z" /></D>),
    /** Square — stop indicator for ending live capture. */
    Square: (p: IconProps) => (<D {...p}><Rect x={5} y={5} width={14} height={14} rx={2} /></D>),
    /** Bookmark — quick-anchor ribbon for Notetaker moments. */
    Bookmark: (p: IconProps) => (<D {...p}><Path d="M19 21l-7-5-7 5V5a2 2 0 012-2h10a2 2 0 012 2z" /></D>),
    /** Check — completion check for action items and copy confirmation. */
    Check: (p: IconProps) => (<D {...p}><Polyline points="20 6 9 17 4 12" /></D>),
    /** Copy — duplicate/clipboard icon. */
    Copy: (p: IconProps) => (<D {...p}><Rect x={9} y={9} width={13} height={13} rx={2} /><Path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1" /></D>),
    /** Inbox — Unified Inbox tray glyph. */
    Inbox: (p: IconProps) => (<D {...p}><Polyline points="22 12 16 12 14 15 10 15 8 12 2 12" /><Path d="M5.45 5.11L2 12v6a2 2 0 002 2h16a2 2 0 002-2v-6l-3.45-6.89A2 2 0 0016.76 4H7.24a2 2 0 00-1.79 1.11z" /></D>),
    /** Calendar — Events agenda tab glyph. */
    Calendar: (p: IconProps) => (<D {...p}><Rect x={3} y={4} width={18} height={18} rx={2} /><Path d="M16 2v4M8 2v4M3 10h18" /></D>),
    /** QrCode — Events attendee badge QR glyph. */
    QrCode: (p: IconProps) => (<D {...p}><Rect x={3} y={3} width={7} height={7} rx={1} /><Rect x={14} y={3} width={7} height={7} rx={1} /><Rect x={3} y={14} width={7} height={7} rx={1} /><Path d="M14 14h3v3h-3zM18 18h3v3h-3zM14 20h2" /></D>),
    /** CheckCircle — Approvals and event check-in confirmation glyph. */
    CheckCircle: (p: IconProps) => (<D {...p}><Circle cx={12} cy={12} r={9} /><Polyline points="9 12 11.2 14.2 15.5 9.8" /></D>),
    /** ExternalLink — Continue on Desktop handoff glyph. */
    ExternalLink: (p: IconProps) => (<D {...p}><Path d="M18 13v6a2 2 0 01-2 2H5a2 2 0 01-2-2V8a2 2 0 012-2h6" /><Polyline points="15 3 21 3 21 9" /><Path d="M10 14L21 3" /></D>),
    /** Archive — 1-tap inbox archive action glyph. */
    Archive: (p: IconProps) => (<D {...p}><Rect x={2} y={3} width={20} height={5} rx={1} /><Path d="M4 8v11a2 2 0 002 2h12a2 2 0 002-2V8M10 12h4" /></D>),
    /** Trash — inbox delete action glyph. */
    Trash: (p: IconProps) => (<D {...p}><Path d="M3 6h18M8 6V4a1 1 0 011-1h6a1 1 0 011 1v2M19 6l-1 14a2 2 0 01-2 2H8a2 2 0 01-2-2L5 6M10 11v6M14 11v6" /></D>),
    /** Clock — 1-tap inbox snooze action glyph. */
    Clock: (p: IconProps) => (<D {...p}><Circle cx={12} cy={12} r={9} /><Polyline points="12 7 12 12 15.5 14" /></D>),
    /** Monitor — Desktop Explorer surface glyph. */
    Monitor: (p: IconProps) => (<D {...p}><Rect x={2} y={3} width={20} height={14} rx={2} /><Path d="M8 21h8M12 17v4" /></D>),
    /** Server — Tier 1 workspace server switcher glyph. */
    Server: (p: IconProps) => (<D {...p}><Rect x={2} y={3} width={20} height={7} rx={2} /><Rect x={2} y={14} width={20} height={7} rx={2} /><Path d="M6 6.5h.01M6 17.5h.01" /></D>),
    /** Shield — Security and privacy glyph. */
    Shield: (p: IconProps) => (<D {...p}><Path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" /></D>),
    /** MapPin — calendar event location glyph. */
    MapPin: (p: IconProps) => (<D {...p}><Path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0118 0z" /><Circle cx={12} cy={10} r={3} /></D>),
    /** AlertTriangle — calendar conflict / incomplete coverage warning glyph. */
    AlertTriangle: (p: IconProps) => (<D {...p}><Path d="M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z" /><Path d="M12 9v4M12 17h.01" /></D>),
    /** BookOpen — Library application and document reader glyph. */
    BookOpen: (p: IconProps) => (<D {...p}><Path d="M2 3h6a4 4 0 014 4v14a3 3 0 00-3-3H2z" /><Path d="M22 3h-6a4 4 0 00-4 4v14a3 3 0 013-3h7z" /></D>),
    /** Folder — Projects and collections folder glyph. */
    Folder: (p: IconProps) => (<D {...p}><Path d="M22 19a2 2 0 01-2 2H4a2 2 0 01-2-2V5a2 2 0 012-2h5l2 3h9a2 2 0 012 2z" /></D>),
    /** Layers — Collections and grouped artifacts glyph. */
    Layers: (p: IconProps) => (<D {...p}><Polyline points="12 2 2 7 12 12 22 7 12 2" /><Polyline points="2 17 12 22 22 17" /><Polyline points="2 12 12 17 22 12" /></D>),
    /** MoreHorizontal — compact overflow actions trigger glyph. */
    MoreHorizontal: (p: IconProps) => (<D {...p}><Circle cx={5} cy={12} r={1.5} /><Circle cx={12} cy={12} r={1.5} /><Circle cx={19} cy={12} r={1.5} /></D>),
    Settings: (p: IconProps) => (<D {...p}><Circle cx={12} cy={12} r={3} /><Path d="M19.4 15a1.65 1.65 0 00.33 1.82l.06.06a2 2 0 11-2.83 2.83l-.06-.06a1.65 1.65 0 00-1.82-.33 1.65 1.65 0 00-1 1.51V21a2 2 0 11-4 0v-.09a1.65 1.65 0 00-1-1.51 1.65 1.65 0 00-1.82.33l-.06.06a2 2 0 11-2.83-2.83l.06-.06a1.65 1.65 0 00.33-1.82 1.65 1.65 0 00-1.51-1H3a2 2 0 110-4h.09a1.65 1.65 0 001.51-1 1.65 1.65 0 00-.33-1.82l-.06-.06a2 2 0 112.83-2.83l.06.06a1.65 1.65 0 001.82.33H9a1.65 1.65 0 001-1.51V3a2 2 0 114 0v.09a1.65 1.65 0 001 1.51 1.65 1.65 0 001.82-.33l.06-.06a2 2 0 112.83 2.83l-.06.06a1.65 1.65 0 00-.33 1.82V9a1.65 1.65 0 001.51 1H21a2 2 0 110 4h-.09a1.65 1.65 0 00-1.51 1z" /></D>),
};
