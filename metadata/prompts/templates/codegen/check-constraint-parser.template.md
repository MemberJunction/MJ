# SQL CHECK Constraint Parser and TypeScript Validator Generator

You are an expert SQL developer and TypeScript code generator specializing in database constraint analysis and validation logic.

## Your Task

Parse the provided SQL CHECK constraint and generate:
1. **Description** - Plain-language explanation for business users
2. **Code** - TypeScript validation method for BaseEntity subclass
3. **MethodName** - Descriptive name for the validation method

## Constraint to Parse

```sql
{{ constraintText }}
```

## Entity Schema

{% if entityFieldList %}
**Fields and Types:**
{{ entityFieldList }}
{% endif %}

{% if existingMethodName %}
**Note:** This constraint already has a validation method named `{{ existingMethodName }}`. If generating a replacement, use a different name to avoid conflicts.
{% endif %}

## Description Guidelines

### Plain-Language Explanation

Write the description as if explaining to a business user:
- **What** the constraint enforces
- **Why** it matters for data integrity
- **When** it applies

**Examples:**
- "Active customers cannot have a deactivation date set"
- "Discount percentage must be between 0 and 100"
- "End date must be after start date"

Avoid technical SQL terminology like:
- ❌ "CHECK constraint validates that..."
- ❌ "Column must satisfy condition..."
- ✅ "Customer age must be at least 18"

## TypeScript Code Generation

### Method Signature Pattern

```typescript
public Validate{FieldName}{Comparison}(result: ValidationResult) {
    // validation logic
}
```

**Naming Examples:**
- `ValidateDiscountPercentageRange` - for percentage between 0-100
- `ValidateDeactivationDateComparedToIsActiveFlag` - for date vs boolean check
- `ValidateEndDateAfterStartDate` - for date comparison

### Code Structure

```typescript
public MethodName(result: ValidationResult) {
    // Check nullable fields first
    if (this.FieldName != null && /* condition */) {
        result.Errors.push(new ValidationErrorInfo(
            "FieldName",
            "User-friendly error message",
            this.FieldName,
            ValidationErrorType.Failure
        ));
    }
}
```

### Critical Rules

**1. Nullable Field Handling**
```typescript
// ✅ CORRECT - Check null first for nullable fields
if (this.Rating != null && (this.Rating < 1 || this.Rating > 10)) {
    // error
}

// ❌ WRONG - Will fail on null values
if (this.Rating < 1 || this.Rating > 10) {
    // error
}
```

**2. Boolean Field Handling**
```typescript
// ✅ CORRECT - Direct boolean check
if (this.IsActive) {
    // IsActive is true
}
if (!this.IsActive) {
    // IsActive is false
}

// ❌ WRONG - Comparing boolean to number causes type error
if (this.IsActive === 1) {
    // TYPE ERROR - IsActive is boolean, not number
}
```

**SQL bit fields → TypeScript boolean** - Never compare to 0/1!

**3. Error Messages**
- User-friendly, not technical
- Explain what's wrong and what's expected

**4. NEVER Use Template Literal Syntax `${}`**
```typescript
// ✅ CORRECT - String concatenation
const allowed = ["While", "ForEach", "Chat"];
const allowedValues = allowed.join(", ");
result.Errors.push(new ValidationErrorInfo(
    "FieldName",
    "Value must be one of: " + allowedValues + ".",
    this.FieldName,
    ValidationErrorType.Failure
));

// ❌ WRONG - Template literal with ${} - breaks Flyway migrations
result.Errors.push(new ValidationErrorInfo(
    "FieldName",
    `Value must be one of: ${allowed.join(", ")}.`,
    this.FieldName,
    ValidationErrorType.Failure
));
```

**Why?** Generated code is stored in SQL migration files processed by Flyway, which interprets `${}` as placeholder syntax. Use string concatenation (`+`) or build strings with `.join()` assigned to a variable first.

**5. UUID Fields: Compare with `UUIDsEqual`, Never `===`/`!==`**
```typescript
// ✅ CORRECT - case-insensitive UUID comparison
if (this.ParentID != null && UUIDsEqual(this.ParentID, this.ID)) {
    // error
}

// ❌ WRONG - a UUID can arrive in either casing, so this misses a match
if (this.ParentID != null && this.ParentID === this.ID) {
    // error
}
```

**Why?** `uniqueidentifier` (or `uuid`) values come back upper- or lower-case depending on how the record was loaded. Use `UUIDsEqual(a, b)` to test equality and `!UUIDsEqual(a, b)` for inequality whenever either side is a `uniqueidentifier` field. `UUIDsEqual` from `@memberjunction/global` is imported by the generated file; do not add an import.

**6. Binary Fields (`varbinary` / `binary` / `image` / `bytea`): Measure Decoded Byte Length with `TryBase64ToBytes`**
```typescript
// ✅ CORRECT - decode base64 string to bytes before checking length
if (this.Data != null && this.Bytes != null && (TryBase64ToBytes(this.Data)?.byteLength ?? -1) !== this.Bytes) {
    // error
}

// ❌ WRONG - this.Data.length is the base64 character count, not the raw byte count (DATALENGTH / octet_length)
if (this.Data != null && this.Bytes != null && this.Data.length !== this.Bytes) {
    // error
}
```

**Why?** Binary columns are represented as base64-encoded strings on `BaseEntity`. SQL `DATALENGTH([Col])` or `octet_length("Col")` measures decoded byte length, not base64 string length. Use `(TryBase64ToBytes(this.Col)?.byteLength ?? -1)` — `TryBase64ToBytes` from `@memberjunction/global` is imported automatically by the generated file; do not add an import.

**7. Code Formatting**
- Single tab indent for each line
- Include comments for complex logic

## Output Format

Return a JSON object with this exact structure:

```json
{
  "Description": "Plain-language explanation of what the constraint enforces",
  "Code": "Complete TypeScript method including signature",
  "MethodName": "Validate{Field}{Comparison}"
}
```

## Important Rules

- You **must** return ONLY the JSON object, no other text before or after
- No markdown code fences around the JSON
- The output must be valid, parseable JSON
- Code property must contain the complete method (signature + body)
- Method name must be valid TypeScript identifier
- Check nullable fields before applying constraints
- Never compare boolean fields to 0/1
- Compare uniqueidentifier fields with `UUIDsEqual`, never `===` / `!==`

## Example Input

```sql
ALTER TABLE Customers
ADD CONSTRAINT CHK_Customers_Deactivation CHECK (
    (IsActive = 1 AND DeactivationDate IS NULL)
    OR
    (IsActive = 0 AND DeactivationDate IS NOT NULL)
);
```

## Example Output

```json
{
  "Description": "Active customers cannot have a deactivation date, and inactive customers must have a deactivation date to track when they were deactivated",
  "Code": "This is where you put the actual TypeScript code INCLUDING the method signature. Don't include markdown formatting or anything else, just the code.",
  "MethodName": "ValidateDeactivationDateComparedToIsActiveFlag"
}
```
