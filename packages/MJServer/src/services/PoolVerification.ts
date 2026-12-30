/** CodeGen credentials are only opened when runtime schema updates are explicitly enabled. */
export function ResolveSchemaPoolCredentials(enabled: boolean, env: NodeJS.ProcessEnv = process.env) {
  if (!enabled || !env.CODEGEN_DB_USERNAME?.trim() || !env.CODEGEN_DB_PASSWORD) return undefined;
  return { User: env.CODEGEN_DB_USERNAME, Password: env.CODEGEN_DB_PASSWORD };
}
