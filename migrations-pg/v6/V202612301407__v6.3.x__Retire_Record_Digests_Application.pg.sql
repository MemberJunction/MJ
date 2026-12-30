-- ============================================================================
-- MemberJunction PostgreSQL Migration
-- Converted from: V202612301407__v6.3.x__Retire_Record_Digests_Application.sql
--
-- Retires the standalone "Record Digests" application (9E4C7A12-6D3B-4F88-B912-3A6E5C8D4F10)
-- while preserving all Record Digest tables, entities, prompts, and Remote Operations.
-- Handles all incoming foreign keys to __mj."Application" safely and idempotently.
-- ============================================================================

SET search_path TO __mj, public;

DO $$
DECLARE
    v_app_id UUID := '9E4C7A12-6D3B-4F88-B912-3A6E5C8D4F10'::UUID;
    v_kh_app_id UUID := '1B8A5C3D-7E2F-4A9B-8C1D-3E5F7A9B2C4D'::UUID;
    v_home_app_id UUID := 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E'::UUID;
    v_fallback_app_id UUID;
BEGIN
    IF EXISTS (SELECT 1 FROM __mj."Application" WHERE "ID" = v_app_id) THEN
        SELECT "ID" INTO v_fallback_app_id
        FROM __mj."Application"
        WHERE "ID" <> v_app_id
        ORDER BY
            CASE
                WHEN "ID" = v_kh_app_id THEN 0
                WHEN "ID" = v_home_app_id THEN 1
                ELSE 2
            END,
            "ID"
        LIMIT 1;

        -- 1. Migrate retained user content to Global scope
        UPDATE __mj."Conversation"
        SET "ApplicationScope" = 'Global',
            "ApplicationID" = NULL
        WHERE "ApplicationID" = v_app_id;

        UPDATE __mj."Dashboard"
        SET "Scope" = 'Global',
            "ApplicationID" = NULL
        WHERE "ApplicationID" = v_app_id;

        -- 2. Remove disposable app-scoped user preferences & magic-link join rows
        DELETE FROM __mj."DashboardUserPreference"
        WHERE "ApplicationID" = v_app_id;

        DELETE FROM __mj."MagicLinkInviteApplication"
        WHERE "ApplicationID" = v_app_id;

        -- 3. Re-point NOT NULL app-scoped widget instances and magic-link invites to surviving fallback app
        IF v_fallback_app_id IS NOT NULL THEN
            UPDATE __mj."ConversationWidgetInstance"
            SET "ApplicationID" = v_fallback_app_id
            WHERE "ApplicationID" = v_app_id;

            UPDATE __mj."MagicLinkInvite"
            SET "ApplicationID" = v_fallback_app_id
            WHERE "ApplicationID" = v_app_id;
        ELSE
            DELETE FROM __mj."ConversationWidgetInstance"
            WHERE "ApplicationID" = v_app_id;

            DELETE FROM __mj."MagicLinkInviteAllowedDomain"
            WHERE "InviteID" IN (SELECT "ID" FROM __mj."MagicLinkInvite" WHERE "ApplicationID" = v_app_id);

            DELETE FROM __mj."MagicLinkInviteAllowedPath"
            WHERE "InviteID" IN (SELECT "ID" FROM __mj."MagicLinkInvite" WHERE "ApplicationID" = v_app_id);

            DELETE FROM __mj."MagicLinkInviteRole"
            WHERE "InviteID" IN (SELECT "ID" FROM __mj."MagicLinkInvite" WHERE "ApplicationID" = v_app_id);

            DELETE FROM __mj."MagicLinkInvite"
            WHERE "ApplicationID" = v_app_id;
        END IF;

        -- 4. Remove per-user and application metadata rows in strict FK dependency order
        DELETE FROM __mj."UserApplicationEntity"
        WHERE "UserApplicationID" IN (
            SELECT "ID"
            FROM __mj."UserApplication"
            WHERE "ApplicationID" = v_app_id
        );

        DELETE FROM __mj."UserApplication"
        WHERE "ApplicationID" = v_app_id;

        DELETE FROM __mj."ApplicationEntity"
        WHERE "ApplicationID" = v_app_id;

        DELETE FROM __mj."ApplicationSetting"
        WHERE "ApplicationID" = v_app_id;

        DELETE FROM __mj."ApplicationRole"
        WHERE "ApplicationID" = v_app_id;

        DELETE FROM __mj."Application"
        WHERE "ID" = v_app_id;
    END IF;
END $$;
