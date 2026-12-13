-- =============================================================================
-- Cleanup Template IsPrimaryInstance
--
-- Clears IsPrimaryInstance on template agents (InstantiationMode IN ('Required',
-- 'Optional')) that may have been auto-promoted by prior
-- MJAIAgentEntityServer.Save() behavior before template-owner primary-instance
-- isolation was enforced.
-- =============================================================================

UPDATE [${flyway:defaultSchema}].[AIAgent]
SET [IsPrimaryInstance] = 0
WHERE [InstantiationMode] IN ('Required', 'Optional')
  AND [IsPrimaryInstance] = 1;
