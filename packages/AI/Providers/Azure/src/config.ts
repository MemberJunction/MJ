/**
 * Configuration options for the Azure AI client
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface AzureAIConfig {
  /**
   * The Azure API key for authentication
   */
  apiKey?: string;

  /**
   * The Azure endpoint URL
   */
  endpoint: string;

  /**
   * Whether to use Azure AD authentication instead of API key
   * When true, the DefaultAzureCredential will be used
   */
  useAzureAD?: boolean;
}