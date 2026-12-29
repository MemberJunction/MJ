import type { IPageSpec } from '../types.js';

/** A spec that uses every one of the 13 core blocks (canonical names and aliases mixed). */
export function BuildAllBlocksSpec(): IPageSpec {
    return {
        SchemaVersion: 1,
        Layout: 'landing',
        Blocks: [
            { ID: 'nav', Type: 'NavBar', Props: { BrandName: 'Harbor Society', Links: [{ Label: 'Events', Href: '/pages/events' }, { Label: 'Docs', Href: 'https://docs.example.org', External: true }], CtaLabel: 'Join', CtaHref: '/join' } },
            { ID: 'hero', Type: 'HeroBanner', Props: { Eyebrow: 'Annual Summit', Headline: 'Build the future together', Subheadline: 'Three days of talks.', CtaLabel: 'Register', CtaHref: '/register', ImageURL: 'https://cdn.example.org/hero.png', ImageAlt: 'Stage' } },
            { ID: 'feature', Type: 'split-feature', Props: { Headline: 'Why attend', Body: 'Learn from peers.', Bullets: ['Workshops', 'Networking'], ImagePosition: 'left', ImageURL: '/img/feature.webp', ImageAlt: 'Workshop' } },
            { ID: 'stats', Type: 'stats', Props: { Headline: 'By the numbers', Items: [{ Value: '1,200', Label: 'Attendees' }, { Value: '85', Label: 'Sessions', Description: 'Across 6 tracks' }] } },
            { ID: 'about', Type: 'RichText', Props: { Heading: 'About', Markdown: '## Program\n\n**Bold** move with *style* and `code`.\n\n1. One\n2. Two' } },
            { ID: 'faq', Type: 'FAQList', Props: { Headline: 'FAQ', Items: [{ Question: 'Is there parking?', Answer: 'Yes, **free** parking.' }] } },
            { ID: 'cta', Type: 'CallToAction', Props: { Headline: 'Ready?', ButtonLabel: 'Get tickets', ButtonHref: '/tickets', Tone: 'accent' } },
            { ID: 'form', Type: 'FormEmbed', Props: { Headline: 'Stay in touch', FormKey: 'pk_live_form1', Src: 'https://islands.example.org/form.js' } },
            { ID: 'checkout', Type: 'CheckoutEmbed', Props: { CheckoutKey: 'pk_live_checkout1', Src: 'https://evil.example.net/steal.js' } },
            { ID: 'widget', Type: 'WidgetEmbed', Props: { WidgetKey: 'pk_live_widget1' } },
            { ID: 'custom', Type: 'CustomIsland', Props: { Component: 'x-countdown', Src: '/islands/countdown.js', Height: 240, Config: { Target: '2027-05-01' } } },
            { ID: 'library', Type: 'LibraryArtifact', Props: { ArtifactID: '80274359-cc39-4728-ab90-455732579507', VersionID: '467f6d38-d31f-499a-8792-b2e748374833', Audience: 'Public' } },
            { ID: 'footer', Type: 'SiteFooter', Props: { Text: 'See you there', LegalName: 'Harbor Society Inc.', Links: [{ Label: 'Privacy', Href: '/privacy' }] } },
        ],
        VariantOverrides: {
            B: { Title: 'Variant B title', MetaDescription: 'Variant B description', BlockPropOverrides: { hero: { Headline: 'Treatment headline wins' } }, HiddenBlockIDs: ['stats'] },
            C: { ReplaceBlocks: [{ ID: 'c-hero', Type: 'hero', Props: { Headline: 'Completely new layout' } }] },
        },
        ThemeTokenOverrides: { '--mj-page-radius': '12px' },
        StructuredData: [{ '@context': 'https://schema.org', '@type': 'Event', name: 'Summit </script><script>alert(1)</script>' }],
    };
}
