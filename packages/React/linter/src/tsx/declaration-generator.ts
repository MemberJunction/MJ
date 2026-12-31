import { createHash } from 'node:crypto';
import ts from 'typescript';
import { TypeScriptTypeFromSQLType } from '@memberjunction/core';
import {
  IsComponentOperationDataRequirement,
  IsJsonObject,
  ResolveAllowedOperations,
  ResolveAllowedViews,
  ResolveComponentLanguage,
  type ComponentDataRequirements,
  type ComponentLibraryDependency,
  type ComponentEntityDataRequirement,
  type ComponentEvent,
  type ComponentEventParameter,
  type ComponentOperationDataRequirement,
  type ComponentProperty,
  type ComponentQueryDataRequirement,
  type ComponentQueryParameterValue,
  type ComponentSpec,
  type ComponentTypeDefinition,
  type ComponentViewDataRequirement,
  type JsonObject,
  type SimpleEntityFieldInfo,
  type SimpleQueryFieldInfo,
} from '@memberjunction/interactive-component-types';
import { ResolveHostRoleProps } from './host-role-props';
import { EmitCatalogDeclarations } from './catalog-declarations';
import type { DeclarationGeneratorOptions, GeneratedDeclarationsResult } from './types';

interface NormalizedFieldDescriptor {
  Name: string;
  Type?: string;
  AllowsNull: boolean;
  PossibleValues?: readonly string[];
}

interface ResolvedEntityContract {
  EntityName: string;
  InterfaceName: string;
  Fields: NormalizedFieldDescriptor[];
  HasOpenIndexFallback: boolean;
  /** Metadata fields the spec did not declare; accessing one is a medium, not critical, finding. */
  UndeclaredMetadataFields: string[];
}

interface ResolvedQueryContract {
  QueryName: string;
  CategoryPath: string;
  RowInterfaceName: string;
  ParamsInterfaceName: string;
  Fields: NormalizedFieldDescriptor[];
  Parameters: readonly ComponentQueryParameterValue[];
  HasRequiredParams: boolean;
  HasOpenIndexFallback: boolean;
}

interface ResolvedDependencyContract {
  Name: string;
  IsUtility: boolean;
  Code?: string;
  PropsInterfaceName: string;
  HasDeclaredContract: boolean;
  TypeDefinitions?: ComponentSpec['typeDefinitions'];
  Properties: readonly ComponentProperty[];
  Events: readonly ComponentEvent[];
}

const RESERVED_HOST_PROP_NAMES = new Set<string>([
  'data',
  'utilities',
  'styles',
  'callbacks',
  'primitives',
  'displays',
  'components',
  'userState',
  'savedUserSettings',
  'onSaveUserSettings',
  'onStateChanged',
]);

const EXPLICIT_DATE_TYPES = new Set<string>([
  'date',
  'datetime',
  'datetime2',
  'smalldatetime',
  'datetimeoffset',
  'time',
  'timestamp',
  'timestamptz',
  'timetz',
]);

const EXPLICIT_JS_PRIMITIVE_TYPES = new Set<string>(['string', 'number', 'boolean']);

function escapeStringLiteral(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n');
}

function trimUnderscores(value: string): string {
  let start = 0;
  let end = value.length;
  // Index-based scan avoids polynomial backtracking from /^_+|_+$/g on long underscore runs.
  while (start < end && value.charCodeAt(start) === 95) {
    start++;
  }
  while (end > start && value.charCodeAt(end - 1) === 95) {
    end--;
  }
  return value.slice(start, end);
}

function toSafeIdentifier(raw: string, prefix: string): string {
  const cleaned = trimUnderscores(raw.replace(/[^A-Za-z0-9_]+/g, '_'));
  const base = cleaned.length > 0 ? cleaned : 'Anonymous';
  return /^[0-9]/.test(base) ? `${prefix}_${base}` : base;
}

function allocateUniqueIdentifier(raw: string, prefix: string, used: Set<string>): string {
  const candidateBase = toSafeIdentifier(raw, prefix);
  const candidate = `${prefix}_${candidateBase}`;
  if (!used.has(candidate)) {
    used.add(candidate);
    return candidate;
  }
  let suffix = 2;
  while (used.has(`${candidate}_${suffix}`)) {
    suffix++;
  }
  const unique = `${candidate}_${suffix}`;
  used.add(unique);
  return unique;
}

function normalizePropertyKey(name: string): string {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name) ? name : `'${escapeStringLiteral(name)}'`;
}

function readFieldString(field: object, pascalKey: string, camelKey: string): string | undefined {
  const pascalVal = Reflect.get(field, pascalKey);
  if (typeof pascalVal === 'string') {
    return pascalVal;
  }
  const camelVal = Reflect.get(field, camelKey);
  return typeof camelVal === 'string' ? camelVal : undefined;
}

function readFieldBoolean(field: object, pascalKey: string, camelKey: string): boolean | undefined {
  const pascalVal = Reflect.get(field, pascalKey);
  if (typeof pascalVal === 'boolean') {
    return pascalVal;
  }
  const camelVal = Reflect.get(field, camelKey);
  return typeof camelVal === 'boolean' ? camelVal : undefined;
}

function readFieldStringArray(field: object, key: string): readonly string[] | undefined {
  const val = Reflect.get(field, key);
  if (!Array.isArray(val)) {
    return undefined;
  }
  return val.filter((v): v is string => typeof v === 'string');
}

function readEntityFieldsList(entity: object): readonly SimpleEntityFieldInfo[] | undefined {
  const pascalVal = Reflect.get(entity, 'Fields');
  if (Array.isArray(pascalVal)) {
    return pascalVal as readonly SimpleEntityFieldInfo[];
  }
  const camelVal = Reflect.get(entity, 'fields');
  return Array.isArray(camelVal) ? (camelVal as readonly SimpleEntityFieldInfo[]) : undefined;
}

function normalizeFieldDescriptor(
  field: SimpleEntityFieldInfo | SimpleQueryFieldInfo,
): NormalizedFieldDescriptor | null {
  const name = readFieldString(field, 'Name', 'name');
  if (!name || name.trim().length === 0) {
    return null;
  }
  const type = readFieldString(field, 'Type', 'type');
  const allowsNullRaw = readFieldBoolean(field, 'AllowsNull', 'allowsNull');
  const nullableRaw = readFieldBoolean(field, 'nullable', 'nullable');
  const possibleValues = readFieldStringArray(field, 'possibleValues');

  return {
    Name: name,
    Type: type,
    AllowsNull: allowsNullRaw === true || nullableRaw === true,
    PossibleValues: possibleValues,
  };
}

function stripSqlTypePrecision(rawType: string): string {
  const parenIndex = rawType.indexOf('(');
  const base = parenIndex >= 0 ? rawType.slice(0, parenIndex) : rawType;
  return base.trim().toLowerCase();
}

function mapSqlTypeToWireTs(
  rawType: string | undefined,
  allowsNull: boolean,
  possibleValues: readonly string[] | undefined,
  wireSource: 'runview' | 'runquery',
): string {
  let baseType: string;

  if (possibleValues && possibleValues.length > 0) {
    baseType = possibleValues.map((v) => `'${escapeStringLiteral(v)}'`).join(' | ');
  } else if (!rawType || rawType.trim().length === 0) {
    baseType = wireSource === 'runview' ? 'MJRunViewCellValue' : 'MJJsonValue';
  } else {
    const normalized = stripSqlTypePrecision(rawType);
    if (EXPLICIT_JS_PRIMITIVE_TYPES.has(normalized)) {
      baseType = normalized;
    } else if (EXPLICIT_DATE_TYPES.has(normalized)) {
      baseType = wireSource === 'runview' ? 'Date' : 'string';
    } else {
      const tsType = TypeScriptTypeFromSQLType(normalized);
      baseType = tsType === 'Date'
        ? (wireSource === 'runview' ? 'Date' : 'string')
        : tsType;
    }
  }

  return allowsNull && !baseType.endsWith('| null') && baseType !== 'MJRunViewCellValue'
    ? `${baseType} | null`
    : baseType;
}

interface ResolvedEntityMetadataLookup {
  exact: Map<string, NormalizedFieldDescriptor>;
  lower: Map<string, NormalizedFieldDescriptor>;
}

function resolveEntityMetadataFields(
  entityName: string,
  specFieldMetadata: readonly SimpleEntityFieldInfo[] | undefined,
  options: DeclarationGeneratorOptions | undefined,
): ResolvedEntityMetadataLookup {
  const exact = new Map<string, NormalizedFieldDescriptor>();
  const lower = new Map<string, NormalizedFieldDescriptor>();

  const addAll = (list: readonly SimpleEntityFieldInfo[] | undefined) => {
    if (!list) return;
    for (const raw of list) {
      const normalized = normalizeFieldDescriptor(raw);
      if (normalized && !exact.has(normalized.Name)) {
        exact.set(normalized.Name, normalized);
        const lowerKey = normalized.Name.toLowerCase();
        if (!lower.has(lowerKey)) {
          lower.set(lowerKey, normalized);
        }
      }
    }
  };

  addAll(specFieldMetadata);

  if (options?.entityMetadata) {
    const match = options.entityMetadata.find((e) => readFieldString(e, 'Name', 'name') === entityName);
    if (match) {
      addAll(readEntityFieldsList(match));
    }
  }

  if (options?.entityMetadataResolver) {
    const resolved = options.entityMetadataResolver(entityName);
    if (Array.isArray(resolved)) {
      addAll(resolved);
    } else if (resolved && typeof resolved === 'object') {
      addAll(readEntityFieldsList(resolved));
    }
  }

  return { exact, lower };
}

function findUndeclaredMetadataFields(
  metadataLookup: ResolvedEntityMetadataLookup,
  emittedFields: readonly NormalizedFieldDescriptor[],
): string[] {
  const emitted = new Set(emittedFields.map((f) => f.Name.toLowerCase()));
  return [...metadataLookup.exact.keys()].filter((name) => !emitted.has(name.toLowerCase()));
}

function buildEntityContracts(
  entities: readonly ComponentEntityDataRequirement[],
  options: DeclarationGeneratorOptions | undefined,
  usedNames: Set<string>,
  warnings: string[],
): ResolvedEntityContract[] {
  const contracts: ResolvedEntityContract[] = [];

  for (const entity of entities) {
    if (!entity.name) continue;
    const interfaceName = allocateUniqueIdentifier(entity.name, 'EntityRow', usedNames);
    const metadataLookup = resolveEntityMetadataFields(entity.name, entity.fieldMetadata, options);

    const declaredNames: string[] = [];
    const seenDeclared = new Set<string>();
    for (const group of [entity.displayFields, entity.filterFields, entity.sortFields]) {
      if (!Array.isArray(group)) continue;
      for (const fieldName of group) {
        if (typeof fieldName === 'string' && fieldName.trim().length > 0 && !seenDeclared.has(fieldName)) {
          seenDeclared.add(fieldName);
          declaredNames.push(fieldName);
        }
      }
    }

    const fields: NormalizedFieldDescriptor[] = [];
    let hasOpenIndexFallback = false;

    if (declaredNames.length > 0) {
      for (const fieldName of declaredNames) {
        const exactMeta = metadataLookup.exact.get(fieldName);
        if (exactMeta) {
          fields.push(exactMeta);
          continue;
        }
        const caseInsensitiveMeta = metadataLookup.lower.get(fieldName.toLowerCase());
        if (caseInsensitiveMeta) {
          warnings.push(
            `Entity "${entity.name}" field "${fieldName}" differs in casing from metadata field "${caseInsensitiveMeta.Name}"; using strict type from "${caseInsensitiveMeta.Name}".`,
          );
          fields.push({
            ...caseInsensitiveMeta,
            Name: fieldName,
          });
        } else {
          warnings.push(
            `Entity "${entity.name}" field "${fieldName}" has no fieldMetadata and no metadata resolver entry; falling back to MJRunViewCellValue.`,
          );
          fields.push({
            Name: fieldName,
            Type: undefined,
            AllowsNull: true,
          });
        }
      }
    } else if (metadataLookup.exact.size > 0) {
      for (const meta of metadataLookup.exact.values()) {
        fields.push(meta);
      }
    } else {
      hasOpenIndexFallback = true;
      warnings.push(
        `Entity "${entity.name}" has neither declared fields nor fieldMetadata; emitting index fallback.`,
      );
    }

    contracts.push({
      EntityName: entity.name,
      InterfaceName: interfaceName,
      Fields: fields,
      HasOpenIndexFallback: hasOpenIndexFallback,
      UndeclaredMetadataFields: findUndeclaredMetadataFields(metadataLookup, fields),
    });
  }

  return contracts;
}

