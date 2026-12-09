-- Restore [${flyway:defaultSchema}].[spCreateMeetingProvider] and its sensitive-entity role grants.
-- V202612091815__v6.3.x__Meeting_Provider_Accounts.sql inadvertently included the
-- DROP PROCEDURE header for spCreateMeetingProvider without the CREATE PROCEDURE body,
-- breaking `mj sync push` and `MJ: Meeting Providers` inserts on SQL Server.

CREATE OR ALTER PROCEDURE [${flyway:defaultSchema}].[spCreateMeetingProvider]
    @ID uniqueidentifier = NULL,
    @Code nvarchar(50),
    @Name nvarchar(100),
    @Description_Clear bit = 0,
    @Description nvarchar(MAX) = NULL,
    @IconClass_Clear bit = 0,
    @IconClass nvarchar(100) = NULL,
    @ConnectedAccountProvider_Clear bit = 0,
    @ConnectedAccountProvider nvarchar(50) = NULL,
    @UserCredentialTypeID_Clear bit = 0,
    @UserCredentialTypeID uniqueidentifier = NULL,
    @OrgCredentialTypeID_Clear bit = 0,
    @OrgCredentialTypeID uniqueidentifier = NULL,
    @OrgCredentialID_Clear bit = 0,
    @OrgCredentialID uniqueidentifier = NULL,
    @ConfigSchema_Clear bit = 0,
    @ConfigSchema nvarchar(MAX) = NULL,
    @DefaultConfiguration_Clear bit = 0,
    @DefaultConfiguration nvarchar(MAX) = NULL,
    @TranscriptDriverClass_Clear bit = 0,
    @TranscriptDriverClass nvarchar(255) = NULL,
    @SupportsTranscriptReadyNotification bit = NULL,
    @IsActive bit = NULL,
    @MeetingDriverClass_Clear bit = 0,
    @MeetingDriverClass nvarchar(255) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER);

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[MeetingProvider]
            (
                [ID],
                [Code],
                [Name],
                [Description],
                [IconClass],
                [ConnectedAccountProvider],
                [UserCredentialTypeID],
                [OrgCredentialTypeID],
                [OrgCredentialID],
                [ConfigSchema],
                [DefaultConfiguration],
                [TranscriptDriverClass],
                [SupportsTranscriptReadyNotification],
                [IsActive],
                [MeetingDriverClass]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @Code,
                @Name,
                CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, NULL) END,
                CASE WHEN @IconClass_Clear = 1 THEN NULL ELSE ISNULL(@IconClass, NULL) END,
                CASE WHEN @ConnectedAccountProvider_Clear = 1 THEN NULL ELSE ISNULL(@ConnectedAccountProvider, NULL) END,
                CASE WHEN @UserCredentialTypeID_Clear = 1 THEN NULL ELSE ISNULL(@UserCredentialTypeID, NULL) END,
                CASE WHEN @OrgCredentialTypeID_Clear = 1 THEN NULL ELSE ISNULL(@OrgCredentialTypeID, NULL) END,
                CASE WHEN @OrgCredentialID_Clear = 1 THEN NULL ELSE ISNULL(@OrgCredentialID, NULL) END,
                CASE WHEN @ConfigSchema_Clear = 1 THEN NULL ELSE ISNULL(@ConfigSchema, NULL) END,
                CASE WHEN @DefaultConfiguration_Clear = 1 THEN NULL ELSE ISNULL(@DefaultConfiguration, NULL) END,
                CASE WHEN @TranscriptDriverClass_Clear = 1 THEN NULL ELSE ISNULL(@TranscriptDriverClass, NULL) END,
                ISNULL(@SupportsTranscriptReadyNotification, 0),
                ISNULL(@IsActive, 1),
                CASE WHEN @MeetingDriverClass_Clear = 1 THEN NULL ELSE ISNULL(@MeetingDriverClass, NULL) END
            );
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[MeetingProvider]
            (
                [Code],
                [Name],
                [Description],
                [IconClass],
                [ConnectedAccountProvider],
                [UserCredentialTypeID],
                [OrgCredentialTypeID],
                [OrgCredentialID],
                [ConfigSchema],
                [DefaultConfiguration],
                [TranscriptDriverClass],
                [SupportsTranscriptReadyNotification],
                [IsActive],
                [MeetingDriverClass]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @Code,
                @Name,
                CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, NULL) END,
                CASE WHEN @IconClass_Clear = 1 THEN NULL ELSE ISNULL(@IconClass, NULL) END,
                CASE WHEN @ConnectedAccountProvider_Clear = 1 THEN NULL ELSE ISNULL(@ConnectedAccountProvider, NULL) END,
                CASE WHEN @UserCredentialTypeID_Clear = 1 THEN NULL ELSE ISNULL(@UserCredentialTypeID, NULL) END,
                CASE WHEN @OrgCredentialTypeID_Clear = 1 THEN NULL ELSE ISNULL(@OrgCredentialTypeID, NULL) END,
                CASE WHEN @OrgCredentialID_Clear = 1 THEN NULL ELSE ISNULL(@OrgCredentialID, NULL) END,
                CASE WHEN @ConfigSchema_Clear = 1 THEN NULL ELSE ISNULL(@ConfigSchema, NULL) END,
                CASE WHEN @DefaultConfiguration_Clear = 1 THEN NULL ELSE ISNULL(@DefaultConfiguration, NULL) END,
                CASE WHEN @TranscriptDriverClass_Clear = 1 THEN NULL ELSE ISNULL(@TranscriptDriverClass, NULL) END,
                ISNULL(@SupportsTranscriptReadyNotification, 0),
                ISNULL(@IsActive, 1),
                CASE WHEN @MeetingDriverClass_Clear = 1 THEN NULL ELSE ISNULL(@MeetingDriverClass, NULL) END
            );
    END
    -- Return the new record from the base view, which might have some calculated fields
    SELECT * FROM [${flyway:defaultSchema}].[vwMeetingProviders] WHERE [ID] = (SELECT [ID] FROM @InsertedRow);
END
GO

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateMeetingProvider] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateMeetingProvider] FROM [cdp_UI], [cdp_Integration];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateMeetingProvider] TO [cdp_Developer];
GO
