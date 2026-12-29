import {
    EscapeOfficeXml, ParseOfficeRelationshipsXml, ReadOfficeXmlAttr
} from './office-zip-util.js';

const hyperlink = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink';

/** Remap only links emitted by the native writer. A relationship ID is local to one slide part. */
export class PptxPatchLinks {
    private readonly targets = new Map<string, string>();
    private readonly existing = new Map<string, string>();
    private readonly ids = new Set<string>();
    private readonly added: string[] = [];
    private next = 1;

    public constructor(private readonly original: string, generated: string) {
        for (const rel of ParseOfficeRelationshipsXml(original)) {
            this.ids.add(rel.Id);
            if (rel.Type === hyperlink && rel.TargetMode === 'External') this.existing.set(rel.Target, rel.Id);
        }
        for (const rel of ParseOfficeRelationshipsXml(generated)) {
            if (rel.Type === hyperlink && rel.TargetMode === 'External') this.targets.set(rel.Id, rel.Target);
        }
    }

    /** Resolve destinations before comparing runs, including when the same rId now points elsewhere. */
    public Remap(xml: string): string {
        return xml.replace(/<a:hlinkClick\b[^>]*\/>/g, tag => {
            const url = this.targets.get(ReadOfficeXmlAttr(tag, 'r:id'));
            if (!url) throw new Error('The generated PowerPoint link has no external destination.');
            let id = this.existing.get(url);
            if (!id) {
                while (this.ids.has(`rId${this.next}`)) this.next++;
                id = `rId${this.next++}`;
                this.existing.set(url, id);
                this.added.push(`<Relationship Id="${id}" Type="${hyperlink}" Target="${EscapeOfficeXml(url)}" TargetMode="External"/>`);
            }
            return `<a:hlinkClick r:id="${EscapeOfficeXml(id)}"/>`;
        });
    }

    /** A relationship shared by another run, picture, or hover action remains live. */
    public Relationships(before: string, after: string): string {
        const removed = new Set(Array.from(before.matchAll(/<a:hlinkClick\b[^>]*>/g), ([tag]) => ReadOfficeXmlAttr(tag, 'r:id')));
        for (const match of after.matchAll(/\br:id=(?:"([^"]+)"|'([^']+)')/g)) removed.delete(match[1] ?? match[2]);
        const retained = this.original.replace(/<Relationship\b[^>]*(?:\/>|>\s*<\/Relationship>)/g, tag =>
            ReadOfficeXmlAttr(tag, 'Type') === hyperlink && removed.has(ReadOfficeXmlAttr(tag, 'Id')) ? '' : tag);
        return retained.replace('</Relationships>', () => this.added.join('') + '</Relationships>');
    }
}
