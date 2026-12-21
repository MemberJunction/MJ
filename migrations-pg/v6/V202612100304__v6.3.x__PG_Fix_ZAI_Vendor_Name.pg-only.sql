-- =============================================================================
-- Repair corrupted AIVendor Name 'Z."AI"' -> 'Z.AI' from v5 PG baselines
--
-- Historical v5 PostgreSQL baselines (B202602151200, B202605132116, B202607091514)
-- inadvertently quoted the token after the dot inside the string literal 'Z.AI',
-- leaving AIVendor ID 9105874c-747b-49c6-80b2-3bbf83abe29b with Name = 'Z."AI"'.
-- Restore the canonical Name = 'Z.AI' before V202612100305__v6.3.x__Metadata_Sync
-- looks up the vendor by LOWER("Name") = LOWER('Z.AI').
-- =============================================================================

UPDATE __mj."AIVendor"
SET "Name" = 'Z.AI'
WHERE "ID" = '9105874c-747b-49c6-80b2-3bbf83abe29b'
  AND "Name" = 'Z."AI"';
