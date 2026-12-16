#!/usr/bin/env node
/**
 * Reproducible fetch-and-freeze script for the MJ #6995 main-content-extraction corpus.
 *
 * Usage:
 *   node plans/mj-6995-main-content-extraction/corpus/fetch-corpus.mjs --out=/tmp/mj-6995-corpus
 *   node plans/mj-6995-main-content-extraction/corpus/fetch-corpus.mjs --out=/tmp/mj-6995-corpus --only=news-bbc-article
 *   node plans/mj-6995-main-content-extraction/corpus/fetch-corpus.mjs --manifest-only --write-manifest
 *
 * Fetches curated public URLs via plain HTTP (no headless browser rendering), writes raw
 * UTF-8 HTML snapshots under <out>/pages/<category>/<id>.html, parses DOM landmark tags via
 * jsdom, and builds <out>/manifest.json with curated ground-truth content, boilerplate, and
 * metadata probes. Never overwrites the committed ./manifest.json unless --write-manifest is passed.
 */

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const harnessRequire = createRequire(new URL('../harness/package.json', import.meta.url));
const { JSDOM, VirtualConsole } = harnessRequire('jsdom');

const CORPUS_DIR = dirname(fileURLToPath(import.meta.url));
const MANIFEST_PATH = join(CORPUS_DIR, 'manifest.json');

const FETCH_TIMEOUT_MS = 15_000;
const MIN_HTML_BYTES = 1_500;
const CONCURRENCY = 6;

const BOT_INTERSTITIAL_PATTERNS = [
    /<title>\s*Just a moment\.\.\.\s*<\/title>/i,
    /<title>\s*One moment, please\s*<\/title>/i,
    /<title>\s*Attention Required!\s*\|\s*Cloudflare\s*<\/title>/i,
    /id="cf-challenge-running"/i,
    /Anubis Proof-of-Work/i,
];

/**
 * Curated 70-page corpus spanning association, news, documentation, forums, and product pages,
 * including both semantic (<main>/<article>) and non-semantic legacy HTML layouts, each paired
 * with verified must-keep content snippets, must-drop boilerplate snippets, and metadata.
 */
