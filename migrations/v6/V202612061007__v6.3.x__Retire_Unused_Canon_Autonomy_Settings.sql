-- Retire the seven unused canon.autonomy.* ApplicationSetting rows (Slice 1 / Q2).
-- V202612020003__v6.3.x__Metadata_Sync.sql seeded these rows in metadata/application-settings/.canon-autonomy-settings.json
-- before runtime switches consolidated onto CanonContextConfig keys; no production code reads them.

DELETE FROM [${flyway:defaultSchema}].[ApplicationSetting]
WHERE [ID] IN (
    '7D45A1AD-C60C-432C-87D0-988066555058', -- canon.autonomy.policyApprovalEnabled
    'FD567220-FF70-482C-84CB-7B50749F03F6', -- canon.autonomy.aiReviewerApprovalEnabled
    '9238E961-32F4-44DE-879F-B577EF5CB9A1', -- canon.autonomy.randomHoldoutEnabled
    '30138C1F-E1AC-489C-992F-860840423B1D', -- canon.autonomy.dreamingEnabled
    '6128734F-2C3C-4960-89BD-95D99874B1FB', -- canon.autonomy.harnessRefinerEnabled
    'DE990CEA-E5A2-474C-8810-C5C136C3056F', -- canon.autonomy.contextResolverEnabled
    'CEFA6D69-F066-4CB4-9CEA-31BDEFE3291E'  -- canon.autonomy.retrospectiveProposalsEnabled
);
GO
