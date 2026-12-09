import { describe, expect, it } from 'vitest';
import { IsHexColor, ParseFontAwesomeClass } from '../custom/MessagingBots/agent-icon-rules';

describe('ParseFontAwesomeClass', () => {
    it('reads the style and the name', () => {
        expect(ParseFontAwesomeClass('fa-solid fa-hammer')).toEqual({ Style: 'solid', Names: ['hammer'] });
        expect(ParseFontAwesomeClass('fa-regular fa-comment')).toEqual({ Style: 'regular', Names: ['comment'] });
        expect(ParseFontAwesomeClass('fab fa-github')).toEqual({ Style: 'brands', Names: ['github'] });
    });

    it('uses solid when no style is given or the style is Pro-only', () => {
        expect(ParseFontAwesomeClass('fa-database')).toEqual({ Style: 'solid', Names: ['database'] });
        expect(ParseFontAwesomeClass('fa-light fa-brain')).toEqual({ Style: 'solid', Names: ['brain'] });
        expect(ParseFontAwesomeClass('fa-duotone fa-brain')).toEqual({ Style: 'solid', Names: ['brain'] });
    });

    it('ignores size and animation words', () => {
        expect(ParseFontAwesomeClass('fa-solid fa-fw fa-lg fa-spin fa-gear')).toEqual({ Style: 'solid', Names: ['gear'] });
    });

    it('returns null for a custom class or an empty value', () => {
        expect(ParseFontAwesomeClass('mj-icon-betty')).toBeNull();
        expect(ParseFontAwesomeClass('')).toBeNull();
        expect(ParseFontAwesomeClass(null)).toBeNull();
    });

    it('refuses names that are not plain icon names', () => {
        expect(ParseFontAwesomeClass('fa-solid fa-../../etc')).toBeNull();
    });

    it('does not read Object.prototype names as a style', () => {
        expect(ParseFontAwesomeClass('constructor fa-robot')).toEqual({ Style: 'solid', Names: ['robot'] });
        expect(ParseFontAwesomeClass('fa-regular toString fa-star')).toEqual({ Style: 'regular', Names: ['star'] });
        expect(ParseFontAwesomeClass('fa-solid fa-constructor')).toEqual({ Style: 'solid', Names: ['constructor'] });
    });
});

describe('IsHexColor', () => {
    it('accepts #RRGGBB and refuses other values', () => {
        expect(IsHexColor('#0076b6')).toBe(true);
        expect(IsHexColor(' #0076B6 ')).toBe(true);
        expect(IsHexColor('#07b')).toBe(false);
        expect(IsHexColor('blue')).toBe(false);
        expect(IsHexColor(null)).toBe(false);
    });
});
