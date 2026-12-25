---
"@memberjunction/artifacts-core": patch
"@memberjunction/ng-artifacts": patch
"@memberjunction/global": patch
---

Lift pure framework-agnostic context menu builders and positioning utilities, OOXML/DOCX inspection, spreadsheet formula pointing, suggestion normalizers, record-link parsing/rendering, structural artifact version diff engine, document and slide-deck export helpers, and Yjs/CRDT session codecs from `@memberjunction/ng-artifacts` into `@memberjunction/artifacts-core`, replacing duplicated Angular-layer implementations with thin delegating facades and `@Injectable()` adapters.