export const CORPUS_SOURCES = [
    // --- Association (14) ---
    {
        id: 'assoc-w3c-mission',
        category: 'association',
        url: 'https://www.w3.org/mission/',
        mustKeepPhrases: [
            'W3C brings together global stakeholders to develop open standards that enable a World Wide Web',
            'W3C Members have enshrined in the form of "W3C Statements" the following principles',
        ],
        boilerplatePhrases: [
            'Visit the W3C homepage',
            'Copyright © 2026 World Wide Web Consortium',
        ],
        expectedMetadata: {
            title: 'Our mission',
            author: null,
            publishedDate: null,
        },
    },
    {
        id: 'assoc-w3c-standards',
        category: 'association',
        url: 'https://www.w3.org/standards/about/',
        mustKeepPhrases: [
            'Web standards are the building blocks of the web',
            'These documents follow a process designed to promote consensus, fairness, public accountability, and quality',
        ],
        boilerplatePhrases: [
            'Visit the W3C homepage',
            'Copyright © 2026 World Wide Web Consortium',
        ],
        expectedMetadata: {
            title: 'About W3C web standards',
            author: null,
            publishedDate: null,
        },
    },
    {
        id: 'assoc-ietf-about',
        category: 'association',
        url: 'https://www.ietf.org/about/',
        mustKeepPhrases: [
            'The Internet Engineering Task Force (IETF), founded in 1986, is the premier standards development organization',
            'Liaisons are appointed by the Internet Architecture Board (IAB)',
        ],
        boilerplatePhrases: [
            'Skip to main content',
            'Donate to the IETF',
        ],
        expectedMetadata: {
            title: 'About',
            author: null,
            publishedDate: null,
        },
    },
    {
        id: 'assoc-ietf-rfc8259',
        category: 'association',
        url: 'https://datatracker.ietf.org/doc/html/rfc8259',
        mustKeepPhrases: [
            'JavaScript Object Notation (JSON) is a lightweight, text-based, language-independent data interchange format',
            'JSON defines a small set of formatting rules for the portable representation of structured data',
        ],
        boilerplatePhrases: [
            'HTMLization configuration',
            'Go to reference section',
        ],
        expectedMetadata: {
            title: 'The JavaScript Object Notation (JSON) Data Interchange Format',
            author: 'Tim Bray',
            publishedDate: 'December 2017',
        },
    },
    {
        id: 'assoc-apache-about',
        category: 'association',
        url: 'https://www.apache.org/foundation/',
        mustKeepPhrases: [
            'The Apache Software Foundation (ASF) exists to provide software for the public good',
            'We believe in the power of community over code, known as The Apache Way',
        ],
        boilerplatePhrases: [
            'Toggle navigation',
            'Copyright © 2026 The Apache Software Foundation',
        ],
        expectedMetadata: {
            title: 'Software for the Public Good',
            author: null,
            publishedDate: null,
        },
    },
    {
        id: 'assoc-apache-how-it-works',
        category: 'association',
        url: 'https://www.apache.org/foundation/how-it-works.html',
        mustKeepPhrases: [
            'The Apache Software Foundation (ASF) is a 501(c)3 non-profit public charity organization incorporated in the United States',
            'create an independent legal entity to which companies and individuals can donate resources',
        ],
        boilerplatePhrases: [
            'Toggle navigation',
            'Copyright © 2026 The Apache Software Foundation',
        ],
        expectedMetadata: {
            title: 'How the ASF works',
            author: null,
            publishedDate: null,
        },
    },
    {
        id: 'assoc-unicode-consortium',
        category: 'association',
        url: 'https://unicode.org/consortium/consort.html',
        mustKeepPhrases: [
            'The Unicode Consortium is a non-profit corporation devoted to developing, maintaining, and promoting software internationalization standards',
            'Members of the Consortium include major computer corporations, software producers, database vendors',
        ],
        boilerplatePhrases: [
            'Consortium Tech Site | Site Map | Search',
        ],
        expectedMetadata: {
            title: 'Unicode Consortium',
            author: null,
            publishedDate: null,
        },
    },
    {
        id: 'assoc-fsf-about',
        category: 'association',
        url: 'https://www.fsf.org/about/',
        mustKeepPhrases: [
            'The Free Software Foundation is working to secure freedom for computer users by promoting the development and use of free',
            'The FSF publishes the GNU General Public License (GNU GPL), the world\'s most popular free software license',
        ],
        boilerplatePhrases: [
            'Personal tools Log in Help! Members forum',
            'Skip sitemap or skip to licensing items',
        ],
        expectedMetadata: {
            title: 'Free software is a matter of liberty, not price',
            author: null,
            publishedDate: null,
        },
    },
    {
        id: 'assoc-isoc-about',
        category: 'association',
        url: 'https://www.internetsociety.org/about-internet-society/',
        mustKeepPhrases: [
            'Rooted in the origins of the Internet, we’re passionate about preserving the foundations on which it was built',
            'The Internet is a transformative force. But not everyone benefits from it equally. 2.2 billion people still lack connectivity',
        ],
        boilerplatePhrases: [
            'Skip to content',
            '© 2026 Internet Society | Privacy Notice | Terms of Use',
        ],
        expectedMetadata: {
            title: 'About the Internet Society - Internet Society',
            author: null,
            publishedDate: null,
        },
    },
    {
        id: 'assoc-eff-about',
        category: 'association',
        url: 'https://www.eff.org/about',
        mustKeepPhrases: [
            'The Electronic Frontier Foundation is the leading nonprofit organization defending civil liberties in the digital world',
            'EFF\'s mission is to ensure that technology supports freedom, justice, and innovation for all people of the world',
        ],
        boilerplatePhrases: [
            'Skip to main content',
            'Copyright (CC BY) Trademark Privacy Policy',
        ],
        expectedMetadata: {
            title: 'About EFF',
            author: null,
            publishedDate: '2007-07-10T13:03:42-07:00',
        },
    },
    {
        id: 'assoc-cncf-about',
        category: 'association',
        url: 'https://www.cncf.io/about/who-we-are/',
        mustKeepPhrases: [
            'The Cloud Native Computing Foundation (CNCF) hosts critical components of the global technology infrastructure',
            'Cloud native technologies empower organizations to build and run scalable applications in modern, dynamic environments',
        ],
        boilerplatePhrases: [
            'Skip to content Accessibility help',
            'Privacy Policy and Terms of Use',
        ],
        expectedMetadata: {
            title: 'Who We Are',
            author: null,
            publishedDate: null,
        },
    },
    {
        id: 'assoc-linuxfoundation',
        category: 'association',
        url: 'https://www.linuxfoundation.org/about',
        mustKeepPhrases: [
            'A proven and repeatable way to scale project communities via a comprehensive portfolio of support programs',
            'We aim to democratize code and scale adoption, for all projects',
        ],
        boilerplatePhrases: [
            'Sign In Search Join',
            'Privacy Policy | Trademark Usage | Cookie Settings',
        ],
        expectedMetadata: {
            title: 'About the Linux Foundation',
            author: null,
            publishedDate: null,
        },
    },
    {
        id: 'assoc-owasp-about',
        category: 'association',
        url: 'https://owasp.org/about/',
        mustKeepPhrases: [
            'The world\'s largest nonprofit foundation dedicated to improving software security through open-source collaboration',
            'The Open Worldwide Application Security Project (OWASP) is a 501(c)(3) nonprofit foundation that works to improve the security of software',
        ],
        boilerplatePhrases: [
            'Sign inDonate',
            '© 2026, OWASP Foundation Inc. All rights reserved.',
        ],
        expectedMetadata: {
            title: 'About OWASP | OWASP Foundation',
            author: 'OWASP Foundation',
            publishedDate: null,
        },
    },
    {
        id: 'assoc-debian-about',
        category: 'association',
        url: 'https://www.debian.org/intro/about',
        mustKeepPhrases: [
            'The Debian Project is an association of individuals who have made common cause to create a free operating system',
            'A large part of the basic tools that fill out the operating system come from the GNU project',
        ],
        boilerplatePhrases: [
            'Skip Quicknav Blog Micronews Planet Wiki',
            'Debian is a registered trademark of Software in the Public Interest, Inc.',
        ],
        expectedMetadata: {
            title: 'About Debian',
            author: null,
            publishedDate: null,
        },
    },

    // --- News (14) ---
    {
        id: 'news-bbc-article',
        category: 'news',
        url: 'https://www.bbc.com/news/articles/c3qj51gwwv2eo',
        mustKeepPhrases: [
            'Nvidia\'s Jensen Huang this week admitted and apologised for his "poor judgement about security" during his latest round of questioning',
            'Huang has repeatedly said he was unsure if and when he had security clearance',
        ],
        boilerplatePhrases: [
            'Watch LiveBritish Broadcasting Corporation',
            'Terms of UseSubscription TermsAbout the BBCPrivacy Policy',
        ],
        expectedMetadata: {
            title: 'Jensen Huang was unsure if he had security clearance. How is that possible?',
            author: null,
            publishedDate: '2026-12-11T21:49:15.707Z',
        },
    },
    {
        id: 'news-guardian-ai',
        category: 'news',
        url: 'https://www.theguardian.com/technology/2026/dec/11/ai-income-inequality-economy',
        mustKeepPhrases: [
            'The burst in income inequality that artificial intelligence is about to bestow on the economy will not look like the inequality we have come to know',
            'The Gini index, which measures inequality all along the income spectrum',
        ],
        boilerplatePhrases: [
            'Skip to main contentSkip to navigation',
            '© 2026 Guardian News & Media Limited or its affiliated companies',
        ],
        expectedMetadata: {
            title: 'AI is about to bestow income inequality we’ve never seen before',
            author: 'Eduardo Porter',
            publishedDate: '2026-12-11T11:00:04.000Z',
        },
    },
    {
        id: 'news-guardian-cyber',
        category: 'news',
        url: 'https://www.theguardian.com/technology/2026/dec/12/premier-inn-gumtree-jet2-cyber-attacks',
        mustKeepPhrases: [
            'A spate of data breaches has hit companies including Wizz Air, Jet2, Premier Inn and Gumtree',
            'The development comes hours after Ryanair said private customer data had been compromised on a third-party platform',
        ],
        boilerplatePhrases: [
            'Skip to main contentSkip to navigation',
            '© 2026 Guardian News & Media Limited or its affiliated companies',
        ],
        expectedMetadata: {
            title: 'Premier Inn, Gumtree and Jet2 among companies hit by latest cyber-attacks',
            author: 'Helena Horton',
            publishedDate: '2026-12-12T11:22:22.000Z',
        },
    },
    {
        id: 'news-ars-vmware',
        category: 'news',
        url: 'https://arstechnica.com/information-technology/2026/12/vmware-now-requires-entitlement-verified-logins-to-access-support-articles/',
        mustKeepPhrases: [
            'Broadcom is limiting access to VMware Knowledge Base (KB) articles, raising questions around user support',
            'For decades, VMware KB has served as a centralized repository of articles for teaching VMware users and IT professionals',
        ],
        boilerplatePhrases: [
            'Skip to content Ars Technica home',
            'The material on this site may not be reproduced, distributed, transmitted, cached or otherwise used',
        ],
        expectedMetadata: {
            title: 'VMware now requires “entitlement-verified logins” to access support articles',
            author: 'Scharon Harding',
            publishedDate: '2026-12-11T21:21:37+00:00',
        },
    },
    {
        id: 'news-ars-security',
        category: 'news',
        url: 'https://arstechnica.com/security/2026/12/critical-windows-vulnerability-is-under-mass-exploitation-by-dozens-of-adversaries/',
        mustKeepPhrases: [
            'A critical Windows vulnerability is under mass exploitation by dozens of distinct adversaries',
            'The vulnerability stems from a series of logic flaws that can be exploited to inject malicious Visual Basic code',
        ],
        boilerplatePhrases: [
            'Skip to content Ars Technica home',
            'The material on this site may not be reproduced, distributed, transmitted, cached or otherwise used',
        ],
        expectedMetadata: {
            title: 'Critical Windows vulnerability is under mass exploitation by a hacker free-for-all',
            author: 'Dan Goodin',
            publishedDate: '2026-12-10T21:02:53+00:00',
        },
    },
    {
        id: 'news-mit-ai',
        category: 'news',
        url: 'https://news.mit.edu/2026/ai-sensor-can-tell-when-someone-takes-an-antidepressant-1209',
        mustKeepPhrases: [
            'Antidepressants change how people sleep, including their patterns of brain activity and when they enter rapid eye movement',
            'The team tested the model on 62,606 nights of sleep from 20,552 people across six datasets',
        ],
        boilerplatePhrases: [
            'Subscribe to MIT News newsletter',
            'MIT Top Level Links:',
        ],
        expectedMetadata: {
            title: 'An AI sensor can tell from thin air when someone is taking an antidepressant',
            author: 'Rachel Gordon',
            publishedDate: '2026-12-09T16:25:00Z',
        },
    },
    {
        id: 'news-mit-dl',
        category: 'news',
        url: 'https://news.mit.edu/2026/designing-deep-learning-models-require-less-memory-power-when-deployed-1209',
        mustKeepPhrases: [
            'When creating deep-learning models, engineers are often forced to use certain model designs because they are easier to train',
            'The new training method could allow engineers to match the analytical performance of a massive deep-learning model',
        ],
        boilerplatePhrases: [
            'Subscribe to MIT News newsletter',
            'MIT Top Level Links:',
        ],
        expectedMetadata: {
            title: 'Designing deep-learning models that require less memory and power when deployed',
            author: 'Adam Zewe',
            publishedDate: '2026-12-09T05:00:00Z',
        },
    },
    {
        id: 'news-nasa-roman',
        category: 'news',
        url: 'https://www.nasa.gov/news-release/nasa-releases-first-images-from-nancy-grace-roman-space-telescope/',
        mustKeepPhrases: [
            'Seven new views from NASA’s Nancy Grace Roman Space Telescope showcase the power of rapidly surveying the universe',
            'This image of the Carina Nebula Complex contains more than a billion pixels at full resolution',
        ],
        boilerplatePhrases: [
            'Podcasts & AudioBlogsNewslettersSocial Media',
            'National Aeronautics and Space Administration',
        ],
        expectedMetadata: {
            title: 'NASA Releases First Images From Nancy Grace Roman Space Telescope',
            author: 'Jessica Taveau',
            publishedDate: 'Dec 07, 2026',
        },
    },
    {
        id: 'news-nasa-artemis',
        category: 'news',
        url: 'https://www.nasa.gov/news-release/kazakhstan-joins-artemis-accords-as-nasa-reaches-record-signing-year/',
        mustKeepPhrases: [
            'The Republic of Kazakhstan became the 79th signatory to the Artemis Accords Sunday, expanding the coalition of like-minded nations',
            'This signature brought the number of countries joining the Artemis Accords in 2026 to a record 20',
        ],
        boilerplatePhrases: [
            'Podcasts & AudioBlogsNewslettersSocial Media',
            'National Aeronautics and Space Administration',
        ],
        expectedMetadata: {
            title: 'Kazakhstan Joins Artemis Accords as NASA Reaches Record Signing Year',
            author: 'Elizabeth Shaw',
            publishedDate: 'Dec 13, 2026',
        },
    },
    {
        id: 'news-infoq-agents',
        category: 'news',
        url: 'https://www.infoq.com/news/2026/12/anthropic-agent-harnesses/',
        mustKeepPhrases: [
            'Anthropic has released "Unhobbling Agent Harnesses," a playbook by Lance Martin',
            'Anthropic reports that a 6,000-token budget for a 12-ticket shift, shown as a countdown, resolved only 41% of late-shift tickets',
        ],
        boilerplatePhrases: [
            'Facilitating the Spread of Knowledge and Innovation in Professional Software Development',
            'InfoQ.com and all content copyright © 2006-2026 C4Media Inc.',
        ],
        expectedMetadata: {
            title: 'Anthropic Urges Developers to Strip Outdated Structure from Agent Harnesses',
            author: 'Robert Krzaczyński',
            publishedDate: 'Dec 10, 2026',
        },
    },
    {
        id: 'news-infoq-cloudflare',
        category: 'news',
        url: 'https://www.infoq.com/news/2026/12/cloudflare-search-for-agents/',
        mustKeepPhrases: [
            'Cloudflare has introduced Search for Agents, a feature that indexes a website with its AI Search service',
            'To make the endpoint discoverable, Cloudflare injects agent: metadata into each page\'s HTML head',
        ],
        boilerplatePhrases: [
            'Facilitating the Spread of Knowledge and Innovation in Professional Software Development',
            'InfoQ.com and all content copyright © 2006-2026 C4Media Inc.',
        ],
        expectedMetadata: {
            title: 'Cloudflare Lets Websites Expose a Search Endpoint for AI Agents',
            author: 'Steef-Jan Wiggers',
            publishedDate: 'Dec 10, 2026',
        },
    },
    {
        id: 'news-techcrunch-ai',
        category: 'news',
        url: 'https://techcrunch.com/2026/12/13/researchers-found-that-video-games-like-tetris-can-hinder-ai-cyberattacks/',
        mustKeepPhrases: [
            'Researchers at security company Tracebit identified an unusual tool that could help combat the growing threat of AI-powered cyberattacks',
            'Averaged across different models and experiments, the games resulted in 21% fewer confirmed objectives completed',
        ],
        boilerplatePhrases: [
            'TechCrunch Desktop Logo TechCrunch Mobile Logo',
            '© 2026 TechCrunch Media LLC.',
        ],
        expectedMetadata: {
            title: 'Researchers found that video games like Tetris can hinder AI cyberattacks | TechCrunch',
            author: 'Anthony Ha',
            publishedDate: '2026-12-13T15:00:00+00:00',
        },
    },
    {
        id: 'news-wikimedia-diff',
        category: 'news',
        url: 'https://diff.wikimedia.org/2026/12/13/whose-knowledge-does-ai-reflect-wacana-brings-ai-literacy-and-open-knowledge-to-timor-leste/',
        mustKeepPhrases: [
            'These questions were at the heart of WACANA Dili, a national workshop organized by Wikimedians Timor-Leste',
            'The workshop forms part of WACANA (Widening AI Capacity Across Native and Indigenous ASEAN)',
        ],
        boilerplatePhrases: [
            'Skip to content Diff Categories',
            'This is Diff, a Wikimedia community blog.',
        ],
        expectedMetadata: {
            title: 'Whose knowledge does AI reflect? WACANA brings AI literacy and open knowledge to Timor-Leste',
            author: 'BJ Sinaga',
            publishedDate: '2026-12-13T09:00:00+00:00',
        },
    },
    {
        id: 'news-lwn-kernel',
        category: 'news',
        url: 'https://lwn.net/Articles/925371/',
        mustKeepPhrases: [
            'The "Earliest Eligible Virtual Deadline First" (EEVDF) scheduling algorithm is not new; it was described in this 1995 paper',
            'The calculation of lag is, thus, a key part of the EEVDF scheduler',
        ],
        boilerplatePhrases: [
            'LWN.net News from the source',
            'Log in / Subscribe / Register',
        ],
        expectedMetadata: {
            title: 'An EEVDF CPU scheduler for Linux',
            author: 'Jonathan Corbet',
            publishedDate: 'March 9, 2023',
        },
    },

    // --- Documentation (14) ---
    {
        id: 'docs-mdn-html',
        category: 'documentation',
        url: 'https://developer.mozilla.org/en-US/docs/Web/HTML',
        mustKeepPhrases: [
            'HTML (HyperText Markup Language) is the most basic building block of the Web. It defines the meaning and structure of web content',
            'HTML uses "markup" to annotate text, images, and other content for display in a Web browser',
        ],
        boilerplatePhrases: [
            'Skip to main content Skip to search',
            'MDN Your blueprint for a better internet.',
        ],
        expectedMetadata: {
            title: 'HTML: HyperText Markup Language',
            author: null,
            publishedDate: '2026-09-11T01:19:47.000Z',
        },
    },
    {
        id: 'docs-nodejs-events',
        category: 'documentation',
        url: 'https://nodejs.org/api/events.html',
        mustKeepPhrases: [
            'Much of the Node.js core API is built around an idiomatic asynchronous event-driven architecture',
            'All objects that emit events are instances of the EventEmitter class',
        ],
        boilerplatePhrases: [
            'Skip to content Node.js About this documentation',
            'Table of contents Events Passing arguments and this to listeners',
        ],
        expectedMetadata: {
            title: 'Events | Node.js v26.15.0 Documentation',
            author: null,
            publishedDate: null,
        },
    },
    {
        id: 'docs-ts-everyday-types',
        category: 'documentation',
        url: 'https://www.typescriptlang.org/docs/handbook/2/everyday-types.html',
        mustKeepPhrases: [
            'In this chapter, we’ll cover some of the most common types of values you’ll find in JavaScript code',
            'JavaScript has three very commonly used primitives: string, number, and boolean',
        ],
        boilerplatePhrases: [
            'Skip to main contentTypeScriptDownloadDocsHandbookCommunityPlaygroundTools',
            'CustomizeSite Colours:',
        ],
        expectedMetadata: {
            title: 'Documentation - Everyday Types',
            author: null,
            publishedDate: null,
        },
    },
    {
        id: 'docs-pg-select',
        category: 'documentation',
        url: 'https://www.postgresql.org/docs/current/sql-select.html',
        mustKeepPhrases: [
            'SELECT retrieves rows from zero or more tables',
            'All queries in the WITH list are computed. These effectively serve as temporary tables that can be referenced in the FROM list',
        ],
        boilerplatePhrases: [
            'Home About Download Documentation Community Developers Support Donate Your account',
            'Policies | Code of Conduct | About PostgreSQL | Contact Copyright © 1996-2026 The PostgreSQL Global Development Group',
        ],
        expectedMetadata: {
            title: 'SELECT',
            author: null,
            publishedDate: '2026-11-19T14:06:20.852311',
        },
    },
    {
        id: 'docs-pg-mvcc',
        category: 'documentation',
        url: 'https://www.postgresql.org/docs/current/mvcc-intro.html',
        mustKeepPhrases: [
            'The main advantage of using the MVCC model of concurrency control rather than locking is that in MVCC locks acquired for querying (reading) data do not conflict',
            'Table- and row-level locking facilities are also available in PostgreSQL for applications which don\'t generally need full transaction isolation',
        ],
        boilerplatePhrases: [
            'Home About Download Documentation Community Developers Support Donate Your account',
            'Policies | Code of Conduct | About PostgreSQL | Contact Copyright © 1996-2026 The PostgreSQL Global Development Group',
        ],
        expectedMetadata: {
            title: '13.1. Introduction',
            author: null,
            publishedDate: '2026-11-19T14:06:20.852311',
        },
    },
    {
        id: 'docs-sqlite-select',
        category: 'documentation',
        url: 'https://www.sqlite.org/lang_select.html',
        mustKeepPhrases: [
            'The SELECT statement is used to query the database. The result of a SELECT is zero or more rows of data',
            'The SELECT statement is the most complicated command in the SQL language',
        ],
        boilerplatePhrases: [
            'Home Menu About Documentation Download License Support Purchase Search',
            'Small. Fast. Reliable.Choose any three.',
        ],
        expectedMetadata: {
            title: 'SELECT',
            author: null,
            publishedDate: '2026-12-05 16:54:29Z',
        },
    },
    {
        id: 'docs-sqlite-wal',
        category: 'documentation',
        url: 'https://www.sqlite.org/wal.html',
        mustKeepPhrases: [
            'The default method by which SQLite implements atomic commit and rollback is a rollback journal',
            'Writers merely append new content to the end of the WAL file',
        ],
        boilerplatePhrases: [
            'Home Menu About Documentation Download License Support Purchase Search',
            'Small. Fast. Reliable.Choose any three.',
        ],
        expectedMetadata: {
            title: 'Write-Ahead Logging',
            author: null,
            publishedDate: '2026-08-25 19:42:39Z',
        },
    },
    {
        id: 'docs-python-json',
        category: 'documentation',
        url: 'https://docs.python.org/3/library/json.html',
        mustKeepPhrases: [
            'JSON (JavaScript Object Notation), specified by RFC 7159 (which obsoletes RFC 4627) and by ECMA-404, is a lightweight data interchange format',
            'Be cautious when parsing JSON data from untrusted sources. A malicious JSON string may cause the decoder to consume considerable CPU',
        ],
        boilerplatePhrases: [
            'Theme Auto Light Dark',
            'The Python Software Foundation is a non-profit corporation. Please donate.',
        ],
        expectedMetadata: {
            title: 'json — JSON encoder and decoder',
            author: null,
            publishedDate: 'Dec 13, 2026',
        },
    },
    {
        id: 'docs-git-commit',
        category: 'documentation',
        url: 'https://git-scm.com/docs/git-commit',
        mustKeepPhrases: [
            'Create a new commit containing the current contents of the index and the given log message describing the changes',
            'The new commit is a direct child of HEAD, usually the tip of the current branch',
        ],
        boilerplatePhrases: [
            'About Trademark Learn Book Cheat Sheet Videos External Links',
            'Git is a member of Software Freedom Conservancy',
        ],
        expectedMetadata: {
            title: 'Git - git-commit Documentation',
            author: null,
            publishedDate: null,
        },
    },
    {
        id: 'docs-go-effective',
        category: 'documentation',
        url: 'https://go.dev/doc/effective_go',
        mustKeepPhrases: [
            'This document gives tips for writing clear, idiomatic Go code. It augments the language specification',
            'All Go code in the standard packages has been formatted with gofmt',
        ],
        boilerplatePhrases: [
            'Skip to Main Content',
            'go.dev uses cookies from Google to deliver and enhance the quality of its services',
        ],
        expectedMetadata: {
            title: 'Effective Go',
            author: null,
            publishedDate: null,
        },
    },
    {
        id: 'docs-rust-ownership',
        category: 'documentation',
        url: 'https://doc.rust-lang.org/book/ch04-01-what-is-ownership.html',
        mustKeepPhrases: [
            'Ownership is a set of rules that govern how a Rust program manages memory',
            'Pushing to the stack is faster than allocating on the heap because the allocator never has to search for a place to store new data',
        ],
        boilerplatePhrases: [
            'Press ← or → to navigate between chapters',
            'Auto Light Rust Coal Navy Ayu',
        ],
        expectedMetadata: {
            title: 'What is Ownership? - The Rust Programming Language',
            author: null,
            publishedDate: null,
        },
    },
    {
        id: 'docs-k8s-pods',
        category: 'documentation',
        url: 'https://kubernetes.io/docs/concepts/workloads/pods/',
        mustKeepPhrases: [
            'Pods are the smallest deployable units of computing that you can create and manage in Kubernetes',
            'The shared context of a Pod is a set of Linux namespaces, cgroups, and potentially other facets of isolation',
        ],
        boilerplatePhrases: [
            'KubernetesDocumentationKubernetes BlogTrainingCareersPartnersCommunityVersions',
            '© 2026 The Kubernetes Authors | Documentation Distributed under CC BY 4.0',
        ],
        expectedMetadata: {
            title: 'Pods',
            author: null,
            publishedDate: null,
        },
    },
    {
        id: 'docs-curl-tutorial',
        category: 'documentation',
        url: 'https://curl.se/docs/tutorial.html',
        mustKeepPhrases: [
            'Get a webpage from a server using port 8000:',
            'Get the definition of curl from a dictionary:',
        ],
        boilerplatePhrases: [
            'Menu Docs Overview Project',
            'Bug Report Code of conduct Dependencies Donate FAQ Features Governance',
        ],
        expectedMetadata: {
            title: 'curl - Tutorial',
            author: null,
            publishedDate: null,
        },
    },
    {
        id: 'docs-graphql-queries',
        category: 'documentation',
        url: 'https://graphql.org/learn/queries/',
        mustKeepPhrases: [
            'GraphQL supports three main operation types—queries, mutations, and subscriptions',
            'When creating a GraphQL document we always start with a root operation type',
        ],
        boilerplatePhrases: [
            'LearnResource HubCommunityBlogAIGraphQLConf 2026',
            'Copyright © 2026 The GraphQL Foundation. All rights reserved.',
        ],
        expectedMetadata: {
            title: 'Queries | GraphQL',
            author: null,
            publishedDate: null,
        },
    },

    // --- Forums (14) ---
    {
        id: 'forum-hn-50875702',
        category: 'forums',
        url: 'https://news.ycombinator.com/item?id=50875702',
        mustKeepPhrases: [
            'The apple account, including the contents in iCloud drive and backup, were lost',
            'I wouldn\'t trust your Apple account with anything you can\'t afford to lose',
        ],
        boilerplatePhrases: [
            'Hacker Newsnew | past | comments | ask | show | jobs | submit',
            'Guidelines | FAQ | Lists | API | Security | Legal | Apply to YC | Contact',
        ],
        expectedMetadata: {
            title: 'Apple\'s password reset is offline with error 503 | Hacker News',
            author: 'sandebert',
            publishedDate: null,
        },
    },
    {
        id: 'forum-hn-50876644',
        category: 'forums',
        url: 'https://news.ycombinator.com/item?id=50876644',
        mustKeepPhrases: [
            'Are you thinking about allowing other people to contribute improvements? On the one hand, it would be fun for everyone',
            'Maybe the contribution concept will come up with some sort of form on the website',
        ],
        boilerplatePhrases: [
            'Hacker Newsnew | past | comments | ask | show | jobs | submit',
            'Guidelines | FAQ | Lists | API | Security | Legal | Apply to YC | Contact',
        ],
        expectedMetadata: {
            title: 'I turned my hometown into a 144 km² open world by talking to an old Echo Dot | Hacker News',
            author: 'kotrys_bartas',
            publishedDate: null,
        },
    },
    {
        id: 'forum-hn-50875205',
        category: 'forums',
        url: 'https://news.ycombinator.com/item?id=50875205',
        mustKeepPhrases: [
            'They don\'t compare bacterial growth rate which is one of the main design points of TFA',
            'What do you expect will happen to sweating if you use a fabric that is even cooler',
        ],
        boilerplatePhrases: [
            'Hacker Newsnew | past | comments | ask | show | jobs | submit',
            'Guidelines | FAQ | Lists | API | Security | Legal | Apply to YC | Contact',
        ],
        expectedMetadata: {
            title: 'Engineered fabric cools skin by up to 12°C in extreme heat | Hacker News',
            author: 'giuliomagnifico',
            publishedDate: null,
        },
    },
    {
        id: 'forum-lobsters-rust',
        category: 'forums',
        url: 'https://lobste.rs/s/fo3c2p/now_we_are_rust',
        mustKeepPhrases: [
            'Portability in C is a nightmare; with no namespacing whatsoever you end up with a giant mess of header files',
            'I think the main issue is the fact that developers don’t know how to write C anymore',
        ],
        boilerplatePhrases: [
            'Lobsters Active Recent Comments Search Login',
            'About Tags Filter Moderation Log',
        ],
        expectedMetadata: {
            title: 'And now we are Rust',
            author: 'diktomat',
            publishedDate: '2026-12-13 02:37:00',
        },
    },
    {
        id: 'forum-lobsters-realloc',
        category: 'forums',
        url: 'https://lobste.rs/s/6cvngk/we_can_do_better_than_realloc',
        mustKeepPhrases: [
            'if you want good performance on a modern system, you are going to use a sizeclass-based allocator',
            'An allocator should have shrink-in-place as well as expand-in-place',
        ],
        boilerplatePhrases: [
            'Lobsters Active Recent Comments Search Login',
            'About Tags Filter Moderation Log',
        ],
        expectedMetadata: {
            title: 'We can do better than realloc',
            author: 'carlana',
            publishedDate: '2026-12-12 13:18:59',
        },
    },
    {
        id: 'forum-rust-dod',
        category: 'forums',
        url: 'https://users.rust-lang.org/t/data-oriented-design-and-a-last-minute-if/144392',
        mustKeepPhrases: [
            'I\'ve watched some material on DOD, and read a book on it, and see they recommend not using ifs in the ends of loops',
            'Your algorithm cannot be effectively parallelised to SIMD because of the if statement',
        ],
        boilerplatePhrases: [
            'The Rust Programming Language Forum',
            'Home Categories Guidelines Terms of Service',
        ],
        expectedMetadata: {
            title: 'Data-oriented design, and a last-minute "if"',
            author: 'culebron',
            publishedDate: '2026-12-13T13:11:35Z',
        },
    },
    {
        id: 'forum-rust-lean4',
        category: 'forums',
        url: 'https://users.rust-lang.org/t/new-tool-to-formally-verify-rust-in-lean4/144394',
        mustKeepPhrases: [
            'We\'ve open-sourced Keal a tool that orchestrates Charon and Aeneas to make it easier to',
            'Let me know if this isn\'t the place to post about this and I\'ll remove the post',
        ],
        boilerplatePhrases: [
            'The Rust Programming Language Forum',
            'Home Categories Guidelines Terms of Service',
        ],
        expectedMetadata: {
            title: 'New tool to formally verify Rust in Lean4',
            author: 'AntoineRondelet',
            publishedDate: '2026-12-13T15:23:32Z',
        },
    },
    {
        id: 'forum-gh-node-issue',
        category: 'forums',
        url: 'https://github.com/nodejs/node/issues/50000',
        mustKeepPhrases: [
            'Bumps actions/upload-artifact from 3.1.2 to 3.1.3',
            'Dependabot will resolve any conflicts with this PR as long as you don\'t alter it yourself',
        ],
        boilerplatePhrases: [
            'Navigation MenuSign inProductsPlatformGitHub',
            'Footer navigation Terms Privacy Security Status Community Docs Contact',
        ],
        expectedMetadata: {
            title: 'meta: bump actions/upload-artifact from 3.1.2 to 3.1.3 by dependabot[bot] · Pull Request #50000 · nodejs/node',
            author: 'dependabot',
            publishedDate: null,
        },
    },
    {
        id: 'forum-gh-ts-issue',
        category: 'forums',
        url: 'https://github.com/microsoft/TypeScript/issues/50000',
        mustKeepPhrases: [
            'Is it possible to get the type I pass to callback function using generics?',
            'In the future, there\'s a Discord server you can join to ask questions like this',
        ],
        boilerplatePhrases: [
            'Navigation MenuSign inProductsPlatformGitHub',
            'Footer navigation Terms Privacy Security Status Community Docs Contact',
        ],
        expectedMetadata: {
            title: 'Is it possible to get the type I pass to callback function using generics? · Issue #50000 · microsoft/TypeScript',
            author: null,
            publishedDate: null,
        },
    },
    {
        id: 'forum-gnu-emacs-list',
        category: 'forums',
        url: 'https://lists.gnu.org/archive/html/emacs-devel/2025-01/msg01174.html',
        mustKeepPhrases: [
            'Can we please stop rewriting every single switch statement again and again, each time attempting to solve one problem',
            'By removing the default case in the switch statement, we made the code path which falls through the switch statement',
        ],
        boilerplatePhrases: [
            '[Top][All Lists] Advanced [Date Prev][Date Next][Thread Prev][Thread Next]',
            'Index(es): Date Thread',
        ],
        expectedMetadata: {
            title: 'Re: master a99ba59aa02: ; * src/pdumper.c (dump_do_fixup): Pacify GCC.',
            author: 'Pip Cet',
            publishedDate: '2025/01/30',
        },
    },
    {
        id: 'forum-gnu-bash-list',
        category: 'forums',
        url: 'https://lists.gnu.org/archive/html/bug-bash/2025-01/msg00144.html',
        mustKeepPhrases: [
            'If PARAMETER is unset or null, the expansion of WORD is substituted',
            'https://git.savannah.gnu.org/cgit/bash.git/tree/doc/bash.info#n1842',
        ],
        boilerplatePhrases: [
            '[Top][All Lists] Advanced [Date Prev][Date Next][Thread Prev][Thread Next]',
            'Index(es): Date Thread',
        ],
        expectedMetadata: {
            title: 'Docs typo, :- vs -',
            author: 'Alfred Agrell',
            publishedDate: '2025/01/31',
        },
    },
    {
        id: 'forum-pg-hackers-list',
        category: 'forums',
        url: 'https://www.postgresql.org/message-id/13722.1735709976%40sss.pgh.pa.us',
        mustKeepPhrases: [
            'ISTM we used to disclaim responsibility for data integrity if youtry to put PGDATA on NFS',
            'In theory there could be hundreds of gigabytes of pathnames',
        ],
        boilerplatePhrases: [
            'Home About Download Documentation Community Developers Support Donate Your account',
            'Privacy Policy | Code of Conduct | About PostgreSQL | Contact Copyright © 1996-2026 The PostgreSQL Global Development Group',
        ],
        expectedMetadata: {
            title: 'Re: Strange issue with NFS mounted PGDATA on ugreen NAS',
            author: 'Tom Lane',
            publishedDate: '2025-01-01T05:39:36',
        },
    },
    {
        id: 'forum-w3c-public-html',
        category: 'forums',
        url: 'https://lists.w3.org/Archives/Public/public-html/2024Jan/0004.html',
        mustKeepPhrases: [
            'Update UIA mappings for the <label> element',
            'Consider: hidden <label> can still name associated form control',
        ],
        boilerplatePhrases: [
            'W3C home Mailing lists Public public-html@w3.org January 2024',
            'This archive was generated by hypermail 3.0.0',
        ],
        expectedMetadata: {
            title: 'Weekly github digest (HTML specs)',
            author: 'W3C Webmaster via GitHub API',
            publishedDate: '2024-01-29',
        },
    },
    {
        id: 'forum-ietf-httpbisa',
        category: 'forums',
        url: 'https://mailarchive.ietf.org/arch/msg/httpbisa/nGLMKBxe_qP6rFjlnKNkAablRHg/',
        mustKeepPhrases: [
            'Section 5 covers this case with Last-Modified as the example; ETag belongs there too',
            'Thank you for reading -01 so closely. I\'m glad the testbed helped, it was a fun one to build',
        ],
        boilerplatePhrases: [
            'Mail Archive Search www.ietf.org Search Datatracker Help',
            'v2.46.0 | Report a Bug | By Email | System Status',
        ],
        expectedMetadata: {
            title: 'Re: draft-borshchahivskyi-httpbis-preview-01: the alternatives, built and measured',
            author: 'Petro Borshchahivskyi',
            publishedDate: 'Fri, 11 December 2026 00:14 UTC',
        },
    },

    // --- Product (14) ---
    {
        id: 'prod-sqlite-support',
        category: 'product',
        url: 'https://www.sqlite.org/prosupport.html',
        mustKeepPhrases: [
            'Annual Maintenance Subscription. Private, expert email advice from the developers of SQLite',
            'SQLite Encryption Extension (SEE) source code. A drop-in replacement for public-domain SQLite C source code',
        ],
        boilerplatePhrases: [
            'Home Menu About Documentation Download License Support Purchase Search',
            'Small. Fast. Reliable.Choose any three.',
        ],
        expectedMetadata: {
            title: 'SQLite Pro Support',
            author: null,
            publishedDate: '2026-11-18 16:30:57Z',
        },
    },
    {
        id: 'prod-7zip',
        category: 'product',
        url: 'https://www.7-zip.org/',
        mustKeepPhrases: [
            '7-Zip is a file archiver with a high compression ratio',
            '7-Zip is free software with open source. The most of the code is under the GNU LGPL license',
        ],
        boilerplatePhrases: [
            'Home 7z Format LZMA SDK Download FAQ Support Links',
            'Copyright (C) 2026 Igor Pavlov.',
        ],
        expectedMetadata: {
            title: '7-Zip',
            author: null,
            publishedDate: null,
        },
    },
    {
        id: 'prod-videolan-vlc',
        category: 'product',
        url: 'https://www.videolan.org/vlc/',
        mustKeepPhrases: [
            'VLC is a free and open source cross-platform multimedia player and framework that plays most multimedia files',
            'VideoLAN, VLC, VLC media player and x264 are trademarks internationally registered by the VideoLAN non-profit organization',
        ],
        boilerplatePhrases: [
            'Toggle navigation VideoLAN Team & Organization',
            'Design by Made By Argon',
        ],
        expectedMetadata: {
            title: 'Official download of VLC media player, the best Open Source player',
            author: null,
            publishedDate: null,
        },
    },
    {
        id: 'prod-ffmpeg-about',
        category: 'product',
        url: 'https://ffmpeg.org/about.html',
        mustKeepPhrases: [
            'The FFmpeg project tries to provide the best technically possible solution for developers of applications and end users alike',
            'Security is a high priority and code review is always done with security in mind',
        ],
        boilerplatePhrases: [
            'Community Code of Conduct Mailing Lists IRC Forums Bug Reports Wiki Conferences',
            'Hosting provided by telepoint.bg',
        ],
        expectedMetadata: {
            title: 'About FFmpeg',
            author: null,
            publishedDate: null,
        },
    },
    {
        id: 'prod-postgresql-about',
        category: 'product',
        url: 'https://www.postgresql.org/about/',
        mustKeepPhrases: [
            'PostgreSQL is a powerful, open source object-relational database system that uses and extends the SQL language',
            'PostgreSQL has been proven to be highly scalable both in the sheer quantity of data it can manage',
        ],
        boilerplatePhrases: [
            'Home About Download Documentation Community Developers Support Donate Your account',
            'Policies | Code of Conduct | About PostgreSQL | Contact Copyright © 1996-2026 The PostgreSQL Global Development Group',
        ],
        expectedMetadata: {
            title: 'PostgreSQL: About',
            author: null,
            publishedDate: null,
        },
    },
    {
        id: 'prod-nginx',
        category: 'product',
        url: 'https://nginx.org/en/',
        mustKeepPhrases: [
            'nginx ("engine x") is an HTTP web server, reverse proxy, content cache, load balancer, TCP/UDP proxy server, and mail proxy server',
            'Enterprise distributions, commercial support and training are available from F5, Inc.',
        ],
        boilerplatePhrases: [
            'englishрусскийnewsaboutdownloadsecuritydocumentationfaqbooks',
            '© F5, Inc. All rights reserved.',
        ],
        expectedMetadata: {
            title: 'nginx',
            author: null,
            publishedDate: null,
        },
    },
    {
        id: 'prod-redis-oss',
        category: 'product',
        url: 'https://redis.io/open-source/',
        mustKeepPhrases: [
            'Upgrade to Redis 8.4 to use the new FT.HYBRID command, combining full-text search and vector similarity',
            'Multi-threaded I/O handling for distributed queries yields up to 4.7x higher throughput',
        ],
        boilerplatePhrases: [
            'Skip to:HomeContentFooter navigation',
            'TrustPrivacyTerms of useLegal noticesCookie preferences',
        ],
        expectedMetadata: {
            title: 'Open source Redis: fast, free, and powerful',
            author: 'Redis',
            publishedDate: null,
        },
    },
    {
        id: 'prod-supabase-db',
        category: 'product',
        url: 'https://supabase.com/database',
        mustKeepPhrases: [
            'Every Supabase project starts as a full Postgres database. Row Level Security, realtime subscriptions, and auto-generated APIs are built in',
            '100% portable. Bring your existing Postgres database, or migrate away at any time',
        ],
        boilerplatePhrases: [
            'Product Developers Solutions PricingDocsBlog',
            '© Supabase Inc—Do Not Sell or Share My Personal Information',
        ],
        expectedMetadata: {
            title: 'Postgres Database | Supabase',
            author: null,
            publishedDate: null,
        },
    },
    {
        id: 'prod-posthog-analytics',
        category: 'product',
        url: 'https://posthog.com/product-analytics',
        mustKeepPhrases: [
            'Product Analytics turns what people do in your product into answers you can act on',
            'Find where people drop off across a series of actions – then jump from any step into the matching session recordings',
        ],
        boilerplatePhrases: [
            'Get started – free',
            'HomeMCPSelf-drivingPricingDocsDemo',
        ],
        expectedMetadata: {
            title: 'Product Analytics – Funnels, retention, and paths | PostHog',
            author: null,
            publishedDate: null,
        },
    },
    {
        id: 'prod-tailscale',
        category: 'product',
        url: 'https://tailscale.com/why-tailscale',
        mustKeepPhrases: [
            'Tailscale is a secure and private, identity-based, infrastructure agnostic network with a flexible topology',
            'Tailscale brings identity to the network layer, so that you can control access based on user identity',
        ],
        boilerplatePhrases: [
            'BlogDocsDownloadContact Sales',
            '© 2026 Tailscale Inc.',
        ],
        expectedMetadata: {
            title: 'Why Tailscale? | Tailscale',
            author: null,
            publishedDate: null,
        },
    },
    {
        id: 'prod-sentry',
        category: 'product',
        url: 'https://sentry.io/for/error-monitoring/',
        mustKeepPhrases: [
            'Session Replay reconstructs the user\'s screen leading up to the crash: clicks, scrolls, and DOM changes',
            'Know exactly what broke, down to the line',
        ],
        boilerplatePhrases: [
            'Skip to content Get started Platform',
            '© 2026 · Sentry is a registered trademark of Functional Software, Inc.',
        ],
        expectedMetadata: {
            title: 'Error Monitoring Software',
            author: 'Sentry',
            publishedDate: null,
        },
    },
    {
        id: 'prod-stripe-payments',
        category: 'product',
        url: 'https://stripe.com/payments',
        mustKeepPhrases: [
            'Accept payments online, in person, and around the world with a payments solution built for any business',
            'Increase conversion with built-in optimizations, access to 125+ payment methods, and one-click checkout',
        ],
        boilerplatePhrases: [
            'Products Solutions Developers Resources Pricing',
            '© 2026 Stripe, LLC',
        ],
        expectedMetadata: {
            title: 'Stripe Payments | Global Payment Processing Platform',
            author: null,
            publishedDate: null,
        },
    },
    {
        id: 'prod-deno',
        category: 'product',
        url: 'https://deno.com/',
        mustKeepPhrases: [
            'Deno is a fast, open-source, fully Node-compatible JS runtime with TypeScript and everything else you need baked right in',
            'Built-in tools: package manager, test runner, formatter, linter, task runner, type checker, coverage tool',
        ],
        boilerplatePhrases: [
            'Skip to main content',
            'Copyright © 2026 Deno Land Inc. All rights reserved.',
        ],
        expectedMetadata: {
            title: 'Deno, the drop-in JavaScript runtime for Node developers',
            author: null,
            publishedDate: null,
        },
    },
    {
        id: 'prod-jetbrains-idea',
        category: 'product',
        url: 'https://www.jetbrains.com/idea/',
        mustKeepPhrases: [
            'Choose how each agent launches, in the GUI or the terminal, and what the IDE keeps front and center',
            'Debugging, testing, profiling, and database tools are all one click away, so you can confirm that nothing breaks',
        ],
        boilerplatePhrases: [
            'ProductsFor BusinessEducationSolutionsSupportPricing',
            'Copyright © 2000-2026 JetBrains s.r.o.',
        ],
        expectedMetadata: {
            title: 'IntelliJ IDEA: Java and Kotlin IDE for You and Your Agents',
            author: null,
            publishedDate: null,
        },
    },
];

