import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import {
  ArtifactLockValidationOptions,
  ArtifactLockValidationResult,
  MakePreParsedWorkbookCacheKey,
  ValidateArtifactContentMutationAgainstLocks,
} from '../custom/ArtifactLockValidation';
import {
  MakePreParsedWorkbookCacheKey as IndexMakePreParsedWorkbookCacheKey,
  ValidateArtifactContentMutationAgainstLocks as IndexValidateArtifactContentMutationAgainstLocks,
} from '../index';
import { SlideDeckEngine, SlideDeckSpec } from '../custom/SlideDeckEngine';
import { SpreadsheetEngine, WorkbookSpec } from '../custom/SpreadsheetEngine';

type FunctionLikeNode =
  | ts.FunctionDeclaration
  | ts.FunctionExpression
  | ts.ArrowFunction
  | ts.MethodDeclaration
  | ts.ConstructorDeclaration
  | ts.GetAccessorDeclaration
  | ts.SetAccessorDeclaration;

function isFunctionLikeNode(node: ts.Node): node is FunctionLikeNode {
  return (
    ts.isFunctionDeclaration(node) ||
    ts.isFunctionExpression(node) ||
    ts.isArrowFunction(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isConstructorDeclaration(node) ||
    ts.isGetAccessorDeclaration(node) ||
    ts.isSetAccessorDeclaration(node)
  );
}

function resolveFunctionName(node: FunctionLikeNode, sf: ts.SourceFile): string {
  if ((ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node) || ts.isGetAccessorDeclaration(node) || ts.isSetAccessorDeclaration(node)) && node.name) {
    return node.name.getText(sf);
  }
  if (ts.isConstructorDeclaration(node)) {
    return 'constructor';
  }
  const parent = node.parent;
  if (ts.isVariableDeclaration(parent)) {
    return parent.name.getText(sf);
  }
  if (ts.isPropertyAssignment(parent)) {
    return parent.name.getText(sf);
  }
  const lc = sf.getLineAndCharacterOfPosition(node.getStart(sf));
  return `<anon@${lc.line + 1}:${lc.character + 1}>`;
}

function measureLogicalOperatorSequence(expr: ts.Expression): number {
  let score = 0;
  let prevOp: ts.SyntaxKind | null = null;
  const walkExpr = (node: ts.Node): void => {
    if (ts.isParenthesizedExpression(node)) {
      walkExpr(node.expression);
      return;
    }
    if (
      ts.isBinaryExpression(node) &&
      (node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
        node.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
        node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)
    ) {
      const op = node.operatorToken.kind;
      walkExpr(node.left);
      if (op !== prevOp) {
        score += 1;
        prevOp = op;
      }
      walkExpr(node.right);
      return;
    }
    prevOp = null;
    ts.forEachChild(node, (child) => {
      if (!isFunctionLikeNode(child)) {
        walkExpr(child);
      }
    });
  };
  walkExpr(expr);
  return score;
}

function measureCognitiveComplexity(fnNode: FunctionLikeNode, includeNested = false): number {
  let score = 0;

  const visitElseIf = (ifNode: ts.IfStatement, nesting: number): void => {
    score += 1;
    visit(ifNode.expression, nesting);
    visit(ifNode.thenStatement, nesting + 1);
    if (ifNode.elseStatement) {
      if (ts.isIfStatement(ifNode.elseStatement)) {
        visitElseIf(ifNode.elseStatement, nesting);
      } else {
        score += 1;
        visit(ifNode.elseStatement, nesting + 1);
      }
    }
  };

  const visit = (node: ts.Node, nesting: number): void => {
    if (node !== fnNode && isFunctionLikeNode(node)) {
      if (includeNested) {
        ts.forEachChild(node, (child) => visit(child, nesting + 1));
      }
      return;
    }
    if (ts.isIfStatement(node)) {
      score += 1 + nesting;
      visit(node.expression, nesting);
      visit(node.thenStatement, nesting + 1);
      if (node.elseStatement) {
        if (ts.isIfStatement(node.elseStatement)) {
          visitElseIf(node.elseStatement, nesting);
        } else {
          score += 1;
          visit(node.elseStatement, nesting + 1);
        }
      }
      return;
    }
    if (
      ts.isForStatement(node) ||
      ts.isForOfStatement(node) ||
      ts.isForInStatement(node) ||
      ts.isWhileStatement(node) ||
      ts.isDoStatement(node) ||
      ts.isSwitchStatement(node) ||
      ts.isCatchClause(node) ||
      ts.isConditionalExpression(node)
    ) {
      score += 1 + nesting;
      ts.forEachChild(node, (child) => visit(child, nesting + 1));
      return;
    }
    if (
      ts.isBinaryExpression(node) &&
      (node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
        node.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
        node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)
    ) {
      score += measureLogicalOperatorSequence(node);
      return;
    }
    ts.forEachChild(node, (child) => visit(child, nesting));
  };

  ts.forEachChild(fnNode, (child) => visit(child, 0));
  return score;
}

