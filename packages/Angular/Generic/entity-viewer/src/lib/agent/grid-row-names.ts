import type { EntityInfo, UserInfo } from '@memberjunction/core';
import type { AgentComponentAction } from '@memberjunction/ui-primitives-core/core';

// Ten short labels leave space for follow-up navigation in a voice turn.
const pageSize = 10;
// A display name is a label. Omit unexpectedly long text instead of exposing free-form content.
const labelLength = 120;
const sensitive = /password|passphrase|secret|token|credential|apikey|privatekey|accesskey|securitycode|ssn|masked/i;
const uuid = /^[{]?[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}[}]?$/i;

export function ReadableNameField(entity: EntityInfo | null, user: UserInfo | null): string | null {
  const field = entity?.NameField;
  if (!entity || !user || !field || field.IsPrimaryKey || field.RelatedEntityID || field.Encrypt ||
      field.EncryptionKeyID || field.SendEncryptedValue || field.ExtendedType || field.Status !== 'Active' ||
      !/^(?:n?varchar|n?char|text|character varying)$/i.test(field.Type) ||
      sensitive.test([entity.Name, field.Name, field.DisplayName].join('').replace(/[^a-z]/gi, '')) ||
      !entity.GetUserPermisions(user).CanRead || !entity.IsFieldReadableByUser(field.Name, user)) return null;
  return field.Name;
}

export type DisplayNameReader = (index: number) => string | null | undefined;

export function ListRowsAction(count: () => number, reader: () => DisplayNameReader | null): AgentComponentAction {
  return {
    Name: 'listRows', Effect: 'read',
    Description: 'List displayed names with 1-based row positions for selectRow and openRow. Unavailable names are omitted. Continue with nextRow.',
    Parameters: { startRow: { Type: 'number', Description: 'First displayed row to consider, starting at 1.' } },
    Available: () => count() > 0 && !!reader(),
    Execute: ({ startRow = 1 }) => {
      const nameAt = reader();
      const total = count();
      if (!nameAt || typeof startRow !== 'number' || !Number.isSafeInteger(startRow) || startRow < 1 || startRow > total) {
        return { Success: false, Message: 'No readable names at this position.' };
      }
      const end = Math.min(total, startRow + pageSize - 1);
      const rows: { row: number; name: string }[] = [];
      for (let row = startRow; row <= end; row++) {
        const name = nameAt(row - 1)?.trim();
        if (!name || name.length > labelLength || uuid.test(name) || /\$ENC\$|[*•●]{2,}|^\d+$|^—$|^\[redacted\]$/i.test(name)) continue;
        rows.push({ row, name });
      }
      return { Success: true, Data: { rows, nextRow: end < total ? end + 1 : null } };
    }
  };
}