function createQuietDom(html) {
    const virtualConsole = new VirtualConsole();
    virtualConsole.on('jsdomError', () => {});
    return new JSDOM(html, { virtualConsole });
}

function normalizeLineEndings(value) {
    return value.replace(/\r\n?/g, '\n');
}

function normalizeText(value) {
    return (value ?? '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
}

function extractDocumentSignals(html) {
    const dom = createQuietDom(html);
    const doc = dom.window.document;
    const hasMainTag = doc.querySelector('main') !== null;
    const hasArticleTag = doc.querySelector('article') !== null;
    dom.window.close();
    return { hasMainTag, hasArticleTag };
}

async function fetchPage(source) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
        const res = await fetch(source.url, {
            signal: controller.signal,
            redirect: 'follow',
            headers: {
                'User-Agent': 'Mozilla/5.0 (compatible; MemberJunctionCorpusBot/1.0; +https://memberjunction.com)',
                Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
                'Accept-Language': 'en-US,en;q=0.9',
            },
        });
        const contentType = res.headers.get('content-type') || '';
        if (!res.ok) {
            throw new Error(`HTTP ${res.status} for ${source.url}`);
        }
        if (!contentType.toLowerCase().includes('html')) {
            throw new Error(`Non-HTML content-type '${contentType}' for ${source.url}`);
        }
        const html = normalizeLineEndings(await res.text());
        const byteLength = Buffer.byteLength(html, 'utf8');
        if (byteLength < MIN_HTML_BYTES) {
            throw new Error(`Snapshot too small (${byteLength} bytes) for ${source.url}`);
        }
        for (const pattern of BOT_INTERSTITIAL_PATTERNS) {
            if (pattern.test(html)) {
                throw new Error(`Bot/interstitial page matched ${pattern} for ${source.url}`);
            }
        }
        return {
            html,
            byteLength,
            sha256: createHash('sha256').update(html, 'utf8').digest('hex'),
            httpStatus: res.status,
            finalUrl: res.url,
            contentType,
            fetchedAt: new Date().toISOString(),
        };
    } finally {
        clearTimeout(timer);
    }
}