const OWNER_ID = '11111111-1111-1111-1111-111111111111';
const EDITOR_ID = '22222222-2222-2222-2222-222222222222';
const THIRD_ID = '33333333-3333-3333-3333-333333333333';

function makeBaseDeck(): SlideDeckSpec {
  const deck = SlideDeckEngine.Instance.CreateDefaultDeck('Parity Deck', 'deck-1');
  deck.Slides = [
    {
      SlideID: 'slide-1',
      SlideNumber: 1,
      Layout: 'TitleAndBody',
      Title: 'Slide One',
      SpeakerNotes: '',
      Regions: [
        {
          RegionID: 'reg-1',
          Label: 'Main',
          Kind: 'rich-text',
          MarkdownContent: 'Initial region 1',
        },
        {
          RegionID: 'reg-2',
          Label: 'Secondary',
          Kind: 'rich-text',
          MarkdownContent: 'Initial region 2',
        },
      ],
    },
    {
      SlideID: 'slide-2',
      SlideNumber: 2,
      Layout: 'TitleAndBody',
      Title: 'Slide Two',
      SpeakerNotes: '',
      Regions: [
        {
          RegionID: 'reg-3',
          Label: 'Main',
          Kind: 'rich-text',
          MarkdownContent: 'Slide 2 content',
        },
      ],
    },
  ];
  return deck;
}

function makeBaseWorkbook(): WorkbookSpec {
  const wb = SpreadsheetEngine.Instance.CreateEmptyWorkbook('Parity WB', ['Main', 'Extra'], 10, 8);
  wb.Worksheets[0].SheetID = 'sheet-1';
  wb.Worksheets[1].SheetID = 'sheet-2';
  wb.Worksheets[0].Cells['A1'] = {
    Address: 'A1',
    RowID: wb.Worksheets[0].Rows[0].RowID,
    ColumnID: wb.Worksheets[0].Columns[0].ColumnID,
    RawValue: 'LockedCell',
  };
  wb.Worksheets[0].Cells['D4'] = {
    Address: 'D4',
    RowID: wb.Worksheets[0].Rows[3].RowID,
    ColumnID: wb.Worksheets[0].Columns[3].ColumnID,
    RawValue: 'OpenCell',
  };
  return wb;
}

