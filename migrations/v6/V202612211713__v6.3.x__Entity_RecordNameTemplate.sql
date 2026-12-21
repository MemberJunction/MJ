-- =============================================================================
-- Entity.RecordNameTemplate — declarative display-name template per entity
--
-- Adds an optional template column on Entity so entities without a natural name
-- column (e.g. junction entities) can derive a human-readable record name from
-- literal text and {FieldPath} placeholders (such as '{PersonID.FirstLast} · {RoleID}').
--
-- CodeGen compiles non-null templates into a virtual RecordName column in the
-- generated base view and pins it as the entity's name field; the record-name
-- API compiles the same template at query time under the acting user's
-- permissions. NULL means the entity has no record-name template.
-- =============================================================================

ALTER TABLE ${flyway:defaultSchema}.Entity
    ADD RecordNameTemplate NVARCHAR(1000) COLLATE SQL_Latin1_General_CP1_CI_AS NULL;
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Optional display-name template for records of the entity, made of literal text and {FieldPath} placeholders (e.g. {PersonID.FirstLast} · {RoleID}). {FkField} reads the related record''s name and {FkField.Column} reads one of its columns; CodeGen compiles the template into a virtual RecordName column pinned as the entity''s name field. NULL means the entity has no template.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'Entity',
    @level2type = N'COLUMN', @level2name = N'RecordNameTemplate';
GO
