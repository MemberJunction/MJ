import { describe, expect, it } from 'vitest';
import { FatalStageError, ExtractRequest } from '@memberjunction/content-pipeline-base';
import { XmlExtractor } from '../extractors/XmlExtractor.js';

function makeRequest(xml: string, options?: Record<string, unknown>, contentType?: string): ExtractRequest {
    return {
        Content: new TextEncoder().encode(xml),
        FileType: 'xml',
        URL: 'https://example.test/doc.xml',
        ContentType: contentType,
        Parameters: {},
        Options: options,
        Signal: new AbortController().signal,
        ReportProgress: () => {},
    };
}

describe('XmlExtractor', () => {
    const extractor = new XmlExtractor();

    it('extracts JATS <article> in DOM order with title, date, decorator, and DOI link', async () => {
        const jats = `<?xml version="1.0" encoding="UTF-8"?>
<article>
  <front>
    <journal-meta><journal-title-group><journal-title>Journal of Testing &amp; Verification</journal-title></journal-title-group></journal-meta>
    <article-meta>
      <article-id pub-id-type="doi">10.1234/jtv.2025.42</article-id>
      <article-id pub-id-type="pmid">98765432</article-id>
      <title-group>
        <article-title>Deterministic Pipelines</article-title>
        <subtitle>A Case Study</subtitle>
      </title-group>
      <contrib-group>
        <contrib contrib-type="author"><name><surname>Ada</surname><given-names>Lovelace</given-names></name></contrib>
        <contrib contrib-type="author"><name><surname>Grace</surname><given-names>Hopper</given-names></name></contrib>
      </contrib-group>
      <pub-date pub-type="epub"><year>2025</year><month>06</month><day>15</day></pub-date>
      <volume>12</volume><issue>3</issue><fpage>101</fpage><lpage>115</lpage>
      <abstract><p>Short abstract summary with bare & ampersand.</p></abstract>
      <kwd-group><kwd>pipelines</kwd><kwd>indexing</kwd></kwd-group>
    </article-meta>
  </front>
  <body>
    <sec>
      <title>Introduction</title>
      <p>First paragraph in order.</p>
      <list>
        <list-item><p>Bullet one</p></list-item>
        <list-item><p>Bullet two</p></list-item>
      </list>
      <table-wrap>
        <label>Table 1</label>
        <caption><p>Metrics</p></caption>
        <table><tr><th>Stage</th><th>Time</th></tr><tr><td>Extract</td><td>12ms</td></tr></table>
      </table-wrap>
    </sec>
  </body>
</article>`;

        const res = await extractor.Extract(
            makeRequest(jats, { LinkTemplate: 'https://journal.example/article/{doi}', LinkColumn: 'DisplayLink' }),
        );
        expect(res.Blocks).toHaveLength(1);
        const block = res.Blocks[0];
        expect(block.Title).toBe('Deterministic Pipelines: A Case Study');
        expect(block.Text).toContain('Short abstract summary with bare & ampersand.');
        expect(block.Text).toContain('### Introduction');
        expect(block.Text.indexOf('First paragraph in order.')).toBeLessThan(block.Text.indexOf('- Bullet one'));
        expect(block.Text).toContain('Table 1: Metrics');
        expect(block.Text).toContain('Extract | 12ms');
        expect(block.Columns).toEqual({ DisplayLink: 'https://journal.example/article/10.1234/jtv.2025.42' });

        const dateField = block.Fields?.find((f) => f.Field === 'Date');
        expect(dateField?.Value).toEqual(new Date(Date.UTC(2025, 5, 15)));
        const decoratorField = block.Fields?.find((f) => f.Field === 'Decorator');
        expect(String(decoratorField?.Value)).toContain('Journal of Testing & Verification');
        expect(String(decoratorField?.Value)).toContain('12(3)');
        expect(String(decoratorField?.Value)).toContain('DOI: 10.1234/jtv.2025.42');
    });

    it('extracts NISO BITS <book-part-wrapper> chapters', async () => {
        const bits = `<?xml version="1.0" encoding="UTF-8"?>
<book-part-wrapper>
  <book-meta>
    <book-title-group><book-title>Clinical Reference Handbook</book-title></book-title-group>
    <pub-date><year>2024</year><month>02</month></pub-date>
  </book-meta>
  <book-part book-part-type="chapter">
    <book-part-meta>
      <book-part-id pub-id-type="doi">10.5555/crh.ch4</book-part-id>
      <title-group><title>Chapter 4: Diagnostics</title></title-group>
      <abstract><p>Overview of diagnostic criteria.</p></abstract>
    </book-part-meta>
    <body>
      <sec><title>Clinical Presentation</title><p>Patients commonly present early.</p></sec>
    </body>
  </book-part>
</book-part-wrapper>`;

        const res = await extractor.Extract(makeRequest(bits));
        expect(res.Blocks).toHaveLength(1);
        expect(res.Blocks[0].Title).toBe('Chapter 4: Diagnostics');
        expect(res.Blocks[0].Text).toContain('Overview of diagnostic criteria.');
        expect(res.Blocks[0].Text).toContain('Patients commonly present early.');
        const decorator = res.Blocks[0].Fields?.find((f) => f.Field === 'Decorator')?.Value;
        expect(String(decorator)).toContain('Clinical Reference Handbook');
    });

    it('falls back cleanly for generic XML documents', async () => {
        const generic = `<policy><title>Refund Policy</title><p>Full refunds within 30 days.</p></policy>`;
        const res = await extractor.Extract(makeRequest(generic));
        expect(res.Blocks).toHaveLength(1);
        expect(res.Blocks[0].Title).toBe('Refund Policy');
        expect(res.Blocks[0].Text).toContain('Full refunds within 30 days.');
    });

    it('throws FatalStageError on truncated XML missing its closing root tag', async () => {
        const truncated = `<?xml version="1.0"?><article><body><p>Cut off mid-stream`;
        await expect(extractor.Extract(makeRequest(truncated))).rejects.toBeInstanceOf(FatalStageError);
    });

    it('preserves CDATA ampersands, uses MJ 1..10 confidence scale, and supports protected dialect/decorator overrides', async () => {
        const xmlWithCdata = `<policy><title>Terms</title>Intro <![CDATA[A & B remain literal]]><p>Details</p></policy>`;
        const res = await extractor.Extract(makeRequest(xmlWithCdata));
        expect(res.Blocks[0].Text).toContain('A & B remain literal');
        expect(res.Blocks[0].Text).toContain('Intro');
        expect(res.Blocks[0].TitleConfidence).toBe(6);

        class CustomXmlExtractor extends XmlExtractor {
            protected override FormatDecorator(meta: { Title?: string }) {
                return `CUSTOM:${meta.Title ?? 'untitled'}`;
            }
        }
        const customRes = await new CustomXmlExtractor().Extract(makeRequest(xmlWithCdata));
        expect(customRes.Blocks[0].Fields?.find((f) => f.Field === 'Decorator')?.Value).toBe('CUSTOM:Terms');
    });

    it('rejects missing LinkTemplate placeholders and preserves valid trailing-slash URLs', async () => {
        const jatsNoDoi = `<article>
  <front><article-meta>
    <article-id pub-id-type="pmid">123456</article-id>
    <title-group><article-title>PMID Only</article-title></title-group>
  </article-meta></front>
  <body><p>Body text.</p></body>
</article>`;

        // Missing {doi} placeholder must NOT emit a broken URL like "https://journal.example/article/"
        const missingRes = await extractor.Extract(
            makeRequest(jatsNoDoi, { LinkTemplate: 'https://journal.example/article/{doi}', LinkColumn: 'DisplayLink' }),
        );
        expect(missingRes.Blocks[0].Columns).toBeUndefined();

        // Valid trailing-slash template with present {pmid} must be preserved
        const trailingRes = await extractor.Extract(
            makeRequest(jatsNoDoi, { LinkTemplate: 'https://pubmed.ncbi.nlm.nih.gov/{pmid}/', LinkColumn: 'DisplayLink' }),
        );
        expect(trailingRes.Blocks[0].Columns).toEqual({ DisplayLink: 'https://pubmed.ncbi.nlm.nih.gov/123456/' });
    });

    it('supports namespace-prefixed JATS, <string-name> authors, <back><app-group> appendices, and rejects unclosed prolog/DOCTYPE', async () => {
        const nsJats = `<?xml version="1.0" encoding="UTF-8"?>
<jats:article xmlns:jats="http://jats.nlm.nih.gov">
  <jats:front>
    <jats:article-meta>
      <jats:title-group><jats:article-title>Namespaced Study</jats:article-title></jats:title-group>
      <jats:contrib-group>
        <jats:contrib contrib-type="author"><jats:string-name>Dr. Jane Doe</jats:string-name></jats:contrib>
      </jats:contrib-group>
    </jats:article-meta>
  </jats:front>
  <jats:body><jats:sec><jats:title>Methods</jats:title><jats:p>Sample text.</jats:p></jats:sec></jats:body>
  <jats:back>
    <jats:app-group>
      <jats:app><jats:title>Appendix A</jats:title><jats:p>Supplemental table notes.</jats:p></jats:app>
    </jats:app-group>
  </jats:back>
</jats:article>`;

        const res = await extractor.Extract(makeRequest(nsJats));
        expect(res.Blocks[0].Title).toBe('Namespaced Study');
        expect(res.Blocks[0].Text).toContain('### Methods');
        expect(res.Blocks[0].Text).toContain('### Appendix A');
        expect(res.Blocks[0].Text).toContain('Supplemental table notes.');
        const decorator = String(res.Blocks[0].Fields?.find((f) => f.Field === 'Decorator')?.Value ?? '');
        expect(decorator).toContain('Dr. Jane Doe');

        // Unclosed prolog, comment, or DOCTYPE must throw FatalStageError
        await expect(extractor.Extract(makeRequest('<?xml version="1.0"'))).rejects.toBeInstanceOf(FatalStageError);
        await expect(extractor.Extract(makeRequest('<!-- unterminated comment'))).rejects.toBeInstanceOf(FatalStageError);
        await expect(extractor.Extract(makeRequest('<!DOCTYPE article [ <!ELEMENT a EMPTY>'))).rejects.toBeInstanceOf(FatalStageError);
    });
});
