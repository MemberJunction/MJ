/**
 * @fileoverview Core Action `Pages: Set Page Password`.
 *
 * Sets, rotates, generates (memorable `WORD-XXXX`), or clears server-side password protection on
 * an `MJ: Pages` record. Enforces caller Update permission on the page, hashes passcodes with
 * salted scrypt (`N=16384, r=8, p=1`), stamps `PasswordUpdatedAt` so all prior unlock cookies
 * invalidate immediately, and persists via `BaseEntity.Save({ SkipRecordChanges: true })` inside
 * {@link RunWithPagePasswordMutation} so `PasswordHash` is never exposed to clients or audit logs.
 * @module @memberjunction/server/pages
 */
import { BaseAction } from '@memberjunction/actions';
import type { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { EntityPermissionType, type EntitySaveOptions } from '@memberjunction/core';
import type { MJPageEntity } from '@memberjunction/core-entities';
import { RunWithPagePasswordMutation } from '@memberjunction/core-entities-server';
import { GenerateMemorablePassword, HashPassword, ValidatePasswordInput } from '@memberjunction/encryption';
import { IsValidUUID, RegisterClass } from '@memberjunction/global';
import { MAX_PAGE_PASSWORD_HINT_LENGTH } from '../pagePasswordCrypto.js';
import { BasePagesAction } from './BasePagesAction.js';

export const PAGES_SET_PASSWORD_ACTION_NAME = 'Pages: Set Page Password';

/**
 * Sets, rotates, generates, or removes password protection on a `MJ: Pages` record.
 *
 * Inputs:
 * - `PageID` (required UUID)
 * - `Password` (optional string — required unless `ClearPassword` or `GenerateMemorable` is true)
 * - `PasswordHint` (optional string, max 255 chars; empty string clears hint)
 * - `ClearPassword` (optional boolean, default false)
 * - `GenerateMemorable` (optional boolean, default false)
 *
 * Outputs:
 * - `ResultCode`, `PageID`, `IsPasswordProtected`, `PasswordHint`, `PasswordUpdatedAt`,
 *   and `GeneratedPassword` (strictly transient in-memory output ONLY when `GenerateMemorable` is true).
 */
@RegisterClass(BaseAction, PAGES_SET_PASSWORD_ACTION_NAME)
export class SetPagePasswordAction extends BasePagesAction {
    protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        const result = await this.runSetPassword(params);
        this.AddOutput(params, 'ResultCode', result.ResultCode);
        return result;
    }

    private async runSetPassword(params: RunActionParams): Promise<ActionResultSimple> {
        try {
            this.RequireContextUser(params);
            const pageID = this.GetStringParam(params, 'PageID');
            if (!pageID) {
                return this.MissingParameter('PageID');
            }
            if (!IsValidUUID(pageID)) {
                return this.InvalidParameter("Parameter 'PageID' must be a valid UUID.");
            }

            const clearParam = this.GetBooleanParam(params, 'ClearPassword', false);
            const clearErr = this.ParamError(clearParam);
            if (clearErr) return this.InvalidParameter(clearErr);

            const genParam = this.GetBooleanParam(params, 'GenerateMemorable', false);
            const genErr = this.ParamError(genParam);
            if (genErr) return this.InvalidParameter(genErr);

            const clearPassword = clearParam.Ok ? clearParam.Value : false;
            const generateMemorable = genParam.Ok ? genParam.Value : false;
            const rawPassword = this.readRawPassword(params);
            const hintInput = this.readOptionalHint(params);
            if (hintInput.Provided && hintInput.Ok === false) {
                return this.InvalidParameter(hintInput.Error);
            }

            const modeError = this.validateModeInputs(clearPassword, generateMemorable, rawPassword);
            if (modeError) {
                return this.InvalidParameter(modeError);
            }

            const provider = await this.ResolveProvider(params);
            const now = new Date();
            let generatedPasscode: string | null = null;
            let savedPageID = pageID;
            let savedProtected = false;
            let savedHint: string | null = null;
            let savedUpdatedAt: Date = now;
            let failureResult: ActionResultSimple | null = null;

            // Load AND save inside RunWithPagePasswordMutation so PasswordHash is hydrated with its
            // stored value — otherwise clearing an existing password would compare null === null,
            // leave PasswordHash non-dirty, and fail to write NULL to the database.
            await RunWithPagePasswordMutation(pageID, async () => {
                const page = await provider.GetEntityObject<MJPageEntity>('MJ: Pages', params.ContextUser);
                const loaded = await page.Load(pageID);
                if (!loaded) {
                    failureResult = this.Fail('PAGE_NOT_FOUND', `Page '${pageID}' was not found.`);
                    return;
                }

                if (typeof page.CheckPermissions === 'function' && !page.CheckPermissions(EntityPermissionType.Update, false)) {
                    failureResult = this.Fail('PERMISSION_DENIED', 'You do not have Update permission on this page.');
                    return;
                }

                if (clearPassword) {
                    page.IsPasswordProtected = false;
                    page.PasswordHash = null;
                    page.PasswordHint = null;
                    page.PasswordUpdatedAt = now;
                } else {
                    const plaintext = generateMemorable ? GenerateMemorablePassword() : (rawPassword as string);
                    if (generateMemorable) {
                        generatedPasscode = plaintext;
                    }
                    page.PasswordHash = await HashPassword(plaintext);
                    page.IsPasswordProtected = true;
                    page.PasswordUpdatedAt = now;
                    if (hintInput.Provided && hintInput.Ok) {
                        page.PasswordHint = hintInput.Value;
                    }
                }
                const saveOpts: EntitySaveOptions = { SkipRecordChanges: true };
                if (!(await page.Save(saveOpts))) {
                    throw new Error(`Saving MJ: Pages failed: ${page.LatestResult?.CompleteMessage ?? 'unknown error'}`);
                }
                savedPageID = page.ID;
                savedProtected = Boolean(page.IsPasswordProtected);
                savedHint = page.PasswordHint ?? null;
                savedUpdatedAt = page.PasswordUpdatedAt ? new Date(page.PasswordUpdatedAt) : now;
            });

            if (failureResult) {
                return failureResult;
            }

            this.AddOutput(params, 'PageID', savedPageID);
            this.AddOutput(params, 'IsPasswordProtected', savedProtected);
            this.AddOutput(params, 'PasswordHint', savedHint);
            this.AddOutput(params, 'PasswordUpdatedAt', savedUpdatedAt.toISOString());
            if (generatedPasscode !== null) {
                this.AddOutput(params, 'GeneratedPassword', generatedPasscode);
            }

            return this.Succeed(
                clearPassword
                    ? 'Password protection removed from page.'
                    : generateMemorable
                        ? 'Generated and applied a memorable passcode to page.'
                        : 'Page passcode updated.',
            );
        } catch (error) {
            return this.HandleError(PAGES_SET_PASSWORD_ACTION_NAME, error instanceof Error ? error : String(error));
        }
    }

    /** Preserves exact password characters (never trims leading/trailing spaces if caller intentionally entered them). */
    private readRawPassword(params: RunActionParams): string | undefined {
        const raw = this.GetRawParam(params, 'Password');
        if (raw === undefined || raw === null || typeof raw === 'object') {
            return undefined;
        }
        const value = String(raw);
        return value.length > 0 ? value : undefined;
    }

    private readOptionalHint(
        params: RunActionParams,
    ): { Provided: false } | { Provided: true; Ok: true; Value: string | null } | { Provided: true; Ok: false; Error: string } {
        const raw = this.GetRawParam(params, 'PasswordHint');
        if (raw === undefined) {
            return { Provided: false };
        }
        if (raw === null) {
            return { Provided: true, Ok: true, Value: null };
        }
        if (typeof raw === 'object') {
            return { Provided: true, Ok: false, Error: "Parameter 'PasswordHint' must be a string." };
        }
        const trimmed = String(raw).trim();
        if (trimmed.length > MAX_PAGE_PASSWORD_HINT_LENGTH) {
            return {
                Provided: true,
                Ok: false,
                Error: `Parameter 'PasswordHint' must be at most ${MAX_PAGE_PASSWORD_HINT_LENGTH} characters.`,
            };
        }
        return { Provided: true, Ok: true, Value: trimmed.length > 0 ? trimmed : null };
    }

    private validateModeInputs(clearPassword: boolean, generateMemorable: boolean, rawPassword: string | undefined): string | null {
        if (clearPassword && (generateMemorable || rawPassword !== undefined)) {
            return "Cannot combine 'ClearPassword' with 'Password' or 'GenerateMemorable'.";
        }
        if (generateMemorable && rawPassword !== undefined) {
            return "Cannot combine 'GenerateMemorable' with an explicit 'Password'.";
        }
        if (!clearPassword && !generateMemorable) {
            if (rawPassword === undefined) {
                return "Provide 'Password', set 'GenerateMemorable' to true, or set 'ClearPassword' to true.";
            }
            const validation = ValidatePasswordInput(rawPassword);
            if (!validation.Valid) {
                return validation.Error ?? 'Invalid password.';
            }
        }
        return null;
    }
}