describe('ArtifactLockValidation DesignQualityGate & Public Exports', () => {
  const currentDir = dirname(fileURLToPath(import.meta.url));
  const sourcePath = resolve(currentDir, '../custom/ArtifactLockValidation.ts');

  it('preserves all public exports on module and package index', () => {
    expect(IndexValidateArtifactContentMutationAgainstLocks).toBe(ValidateArtifactContentMutationAgainstLocks);
    expect(IndexMakePreParsedWorkbookCacheKey).toBe(MakePreParsedWorkbookCacheKey);
    expect(typeof ValidateArtifactContentMutationAgainstLocks).toBe('function');
    expect(typeof MakePreParsedWorkbookCacheKey).toBe('function');

    const opts: ArtifactLockValidationOptions = { currentConfiguration: null, nextConfiguration: null };
    const res: ArtifactLockValidationResult = ValidateArtifactContentMutationAgainstLocks('', '', OWNER_ID, true, opts);
    expect(res.Allowed).toBe(true);
  });

  it('satisfies Blocking v2.2 DesignQualityGate Pareto envelope', () => {
    const sourceText = readFileSync(sourcePath, 'utf8');
    const sf = ts.createSourceFile(sourcePath, sourceText, ts.ScriptTarget.Latest, true);

    const functions: Array<{ Name: string; Line: number; Cog: number; NestedCog: number; Params: number }> = [];
    const walk = (node: ts.Node): void => {
      if (isFunctionLikeNode(node)) {
        const lc = sf.getLineAndCharacterOfPosition(node.getStart(sf));
        functions.push({
          Name: resolveFunctionName(node, sf),
          Line: lc.line + 1,
          Cog: measureCognitiveComplexity(node, false),
          NestedCog: measureCognitiveComplexity(node, true),
          Params: node.parameters.length,
        });
      }
      ts.forEachChild(node, walk);
    };
    walk(sf);

    expect(functions.some((f) => f.Name === 'ValidateArtifactContentMutationAgainstLocks')).toBe(true);
    expect(functions.some((f) => f.Name === 'MakePreParsedWorkbookCacheKey')).toBe(true);

    const complexityViolations = functions.filter((f) => f.Cog > 15 || f.NestedCog > 15);
    expect(complexityViolations).toEqual([]);

    const helperParamBags = functions.filter((f) => f.Name !== 'ValidateArtifactContentMutationAgainstLocks' && f.Params >= 5);
    expect(helperParamBags).toEqual([]);

    const totalNonNestedCog = functions.reduce((sum, f) => sum + f.Cog, 0);
    expect(totalNonNestedCog).toBeLessThan(656);

    let totalTopLevelNestedCog = 0;
    const walkTopLevel = (node: ts.Node): void => {
      if (isFunctionLikeNode(node)) {
        totalTopLevelNestedCog += measureCognitiveComplexity(node, true);
        return;
      }
      ts.forEachChild(node, walkTopLevel);
    };
    walkTopLevel(sf);
    expect(totalTopLevelNestedCog).toBeLessThan(656);

    const isNonExecutableNode = (n: ts.Node): boolean =>
      ts.isTypeAliasDeclaration(n) || ts.isInterfaceDeclaration(n) || ts.isTypeNode(n) || ts.isTypeParameterDeclaration(n) || ts.isImportDeclaration(n);

    let executableStatements = 0;
    const normTokens: Array<{ kind: ts.SyntaxKind; line: number }> = [];
    const collectExecutableMetrics = (node: ts.Node): void => {
      if (isNonExecutableNode(node)) return;
      if (ts.isStatement(node) && !ts.isBlock(node) && !ts.isEmptyStatement(node)) {
        executableStatements++;
      }
      if (node.getChildCount(sf) === 0) {
        if (node.kind !== ts.SyntaxKind.EndOfFileToken) {
          normTokens.push({
            kind: node.kind,
            line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1,
          });
        }
        return;
      }
      for (const child of node.getChildren(sf)) {
        collectExecutableMetrics(child);
      }
    };
    collectExecutableMetrics(sf);

    expect(executableStatements).toBeLessThanOrEqual(Math.floor(483 * 1.15));
    expect(normTokens.length).toBeLessThanOrEqual(Math.floor(5899 * 1.25));

    const seenWindows = new Map<string, number>();
    const clonePairs: Array<{ lineA: number; lineB: number }> = [];
    for (let i = 0; i <= normTokens.length - 40; i++) {
      const sig = normTokens
        .slice(i, i + 40)
        .map((t) => t.kind)
        .join(',');
      const prev = seenWindows.get(sig);
      if (prev !== undefined && normTokens[i].line > normTokens[prev + 39].line) {
        clonePairs.push({ lineA: normTokens[prev].line, lineB: normTokens[i].line });
      } else if (prev === undefined) {
        seenWindows.set(sig, i);
      }
    }
    expect(clonePairs).toEqual([]);
  });
});

