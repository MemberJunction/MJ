-- =============================================================================
-- MemberJunction PostgreSQL Migration — V202612311959__v6.3.x__Release_File_RLS_Policy_For_BrandKitAsset_FileID.sql
-- =============================================================================
-- PG-EMPTY-BY-DESIGN: PostgreSQL lets V202612312000 drop NOT NULL from
-- BrandKitAsset.FileID while Row-Level Security policies read the column. Only
-- SQL Server's SCHEMABINDING functions block that change, so there is no policy
-- to release here.

DO $$
BEGIN
    NULL;
END $$;
