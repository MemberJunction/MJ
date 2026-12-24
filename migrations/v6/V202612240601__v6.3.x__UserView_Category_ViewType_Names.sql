-- Expose Category and ViewType display names on vwUserViews so MJ: User Views search
-- templates (and callers reading vwUserViews) have direct access to both related-entity
-- names without extra joins.
--
-- MJ: User Views owns its base view (BaseViewGenerated = 0), so CodeGen does not
-- regenerate vwUserViews; we alter it explicitly here with LEFT OUTER JOINs because
-- both CategoryID and ViewTypeID are nullable.
--
-- Hand-written DDL below. CodeGen-generated metadata (virtual EntityField rows for
-- Category and ViewType, plus RelatedEntityNameFieldMap update for ViewTypeID) is
-- appended after the blank separator.

ALTER VIEW [${flyway:defaultSchema}].[vwUserViews]
AS
SELECT
	uv.*,
	u.Name UserName,
	u.FirstLast UserFirstLast,
	u.Email UserEmail,
	u.Type UserType,
	e.Name Entity,
	e.BaseView EntityBaseView,
	uvc.Name Category,
	vt.Name ViewType
FROM
	[${flyway:defaultSchema}].UserView uv
INNER JOIN
	[${flyway:defaultSchema}].vwUsers u
ON
	uv.UserID = u.ID
INNER JOIN
	[${flyway:defaultSchema}].Entity e
ON
	uv.EntityID = e.ID
LEFT OUTER JOIN
	[${flyway:defaultSchema}].UserViewCategory uvc
ON
	uv.CategoryID = uvc.ID
LEFT OUTER JOIN
	[${flyway:defaultSchema}].ViewType vt
ON
	uv.ViewTypeID = vt.ID;
GO























































/* =====================================================================================
 * GENERATED CODE — DO NOT EDIT BELOW THIS LINE
 * =====================================================================================
 * Everything below was emitted by MemberJunction CodeGen against MJ_S2_SQL for the
 * virtual fields added above (vwUserViews.Category and vwUserViews.ViewType):
 *   - EntityField inserts (with apply-time MAX(Sequence)+1 expressions)
 *   - RelatedEntityNameFieldMap update for UserView.ViewTypeID
 *   - sp_refreshview on vwUserViews (app-owned base view; BaseViewGenerated = 0)
 * If the hand-written DDL above changes, re-run CodeGen and replace this entire section.
 * ===================================================================================== */

/* SQL text to insert 2 new entity field(s) */

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'fc1909f4-1476-452c-8edb-1507d6cfa634' OR (EntityID = 'E4238F34-2837-EF11-86D4-6045BDEE16E6' AND Name = 'Category')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'fc1909f4-1476-452c-8edb-1507d6cfa634',
            'E4238F34-2837-EF11-86D4-6045BDEE16E6', -- Entity: MJ: User Views
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'E4238F34-2837-EF11-86D4-6045BDEE16E6'),
            'Category',
            'Category',
            NULL,
            'nvarchar',
            200,
            0,
            0,
            1,
            NULL,
            0,
            0,
            1,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '08bfe880-ff8a-4ec7-bc77-eedb0f584c4a' OR (EntityID = 'E4238F34-2837-EF11-86D4-6045BDEE16E6' AND Name = 'ViewType')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '08bfe880-ff8a-4ec7-bc77-eedb0f584c4a',
            'E4238F34-2837-EF11-86D4-6045BDEE16E6', -- Entity: MJ: User Views
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'E4238F34-2837-EF11-86D4-6045BDEE16E6'),
            'ViewType',
            'View Type',
            NULL,
            'nvarchar',
            200,
            0,
            0,
            1,
            NULL,
            0,
            0,
            1,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

-- Update RelatedEntityNameFieldMap for UserView.ViewTypeID
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='2C22A535-A97A-4490-9A56-660A29D31890', @RelatedEntityNameFieldMap='ViewType';

/* Refresh custom base view so virtual columns resolve immediately */
EXEC sp_refreshview '${flyway:defaultSchema}.vwUserViews';
