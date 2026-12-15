import { MJRecommendationEntity, MJRecommendationItemEntity } from '@memberjunction/core-entities';
import { LogError, Metadata, UserInfo, IMetadataProvider } from '@memberjunction/core';
import { RecommendationRequest, RecommendationResult } from './generic/types';

/**
 * Base class for all recommendation providers
 */
export abstract class RecommendationProviderBase {
  private _contextUser: UserInfo;
  private _provider: IMetadataProvider | null = null;

  public constructor(ContextUser: UserInfo) {
    this._contextUser = ContextUser;
  }

  public get ContextUser(): UserInfo {
    return this._contextUser;
  }

  /**
   * Optional metadata provider override. Callers should set
   * `instance.Provider = providerToUse` before invoking provider methods
   * in multi-provider contexts. Falls back to the global default provider when unset.
   */
  public get Provider(): IMetadataProvider {
    return this._provider ?? (new Metadata() as unknown as IMetadataProvider);
  }
  public set Provider(value: IMetadataProvider | null) {
    this._provider = value;
  }
  
  /**
   * For each entry in the request.Recommendations array, the provider's external API is called to
   * produce zero or more {@link MJRecommendationItemEntity} records.
   *
   * @param request - The Recommendations to request from this provider
   */
  public abstract Recommend(request: RecommendationRequest): Promise<RecommendationResult>;

  /**
   * This method is used by subclasses to update a Recommendation record in the database to set the RecommendationRunID column. In addition,
   * this method will save all the RecommendationItem records associated with the Recommendation record and link them to the Recommendation record.
   * @param recommendation 
   * @param RunID 
   */
  // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
  protected async SaveRecommendation(recommendation: MJRecommendationEntity, RunID: string, items: MJRecommendationItemEntity[]): Promise<boolean> {
    recommendation.RecommendationRunID = RunID;
    const recommendationSaveResult: boolean = await recommendation.Save();
    if(!recommendationSaveResult) {
      LogError(`Error saving recommendation for ${recommendation.ID}`, undefined, recommendation.LatestResult);
      return false;
    }

    let allSaved: boolean = true;
    for (const item of items) {
      item.RecommendationID = recommendation.ID;
      const saveResult: boolean = await item.Save();
      if(!saveResult) {
        LogError(`Error saving recommendation item for recommendation ${recommendation.ID}`, undefined, item.LatestResult);
        allSaved = false;
      }
    }

    return allSaved;
  } 
}