/**
 * @fileoverview Metro bundle-diet stub for server-only SQL schema DDL generators
 * (`SQLDialect/dist/dialects/{base,sqlServer,postgresql}SchemaDDL.js`) in Hermes (ADR-3).
 *
 * MobileApp executes all data access through GraphQLDataProvider and never emits
 * CREATE TABLE / ALTER TABLE / migration DDL statements, while `SQLServerDialect` and
 * `PostgreSQLDialect` instantiate these classes in their constructors.
 */

class BaseSchemaDDL {}
class SQLServerSchemaDDL extends BaseSchemaDDL {}
class PostgreSQLSchemaDDL extends BaseSchemaDDL {}

module.exports = {
  BaseSchemaDDL,
  SQLServerSchemaDDL,
  PostgreSQLSchemaDDL,
};
