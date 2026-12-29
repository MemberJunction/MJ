import { CompositeKey, EntityDeleteOptions, EntityPermissionType, EntitySaveOptions, Metadata, RunView } from '@memberjunction/core';
import { EscapeSQLString } from '@memberjunction/global';
import { MJFileCategoryEntity, MJFileEntity } from '@memberjunction/core-entities';
import { AppContext, Arg, Ctx, DeleteOptionsInput, Int, Mutation } from '@memberjunction/server';
import { mj_core_schema } from '../config.js';
import { MJFileCategoryResolver as FileCategoryResolverBase, MJFileCategory_ } from '../generated/generated.js';
import sql from 'mssql';
import { SQLServerDataProvider } from '@memberjunction/sqlserver-dataprovider';
import { GetReadWriteProvider } from '../util.js';

export class FileCategoryResolver extends FileCategoryResolverBase {
  @Mutation(() => MJFileCategory_)
  async DeleteFileCategory(
    @Arg('ID', () => String) ID: string,
    @Arg('options___', () => DeleteOptionsInput) options: DeleteOptionsInput,
    @Ctx() { providers, userPayload }: AppContext
  ) {
    const key = CompositeKey.FromID(ID); // first-pk-ok: this mutation deletes from MJ: File Categories (core entity keyed by ID) — see the GetEntityObject below
    const p = GetReadWriteProvider(providers);

    if (!(await this.BeforeDelete(p, key))) {
      return null;
    }

    // This mutation accepts a DeleteOptionsInput and calls entityObject.Delete() itself, so it
    // does NOT route through ResolverBase.DeleteRecord and needs its own sanitize — the audit
    // row must not be suppressible here either.
    options = DeleteOptionsInput.SanitizeFromWire(options, 'MJ: File Categories', userPayload?.email);

    const user = this.GetUserFromPayload(userPayload);
    if (!user) {
      throw new Error('User is not authenticated');
    }
    const fileEntity = await p.GetEntityObject<MJFileEntity>('MJ: Files', user);
    const fileCategoryEntity = await p.GetEntityObject<MJFileCategoryEntity>('MJ: File Categories', user);

    fileEntity.CheckPermissions(EntityPermissionType.Update, true);
    fileCategoryEntity.CheckPermissions(EntityPermissionType.Delete, true);

    const loaded = await fileCategoryEntity.Load(ID);
    if (!loaded) {
      return null;
    }
    // fls-guard: loaded as the caller; width follows its user
    const returnValue = fileCategoryEntity.GetAll();

    // Any files using the deleted category fall back to its parent
    await p.BeginTransaction();
    try {
      const rv = new RunView();
      const filesResult = await rv.RunView(
        {
          EntityName: 'MJ: Files',
          ExtraFilter: `CategoryID='${EscapeSQLString(fileCategoryEntity.ID)}'`,
          ResultType: 'entity_object',
        },
        user
      );
      if (!filesResult?.Success) {
        throw new Error(`Failed to load files for category ${fileCategoryEntity.ID}: ${filesResult?.ErrorMessage ?? 'unknown error'}`);
      }
      // iterate through each of the files in filesResult.Results
      // and update the CategoryID to fileCategoryEntity.ParentID
      for (const file of filesResult.Results) {
        const fileToUpdate = await p.GetEntityObject<MJFileEntity>('MJ: Files', user);
        const fileLoaded = await fileToUpdate.Load(file.ID);
        if (!fileLoaded) {
          throw new Error(`Failed to load file ${file.ID} while reassigning category`);
        }
        fileToUpdate.CategoryID = fileCategoryEntity.ParentID;
        const saved = await fileToUpdate.Save();
        if (!saved) {
          throw new Error(`Failed to update file ${file.ID}: ${fileToUpdate.LatestResult?.CompleteMessage ?? 'unknown error'}`);
        }
      }
      const deleted = await fileCategoryEntity.Delete(options);
      if (!deleted) {
        throw new Error(`Failed to delete file category ${fileCategoryEntity.ID}: ${fileCategoryEntity.LatestResult?.CompleteMessage ?? 'unknown error'}`);
      }
      await p.CommitTransaction();
    } catch (error) {
      await p.RollbackTransaction();
      throw error;
    }

    await this.AfterDelete(p, key); // fire event
    return returnValue;
  }
}
