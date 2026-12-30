-- ============================================================================
-- MemberJunction PostgreSQL Migration
-- Converted from: V202612301407__v6.3.x__Retire_Record_Digests_Application.sql
--
-- Retires the standalone "Record Digests" application (9E4C7A12-6D3B-4F88-B912-3A6E5C8D4F10)
-- while preserving all Record Digest tables, entities, prompts, and Remote Operations.
-- Handles all incoming foreign keys safely and idempotently without transferring MagicLink grants.
-- ============================================================================

SET search_path TO __mj, public;

DO $$
DECLARE
    v_app_id UUID := '9E4C7A12-6D3B-4F88-B912-3A6E5C8D4F10'::UUID;
    v_kh_app_id UUID := '796EB8B2-B392-428B-839C-E9637C3D7EDB'::UUID;
    v_home_app_id UUID := '5D0419BD-21AE-44DD-BC87-DCE0819860F5'::UUID;
    v_widget_fallback_app_id UUID;
BEGIN
    IF EXISTS (SELECT 1 FROM __mj."Application" WHERE "ID" = v_app_id) THEN
        SELECT "ID" INTO v_widget_fallback_app_id
        FROM __mj."Application"
        WHERE "ID" IN (v_kh_app_id, v_home_app_id)
        ORDER BY
            CASE
                WHEN "ID" = v_kh_app_id THEN 0
                ELSE 1
            END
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

        -- 2. Remove disposable app-scoped user preferences
        DELETE FROM __mj."DashboardUserPreference"
        WHERE "ApplicationID" = v_app_id;

        -- 3. Revoke & remove MagicLinkInvite rows targeting the retired app without transferring grants,
        --    preserving MagicLinkRedemption audit history via its nullable InviteID reference.
        UPDATE __mj."MagicLinkInvite"
        SET "Status" = 'Revoked'
        WHERE "ApplicationID" = v_app_id
          AND "Status" = 'Active';

        UPDATE __mj."MagicLinkRedemption"
        SET "InviteID" = NULL
        WHERE "InviteID" IN (
            SELECT "ID"
            FROM __mj."MagicLinkInvite"
            WHERE "ApplicationID" = v_app_id
        );

        DELETE FROM __mj."MagicLinkInviteAllowedDomain"
        WHERE "InviteID" IN (
            SELECT "ID"
            FROM __mj."MagicLinkInvite"
            WHERE "ApplicationID" = v_app_id
        );

        DELETE FROM __mj."MagicLinkInviteAllowedPath"
        WHERE "InviteID" IN (
            SELECT "ID"
            FROM __mj."MagicLinkInvite"
            WHERE "ApplicationID" = v_app_id
        );

        DELETE FROM __mj."MagicLinkInviteRole"
        WHERE "InviteID" IN (
            SELECT "ID"
            FROM __mj."MagicLinkInvite"
            WHERE "ApplicationID" = v_app_id
        );

        DELETE FROM __mj."MagicLinkInviteApplication"
        WHERE "ApplicationID" = v_app_id
           OR "InviteID" IN (
                SELECT "ID"
                FROM __mj."MagicLinkInvite"
                WHERE "ApplicationID" = v_app_id
           );

        DELETE FROM __mj."MagicLinkInvite"
        WHERE "ApplicationID" = v_app_id;

        -- 4. Re-point ConversationWidgetInstance to verified Knowledge Hub / Home if present, else delete
        IF v_widget_fallback_app_id IS NOT NULL THEN
            UPDATE __mj."ConversationWidgetInstance"
            SET "ApplicationID" = v_widget_fallback_app_id
            WHERE "ApplicationID" = v_app_id;
        ELSE
            DELETE FROM __mj."ConversationWidgetInstance"
            WHERE "ApplicationID" = v_app_id;
        END IF;

        -- 5. Remove per-user and application metadata rows in strict FK dependency order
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
