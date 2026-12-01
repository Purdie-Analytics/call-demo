// First line of defence for model-written SQL. The real enforcement is the SQLite authorizer in db.js
// (read-only) and the hard timeout in sql-runner.js; this check gives Claude a clear error message.

export const MAX_SQL_LENGTH = 4000

/** Returns the cleaned single SELECT statement, or throws an Error explaining why it was rejected. */
export function cleanSelect(input) {
  if (typeof input !== 'string') throw new Error('sql must be a string')
  // Drop comments so they can't hide a second statement or disguise the first keyword.
  let sql = input
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\n]*/g, ' ')
    .trim()
  while (sql.endsWith(';')) sql = sql.slice(0, -1).trim()
  if (!sql) throw new Error('Empty query')
  if (sql.length > MAX_SQL_LENGTH) throw new Error(`Query is too long (max ${MAX_SQL_LENGTH} characters)`)
  if (!/^(select|with)\b/i.test(sql)) throw new Error('Only read-only SELECT queries (optionally starting with WITH) are allowed')
  if (sql.replace(/'(?:[^']|'')*'/g, "''").includes(';')) throw new Error('Only one statement is allowed')
  return sql
}

/** Wrap a cleaned query so SQLite never returns more than `limit` rows. */
export function withLimit(sql, limit) {
  return `SELECT * FROM (\n${sql}\n) LIMIT ${Number(limit)}`
}
