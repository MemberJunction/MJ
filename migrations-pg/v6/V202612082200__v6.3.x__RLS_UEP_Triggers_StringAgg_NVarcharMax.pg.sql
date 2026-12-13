-- =============================================================================
-- MemberJunction PostgreSQL Migration — V202612082200__v6.3.x__RLS_UEP_Triggers_StringAgg_NVarcharMax.sql
-- =============================================================================
-- PG-EMPTY-BY-DESIGN: PostgreSQL string_agg(text, text) and UUID[] aggregation
-- in the UserEffectivePrincipal sync triggers have no 8,000-byte overflow cap.
-- The SQL Server counterpart fixes T-SQL Msg 9829 by casting the STRING_AGG
-- expression from NVARCHAR(38) to NVARCHAR(MAX) in all 5 UEP sync triggers.

DO $$
BEGIN
    NULL;
END $$;
