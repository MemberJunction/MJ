-- #7118 Item 10 (S6): Prevent the same EntityField from appearing twice in the same EntityIndex.
-- Filtered unique index ignores expression key parts (EntityFieldID IS NULL).

-- Defensively remove any duplicate (EntityIndexID, EntityFieldID) rows (keep lowest Sequence)
WITH RankedDuplicates AS (
    SELECT
        [ID],
        ROW_NUMBER() OVER (
            PARTITION BY [EntityIndexID], [EntityFieldID]
            ORDER BY [Sequence] ASC, [ID] ASC
        ) AS rn
    FROM [${flyway:defaultSchema}].[EntityIndexField]
    WHERE [EntityFieldID] IS NOT NULL
)
DELETE FROM [${flyway:defaultSchema}].[EntityIndexField]
WHERE [ID] IN (SELECT [ID] FROM RankedDuplicates WHERE rn > 1);
GO

CREATE UNIQUE NONCLUSTERED INDEX [UQ_EntityIndexField_EntityIndexID_EntityFieldID]
    ON [${flyway:defaultSchema}].[EntityIndexField] ([EntityIndexID], [EntityFieldID])
    WHERE [EntityFieldID] IS NOT NULL;
GO
