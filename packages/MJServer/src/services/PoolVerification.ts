/** Credentials have no effect until the runtime schema manager is explicitly enabled. */
export function ResolveSchemaPoolCredentials(
    enabled: boolean,
    env: NodeJS.ProcessEnv = process.env
): { User: string; Password: string } | undefined {
    if (!enabled || !env.CODEGEN_DB_USERNAME?.trim() || !env.CODEGEN_DB_PASSWORD) {
        return undefined;
    }
    return { User: env.CODEGEN_DB_USERNAME, Password: env.CODEGEN_DB_PASSWORD };
}
