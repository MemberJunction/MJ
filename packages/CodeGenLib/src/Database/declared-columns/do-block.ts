/** Wraps a body in a PostgreSQL `DO` block whose quoting tag neither part contains. `name` starts the tag. */
export function DoBlockSQL(name: string, declarations: string, body: string): string {
    let tag = `$${name}$`;
    while (body.includes(tag) || declarations.includes(tag)) tag = tag.replace(/\$$/, '_$');
    return `DO ${tag}
DECLARE
    ${declarations}
BEGIN
    ${body}
END ${tag}`;
}