function buildQueryContracts(
  queries: readonly ComponentQueryDataRequirement[],
  usedNames: Set<string>,
  warnings: string[],
): ResolvedQueryContract[] {
  const contracts: ResolvedQueryContract[] = [];

  for (const query of queries) {
    if (!query.name) continue;
    const rowInterfaceName = allocateUniqueIdentifier(query.name, 'QueryRow', usedNames);
    const paramsInterfaceName = allocateUniqueIdentifier(query.name, 'QueryParams', usedNames);

    const fields: NormalizedFieldDescriptor[] = [];
    if (Array.isArray(query.fields)) {
      for (const rawField of query.fields) {
        const normalized = normalizeFieldDescriptor(rawField);
        if (normalized) {
          fields.push(normalized);
        }
      }
    }
    const hasOpenIndexFallback = fields.length === 0;
    if (hasOpenIndexFallback) {
      warnings.push(`Query "${query.name}" has no declared fields; emitting index fallback.`);
    }

    const parameters = Array.isArray(query.parameters) ? query.parameters : [];
    const hasRequiredParams = parameters.some((p) => p.isRequired === true || p.value === '@runtime');

    contracts.push({
      QueryName: query.name,
      CategoryPath: query.categoryPath ?? '',
      RowInterfaceName: rowInterfaceName,
      ParamsInterfaceName: paramsInterfaceName,
      Fields: fields,
      Parameters: parameters,
      HasRequiredParams: hasRequiredParams,
      HasOpenIndexFallback: hasOpenIndexFallback,
    });
  }

  return contracts;
}

function collectAllowedOperations(
  requirements: ComponentDataRequirements | undefined,
  warnings: string[],
): ComponentOperationDataRequirement[] {
  if (!requirements) {
    return [];
  }
  const merged: ComponentOperationDataRequirement[] = [];
  const seenKeys = new Set<string>();

  for (const op of ResolveAllowedOperations(requirements)) {
    if (!seenKeys.has(op.operationKey)) {
      seenKeys.add(op.operationKey);
      merged.push(op);
    }
  }

  const remoteOps = Reflect.get(requirements, 'remoteOperations');
  if (Array.isArray(remoteOps)) {
    for (const entry of remoteOps) {
      if (IsComponentOperationDataRequirement(entry)) {
        if (!seenKeys.has(entry.operationKey)) {
          seenKeys.add(entry.operationKey);
          merged.push(entry);
        }
      } else {
        warnings.push('Ignored invalid entry in dataRequirements.remoteOperations.');
      }
    }
  }

  return merged;
}

type PropertyTypeTranslationContext = 'root-prop' | 'dependency-prop' | 'event-param';