async function run() {
    const args = process.argv.slice(2);
    const manifestOnly = args.includes('--manifest-only');
    const writeCommittedManifest = args.includes('--write-manifest');
    const outArg = args.find((a) => a.startsWith('--out='));
    const onlyArg = args.find((a) => a.startsWith('--only='));
    const onlyIds = onlyArg ? new Set(onlyArg.slice('--only='.length).split(',').filter(Boolean)) : null;

    const targetDir = outArg ? resolve(outArg.slice('--out='.length)) : CORPUS_DIR;
    const isExternalOut = resolve(targetDir) !== resolve(CORPUS_DIR);
    const targetPagesDir = join(targetDir, 'pages');
    const targetManifestPath = join(targetDir, 'manifest.json');

    const seedManifestPath = existsSync(targetManifestPath) ? targetManifestPath : MANIFEST_PATH;
    const existingManifest = existsSync(seedManifestPath) ? JSON.parse(readFileSync(seedManifestPath, 'utf8')) : null;
    const existingById = new Map((existingManifest?.pages ?? []).map((entry) => [entry.id, entry]));

    const targets = onlyIds ? CORPUS_SOURCES.filter((s) => onlyIds.has(s.id)) : CORPUS_SOURCES;
    const resultsById = new Map(existingById);
    const failures = [];

    if (!manifestOnly) {
        for (let i = 0; i < targets.length; i += CONCURRENCY) {
            const batch = targets.slice(i, i + CONCURRENCY);
            await Promise.all(
                batch.map(async (source) => {
                    try {
                        const fetched = await fetchPage(source);
                        const snapshotRelPath = `pages/${source.category}/${source.id}.html`;
                        const snapshotAbsPath = resolve(targetDir, snapshotRelPath);
                        mkdirSync(dirname(snapshotAbsPath), { recursive: true });
                        writeFileSync(snapshotAbsPath, fetched.html, 'utf8');

                        const signals = extractDocumentSignals(fetched.html);
                        resultsById.set(source.id, {
                            id: source.id,
                            url: source.url,
                            finalUrl: fetched.finalUrl,
                            category: source.category,
                            snapshotPath: snapshotRelPath,
                            fetchedAt: fetched.fetchedAt,
                            httpStatus: fetched.httpStatus,
                            contentType: fetched.contentType,
                            byteLength: fetched.byteLength,
                            sha256: fetched.sha256,
                            hasMainTag: signals.hasMainTag,
                            hasArticleTag: signals.hasArticleTag,
                            mustKeepPhrases: source.mustKeepPhrases,
                            boilerplatePhrases: source.boilerplatePhrases,
                            expectedMetadata: source.expectedMetadata,
                        });
                        console.log(
                            `[OK] ${source.id} (${source.category}) -> ${fetched.byteLength} bytes, main=${signals.hasMainTag}, article=${signals.hasArticleTag}`
                        );
                    } catch (err) {
                        failures.push({ id: source.id, url: source.url, error: err instanceof Error ? err.message : String(err) });
                        console.error(`[FAIL] ${source.id}: ${err instanceof Error ? err.message : String(err)}`);
                    }
                })
            );
        }
    }

    const orderedPages = CORPUS_SOURCES.map((source) => {
        const snapshotRelPath = `pages/${source.category}/${source.id}.html`;
        const snapshotAbsPath = resolve(targetDir, snapshotRelPath);
        const existing = resultsById.get(source.id);
        if (!existsSync(snapshotAbsPath)) {
            return existing ?? null;
        }
        const rawHtml = readFileSync(snapshotAbsPath, 'utf8');
        const html = normalizeLineEndings(rawHtml);
        if (html !== rawHtml) {
            writeFileSync(snapshotAbsPath, html, 'utf8');
        }
        const signals = extractDocumentSignals(html);
        const byteLength = Buffer.byteLength(html, 'utf8');
        const sha256 = createHash('sha256').update(html, 'utf8').digest('hex');
        return {
            id: source.id,
            url: source.url,
            finalUrl: existing?.finalUrl ?? source.url,
            category: source.category,
            snapshotPath: snapshotRelPath,
            fetchedAt: existing?.fetchedAt ?? new Date().toISOString(),
            httpStatus: existing?.httpStatus ?? 200,
            contentType: existing?.contentType ?? 'text/html; charset=utf-8',
            byteLength,
            sha256,
            hasMainTag: signals.hasMainTag,
            hasArticleTag: signals.hasArticleTag,
            mustKeepPhrases: source.mustKeepPhrases,
            boilerplatePhrases: source.boilerplatePhrases,
            expectedMetadata: source.expectedMetadata,
        };
    }).filter(Boolean);

    const nonSemanticCount = orderedPages.filter((p) => !p.hasMainTag && !p.hasArticleTag).length;

    const manifest = {
        version: '1.0.0',
        generatedAt: new Date().toISOString(),
        totalCount: orderedPages.length,
        nonSemanticLandmarkCount: nonSemanticCount,
        nonSemanticLandmarkRatio: orderedPages.length > 0 ? Number((nonSemanticCount / orderedPages.length).toFixed(4)) : 0,
        categories: ['association', 'news', 'documentation', 'forums', 'product'],
        pages: orderedPages,
    };

    mkdirSync(targetPagesDir, { recursive: true });
    if (isExternalOut || writeCommittedManifest) {
        writeFileSync(targetManifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
        console.log(
            `\nManifest written to ${targetManifestPath}: ${orderedPages.length} pages, ${nonSemanticCount} without <main>/<article> (${(
                manifest.nonSemanticLandmarkRatio * 100
            ).toFixed(1)}%), ${failures.length} failure(s).`
        );
    } else {
        console.log(
            `\nFetched into ${targetPagesDir} (${failures.length} failure(s)). Committed manifest.json was left untouched (pass --out=<dir> or --write-manifest to write a manifest).`
        );
    }
    if (failures.length > 0) {
        process.exitCode = 1;
    }
}

run();