describe('ArtifactLockValidation Behavioral Parity', () => {
  it('builds composite cache keys uniquely across content and configuration', () => {
    expect(MakePreParsedWorkbookCacheKey('abc', 'cfg')).not.toBe(MakePreParsedWorkbookCacheKey('ab', 'ccfg'));
    expect(MakePreParsedWorkbookCacheKey(null, undefined)).toBe('0:\u00000:');
  });

  it('short-circuits identical content and configuration as allowed', () => {
    const res = ValidateArtifactContentMutationAgainstLocks('same', 'same', EDITOR_ID, false, {
      currentConfiguration: 'cfg',
      nextConfiguration: 'cfg',
    });
    expect(res).toEqual({ Allowed: true });
  });

  it('validates new slide locks created from empty content', () => {
    const deck = makeBaseDeck();
    deck.Slides[0].Locked = true;
    deck.Slides[0].LockedByUserID = OWNER_ID;
    const json = JSON.stringify(deck);

    const spoofed = ValidateArtifactContentMutationAgainstLocks('', json, EDITOR_ID, false);
    expect(spoofed.Allowed).toBe(false);
    expect(spoofed.Reason).toContain('LockedByUserID');

    const ownerOk = ValidateArtifactContentMutationAgainstLocks('', json, OWNER_ID, true);
    expect(ownerOk.Allowed).toBe(true);

    const selfLockDeck = makeBaseDeck();
    selfLockDeck.Slides[0].Regions[0].Locked = true;
    selfLockDeck.Slides[0].Regions[0].LockedByUserID = EDITOR_ID.toUpperCase();
    expect(ValidateArtifactContentMutationAgainstLocks('', JSON.stringify(selfLockDeck), EDITOR_ID, false).Allowed).toBe(true);

    selfLockDeck.Slides[0].Regions[0].LockedByUserID = OWNER_ID;
    expect(ValidateArtifactContentMutationAgainstLocks('', JSON.stringify(selfLockDeck), EDITOR_ID, false).Allowed).toBe(false);
  });

  it('validates duplicate SlideID/RegionID and SheetID/RangeID on empty content', () => {
    const dupSlideDeck = makeBaseDeck();
    dupSlideDeck.Slides[1].SlideID = 'slide-1';
    const resDupSlide = ValidateArtifactContentMutationAgainstLocks('', JSON.stringify(dupSlideDeck), OWNER_ID, true);
    expect(resDupSlide).toEqual({ Allowed: false, Reason: "Duplicate SlideID 'slide-1' is not allowed." });

    const dupRegionDeck = makeBaseDeck();
    dupRegionDeck.Slides[0].Regions[1].RegionID = 'reg-1';
    const resDupReg = ValidateArtifactContentMutationAgainstLocks('', JSON.stringify(dupRegionDeck), OWNER_ID, true);
    expect(resDupReg).toEqual({ Allowed: false, Reason: "Duplicate RegionID 'reg-1' is not allowed." });

    const dupSheetWb = makeBaseWorkbook();
    dupSheetWb.Worksheets[1].SheetID = 'sheet-1';
    const resDupSheet = ValidateArtifactContentMutationAgainstLocks('', JSON.stringify(dupSheetWb), OWNER_ID, true);
    expect(resDupSheet).toEqual({ Allowed: false, Reason: "Duplicate SheetID 'sheet-1' is not allowed." });

    const dupRangeWb = makeBaseWorkbook();
    dupRangeWb.Worksheets[0].ProtectedRanges = [
      { RangeID: 'r1', Range: 'A1:A1', LockedByUserID: OWNER_ID },
      { RangeID: 'r1', Range: 'B1:B1', LockedByUserID: OWNER_ID },
    ];
    const resDupRange = ValidateArtifactContentMutationAgainstLocks('', JSON.stringify(dupRangeWb), OWNER_ID, true);
    expect(resDupRange).toEqual({ Allowed: false, Reason: "Duplicate RangeID 'r1' is not allowed." });
  });

  it('enforces slide and region lock transitions, self-lock rules, and added locks', () => {
    const prev = makeBaseDeck();
    prev.Slides[0].Locked = true;
    prev.Slides[0].LockedByUserID = OWNER_ID;
    prev.Slides[1].Regions[0].Locked = true;
    prev.Slides[1].Regions[0].LockedByUserID = OWNER_ID;
    const prevJson = JSON.stringify(prev);

    // Editing unlocked region while locked slide-1 is untouched is disallowed only if slide-2 region is locked
    const tamperLockedSlide = makeBaseDeck();
    tamperLockedSlide.Slides[0] = { ...prev.Slides[0], Title: 'Tampered' };
    tamperLockedSlide.Slides[1] = prev.Slides[1];
    expect(ValidateArtifactContentMutationAgainstLocks(prevJson, JSON.stringify(tamperLockedSlide), EDITOR_ID, false).Allowed).toBe(false);

    // Tampering locked region on unlocked slide-2 is rejected
    const tamperLockedRegion = makeBaseDeck();
    tamperLockedRegion.Slides[0] = prev.Slides[0];
    tamperLockedRegion.Slides[1] = {
      ...prev.Slides[1],
      Regions: [{ ...prev.Slides[1].Regions[0], MarkdownContent: 'Hacked' }],
    };
    const regErr = ValidateArtifactContentMutationAgainstLocks(prevJson, JSON.stringify(tamperLockedRegion), EDITOR_ID, false);
    expect(regErr.Allowed).toBe(false);
    expect(regErr.Reason).toContain("Region 'reg-3' on slide 'slide-2' is locked");

    // Non-owner self-locking unlocked region on slide-1 (when slide-1 is unlocked) works only without AllowEditors
    const unlockedDeck = makeBaseDeck();
    const unlockedJson = JSON.stringify(unlockedDeck);
    const selfLocked = makeBaseDeck();
    selfLocked.Slides[1].Locked = true;
    selfLocked.Slides[1].LockedByUserID = EDITOR_ID;
    expect(ValidateArtifactContentMutationAgainstLocks(unlockedJson, JSON.stringify(selfLocked), EDITOR_ID, false).Allowed).toBe(true);

    // Non-owner cannot self-lock with AllowEditors=true
    selfLocked.Slides[1].AllowEditors = true;
    const allowEditorsErr = ValidateArtifactContentMutationAgainstLocks(unlockedJson, JSON.stringify(selfLocked), EDITOR_ID, false);
    expect(allowEditorsErr.Allowed).toBe(false);
    expect(allowEditorsErr.Reason).toBe('Cannot modify slide lock metadata without owner permission.');

    // Non-owner can unlock their own locked slide/region, but third party cannot
    const editorOwned = makeBaseDeck();
    editorOwned.Slides[1].Locked = true;
    editorOwned.Slides[1].LockedByUserID = EDITOR_ID;
    const editorOwnedJson = JSON.stringify(editorOwned);
    expect(ValidateArtifactContentMutationAgainstLocks(editorOwnedJson, unlockedJson, EDITOR_ID, false).Allowed).toBe(true);
    expect(ValidateArtifactContentMutationAgainstLocks(editorOwnedJson, unlockedJson, THIRD_ID, false).Allowed).toBe(false);

    // Adding a new slide with another user's lock is rejected
    const addedLocked = makeBaseDeck();
    addedLocked.Slides.push({
      SlideID: 'slide-3',
      SlideNumber: 3,
      Layout: 'Blank',
      Title: 'Added',
      SpeakerNotes: '',
      Locked: true,
      LockedByUserID: OWNER_ID,
      Regions: [],
    });
    const addErr = ValidateArtifactContentMutationAgainstLocks(unlockedJson, JSON.stringify(addedLocked), EDITOR_ID, false);
    expect(addErr).toEqual({
      Allowed: false,
      Reason: 'Cannot create locked slide with another user as LockedByUserID.',
    });
  });

  it('enforces workbook worksheet deletion, rule mutation, overlapping ranges, structural edits, and cell edits', () => {
    const prevWb = makeBaseWorkbook();
    prevWb.Worksheets[0].ProtectedRanges = [{ RangeID: 'pr-1', Range: 'A1:B2', LockedByUserID: OWNER_ID, Description: 'Core' }];
    const prevJson = JSON.stringify(prevWb);

    // Deleting worksheet with protected ranges is blocked for non-owner, allowed for owner
    const deletedSheetWb = makeBaseWorkbook();
    deletedSheetWb.Worksheets = [deletedSheetWb.Worksheets[1]];
    expect(ValidateArtifactContentMutationAgainstLocks(prevJson, JSON.stringify(deletedSheetWb), EDITOR_ID, false)).toEqual({
      Allowed: false,
      Reason: "Cannot delete worksheet 'Main' containing protected ranges.",
    });
    expect(ValidateArtifactContentMutationAgainstLocks(prevJson, JSON.stringify(deletedSheetWb), OWNER_ID, true).Allowed).toBe(true);

    // Altering protected range description/metadata by non-owner is blocked
    const alteredMetaWb = JSON.parse(prevJson) as WorkbookSpec;
    alteredMetaWb.Worksheets[0].ProtectedRanges![0].Description = 'Changed';
    expect(ValidateArtifactContentMutationAgainstLocks(prevJson, JSON.stringify(alteredMetaWb), EDITOR_ID, false)).toEqual({
      Allowed: false,
      Reason: "Cannot alter or remove protected range 'A1:B2' without owner permission.",
    });

    // Adding overlapping protected range by non-owner is blocked; non-overlapping self-lock is allowed
    const overlapWb = JSON.parse(prevJson) as WorkbookSpec;
    overlapWb.Worksheets[0].ProtectedRanges!.push({
      RangeID: 'pr-2',
      Range: 'B2:C3',
      LockedByUserID: EDITOR_ID,
    });
    expect(ValidateArtifactContentMutationAgainstLocks(prevJson, JSON.stringify(overlapWb), EDITOR_ID, false)).toEqual({
      Allowed: false,
      Reason: "Cannot add protected range 'B2:C3' overlapping locked range 'A1:B2'.",
    });

    const disjointWb = JSON.parse(prevJson) as WorkbookSpec;
    disjointWb.Worksheets[0].ProtectedRanges!.push({
      RangeID: 'pr-2',
      Range: 'D4:E5',
      LockedByUserID: EDITOR_ID,
    });
    expect(ValidateArtifactContentMutationAgainstLocks(prevJson, JSON.stringify(disjointWb), EDITOR_ID, false).Allowed).toBe(true);

    // Row insert before protected endRow is blocked; row append after endRow is allowed
    const insertRowBeforeWb = JSON.parse(prevJson) as WorkbookSpec;
    insertRowBeforeWb.Worksheets[0].Rows.unshift({ RowID: 'inserted-row', Index: 1 });
    expect(ValidateArtifactContentMutationAgainstLocks(prevJson, JSON.stringify(insertRowBeforeWb), EDITOR_ID, false).Allowed).toBe(false);

    const appendRowAfterWb = JSON.parse(prevJson) as WorkbookSpec;
    appendRowAfterWb.Worksheets[0].Rows.push({ RowID: 'appended-row', Index: appendRowAfterWb.Worksheets[0].Rows.length + 1 });
    expect(ValidateArtifactContentMutationAgainstLocks(prevJson, JSON.stringify(appendRowAfterWb), EDITOR_ID, false).Allowed).toBe(true);

    // SortSpec or MergeRanges alteration is blocked when protected ranges apply to actor
    const sortWb = JSON.parse(prevJson) as WorkbookSpec;
    sortWb.Worksheets[0].SortSpec = { ColumnLetter: 'A', Direction: 'asc' };
    expect(ValidateArtifactContentMutationAgainstLocks(prevJson, JSON.stringify(sortWb), EDITOR_ID, false)).toEqual({
      Allowed: false,
      Reason: "Cannot alter sort specification on worksheet with protected range 'A1:B2'.",
    });

    const mergeWb = JSON.parse(prevJson) as WorkbookSpec;
    mergeWb.Worksheets[0].MergeRanges = ['C1:D1'];
    const mergePreParsed = new Map<string, WorkbookSpec>([
      [MakePreParsedWorkbookCacheKey(prevJson, null), prevWb],
      [MakePreParsedWorkbookCacheKey('next-merged', null), mergeWb],
    ]);
    expect(
      ValidateArtifactContentMutationAgainstLocks(prevJson, 'next-merged', EDITOR_ID, false, {
        preParsedWorkbooks: mergePreParsed,
      }),
    ).toEqual({
      Allowed: false,
      Reason: "Cannot alter merged ranges on worksheet with protected range 'A1:B2'.",
    });

    // New worksheet added with spoofed LockedByUserID is blocked
    const newSheetWb = JSON.parse(prevJson) as WorkbookSpec;
    newSheetWb.Worksheets.push({
      ...makeBaseWorkbook().Worksheets[1],
      SheetID: 'sheet-3',
      Name: 'NewSheet',
      ProtectedRanges: [{ RangeID: 'pr-new', Range: 'A1', LockedByUserID: OWNER_ID }],
    });
    expect(ValidateArtifactContentMutationAgainstLocks(prevJson, JSON.stringify(newSheetWb), EDITOR_ID, false)).toEqual({
      Allowed: false,
      Reason: "Cannot create protected range 'A1' with spoofed LockedByUserID.",
    });
  });

  it('rejects non-owner adding owner-only or spoofed markdown document locks', () => {
    const baseDoc = '# Title\n\nParagraph';
    const addOwnerLock = [baseDoc, `<!-- mj-lock: owner-only user=${EDITOR_ID} -->`, '## Secret'].join('\n');
    const resOwnerOnly = ValidateArtifactContentMutationAgainstLocks(baseDoc, addOwnerLock, EDITOR_ID, false);
    expect(resOwnerOnly.Allowed).toBe(false);
    expect(resOwnerOnly.Reason).toContain('Cannot add document lock');

    const addSpoofedLock = [baseDoc, `<!-- mj-lock: editors user=${OWNER_ID} -->`, '## Spoofed'].join('\n');
    const resSpoofed = ValidateArtifactContentMutationAgainstLocks(baseDoc, addSpoofedLock, EDITOR_ID, false);
    expect(resSpoofed.Allowed).toBe(false);
  });

  it('rejects malformed slide and workbook payloads and preserves Spreadsheet limit error messages', () => {
    const lockedDeck = makeBaseDeck();
    lockedDeck.Slides[0].Locked = true;
    lockedDeck.Slides[0].LockedByUserID = OWNER_ID;
    const prevSlides = JSON.stringify(lockedDeck);
    const malformedSlides = '{"Slides":[{"SlideID":"s1", broken';
    expect(ValidateArtifactContentMutationAgainstLocks(prevSlides, malformedSlides, EDITOR_ID, false).Allowed).toBe(false);

    const lockedWb = makeBaseWorkbook();
    lockedWb.Worksheets[0].ProtectedRanges = [{ RangeID: 'pr-1', Range: 'A1', LockedByUserID: OWNER_ID }];
    const prevWb = JSON.stringify(lockedWb);
    const malformedWb = '{"Worksheets":[{"SheetID":"sheet-1", broken';
    expect(ValidateArtifactContentMutationAgainstLocks(prevWb, malformedWb, EDITOR_ID, false).Allowed).toBe(false);

    const corruptXlsx = 'UEsDB_corrupt_zip_payload';
    expect(ValidateArtifactContentMutationAgainstLocks(prevWb, corruptXlsx, EDITOR_ID, false)).toEqual({
      Allowed: false,
      Reason: 'Write rejected: malformed update to structured workbook with protected ranges.',
    });

    const oversizedWb = makeBaseWorkbook();
    oversizedWb.Worksheets[0].ProtectedRanges = Array.from({ length: 2050 }, (_, i) => ({
      RangeID: `pr-${i}`,
      Range: `A${i + 1}`,
      LockedByUserID: OWNER_ID,
    }));
    const limitErr = ValidateArtifactContentMutationAgainstLocks('', JSON.stringify(oversizedWb), OWNER_ID, true);
    expect(limitErr.Allowed).toBe(false);
    expect(limitErr.Reason).toMatch(/^Spreadsheet /);
  });

  it('handles column structural edits, unparseable rules, AllowEditors overrides, and wide/col/row overlap variants', () => {
    const prevWb = makeBaseWorkbook();
    prevWb.Worksheets[0].ProtectedRanges = [{ RangeID: 'pr-col', Range: 'B1:C2', LockedByUserID: OWNER_ID }];
    const prevJson = JSON.stringify(prevWb);

    // Column reorder/insert inside protected endCol=3 is blocked; append after endCol is allowed
    const insertColBefore = JSON.parse(prevJson) as WorkbookSpec;
    insertColBefore.Worksheets[0].Columns.unshift({
      ColumnID: 'inserted-col',
      Index: 1,
      Letter: 'A',
      Width: 100,
      Hidden: false,
    });
    expect(ValidateArtifactContentMutationAgainstLocks(prevJson, JSON.stringify(insertColBefore), EDITOR_ID, false).Allowed).toBe(false);

    const appendColAfter = JSON.parse(prevJson) as WorkbookSpec;
    appendColAfter.Worksheets[0].Columns.push({
      ColumnID: 'appended-col',
      Index: 9,
      Letter: 'I',
      Width: 100,
      Hidden: false,
    });
    expect(ValidateArtifactContentMutationAgainstLocks(prevJson, JSON.stringify(appendColAfter), EDITOR_ID, false).Allowed).toBe(true);

    // Unparseable existing rule blocks non-owner structural edit and new rules, while owner is allowed
    const invalidExisting = makeBaseWorkbook();
    invalidExisting.Worksheets[0].ProtectedRanges = [{ RangeID: 'pr-bad', Range: 'NOT_A_RANGE', LockedByUserID: OWNER_ID }];
    const invalidPrevJson = JSON.stringify(invalidExisting);
    const editedInvalid = JSON.parse(invalidPrevJson) as WorkbookSpec;
    editedInvalid.Worksheets[0].Cells['A1'] = {
      Address: 'A1',
      RowID: editedInvalid.Worksheets[0].Rows[0].RowID,
      ColumnID: editedInvalid.Worksheets[0].Columns[0].ColumnID,
      RawValue: 'changed',
    };
    expect(ValidateArtifactContentMutationAgainstLocks(invalidPrevJson, JSON.stringify(editedInvalid), EDITOR_ID, false)).toEqual({
      Allowed: false,
      Reason: "Blocked structural edit: invalid protected range 'NOT_A_RANGE'.",
    });
    expect(ValidateArtifactContentMutationAgainstLocks(invalidPrevJson, JSON.stringify(editedInvalid), OWNER_ID, true).Allowed).toBe(true);

    // Adding invalid range address or overlapping unparseable rule
    const addInvalidRange = JSON.parse(prevJson) as WorkbookSpec;
    addInvalidRange.Worksheets[0].ProtectedRanges!.push({
      RangeID: 'pr-new-bad',
      Range: 'INVALID!!',
      LockedByUserID: EDITOR_ID,
    });
    expect(ValidateArtifactContentMutationAgainstLocks(prevJson, JSON.stringify(addInvalidRange), EDITOR_ID, false)).toEqual({
      Allowed: false,
      Reason: "Invalid protected range address 'INVALID!!'.",
    });

    const addOverUnparsed = JSON.parse(invalidPrevJson) as WorkbookSpec;
    addOverUnparsed.Worksheets[0].ProtectedRanges!.push({
      RangeID: 'pr-new',
      Range: 'A1:B2',
      LockedByUserID: EDITOR_ID,
    });
    expect(ValidateArtifactContentMutationAgainstLocks(invalidPrevJson, JSON.stringify(addOverUnparsed), EDITOR_ID, false)).toEqual({
      Allowed: false,
      Reason: "Cannot add protected range 'A1:B2' overlapping locked range 'NOT_A_RANGE'.",
    });

    // AllowEditors: true allows editor cell edits and overlapping new rules
    const editorAllowedWb = makeBaseWorkbook();
    editorAllowedWb.Worksheets[0].ProtectedRanges = [{ RangeID: 'pr-ed', Range: 'A1:B2', LockedByUserID: OWNER_ID, AllowEditors: true }];
    const editorAllowedJson = JSON.stringify(editorAllowedWb);
    const editorMutated = JSON.parse(editorAllowedJson) as WorkbookSpec;
    editorMutated.Worksheets[0].Cells['A1'] = {
      Address: 'A1',
      RowID: editorMutated.Worksheets[0].Rows[0].RowID,
      ColumnID: editorMutated.Worksheets[0].Columns[0].ColumnID,
      RawValue: 'EditorUpdated',
    };
    editorMutated.Worksheets[0].ProtectedRanges!.push({
      RangeID: 'pr-ed-overlap',
      Range: 'B2:C3',
      LockedByUserID: EDITOR_ID,
    });
    expect(ValidateArtifactContentMutationAgainstLocks(editorAllowedJson, JSON.stringify(editorMutated), EDITOR_ID, false).Allowed).toBe(true);

    // Wide (>64x64) overlap with row-narrow, col-narrow, and wide rules
    const widePrev = makeBaseWorkbook();
    widePrev.Worksheets[0].ProtectedRanges = [{ RangeID: 'pr-wide', Range: 'B2:BZ200', LockedByUserID: OWNER_ID }];
    const widePrevJson = JSON.stringify(widePrev);
    const wideAddWide = JSON.parse(widePrevJson) as WorkbookSpec;
    wideAddWide.Worksheets[0].ProtectedRanges!.push({
      RangeID: 'pr-wide-2',
      Range: 'C10:CA250',
      LockedByUserID: EDITOR_ID,
    });
    expect(ValidateArtifactContentMutationAgainstLocks(widePrevJson, JSON.stringify(wideAddWide), EDITOR_ID, false).Allowed).toBe(false);

    const wideAddColNarrow = JSON.parse(widePrevJson) as WorkbookSpec;
    wideAddColNarrow.Worksheets[0].ProtectedRanges!.push({
      RangeID: 'pr-col-narrow',
      Range: 'C1:D200',
      LockedByUserID: EDITOR_ID,
    });
    expect(ValidateArtifactContentMutationAgainstLocks(widePrevJson, JSON.stringify(wideAddColNarrow), EDITOR_ID, false).Allowed).toBe(false);
  });

  it('enforces region-level self-lock rules and new region lock ownership checks', () => {
    const base = makeBaseDeck();
    const baseJson = JSON.stringify(base);

    // Non-owner can self-lock a region when AllowEditors is false
    const selfLockReg = makeBaseDeck();
    selfLockReg.Slides[0].Regions[0].Locked = true;
    selfLockReg.Slides[0].Regions[0].LockedByUserID = EDITOR_ID;
    expect(ValidateArtifactContentMutationAgainstLocks(baseJson, JSON.stringify(selfLockReg), EDITOR_ID, false).Allowed).toBe(true);

    // Non-owner cannot self-lock a region with AllowEditors=true
    selfLockReg.Slides[0].Regions[0].AllowEditors = true;
    expect(ValidateArtifactContentMutationAgainstLocks(baseJson, JSON.stringify(selfLockReg), EDITOR_ID, false)).toEqual({
      Allowed: false,
      Reason: 'Cannot modify slide region lock metadata without owner permission.',
    });

    // Adding a new locked region on an existing slide with another user's LockedByUserID is rejected
    const addLockedRegion = makeBaseDeck();
    addLockedRegion.Slides[0].Regions.push({
      RegionID: 'reg-new',
      Label: 'New',
      Kind: 'rich-text',
      MarkdownContent: 'x',
      Locked: true,
      LockedByUserID: OWNER_ID,
    });
    expect(ValidateArtifactContentMutationAgainstLocks(baseJson, JSON.stringify(addLockedRegion), EDITOR_ID, false)).toEqual({
      Allowed: false,
      Reason: 'Cannot create locked region with another user as LockedByUserID.',
    });
  });
});