function splitTopLevelTypeArgs(input: string, delimiter: string): string[] {
  const parts: string[] = [];
  let angleDepth = 0;
  let parenDepth = 0;
  let braceDepth = 0;
  let bracketDepth = 0;
  let quote: "'" | '"' | null = null;
  let current = '';

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (quote !== null) {
      current += ch;
      if (ch === '\\' && i + 1 < input.length) {
        current += input[++i];
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      current += ch;
      continue;
    }

    if (ch === '<') angleDepth++;
    else if (ch === '>' && angleDepth > 0) angleDepth--;
    else if (ch === '(') parenDepth++;
    else if (ch === ')' && parenDepth > 0) parenDepth--;
    else if (ch === '{') braceDepth++;
    else if (ch === '}' && braceDepth > 0) braceDepth--;
    else if (ch === '[') bracketDepth++;
    else if (ch === ']' && bracketDepth > 0) bracketDepth--;

    if (
      angleDepth === 0 &&
      parenDepth === 0 &&
      braceDepth === 0 &&
      bracketDepth === 0 &&
      ch === delimiter
    ) {
      parts.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  if (current.trim().length > 0) {
    parts.push(current.trim());
  }
  return parts;
}

function fallbackScalarForContext(context: PropertyTypeTranslationContext): string {
  return context === 'dependency-prop' ? 'MJRunViewCellValue' : 'MJJsonValue';
}

function fallbackObjectForContext(context: PropertyTypeTranslationContext): string {
  return context === 'dependency-prop'
    ? 'Readonly<Record<string, MJRunViewCellValue>>'
    : 'Record<string, MJJsonValue>';
}

function fallbackArrayForContext(context: PropertyTypeTranslationContext): string {
  return context === 'dependency-prop'
    ? 'readonly (Readonly<Record<string, MJRunViewCellValue>> | MJRunViewCellValue)[]'
    : 'readonly MJJsonValue[]';
}

function translateTsTypeNode(
  node: ts.TypeNode,
  sf: ts.SourceFile,
  typeDefNameMap: ReadonlyMap<string, string>,
  context: PropertyTypeTranslationContext,
): string | null {
  switch (node.kind) {
    case ts.SyntaxKind.StringKeyword:
      return 'string';
    case ts.SyntaxKind.NumberKeyword:
      return 'number';
    case ts.SyntaxKind.BooleanKeyword:
      return 'boolean';
    case ts.SyntaxKind.VoidKeyword:
      return 'void';
    case ts.SyntaxKind.UndefinedKeyword:
      return 'undefined';
    case ts.SyntaxKind.NullKeyword:
      return 'null';
    case ts.SyntaxKind.NeverKeyword:
      return 'never';
    case ts.SyntaxKind.BigIntKeyword:
      return 'bigint';
    case ts.SyntaxKind.ObjectKeyword:
      return fallbackObjectForContext(context);
    case ts.SyntaxKind.AnyKeyword:
    case ts.SyntaxKind.UnknownKeyword:
      return fallbackScalarForContext(context);
  }

  if (ts.isParenthesizedTypeNode(node)) {
    const inner = translateTsTypeNode(node.type, sf, typeDefNameMap, context);
    return inner ? `(${inner})` : null;
  }

  if (ts.isUnionTypeNode(node)) {
    const parts: string[] = [];
    for (const member of node.types) {
      const translated = translateTsTypeNode(member, sf, typeDefNameMap, context);
      if (!translated) return null;
      parts.push(translated);
    }
    return parts.join(' | ');
  }

  if (ts.isIntersectionTypeNode(node)) {
    const parts: string[] = [];
    for (const member of node.types) {
      const translated = translateTsTypeNode(member, sf, typeDefNameMap, context);
      if (!translated) return null;
      parts.push(translated);
    }
    return parts.join(' & ');
  }

  if (ts.isTypeLiteralNode(node)) {
    if (node.members.length === 0) {
      return 'Record<string, never>';
    }
    const emitted: string[] = [];
    for (const member of node.members) {
      if (ts.isPropertySignature(member)) {
        const isReadonly = member.modifiers?.some((m) => m.kind === ts.SyntaxKind.ReadonlyKeyword) ?? false;
        let key: string | null = null;
        if (ts.isIdentifier(member.name) || ts.isStringLiteral(member.name)) {
          key = normalizePropertyKey(member.name.text);
        } else if (ts.isNumericLiteral(member.name)) {
          key = member.name.text;
        }
        if (!key) return null;
        const valTs = member.type
          ? translateTsTypeNode(member.type, sf, typeDefNameMap, context)
          : fallbackScalarForContext(context);
        if (!valTs) return null;
        emitted.push(`${isReadonly ? 'readonly ' : ''}${key}${member.questionToken ? '?' : ''}: ${valTs}`);
        continue;
      }
      if (ts.isIndexSignatureDeclaration(member) && member.parameters.length === 1) {
        const param = member.parameters[0];
        const paramName = ts.isIdentifier(param.name) ? param.name.text : 'key';
        const paramType = param.type ? translateTsTypeNode(param.type, sf, typeDefNameMap, context) : 'string';
        const valTs = translateTsTypeNode(member.type, sf, typeDefNameMap, context);
        if (!paramType || !valTs) return null;
        const isReadonly = member.modifiers?.some((m) => m.kind === ts.SyntaxKind.ReadonlyKeyword) ?? false;
        emitted.push(`${isReadonly ? 'readonly ' : ''}[${paramName}: ${paramType}]: ${valTs}`);
        continue;
      }
      if (ts.isMethodSignature(member)) {
        let key: string | null = null;
        if (ts.isIdentifier(member.name) || ts.isStringLiteral(member.name)) {
          key = normalizePropertyKey(member.name.text);
        }
        if (!key) return null;
        emitted.push(`${key}${member.questionToken ? '?' : ''}: MJComponentCallbackFn`);
        continue;
      }
      return null;
    }
    return `{ ${emitted.join('; ')} }`;
  }

  if (ts.isTypeOperatorNode(node)) {
    if (node.operator === ts.SyntaxKind.ReadonlyKeyword) {
      const inner = translateTsTypeNode(node.type, sf, typeDefNameMap, context);
      return inner ? `readonly ${inner}` : null;
    }
    if (node.operator === ts.SyntaxKind.KeyOfKeyword) {
      return fallbackScalarForContext(context);
    }
    return null;
  }

  if (ts.isArrayTypeNode(node)) {
    if (
      context === 'dependency-prop' &&
      (node.elementType.kind === ts.SyntaxKind.AnyKeyword || node.elementType.kind === ts.SyntaxKind.UnknownKeyword)
    ) {
      return fallbackArrayForContext(context);
    }
    const inner = translateTsTypeNode(node.elementType, sf, typeDefNameMap, context);
    if (!inner) return null;
    const needsParens = inner.includes('|') || inner.includes('&') || inner.includes('=>');
    return needsParens ? `Array<${inner}>` : `${inner}[]`;
  }

  if (ts.isTupleTypeNode(node)) {
    const elems: string[] = [];
    for (const el of node.elements) {
      if (ts.isNamedTupleMember(el)) {
        const t = translateTsTypeNode(el.type, sf, typeDefNameMap, context);
        if (!t) return null;
        elems.push(`${el.dotDotDotToken ? '...' : ''}${el.name.text}${el.questionToken ? '?' : ''}: ${t}`);
      } else if (ts.isOptionalTypeNode(el)) {
        const t = translateTsTypeNode(el.type, sf, typeDefNameMap, context);
        if (!t) return null;
        elems.push(`${t}?`);
      } else if (ts.isRestTypeNode(el)) {
        const t = translateTsTypeNode(el.type, sf, typeDefNameMap, context);
        if (!t) return null;
        elems.push(`...${t}`);
      } else {
        const t = translateTsTypeNode(el, sf, typeDefNameMap, context);
        if (!t) return null;
        elems.push(t);
      }
    }
    return `[${elems.join(', ')}]`;
  }

  if (ts.isLiteralTypeNode(node)) {
    const lit = node.literal;
    if (lit.kind === ts.SyntaxKind.NullKeyword) return 'null';
    if (lit.kind === ts.SyntaxKind.TrueKeyword) return 'true';
    if (lit.kind === ts.SyntaxKind.FalseKeyword) return 'false';
    if (ts.isStringLiteral(lit)) return `'${escapeStringLiteral(lit.text)}'`;
    if (ts.isNumericLiteral(lit)) return lit.text;
    if (ts.isPrefixUnaryExpression(lit) && ts.isNumericLiteral(lit.operand)) {
      return lit.getText(sf);
    }
    return null;
  }

  if (ts.isFunctionTypeNode(node)) {
    return 'MJComponentCallbackFn';
  }

  if (ts.isTypeReferenceNode(node)) {
    if (ts.isQualifiedName(node.typeName)) {
      const qualText = node.typeName.getText(sf).replace(/\s+/g, '');
      if (qualText === 'React.ReactNode' || qualText === 'React.ReactElement' || qualText === 'JSX.Element') {
        return 'MJReactNode';
      }
      if (qualText === 'React.CSSProperties') {
        return fallbackObjectForContext(context);
      }
      return fallbackScalarForContext(context);
    }

    if (ts.isIdentifier(node.typeName)) {
      const name = node.typeName.text;
      const args = node.typeArguments;

      if ((name === 'Array' || name === 'ReadonlyArray') && args && args.length === 1) {
        if (
          context === 'dependency-prop' &&
          (args[0].kind === ts.SyntaxKind.AnyKeyword || args[0].kind === ts.SyntaxKind.UnknownKeyword)
        ) {
          return fallbackArrayForContext(context);
        }
        const inner = translateTsTypeNode(args[0], sf, typeDefNameMap, context);
        return inner ? `${name}<${inner}>` : null;
      }

      if (name === 'Record' && args && args.length === 2) {
        const keyTs = translateTsTypeNode(args[0], sf, typeDefNameMap, context);
        if (!keyTs) return null;
        const valArg = args[1];
        const isAnyOrUnknown =
          valArg.kind === ts.SyntaxKind.AnyKeyword || valArg.kind === ts.SyntaxKind.UnknownKeyword;
        // Only widen `Record<K, any|unknown>` to `MJRunViewCellValue` on dependency props (so EntityRow_*
        // with Date fields passes into child components); keep `MJJsonValue` on root props & events so
        // a component's own `Record<string, any>` prop remains assignable to MJ APIs expecting MJJsonValue.
        const valTs = isAnyOrUnknown
          ? context === 'dependency-prop'
            ? 'MJRunViewCellValue'
            : 'MJJsonValue'
          : translateTsTypeNode(valArg, sf, typeDefNameMap, context);
        return valTs ? `Record<${keyTs}, ${valTs}>` : null;
      }

      if (
        (name === 'Partial' || name === 'Required' || name === 'Readonly' || name === 'Promise' || name === 'Set' || name === 'ReadonlySet') &&
        args &&
        args.length === 1
      ) {
        const inner = translateTsTypeNode(args[0], sf, typeDefNameMap, context);
        return inner ? `${name}<${inner}>` : null;
      }

      if ((name === 'Pick' || name === 'Omit' || name === 'Map' || name === 'ReadonlyMap') && args && args.length === 2) {
        const first = translateTsTypeNode(args[0], sf, typeDefNameMap, context);
        const second = translateTsTypeNode(args[1], sf, typeDefNameMap, context);
        return first && second ? `${name}<${first}, ${second}>` : null;
      }

      const customRef = typeDefNameMap.get(name);
      if (customRef) {
        return customRef;
      }

      switch (name.toLowerCase()) {
        case 'string':
          return 'string';
        case 'number':
          return 'number';
        case 'boolean':
          return 'boolean';
        case 'void':
          return 'void';
        case 'null':
          return 'null';
        case 'undefined':
          return 'undefined';
        case 'date':
          return 'Date';
        case 'array':
          return fallbackArrayForContext(context);
        case 'object':
          return fallbackObjectForContext(context);
        case 'function':
          return 'MJComponentCallbackFn';
        case 'any':
        case 'unknown':
          return fallbackScalarForContext(context);
        default:
          // Unresolved custom identifier falls back safely
          return fallbackScalarForContext(context);
      }
    }
  }

  // For any other unrecognized valid TS type sub-node (e.g. indexed access, typeof, conditional type),
  // fall back to the scalar fallback for this sub-node only so enclosing arrays/objects/unions stay intact.
  return fallbackScalarForContext(context);
}

function translateTypeStringWithTsAst(
  trimmed: string,
  typeDefNameMap: ReadonlyMap<string, string>,
  context: PropertyTypeTranslationContext,
): string | null {
  const sf = ts.createSourceFile(
    '__mj_spec_type.ts',
    `type __T = ${trimmed};`,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const parseDiags = (sf as ts.SourceFile & { parseDiagnostics?: readonly ts.Diagnostic[] }).parseDiagnostics;
  if (parseDiags && parseDiags.length > 0) {
    return null;
  }
  if (sf.statements.length !== 1 || !ts.isTypeAliasDeclaration(sf.statements[0])) {
    return null;
  }
  return translateTsTypeNode(sf.statements[0].type, sf, typeDefNameMap, context);
}

/**
 * Translates legacy `ComponentProperty.type` / `ComponentTypeProperty.type` strings
 * (such as `'array'`, `'object'`, `'function'`, `'any'`, `'Array<ColumnDef>'`, inline object
 * literals `{ readonly key?: Type; ... }`, intersections `{ a: string } & { b: number }`,
 * unions, or custom `typeDefinitions` identifiers) into strict, `any`-free TypeScript types.
 */
function translatePropertyTypeToTs(
  rawType: string | undefined,
  typeDefNameMap: ReadonlyMap<string, string>,
  context: PropertyTypeTranslationContext = 'root-prop',
): string {
  if (!rawType || rawType.trim().length === 0) {
    return context === 'dependency-prop' ? 'MJRunViewCellValue' : 'MJJsonValue';
  }
  const trimmed = rawType.trim();

  // Fast path for known custom type definitions and simple keywords
  const customRef = typeDefNameMap.get(trimmed);
  if (customRef) {
    return customRef;
  }

  const lower = trimmed.toLowerCase();
  switch (lower) {
    case 'string':
    case 'number':
    case 'boolean':
    case 'void':
    case 'null':
    case 'undefined':
      return lower;
    case 'date':
      return 'Date';
    case 'array':
      return fallbackArrayForContext(context);
    case 'object':
      return fallbackObjectForContext(context);
    case 'function':
      return 'MJComponentCallbackFn';
    case 'any':
    case 'unknown':
      return fallbackScalarForContext(context);
  }

  // Delegate structured TypeScript type expressions (unions, intersections, inline objects,
  // readonly/optional modifiers, comments, generics, tuples, literals) to the TypeScript parser.
  const astTranslated = translateTypeStringWithTsAst(trimmed, typeDefNameMap, context);
  if (astTranslated !== null) {
    return astTranslated;
  }

  // Safe fallback for prose or non-TS type descriptions
  return trimmed.startsWith('{') ? fallbackObjectForContext(context) : fallbackScalarForContext(context);
}

function mapJsonSchemaToTs(schema: JsonObject | undefined): string {
  if (!schema) {
    return 'Record<string, MJJsonValue>';
  }
  const enumVals = schema.enum;
  if (Array.isArray(enumVals) && enumVals.length > 0) {
    const literals = enumVals
      .filter((v): v is string | number | boolean => typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean')
      .map((v) => (typeof v === 'string' ? `'${escapeStringLiteral(v)}'` : String(v)));
    if (literals.length > 0) {
      return literals.join(' | ');
    }
  }

  const typeVal = schema.type;
  if (typeVal === 'string') return 'string';
  if (typeVal === 'number' || typeVal === 'integer') return 'number';
  if (typeVal === 'boolean') return 'boolean';
  if (typeVal === 'null') return 'null';
  if (typeVal === 'array') {
    const items = IsJsonObject(schema.items) ? mapJsonSchemaToTs(schema.items) : 'MJJsonValue';
    return `Array<${items}>`;
  }
  if (typeVal === 'object' || IsJsonObject(schema.properties)) {
    const props = IsJsonObject(schema.properties) ? schema.properties : null;
    if (!props || Object.keys(props).length === 0) {
      return 'Record<string, MJJsonValue>';
    }
    const requiredSet = new Set<string>(
      Array.isArray(schema.required)
        ? schema.required.filter((r): r is string => typeof r === 'string')
        : [],
    );
    const members: string[] = [];
    for (const [propName, propSchema] of Object.entries(props)) {
      const propTs = IsJsonObject(propSchema) ? mapJsonSchemaToTs(propSchema) : 'MJJsonValue';
      const opt = requiredSet.has(propName) ? '' : '?';
      members.push(`${normalizePropertyKey(propName)}${opt}: ${propTs}`);
    }
    return `{ ${members.join('; ')} }`;
  }
  return 'MJJsonValue';
}

function emitTypeDefinitions(
  typeDefinitions: Record<string, ComponentTypeDefinition> | undefined,
  usedNames: Set<string>,
): { declarations: string; nameMap: Map<string, string> } {
  const nameMap = new Map<string, string>();
  if (!typeDefinitions) {
    return { declarations: '', nameMap };
  }

  for (const rawName of Object.keys(typeDefinitions)) {
    const safe = /^[A-Za-z_][A-Za-z0-9_]*$/.test(rawName) && !usedNames.has(rawName)
      ? rawName
      : allocateUniqueIdentifier(rawName, 'SpecType', usedNames);
    usedNames.add(safe);
    nameMap.set(rawName, safe);
  }

  const blocks: string[] = [];
  for (const [rawName, def] of Object.entries(typeDefinitions)) {
    const safeName = nameMap.get(rawName)!;
    if (Array.isArray(def.allowedValues) && def.allowedValues.length > 0 && (!def.properties || Object.keys(def.properties).length === 0)) {
      const literals = def.allowedValues.map((v) =>
        typeof v === 'string' ? `'${escapeStringLiteral(v)}'` : String(v),
      );
      blocks.push(`type ${safeName} = ${literals.join(' | ')};`);
      continue;
    }

    const extendsName = def.extends ? nameMap.get(def.extends) : undefined;
    const extendsClause = extendsName ? ` extends ${extendsName}` : '';
    const lines: string[] = [`interface ${safeName}${extendsClause} {`];
    if (def.properties) {
      for (const [propName, propDef] of Object.entries(def.properties)) {
        const tsType = Array.isArray(propDef.allowedValues) && propDef.allowedValues.length > 0
          ? propDef.allowedValues.map((v) => (typeof v === 'string' ? `'${escapeStringLiteral(v)}'` : String(v))).join(' | ')
          : translatePropertyTypeToTs(propDef.type, nameMap);
        const opt = propDef.required ? '' : '?';
        lines.push(`  ${normalizePropertyKey(propName)}${opt}: ${tsType};`);
      }
    }
    lines.push('}');
    blocks.push(lines.join('\n'));
  }

  return { declarations: blocks.join('\n\n'), nameMap };
}

function eventToHandlerName(eventName: string): string {
  if (/^on[A-Z]/.test(eventName)) {
    return eventName;
  }
  const trimmed = eventName.trim();
  if (trimmed.length === 0) {
    return 'onEvent';
  }
  return `on${trimmed[0].toUpperCase()}${trimmed.slice(1)}`;
}

function buildEventSignature(
  params: readonly ComponentEventParameter[] | undefined,
  typeDefNameMap: ReadonlyMap<string, string>,
): string {
  if (!params || params.length === 0) {
    return '() => void';
  }
  const formatted = params.map((p, idx) => {
    const safeParam = /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(p.name) ? p.name : `arg${idx}`;
    const tsType = translatePropertyTypeToTs(p.type, typeDefNameMap, 'event-param');
    return `${safeParam}: ${tsType}`;
  });
  return `(${formatted.join(', ')}) => void`;
}

function buildDependencyContracts(
  dependencies: readonly ComponentSpec[] | undefined,
  options: DeclarationGeneratorOptions | undefined,
  usedNames: Set<string>,
  warnings: string[],
): ResolvedDependencyContract[] {
  if (!dependencies || dependencies.length === 0) {
    return [];
  }
  const contracts: ResolvedDependencyContract[] = [];
  const seenDepNames = new Set<string>();

  for (const dep of dependencies) {
    if (!dep.name) continue;
    if (seenDepNames.has(dep.name)) {
      warnings.push(`Duplicate dependency "${dep.name}" in spec.dependencies; keeping first declaration.`);
      continue;
    }
    seenDepNames.add(dep.name);

    const resolvedSpec = options?.componentResolver
      ? options.componentResolver(dep.name, dep.namespace, dep.registry) ?? dep
      : dep;

    const effectiveSpec =
      (!dep.properties || dep.properties.length === 0) || !dep.code
        ? resolvedSpec
        : dep;

    const isUtility =
      ResolveComponentLanguage(effectiveSpec) === 'ts' ||
      effectiveSpec.type === 'utility' ||
      ResolveComponentLanguage(dep) === 'ts' ||
      dep.type === 'utility';

    const props = Array.isArray(effectiveSpec.properties) ? effectiveSpec.properties : [];
    const events = Array.isArray(effectiveSpec.events) ? effectiveSpec.events : [];
    const hasDeclaredContract = props.length > 0 || events.length > 0;
    const propsInterfaceName = allocateUniqueIdentifier(dep.name, isUtility ? 'UtilityExports' : 'ChildProps', usedNames);

    contracts.push({
      Name: dep.name,
      IsUtility: isUtility,
      Code: effectiveSpec.code ?? dep.code,
      PropsInterfaceName: propsInterfaceName,
      HasDeclaredContract: hasDeclaredContract,
      TypeDefinitions: effectiveSpec.typeDefinitions ?? dep.typeDefinitions,
      Properties: props,
      Events: events,
    });
  }

  return contracts;
}

function emitDeclaredNameTypes(
  entities: readonly ResolvedEntityContract[],
  allowedViews: readonly ComponentViewDataRequirement[],
  queries: readonly ResolvedQueryContract[],
): string {
  const entityNames = new Set<string>();
  for (const e of entities) {
    entityNames.add(e.EntityName);
  }
  for (const v of allowedViews) {
    if (v.entityName) {
      entityNames.add(v.entityName);
    }
  }
  const declaredEntityType =
    entityNames.size > 0
      ? [...entityNames].map((n) => `'${escapeStringLiteral(n)}'`).join(' | ')
      : 'string';

  // Only narrow viewName to literal view names when every allowedViews entry specifies
  // an explicit viewName (an entity-wide entry allows any view name on that entity).
  const hasEntityWideViewEntry = allowedViews.some((v) => !v.viewName);
  const viewNames = new Set<string>();
  if (!hasEntityWideViewEntry) {
    for (const v of allowedViews) {
      if (v.viewName) {
        viewNames.add(v.viewName);
      }
    }
  }
  const declaredViewType =
    viewNames.size > 0
      ? [...viewNames].map((n) => `'${escapeStringLiteral(n)}'`).join(' | ')
      : 'string';

  const queryNames = new Set<string>(queries.map((q) => q.QueryName));
  const declaredQueryType =
    queryNames.size > 0
      ? [...queryNames].map((n) => `'${escapeStringLiteral(n)}'`).join(' | ')
      : 'string';

  return [
    `type MJDeclaredEntityName = ${declaredEntityType};`,
    `type MJDeclaredViewName = ${declaredViewType};`,
    `type MJDeclaredQueryName = ${declaredQueryType};`,
  ].join('\n');
}

function emitBaseRuntimePrelude(declaredNamesBlock: string): string {
  return `type MJJsonPrimitive = string | number | boolean | null;
type MJJsonArray = ReadonlyArray<MJJsonValue>;
type MJJsonObject = { readonly [key: string]: MJJsonValue };
type MJJsonValue = MJJsonPrimitive | MJJsonObject | MJJsonArray;
type MJRunViewCellValue = MJJsonValue | Date | undefined;
type MJComponentCallbackFn = { bivarianceHack(...args: MJRunViewCellValue[]): MJRunViewCellValue | MJReactNode | Promise<MJRunViewCellValue | object> | void }['bivarianceHack'];
type MJChildPropValue = MJJsonValue | Date | MJReactNode | MJComponentCallbackFn | undefined;

// React's own types (@types/react, loaded by the checker) provide JSX, intrinsic elements,
// events, refs and hooks. These aliases keep the MJ names used by the contract below.
type MJReactElement = React.ReactElement;
type MJReactNode = React.ReactNode;
type MJComponentType<P = Record<string, MJChildPropValue>> = (props: P) => React.ReactElement | null;

interface MJComponentStyles {
  readonly colors: {
    readonly primary: string;
    readonly primaryHover: string;
    readonly primaryActive?: string;
    readonly primaryLight?: string;
    readonly secondary: string;
    readonly secondaryHover?: string;
    readonly success: string;
    readonly successLight?: string;
    readonly successText?: string;
    readonly successBorder?: string;
    readonly warning?: string;
    readonly warningLight?: string;
    readonly warningText?: string;
    readonly warningBorder?: string;
    readonly error?: string;
    readonly errorLight?: string;
    readonly errorText?: string;
    readonly errorBorder?: string;
    readonly info?: string;
    readonly infoLight?: string;
    readonly infoText?: string;
    readonly infoBorder?: string;
    readonly background: string;
    readonly surface: string;
    readonly surfaceHover?: string;
    readonly surfaceElevated?: string;
    readonly surfaceCard?: string;
    readonly surfaceSunken?: string;
    readonly surfaceActive?: string;
    readonly overlay?: string;
    readonly text: string;
    readonly textSecondary: string;
    readonly textTertiary?: string;
    readonly textInverse?: string;
    readonly textDisabled?: string;
    readonly textOnPrimary?: string;
    readonly textOnWarning?: string;
    readonly link?: string;
    readonly linkHover?: string;
    readonly border: string;
    readonly borderLight?: string;
    readonly borderStrong?: string;
    readonly borderFocus?: string;
    readonly borderError?: string;
    readonly shadow?: string;
    readonly shadowMedium?: string;
    readonly shadowLarge?: string;
    readonly surfaceBaseBg?: string;
    readonly surfaceBaseBgHover?: string;
    readonly surfaceBaseBgSelected?: string;
    readonly surfaceBaseBorder?: string;
    readonly surfaceBaseBorderSelected?: string;
    readonly surfaceBaseTextSecondary?: string;
    readonly surfaceBaseTextMuted?: string;
    readonly surfaceBaseTextLink?: string;
    readonly surfaceBaseTextLinkHover?: string;
    readonly surfaceElevatedBg?: string;
    readonly surfaceElevatedBgHover?: string;
    readonly surfaceElevatedBgSelected?: string;
    readonly surfaceElevatedBorder?: string;
    readonly surfaceElevatedBorderSelected?: string;
    readonly surfaceElevatedTextSecondary?: string;
    readonly surfaceElevatedTextMuted?: string;
    readonly surfaceElevatedTextLink?: string;
    readonly surfaceElevatedTextLinkHover?: string;
    readonly surfaceSunkenBg?: string;
    readonly surfaceSunkenBorder?: string;
    readonly surfaceSunkenTextSecondary?: string;
    readonly surfaceSunkenTextMuted?: string;
    readonly surfaceSunkenTextLink?: string;
    readonly surfaceSunkenTextLinkHover?: string;
    readonly surfaceOverlayBg?: string;
    readonly surfaceOverlayBgHover?: string;
    readonly surfaceOverlayBgSelected?: string;
    readonly surfaceOverlayBorder?: string;
    readonly surfaceOverlayBorderSelected?: string;
    readonly surfaceOverlayTextSecondary?: string;
    readonly surfaceOverlayTextMuted?: string;
    readonly surfaceOverlayTextLink?: string;
    readonly surfaceOverlayTextLinkHover?: string;
    readonly surfaceTextMutedSelected?: string;
  };
  readonly spacing: {
    readonly xs: string;
    readonly sm: string;
    readonly md: string;
    readonly lg: string;
    readonly xl: string;
    readonly xxl?: string;
    readonly xxxl?: string;
  };
  readonly typography: {
    readonly fontFamily: string;
    readonly fontSize: {
      readonly xs?: string;
      readonly sm: string;
      readonly md: string;
      readonly lg: string;
      readonly xl: string;
      readonly xxl?: string;
      readonly xxxl?: string;
    };
    readonly fontWeight?: {
      readonly light?: string;
      readonly regular?: string;
      readonly medium?: string;
      readonly semibold?: string;
      readonly bold?: string;
    };
    readonly lineHeight?: {
      readonly tight?: string;
      readonly normal?: string;
      readonly relaxed?: string;
    };
  };
  readonly borders: {
    readonly radius: string | {
      readonly sm?: string;
      readonly md?: string;
      readonly lg?: string;
      readonly xl?: string;
      readonly full?: string;
    };
    readonly width: string | {
      readonly thin?: string;
      readonly medium?: string;
      readonly thick?: string;
    };
  };
  readonly shadows?: {
    readonly sm?: string;
    readonly md?: string;
    readonly lg?: string;
    readonly xl?: string;
    readonly inner?: string;
  };
  readonly transitions?: {
    readonly fast?: string;
    readonly normal?: string;
    readonly slow?: string;
  };
  readonly overflow: string;
  readonly chartPalette?: readonly string[];
  readonly sequentialScale?: readonly string[];
  readonly divergingScale?: {
    readonly low: string;
    readonly mid?: string;
    readonly high: string;
  };
}

interface MJCompositeKey {
  KeyValuePairs: Array<{ FieldName: string; Value: string | number }>;
}

interface MJOpenUserViewOptions {
  viewId?: string;
  viewName?: string;
  entityName?: string;
  openInNewTab?: boolean;
}

interface MJComponentEntityInfo {
  readonly Name: string;
  readonly DisplayName?: string;
  readonly Description?: string;
  readonly Fields: ReadonlyArray<{
    readonly Name: string;
    readonly DisplayName?: string;
    readonly Type: string;
    readonly TSType?: string;
    readonly AllowsNull: boolean;
    readonly IsPrimaryKey?: boolean;
    readonly IsNameField?: boolean;
    readonly DefaultInView?: boolean;
    readonly Sequence?: number;
    readonly ValueListType?: string;
    readonly EntityFieldValues?: ReadonlyArray<{ readonly Value: string; readonly Code?: string; readonly Sequence?: number }>;
  }>;
}

interface MJComponentCallbacks {
  OpenEntityRecord: (entityName: string, key: MJCompositeKey) => void;
  CreateSimpleNotification: (
    message: string,
    style: 'none' | 'success' | 'error' | 'warning' | 'info',
    hideAfter?: number,
  ) => void;
  RegisterMethod: (methodName: string, handler: MJComponentCallbackFn) => void;
  NotifyEvent?: (eventName: string, args: Record<string, MJJsonValue>) => Promise<void>;
  OpenUserView?: (options: MJOpenUserViewOptions) => void;
}

type MJRunViewResult<TRow = Record<string, MJRunViewCellValue>> =
  | {
      Success: true;
      Results: TRow[];
      RowCount: number;
      TotalRowCount: number;
      ErrorMessage?: string;
    }
  | {
      Success: false;
      Results?: undefined;
      RowCount?: number;
      TotalRowCount?: number;
      ErrorMessage?: string;
    };

type MJRunQueryResult<TRow = Record<string, MJJsonValue>> =
  | {
      Success: true;
      Results: TRow[];
      RowCount: number;
      TotalRowCount?: number;
      ErrorMessage?: string;
    }
  | {
      Success: false;
      Results?: undefined;
      RowCount?: number;
      TotalRowCount?: number;
      ErrorMessage?: string;
    };

interface MJOperationExecuteResult<TOutput extends MJJsonValue = MJJsonValue> {
  Success: boolean;
  ResultCode: string;
  ErrorMessage?: string;
  Output?: TOutput;
  Handle?: string;
  ExecutionTimeMs?: number;
}

${declaredNamesBlock}

${EmitCatalogDeclarations()}

declare const useState: typeof React.useState;
declare const useEffect: typeof React.useEffect;
declare const useCallback: typeof React.useCallback;
declare const useMemo: typeof React.useMemo;
declare const useRef: typeof React.useRef;
declare const useContext: typeof React.useContext;
declare const useReducer: typeof React.useReducer;
declare const useLayoutEffect: typeof React.useLayoutEffect;
/**
 * Loose type for a third-party library global (spec.libraries[].globalVariable, ReactDOM,
 * runtime library helpers) that has no caller-supplied typings. It is deliberately \`any\`:
 * a library API (callable, constructible, JSX components, nested namespaces) cannot be described
 * with the MJ JSON types, and rejecting every library use would block every real component.
 * Type checking stops at this boundary; pass TsxTypeCheckOptions.libraryDeclarations to restore it.
 */
type MJUntypedLibrary = any;
declare const ReactDOM: MJUntypedLibrary;
declare const unwrapLibraryComponent: <T = MJUntypedLibrary>(library: MJUntypedLibrary, componentName: string) => T;
declare const unwrapLibraryComponents: <T = MJUntypedLibrary>(library: MJUntypedLibrary, ...componentNames: string[]) => Record<string, T>;
declare const unwrapAllLibraryComponents: <T = MJUntypedLibrary>(library: MJUntypedLibrary) => Record<string, T>;
declare const unwrapComponent: typeof unwrapLibraryComponent;
declare const unwrapComponents: typeof unwrapLibraryComponents;
declare const unwrapAllComponents: typeof unwrapAllLibraryComponents;
declare const libraries: Record<string, MJUntypedLibrary>;`;
}

/** Globals the runtime scope or the prelude already defines; a library may not redeclare one. */
const RESERVED_RUNTIME_GLOBALS = new Set<string>([
  'React', 'ReactDOM', 'useState', 'useEffect', 'useCallback', 'useMemo', 'useRef', 'useContext',
  'useReducer', 'useLayoutEffect', 'libraries', 'styles', 'console', 'components',
  'unwrapLibraryComponent', 'unwrapLibraryComponents', 'unwrapAllLibraryComponents',
  'unwrapComponent', 'unwrapComponents', 'unwrapAllComponents',
]);

const IDENTIFIER_PATTERN = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

interface LibraryDeclarationsResult {
  declarations: string;
  globals: string[];
}

function findLibraryTypings(
  library: ComponentLibraryDependency,
  libraryDeclarations: Readonly<Record<string, string>> | undefined,
): string | undefined {
  if (!libraryDeclarations) {
    return undefined;
  }
  return libraryDeclarations[library.name] ?? libraryDeclarations[library.globalVariable];
}

function describeLibraryGlobalProblem(globalName: string, declared: ReadonlySet<string>): string | undefined {
  if (!IDENTIFIER_PATTERN.test(globalName)) {
    return 'is not a valid identifier';
  }
  if (RESERVED_RUNTIME_GLOBALS.has(globalName)) {
    return 'is already defined by the component runtime';
  }
  return declared.has(globalName) ? 'is declared by more than one library' : undefined;
}

/**
 * Declares each `spec.libraries[].globalVariable` as an ambient global: with the caller's real
 * typings when `libraryDeclarations` has them, otherwise as {@link MJUntypedLibrary} plus a warning.
 */
function emitLibraryDeclarations(
  libraries: readonly ComponentLibraryDependency[] | undefined,
  options: DeclarationGeneratorOptions | undefined,
  warnings: string[],
): LibraryDeclarationsResult {
  const lines: string[] = [];
  const globals = new Set<string>();
  for (const library of libraries ?? []) {
    const globalName = typeof library.globalVariable === 'string' ? library.globalVariable.trim() : '';
    const problem = describeLibraryGlobalProblem(globalName, globals);
    if (problem) {
      warnings.push(`Library "${library.name}" global "${globalName}" ${problem}; not declared for type checking.`);
      continue;
    }
    globals.add(globalName);
    const typings = findLibraryTypings(library, options?.libraryDeclarations);
    if (typings !== undefined) {
      lines.push(`// Caller-supplied typings for library "${library.name}"`, typings);
    } else {
      warnings.push(`Library "${library.name}" (global "${globalName}") has no typings; type checking stops at the library boundary.`);
      lines.push(`declare const ${globalName}: MJUntypedLibrary;`);
    }
  }
  return { declarations: lines.join('\n'), globals: [...globals] };
}

function emitEntityDeclarations(entities: readonly ResolvedEntityContract[]): string {
  if (entities.length === 0) {
    return '';
  }
  const blocks: string[] = [];
  for (const entity of entities) {
    // Emit `type` alias rather than `interface` so spec-typed rows have implicit index
    // signature compatibility with Readonly<Record<string, MJRunViewCellValue>> (displays, helpers).
    const lines: string[] = [`type ${entity.InterfaceName} = {`];
    for (const field of entity.Fields) {
      const tsType = mapSqlTypeToWireTs(field.Type, field.AllowsNull, field.PossibleValues, 'runview');
      lines.push(`  ${normalizePropertyKey(field.Name)}: ${tsType};`);
    }
    if (entity.HasOpenIndexFallback) {
      lines.push('  [fieldName: string]: MJRunViewCellValue;');
    }
    lines.push('};');
    blocks.push(lines.join('\n'));
  }
  return blocks.join('\n\n');
}

function emitQueryDeclarations(queries: readonly ResolvedQueryContract[]): string {
  if (queries.length === 0) {
    return '';
  }
  const blocks: string[] = [];
  for (const query of queries) {
    const rowLines: string[] = [`type ${query.RowInterfaceName} = {`];
    for (const field of query.Fields) {
      // S1-Sandbox / row-type-shaping parity: RunQuery date columns remain ISO strings on the wire.
      const tsType = mapSqlTypeToWireTs(field.Type, field.AllowsNull, field.PossibleValues, 'runquery');
      rowLines.push(`  ${normalizePropertyKey(field.Name)}: ${tsType};`);
    }
    if (query.HasOpenIndexFallback) {
      rowLines.push('  [columnName: string]: MJJsonValue;');
    }
    rowLines.push('};');
    blocks.push(rowLines.join('\n'));

    const paramLines: string[] = [`interface ${query.ParamsInterfaceName} {`];
    for (const param of query.Parameters) {
      const tsType = mapSqlTypeToWireTs(param.type, false, undefined, 'runquery');
      const opt = param.isRequired === true || param.value === '@runtime' ? '' : '?';
      paramLines.push(`  ${normalizePropertyKey(param.name)}${opt}: ${tsType};`);
    }
    paramLines.push('}');
    blocks.push(paramLines.join('\n'));
  }
  return blocks.join('\n\n');
}

const RUN_VIEW_COMMON_PARAMS =
  "ExtraFilter?: string; OrderBy?: string; MaxRows?: number; StartRow?: number; ResultType?: 'simple' | 'entity_object' | 'count_only'";

/**
 * `RunView` / `RunViews` members. With declared entities, `EntityName` is the literal entity name,
 * `Fields` narrows `Results` to the requested columns (`Pick`), and `RunViews` types each entry
 * of the batch from its own `EntityName` and `Fields`.
 */
function buildRunViewMembers(entities: readonly ResolvedEntityContract[]): string[] {
  if (entities.length === 0) {
    return [
      `  RunView(params: { EntityName: string; Fields?: readonly string[]; ${RUN_VIEW_COMMON_PARAMS} }): Promise<MJRunViewResult<Record<string, MJRunViewCellValue>>>;`,
      `  RunViews(paramsArray: ReadonlyArray<{ EntityName: string; Fields?: readonly string[]; ${RUN_VIEW_COMMON_PARAMS} }>): Promise<Array<MJRunViewResult<Record<string, MJRunViewCellValue>>>>;`,
    ];
  }
  const members: string[] = [];
  for (const entity of entities) {
    const name = escapeStringLiteral(entity.EntityName);
    const row = entity.InterfaceName;
    members.push(
      `  RunView(params: { EntityName: '${name}'; ${RUN_VIEW_COMMON_PARAMS} }): Promise<MJRunViewResult<${row}>>;`,
      `  RunView<const F extends readonly (keyof ${row} & string)[]>(params: { EntityName: '${name}'; Fields: F; ${RUN_VIEW_COMMON_PARAMS} }): Promise<MJRunViewResult<Pick<${row}, F[number]>>>;`,
    );
  }
  members.push(
    '  RunViews<const P extends readonly MJRunViewsEntry[]>(paramsArray: P): Promise<{ -readonly [K in keyof P]: MJRunViewResult<MJRunViewsRow<P[K]>> }>;',
  );
  return members;
}

/** Entity-name → row lookup types backing the typed `RunViews` signature. */
function buildEntityLookupTypes(entities: readonly ResolvedEntityContract[]): string {
  if (entities.length === 0) {
    return '';
  }
  const mapEntries = entities.map((e) => `  '${escapeStringLiteral(e.EntityName)}': ${e.InterfaceName};`);
  return `interface MJEntityRowMap {
${mapEntries.join('\n')}
}
type MJRunViewsEntry = { [N in keyof MJEntityRowMap]: { EntityName: N; Fields?: readonly (keyof MJEntityRowMap[N] & string)[]; ${RUN_VIEW_COMMON_PARAMS} } }[keyof MJEntityRowMap];
type MJRunViewsRow<P> = P extends { EntityName: infer N extends keyof MJEntityRowMap }
  ? (P extends { Fields: readonly (infer F)[] } ? Pick<MJEntityRowMap[N], F & keyof MJEntityRowMap[N]> : MJEntityRowMap[N])
  : never;`;
}

/** `utilities.md.GetEntityObject` overloads: typed fields for declared entities, members only otherwise. */
function buildGetEntityObjectMembers(entities: readonly ResolvedEntityContract[]): string[] {
  const members = entities.map(
    (e) => `  GetEntityObject(entityName: '${escapeStringLiteral(e.EntityName)}'): Promise<${e.InterfaceName} & MJEntityObjectMembers>;`,
  );
  members.push('  GetEntityObject(entityName: string): Promise<MJEntityObjectMembers>;');
  return members;
}

const EXECUTE_VIEW_COMMON_PARAMS =
  'viewId?: string; viewName?: MJDeclaredViewName; extraFilter?: string | null; draftFilter?: Record<string, MJJsonValue> | null; replaceViewWhereClause?: boolean; orderBy?: string | null; fields?: string[]; userSearchString?: string | null; maxRows?: number; startRow?: number; cacheLocal?: boolean; ignoreMaxRows?: boolean; alternateBaseView?: string | null';

function buildExecuteViewMembers(
  entities: readonly ResolvedEntityContract[],
  allowedViews: readonly ComponentViewDataRequirement[],
): string[] {
  const entityNamesLower = new Set<string>(entities.map((e) => e.EntityName.toLowerCase()));
  const viewOnlyEntities: string[] = [];
  const seenViewOnlyLower = new Set<string>();
  for (const v of allowedViews) {
    if (v.entityName) {
      const lower = v.entityName.toLowerCase();
      if (!entityNamesLower.has(lower) && !seenViewOnlyLower.has(lower)) {
        seenViewOnlyLower.add(lower);
        viewOnlyEntities.push(v.entityName);
      }
    }
  }

  if (entities.length === 0 && viewOnlyEntities.length === 0) {
    return [
      `  ExecuteView(params: { entityName?: MJDeclaredEntityName; ${EXECUTE_VIEW_COMMON_PARAMS} }): Promise<MJExecuteViewResult<Record<string, MJRunViewCellValue>>>;`,
    ];
  }
  const overloads = entities.map(
    (e) =>
      `  ExecuteView(params: { entityName: '${escapeStringLiteral(e.EntityName)}'; ${EXECUTE_VIEW_COMMON_PARAMS} }): Promise<MJExecuteViewResult<${e.InterfaceName}>>;`,
  );
  // Also accept entities declared solely under `dataRequirements.views`
  for (const viewEntity of viewOnlyEntities) {
    overloads.push(
      `  ExecuteView(params: { entityName: '${escapeStringLiteral(viewEntity)}'; ${EXECUTE_VIEW_COMMON_PARAMS} }): Promise<MJExecuteViewResult<Record<string, MJRunViewCellValue>>>;`,
    );
  }
  // Allow viewId / viewName-only execution without repeating entityName while still rejecting undeclared entityName literals
  overloads.push(
    `  ExecuteView(params: { entityName?: undefined; ${EXECUTE_VIEW_COMMON_PARAMS} }): Promise<MJExecuteViewResult<Record<string, MJRunViewCellValue>>>;`,
  );
  return overloads;
}

function buildExecuteQueryMembers(queries: readonly ResolvedQueryContract[]): string[] {
  if (queries.length === 0) {
    return [
      `  ExecuteQuery(params: { queryId?: string; queryName?: MJDeclaredQueryName; categoryPath?: string; parameters?: Record<string, MJJsonValue>; maxRows?: number; startRow?: number; cacheLocal?: boolean }): Promise<MJExecuteQueryResult<Record<string, MJJsonValue>>>;`,
    ];
  }
  const overloads = queries.map((q) => {
    const paramsProp =
      q.Parameters.length > 0
        ? q.HasRequiredParams
          ? `parameters: ${q.ParamsInterfaceName}`
          : `parameters?: ${q.ParamsInterfaceName}`
        : 'parameters?: Record<string, never>';
    return `  ExecuteQuery(params: { queryId?: string; queryName: '${escapeStringLiteral(q.QueryName)}'; categoryPath?: string; ${paramsProp}; maxRows?: number; startRow?: number; cacheLocal?: boolean }): Promise<MJExecuteQueryResult<${q.RowInterfaceName}>>;`;
  });
  overloads.push(
    `  ExecuteQuery(params: { queryId: string; queryName?: undefined; categoryPath?: string; parameters?: Record<string, MJJsonValue>; maxRows?: number; startRow?: number; cacheLocal?: boolean }): Promise<MJExecuteQueryResult<Record<string, MJJsonValue>>>;`,
  );
  return overloads;
}

function emitUtilitiesDeclarations(
  entities: readonly ResolvedEntityContract[],
  queries: readonly ResolvedQueryContract[],
  operations: readonly ComponentOperationDataRequirement[],
  allowedViews: readonly ComponentViewDataRequirement[],
  usedNames: Set<string>,
): string {
  const rvOverloads = buildRunViewMembers(entities);
  const executeViewOverloads = buildExecuteViewMembers(entities, allowedViews);
  const executeQueryOverloads = buildExecuteQueryMembers(queries);
  const entityTypes = buildEntityLookupTypes(entities);

  const rqOverloads: string[] = [];
  if (queries.length === 0) {
    rqOverloads.push(
      `  RunQuery(params: { QueryName?: string; QueryID?: string; CategoryPath?: string; CategoryID?: string; Parameters?: Record<string, MJJsonValue>; MaxRows?: number; StartRow?: number }): Promise<MJRunQueryResult<Record<string, MJJsonValue>>>;`,
    );
  } else {
    for (const query of queries) {
      const paramsProp = query.Parameters.length > 0
        ? (query.HasRequiredParams
          ? `Parameters: ${query.ParamsInterfaceName}`
          : `Parameters?: ${query.ParamsInterfaceName}`)
        : 'Parameters?: Record<string, never>';
      rqOverloads.push(
        `  RunQuery(params: { QueryName: '${escapeStringLiteral(query.QueryName)}'; CategoryPath?: string; ${paramsProp}; MaxRows?: number; StartRow?: number }): Promise<MJRunQueryResult<${query.RowInterfaceName}>>;`,
      );
    }
  }

  const opInterfaces: string[] = [];
  const opOverloads: string[] = [];
  if (operations.length === 0) {
    opOverloads.push(
      `  Execute(operationKey: never, input?: Record<string, MJJsonValue>): Promise<MJOperationExecuteResult>;`,
    );
  } else {
    for (const op of operations) {
      let inputType = 'Record<string, MJJsonValue>';
      if (op.inputSchema) {
        const opInputName = allocateUniqueIdentifier(op.operationKey, 'OpInput', usedNames);
        const schemaBody = mapJsonSchemaToTs(op.inputSchema);
        if (schemaBody.startsWith('{')) {
          opInterfaces.push(`type ${opInputName} = ${schemaBody};`);
          inputType = opInputName;
        } else {
          inputType = schemaBody;
        }
      }
      opOverloads.push(
        `  Execute<TOutput extends MJJsonValue = MJJsonValue>(operationKey: '${escapeStringLiteral(op.operationKey)}', input: ${inputType}): Promise<MJOperationExecuteResult<TOutput>>;`,
      );
    }
  }

  const opInterfacesBlock = opInterfaces.length > 0 ? `${opInterfaces.join('\n')}\n\n` : '';
  const entityTypesBlock = entityTypes.length > 0 ? `${entityTypes}\n\n` : '';

  return `${opInterfacesBlock}${entityTypesBlock}interface MJEntityObjectMembers {
  Save(): Promise<boolean>;
  Delete(): Promise<boolean>;
  Load(primaryKey: MJCompositeKey): Promise<boolean>;
  NewRecord(): boolean;
  GetAll(): Record<string, MJRunViewCellValue>;
  Get(fieldName: string): MJRunViewCellValue;
  Set(fieldName: string, value: MJRunViewCellValue): void;
  readonly Dirty: boolean;
  readonly IsSaved: boolean;
  readonly LatestResult?: { readonly Success?: boolean; readonly Message?: string; readonly CompleteMessage?: string } | null;
}

interface MJExecuteViewResult<TRow = Record<string, MJRunViewCellValue>> {
  View: MJUserViewInfo | null;
  RunViewResult: MJRunViewResult<TRow>;
  TotalRowCount: number;
  EffectiveFilter?: Record<string, MJJsonValue> | null;
}

interface MJExecuteQueryResult<TRow = Record<string, MJJsonValue>> {
  Query: MJQueryInfo | null;
  RunQueryResult: MJRunQueryResult<TRow>;
  Schema: MJDatasetSchemaSummary | null;
  DisplayConfiguration: MJDisplayConfiguration | null;
  TotalRowCount: number;
}

interface MJComponentViewingUtilities {
  GetView: (selector: { viewId?: string; viewName?: MJDeclaredViewName; entityName?: MJDeclaredEntityName } | string) => Promise<MJUserViewInfo | null>;
  ListViewsForEntity: (entityName: MJDeclaredEntityName) => Promise<MJUserViewInfo[]>;
  SearchViews: (queryOrParams: string | { searchText?: string; entityName?: MJDeclaredEntityName; categoryId?: string; viewTypeId?: string; scope?: 'all' | 'mine' | 'shared'; maxResults?: number }) => Promise<MJUserViewInfo[]>;
${executeViewOverloads.join('\n')}
  BuildFilterPills: (
    filter: Record<string, MJJsonValue> | null | undefined,
    options?: {
      EntityInfo?: MJComponentEntityInfo | Record<string, MJJsonValue> | null;
      AllowedFields?: ReadonlySet<string> | ReadonlyArray<string>;
      DeniedFields?: ReadonlySet<string> | ReadonlyArray<string>;
      ResolveListName?: (listId: string) => string | undefined;
    },
  ) => Array<{ Id: string; Kind: string; Label: string; Field?: string; Operator?: string; Value?: MJRunViewCellValue; Logic?: string; Quantifier?: string; ListId?: string; RelatedEntity?: string; Path: number[]; Removable: boolean }>;
  RemoveFilterPill: (
    filter: Record<string, MJJsonValue> | null | undefined,
    path: readonly number[],
  ) => Record<string, MJJsonValue>;
  GroupForKanban: (
    records: ReadonlyArray<Record<string, MJRunViewCellValue>>,
    config: { GroupByField: string; ColumnOrder?: readonly string[]; IncludeUnassignedColumn?: boolean; UnassignedLabel?: string; WipLimits?: Readonly<Record<string, number>>; SortByField?: string; SortDirection?: 'asc' | 'desc' },
    entityInfo?: MJComponentEntityInfo | Record<string, MJJsonValue> | null,
  ) => { GroupByField: string; Columns: Array<{ Key: string; Label: string; Records: Array<Record<string, MJRunViewCellValue>>; Count: number; WipLimit?: number; IsOverWipLimit: boolean; IsUnassigned: boolean }>; TotalRecords: number; RestrictedByFls: boolean };
  ResolveKanbanFields: (entityInfo: MJComponentEntityInfo | Record<string, MJJsonValue> | null | undefined) => Array<{ Name: string; DisplayName: string; TSType: string; Sequence: number }>;
  AggregateForPivot: (
    records: ReadonlyArray<Record<string, MJRunViewCellValue>>,
    config: { RowFields: readonly string[]; ColumnFields: readonly string[]; Values: ReadonlyArray<{ Field: string; Op: 'sum' | 'avg' | 'count' | 'count_distinct' | 'min' | 'max'; Label?: string }>; BlankLabel?: string },
    entityInfo?: MJComponentEntityInfo | Record<string, MJJsonValue> | null,
  ) => { RowFields: string[]; ColumnFields: string[]; MetricLabels: string[]; ColumnKeys: string[]; ColumnHeaders: string[][]; Rows: Array<{ Key: string; RowLabels: string[]; Cells: Record<string, Record<string, number | null>>; RowTotals: Record<string, number | null> }>; ColumnTotals: Record<string, Record<string, number | null>>; GrandTotals: Record<string, number | null>; TotalInputRecords: number; OmittedFlsFields: string[] };
  GenerateCardTemplate: (entityInfo: MJComponentEntityInfo | Record<string, MJJsonValue> | null | undefined) => { titleFields: string[]; subtitleField: string | null; descriptionField: string | null; displayFields: Array<{ name: string; type: 'number' | 'boolean' | 'text' | 'date'; label: string }>; thumbnailFields: string[]; badgeField: string | null } | null;
  FormatFieldValue: (
    value: MJRunViewCellValue,
    field: { Name: string; DisplayName?: string; Type?: string; TSType?: string } | null | undefined,
    options?: { friendlyDates?: boolean },
  ) => string;
}

interface MJComponentMetadata {
  readonly Entities: ReadonlyArray<MJComponentEntityInfo>;
${buildGetEntityObjectMembers(entities).join('\n')}
}

interface MJComponentRunView {
${rvOverloads.join('\n')}
}

interface MJComponentRunQuery {
${rqOverloads.join('\n')}
}

interface MJComponentRemoteOperations {
${opOverloads.join('\n')}
}

interface MJComponentQueryingUtilities {
  GetQuery: (selector: { queryId?: string; queryName?: MJDeclaredQueryName; categoryPath?: string } | string) => Promise<MJQueryInfo | null>;
  ListQueries: (params?: { categoryId?: string; viewTypeId?: string; status?: string; maxResults?: number }) => Promise<MJQueryInfo[]>;
  SearchQueries: (queryOrParams: string | { searchText?: string; categoryId?: string; viewTypeId?: string; status?: string; maxResults?: number }) => Promise<MJQueryInfo[]>;
${executeQueryOverloads.join('\n')}
}

interface MJComponentUtilities {
  readonly md: MJComponentMetadata;
  readonly rv: MJComponentRunView;
  readonly rq: MJComponentRunQuery;
  readonly ops: MJComponentRemoteOperations;
  readonly views: MJComponentViewingUtilities;
  readonly queries: MJComponentQueryingUtilities;
  readonly ai?: {
    ExecutePrompt: (params: Record<string, MJJsonValue>) => Promise<{ Success: boolean; Result?: MJJsonValue; ErrorMessage?: string }>;
    EmbedText: (params: Record<string, MJJsonValue>) => Promise<{ Result: number[] }>;
    Decide?: (params: { State: string | Record<string, MJJsonValue>; Questions: Record<string, Record<string, MJJsonValue>>; PromptName?: string; TimeoutMS?: number }) => Promise<{ Success: boolean; ErrorMessage?: string; Answers: Record<string, Record<string, MJJsonValue>>; ModelName?: string; ResolvedModel?: string; ExecutionTimeMs?: number }>;
  };
  readonly search?: {
    Search: (params: Record<string, MJJsonValue>) => Promise<{ Success: boolean; Results: Array<Record<string, MJJsonValue>>; TotalCount: number }>;
    PreviewSearch: (params: Record<string, MJJsonValue>) => Promise<{ Success: boolean; Results: Array<Record<string, MJJsonValue>> }>;
  };
  readonly geoDataEngine?: {
    ResolveCoordinates: (lat: number, lng: number) => Promise<Record<string, MJJsonValue> | null>;
  };
  readonly ml?: {
    ListModels: () => Promise<Array<Record<string, MJJsonValue>>>;
    ScoreRecords: (params: Record<string, MJJsonValue>) => Promise<Record<string, MJJsonValue>>;
  };
}`;
}

function hasExportModifier(node: ts.Node): boolean {
  if (!ts.canHaveModifiers(node)) {
    return false;
  }
  const mods = ts.getModifiers(node);
  return Boolean(mods?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword));
}

function inferInitializerTypeText(init: ts.Expression | undefined): string {
  if (!init) return 'unknown';
  if (ts.isStringLiteral(init) || ts.isNoSubstitutionTemplateLiteral(init)) return 'string';
  if (ts.isNumericLiteral(init)) return 'number';
  if (init.kind === ts.SyntaxKind.TrueKeyword || init.kind === ts.SyntaxKind.FalseKeyword) return 'boolean';
  if (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) {
    const params = init.parameters.map((p, idx) => {
      const paramName = ts.isIdentifier(p.name) ? p.name.text : `arg${idx}`;
      const opt = p.questionToken || p.initializer ? '?' : '';
      const pType = p.type ? p.type.getText() : 'unknown';
      return `${paramName}${opt}: ${pType}`;
    });
    const retType = init.type ? init.type.getText() : 'unknown';
    return `(${params.join(', ')}) => ${retType}`;
  }
  return 'unknown';
}

function buildUtilityNamespaceDeclaration(
  depName: string,
  code: string | undefined,
  usedNames: Set<string>,
): { namespaceDecl: string; typeRef: string } {
  const nsName = allocateUniqueIdentifier(depName, 'MJUtil', usedNames);
  if (!code || code.trim().length === 0) {
    return {
      namespaceDecl: `interface ${nsName} {\n  readonly [exportName: string]: unknown;\n}`,
      typeRef: nsName,
    };
  }

  const sf = ts.createSourceFile(`${depName}.ts`, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const bodyLines: string[] = [];
  let hasValueExport = false;

  for (const stmt of sf.statements) {
    if (ts.isInterfaceDeclaration(stmt)) {
      const declText = stmt.getText(sf).replace(/^\s*export\s+(default\s+)?/, '');
      bodyLines.push(`  export ${declText}`);
      continue;
    }
    if (ts.isTypeAliasDeclaration(stmt)) {
      const declText = stmt.getText(sf).replace(/^\s*export\s+(default\s+)?/, '');
      bodyLines.push(`  export ${declText}`);
      continue;
    }
    if (!hasExportModifier(stmt)) {
      continue;
    }
    if (ts.isFunctionDeclaration(stmt) && stmt.name) {
      hasValueExport = true;
      const typeParams = stmt.typeParameters?.length
        ? `<${stmt.typeParameters.map((tp) => tp.getText(sf)).join(', ')}>`
        : '';
      const params = stmt.parameters.map((p, idx) => {
        const paramName = ts.isIdentifier(p.name) ? p.name.text : `arg${idx}`;
        const restPrefix = p.dotDotDotToken ? '...' : '';
        const opt = p.questionToken || p.initializer ? '?' : '';
        const pType = p.type ? p.type.getText(sf) : 'unknown';
        return `${restPrefix}${paramName}${opt}: ${pType}`;
      });
      const retType = stmt.type ? stmt.type.getText(sf) : 'void';
      bodyLines.push(`  export function ${stmt.name.text}${typeParams}(${params.join(', ')}): ${retType};`);
    } else if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (ts.isIdentifier(decl.name)) {
          hasValueExport = true;
          const varType = decl.type ? decl.type.getText(sf) : inferInitializerTypeText(decl.initializer);
          bodyLines.push(`  export const ${decl.name.text}: ${varType};`);
        }
      }
    }
  }

  if (!hasValueExport) {
    bodyLines.push('  export const __mjUtilityTypeOnly: true;');
  }

  return {
    namespaceDecl: `declare namespace ${nsName} {\n${bodyLines.join('\n')}\n}`,
    typeRef: `typeof ${nsName}`,
  };
}

function emitDependencyDeclarations(
  dependencies: readonly ResolvedDependencyContract[],
  rootComponentName: string,
  typeDefNameMap: ReadonlyMap<string, string>,
  usedNames: Set<string>,
): { declarations: string; componentsMapType: string; ambientVars: string } {
  if (dependencies.length === 0) {
    return {
      declarations: '',
      componentsMapType: '{}',
      ambientVars: '',
    };
  }

  const blocks: string[] = [];
  const mapEntries: string[] = [];
  const ambientDecls: string[] = [];

  for (const dep of dependencies) {
    if (dep.IsUtility) {
      const util = buildUtilityNamespaceDeclaration(dep.Name, dep.Code, usedNames);
      blocks.push(util.namespaceDecl);
      mapEntries.push(`  readonly ${normalizePropertyKey(dep.Name)}: ${util.typeRef};`);
      if (dep.Name !== rootComponentName && /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(dep.Name)) {
        ambientDecls.push(`declare const ${dep.Name}: ${util.typeRef};`);
      }
      continue;
    }

    const depTypeDefs = dep.TypeDefinitions ? emitTypeDefinitions(dep.TypeDefinitions, usedNames) : null;
    if (depTypeDefs && depTypeDefs.declarations.trim().length > 0) {
      blocks.push(depTypeDefs.declarations);
    }
    const depTypeDefNameMap = depTypeDefs
      ? new Map<string, string>([...typeDefNameMap.entries(), ...depTypeDefs.nameMap.entries()])
      : typeDefNameMap;

    const lines: string[] = [`interface ${dep.PropsInterfaceName} {`];
    const seenKeys = new Set<string>();

    for (const prop of dep.Properties) {
      if (!prop.name || seenKeys.has(prop.name)) continue;
      seenKeys.add(prop.name);
      const tsType = Array.isArray(prop.possibleValues) && prop.possibleValues.length > 0
        ? prop.possibleValues.map((v) => `'${escapeStringLiteral(v)}'`).join(' | ')
        : translatePropertyTypeToTs(prop.type, depTypeDefNameMap, 'dependency-prop');
      const opt = prop.required ? '' : '?';
      lines.push(`  ${normalizePropertyKey(prop.name)}${opt}: ${tsType};`);
    }

    for (const event of dep.Events) {
      if (!event.name) continue;
      const handlerName = eventToHandlerName(event.name);
      if (seenKeys.has(handlerName)) continue;
      seenKeys.add(handlerName);
      lines.push(`  ${normalizePropertyKey(handlerName)}?: ${buildEventSignature(event.parameters, depTypeDefNameMap)};`);
    }

    for (const [stdName, stdType] of [
      ['styles', 'MJComponentStyles'],
      ['utilities', 'MJComponentUtilities'],
      ['callbacks', 'MJComponentCallbacks'],
      ['primitives', 'UIPrimitiveRegistry'],
      ['displays', 'MJDisplayRegistry'],
      ['components', 'Readonly<Record<string, object>>'],
      ['savedUserSettings', 'Record<string, MJJsonValue>'],
      ['onSaveUserSettings', '(settings: Record<string, MJJsonValue>) => void'],
    ] as const) {
      if (!seenKeys.has(stdName)) {
        lines.push(`  ${stdName}?: ${stdType};`);
      }
    }

    if (!dep.HasDeclaredContract) {
      lines.push('  [propName: string]: MJChildPropValue;');
    }

    lines.push('}');
    blocks.push(lines.join('\n'));

    mapEntries.push(`  readonly ${normalizePropertyKey(dep.Name)}: MJComponentType<${dep.PropsInterfaceName}>;`);
  }

  return {
    declarations: blocks.join('\n\n'),
    componentsMapType: `{\n${mapEntries.join('\n')}\n}`,
    ambientVars: ambientDecls.join('\n'),
  };
}

function emitRootPropsInterface(
  spec: ComponentSpec,
  componentInterfaceName: string,
  componentsMapType: string,
  typeDefNameMap: ReadonlyMap<string, string>,
  warnings: string[],
): string {
  const propMap = new Map<string, { required: boolean; type: string }>();

  // Built-in host props (primitives strictly typed and isolated from components)
  propMap.set('data', { required: false, type: 'Record<string, MJJsonValue>' });
  propMap.set('userState', { required: false, type: 'Record<string, MJJsonValue>' });
  propMap.set('savedUserSettings', { required: false, type: 'Record<string, MJJsonValue>' });
  propMap.set('onSaveUserSettings', { required: false, type: '(settings: Record<string, MJJsonValue>) => void' });
  propMap.set('onStateChanged', { required: false, type: '(stateUpdate: Record<string, MJJsonValue>) => void' });
  propMap.set('utilities', { required: true, type: 'MJComponentUtilities' });
  propMap.set('styles', { required: true, type: 'MJComponentStyles' });
  propMap.set('callbacks', { required: true, type: 'MJComponentCallbacks' });
  propMap.set('primitives', { required: true, type: 'UIPrimitiveRegistry' });
  propMap.set('displays', { required: true, type: 'MJDisplayRegistry' });
  propMap.set('components', { required: true, type: componentsMapType });
  const hostRoleProps = ResolveHostRoleProps(spec);
  for (const [name, declaration] of hostRoleProps) {
    propMap.set(name, { required: declaration.Required, type: declaration.Type });
  }

  if (Array.isArray(spec.properties)) {
    const seenSpecProps = new Set<string>();
    for (const prop of spec.properties) {
      if (!prop.name) continue;
      if (seenSpecProps.has(prop.name)) {
        warnings.push(`Duplicate property "${prop.name}" in spec.properties; keeping first declaration.`);
        continue;
      }
      seenSpecProps.add(prop.name);

      if (RESERVED_HOST_PROP_NAMES.has(prop.name) || hostRoleProps.has(prop.name)) {
        warnings.push(
          `Property "${prop.name}" collides with reserved host prop; keeping host contract.`,
        );
        continue;
      }

      const tsType = Array.isArray(prop.possibleValues) && prop.possibleValues.length > 0
        ? prop.possibleValues.map((v) => `'${escapeStringLiteral(v)}'`).join(' | ')
        : translatePropertyTypeToTs(prop.type, typeDefNameMap);
      propMap.set(prop.name, { required: prop.required === true, type: tsType });
    }
  }

  if (Array.isArray(spec.events)) {
    const seenEvents = new Set<string>();
    for (const event of spec.events) {
      if (!event.name) continue;
      const handlerName = eventToHandlerName(event.name);
      if (seenEvents.has(handlerName)) {
        warnings.push(`Duplicate event "${event.name}" (mapped to "${handlerName}") in spec.events.`);
        continue;
      }
      seenEvents.add(handlerName);

      if (propMap.has(handlerName)) {
        warnings.push(
          `Event "${event.name}" maps to "${handlerName}" which collides with an existing property; keeping property declaration.`,
        );
        continue;
      }

      propMap.set(handlerName, {
        required: false,
        type: buildEventSignature(event.parameters, typeDefNameMap),
      });
    }
  }

  const lines: string[] = [`interface ${componentInterfaceName} {`];
  for (const [name, info] of propMap.entries()) {
    const opt = info.required ? '' : '?';
    lines.push(`  ${normalizePropertyKey(name)}${opt}: ${info.type};`);
  }
  lines.push('}');
  if (componentInterfaceName !== 'ComponentProps') {
    lines.push(`type ComponentProps = ${componentInterfaceName};`);
  }
  return lines.join('\n');
}

function computeCanonicalContractHash(spec: ComponentSpec, declarations: string): string {
  const canonicalPayload = JSON.stringify({
    name: spec.name ?? '',
    language: spec.language ?? 'jsx',
    erasableSyntaxOnly: spec.erasableSyntaxOnly ?? null,
    tsxMetadata: spec.tsxMetadata ?? null,
    properties: spec.properties ?? [],
    events: spec.events ?? [],
    typeDefinitions: spec.typeDefinitions ?? null,
    dataRequirements: spec.dataRequirements ?? null,
    dependencies: (spec.dependencies ?? []).map((d) => ({
      name: d.name,
      namespace: d.namespace ?? null,
      registry: d.registry ?? null,
      properties: d.properties ?? [],
      events: d.events ?? [],
    })),
    declarations,
  });

  return createHash('sha256').update(canonicalPayload).digest('hex');
}

/**
 * Generates self-contained ambient `.d.ts` TypeScript declarations for a {@link ComponentSpec},
 * covering `dataRequirements.entities` (`Date` wire semantics), `dataRequirements.queries`
 * (`string` date wire semantics), `dataRequirements.operations` / `remoteOperations` (`utilities.ops`),
 * `typeDefinitions`, `properties`, `events` (with collision resolution), `dependencies`
 * (including missing `properties` fallback), and isolated host `props.primitives: UIPrimitiveRegistry`.
 */
export function GenerateComponentSpecDeclarations(
  spec: ComponentSpec,
  options?: DeclarationGeneratorOptions,
): GeneratedDeclarationsResult {
  const warnings: string[] = [];
  const usedNames = new Set<string>([
    'MJJsonPrimitive',
    'MJJsonArray',
    'MJJsonObject',
    'MJJsonValue',
    'MJRunViewCellValue',
    'MJComponentCallbackFn',
    'MJChildPropValue',
    'MJReactElement',
    'MJReactNode',
    'MJComponentType',
    'MJComponentStyles',
    'MJCompositeKey',
    'MJComponentCallbacks',
    'MJRunViewResult',
    'MJRunQueryResult',
    'MJOperationExecuteResult',
    'MJComponentRunView',
    'MJComponentRunQuery',
    'MJComponentRemoteOperations',
    'MJComponentUtilities',
    'MJComponentMetadata',
    'MJEntityObjectMembers',
    'MJEntityRowMap',
    'MJRunViewsEntry',
    'MJRunViewsRow',
    'MJUntypedLibrary',
    'MJOpenAxis',
    'MJOpenUserViewOptions',
    'MJComponentEntityInfo',
    'MJComponentViewingUtilities',
    'MJComponentQueryingUtilities',
    'MJDeclaredEntityName',
    'MJDeclaredViewName',
    'MJDeclaredQueryName',
    'MJUserViewInfo',
    'MJQueryInfo',
    'MJExecuteViewResult',
    'MJExecuteQueryResult',
    'MJGeoPointResolution',
    'MJMapGeoResolver',
    'MJMapBoundingBoxFilter',
    'UIPrimitiveRegistry',
    'MJDisplayRegistry',
    'MJDisplayConfiguration',
    'MJDatasetSchemaSummary',
    'MJDatasetFieldSummary',
    'MJDisplayWidgetProps',
    'MJDisplayDataGridProps',
    'MJDisplayCardGalleryProps',
    'MJDisplayKanbanBoardProps',
    'MJDisplayChartDisplayProps',
    'MJDisplayPivotTableProps',
    'MJDisplayTimelineFeedProps',
    'MJDisplayGanttChartProps',
    'MJDisplayCalendarDisplayProps',
    'MJDisplayMapDisplayProps',
    'MJDisplayClusterScatterProps',
    'MJDisplayWordCloudProps',
    'MJDisplayGraphDisplayProps',
    'MJDisplayHierarchyTreeProps',
    'MJDisplayTreeViewProps',
    'MJDisplayRecordCardProps',
    'MJDisplayDataViewerProps',
    'MJDisplayUserViewViewerProps',
    'MJDisplayQueryViewerProps',
    'SurfaceProps',
    'RowProps',
    'RovingGroupProps',
    'BadgeProps',
    'MetricProps',
    'CardProps',
    'StatTileProps',
    'IconProps',
    'PrimitivePartProps',
  ]);

  const safeRootName = toSafeIdentifier(spec.name || 'InteractiveComponent', 'Comp');
  const componentInterfaceName = `${safeRootName}Props`;
  usedNames.add(componentInterfaceName);

  const entities = buildEntityContracts(
    spec.dataRequirements?.entities ?? [],
    options,
    usedNames,
    warnings,
  );
  const queries = buildQueryContracts(
    spec.dataRequirements?.queries ?? [],
    usedNames,
    warnings,
  );
  const allowedViews = ResolveAllowedViews(spec.dataRequirements);
  const operations = collectAllowedOperations(spec.dataRequirements, warnings);
  const typeDefResult = emitTypeDefinitions(spec.typeDefinitions, usedNames);
  const dependencies = buildDependencyContracts(spec.dependencies, options, usedNames, warnings);

  const depResult = emitDependencyDeclarations(
    dependencies,
    spec.name || 'InteractiveComponent',
    typeDefResult.nameMap,
    usedNames,
  );

  const rootPropsBlock = emitRootPropsInterface(
    spec,
    componentInterfaceName,
    depResult.componentsMapType,
    typeDefResult.nameMap,
    warnings,
  );

  const libraryResult = emitLibraryDeclarations(spec.libraries, options, warnings);
  const declaredNamesBlock = emitDeclaredNameTypes(entities, allowedViews, queries);

  const sections = [
    '// Generated by @memberjunction/react-linter (S1-TSX declaration generator)',
    emitBaseRuntimePrelude(declaredNamesBlock),
    libraryResult.declarations,
    typeDefResult.declarations,
    emitEntityDeclarations(entities),
    emitQueryDeclarations(queries),
    emitUtilitiesDeclarations(entities, queries, operations, allowedViews, usedNames),
    depResult.declarations,
    depResult.ambientVars,
    rootPropsBlock,
  ].filter((section) => section.trim().length > 0);

  const declarations = `${sections.join('\n\n')}\n`;
  const contractHash = computeCanonicalContractHash(spec, declarations);

  return {
    declarations,
    contractHash,
    componentInterfaceName,
    entityInterfaces: entities.map((e) => e.InterfaceName),
    queryInterfaces: queries.map((q) => q.RowInterfaceName),
    dependencyInterfaces: dependencies.map((d) => d.PropsInterfaceName),
    operationKeys: operations.map((o) => o.operationKey),
    warnings,
    undeclaredEntityFields: Object.fromEntries(
      entities.filter((e) => e.UndeclaredMetadataFields.length > 0).map((e) => [e.InterfaceName, e.UndeclaredMetadataFields]),
    ),
    libraryGlobals: libraryResult.globals,
  };
}
