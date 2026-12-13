const DEFAULT_MAX_ROWS = 200;

const FORBIDDEN_SQL_PATTERN =
  /\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|REPLACE|TRUNCATE|ATTACH|DETACH|COPY|EXPORT|IMPORT|INSTALL|LOAD|PRAGMA|CALL|SET|USE|VACUUM|MERGE|GRANT|REVOKE)\b/i;

const FORBIDDEN_URL_PATTERN = /(https?:\/\/|s3:\/\/|file:\/\/)/i;

/**
 * Valide qu'une requête SQL est strictement en lecture seule (`SELECT` ou `WITH ... SELECT`),
 * sans instructions multiples ni accès externe, et applique un `LIMIT` maximal de sécurité.
 */
export function validateReadOnlySql(rawSql: string, maxRows = DEFAULT_MAX_ROWS): string {
  const withoutComments = rawSql
    .replace(/--[^\n]*/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .trim();

  if (!withoutComments) {
    throw new Error('La requête SQL est vide.');
  }

  // Supprime un éventuel point-virgule final unique, puis rejette tout autre ';'
  const normalized = withoutComments.replace(/;+\s*$/, '').trim();
  if (normalized.includes(';')) {
    throw new Error('Une seule instruction SQL est autorisée.');
  }

  if (!/^(SELECT|WITH)\b/i.test(normalized)) {
    throw new Error('Seules les requêtes SELECT (ou WITH ... SELECT) sont autorisées.');
  }

  const forbiddenMatch = FORBIDDEN_SQL_PATTERN.exec(normalized);
  if (forbiddenMatch) {
    throw new Error(`Instruction SQL interdite : ${forbiddenMatch[1].toUpperCase()}`);
  }

  if (FORBIDDEN_URL_PATTERN.test(normalized)) {
    throw new Error('Les accès réseau ou fichiers externes sont interdits en SQL.');
  }

  // Ajoute un LIMIT de sécurité s'il n'est pas déjà présent au niveau supérieur
  if (!/\bLIMIT\s+\d+\s*(OFFSET\s+\d+\s*)?$/i.test(normalized)) {
    return `${normalized} LIMIT ${maxRows}`;
  }

  return normalized;
}
