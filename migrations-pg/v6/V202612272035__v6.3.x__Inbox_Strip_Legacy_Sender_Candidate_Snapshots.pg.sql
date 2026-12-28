-- ============================================================================
-- MemberJunction PostgreSQL Migration — V202612272035__v6.3.x__Inbox_Strip_Legacy_Sender_Candidate_Snapshots.sql
-- Backfill Legacy Enriched senderCandidates Snapshots (R2-M1):
-- Strips previously persisted non-opaque attributes (DisplayName, Subtitle,
-- MatchedEmail, EntityName, Email, Fields, etc.) from __mj."InboxMessage"."MetadataJSON"
-- so only opaque { "EntityID", "RecordID" } pairs remain in durable storage.
-- Idempotent: only updates rows carrying non-opaque candidate keys; safely skips
-- malformed JSON without aborting migration.
-- ============================================================================

CREATE SCHEMA IF NOT EXISTS __mj;
SET search_path TO __mj, public;
SET standard_conforming_strings = on;

DO $$
DECLARE
    v_row RECORD;
    v_doc JSONB;
    v_clean JSONB;
    v_needs_strip BOOLEAN;
BEGIN
    FOR v_row IN
        SELECT "ID", "MetadataJSON"
        FROM "__mj"."InboxMessage"
        WHERE "MetadataJSON" IS NOT NULL
          AND "MetadataJSON" LIKE '%senderCandidates%'
    LOOP
        BEGIN
            v_doc := v_row."MetadataJSON"::jsonb;
        EXCEPTION WHEN invalid_text_representation THEN
            CONTINUE;
        END;

        IF jsonb_typeof(v_doc) <> 'object'
           OR jsonb_typeof(v_doc->'senderCandidates') <> 'array' THEN
            CONTINUE;
        END IF;

        SELECT EXISTS (
            SELECT 1
            FROM jsonb_array_elements(v_doc->'senderCandidates') AS elem
            WHERE jsonb_typeof(elem) = 'object'
              AND (
                  (elem ? 'DisplayName')
                  OR (elem ? 'Subtitle')
                  OR (elem ? 'MatchedEmail')
                  OR (elem ? 'Fields')
                  OR (elem ? 'EntityName')
                  OR (elem ? 'Email')
              )
        ) INTO v_needs_strip;

        IF NOT v_needs_strip THEN
            CONTINUE;
        END IF;

        SELECT COALESCE(
            jsonb_agg(
                jsonb_build_object(
                    'EntityID', elem->>'EntityID',
                    'RecordID', elem->>'RecordID'
                )
            ),
            '[]'::jsonb
        )
        INTO v_clean
        FROM jsonb_array_elements(v_doc->'senderCandidates') AS elem
        WHERE jsonb_typeof(elem) = 'object'
          AND NULLIF(BTRIM(elem->>'EntityID'), '') IS NOT NULL
          AND NULLIF(BTRIM(elem->>'RecordID'), '') IS NOT NULL;

        UPDATE "__mj"."InboxMessage"
        SET "MetadataJSON" = jsonb_set(v_doc, '{senderCandidates}', v_clean, false)::text
        WHERE "ID" = v_row."ID";
    END LOOP;
END
$$;
