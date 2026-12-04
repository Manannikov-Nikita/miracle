// Reserved words follow Trino's SQL parser and language reference.
// https://trino.io/docs/current/language/reserved.html
const reserved = new Set(
  `
  ALTER AND AS AUTO BETWEEN BY CASE CAST CONSTRAINT CREATE CROSS CUBE
  CURRENT_CATALOG CURRENT_DATE CURRENT_PATH CURRENT_ROLE CURRENT_SCHEMA
  CURRENT_TIME CURRENT_TIMESTAMP CURRENT_USER DEALLOCATE DELETE DESCRIBE
  DISTINCT DROP ELSE END ESCAPE EXCEPT EXISTS EXTRACT FALSE FOR FROM FULL
  GROUP GROUPING HAVING IN INNER INSERT INTERSECT INTO IS JOIN JSON_ARRAY
  JSON_EXISTS JSON_OBJECT JSON_QUERY JSON_SERIALIZE JSON_TABLE JSON_VALUE
  LEFT LIKE LISTAGG LOCALTIME LOCALTIMESTAMP NATURAL NORMALIZE NOT NULL ON OR
  ORDER OUTER OVERLAPS PREPARE RECURSIVE RIGHT ROLLUP SELECT SKIP TABLE THEN
  TRIM TRUE UESCAPE UNION UNNEST USING VALUES WHEN WHERE WITH
  `
    .trim()
    .split(/\s+/),
);

export function trinoIdentifier(name: string) {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) &&
    !reserved.has(name.toUpperCase())
    ? name
    : `"${name.replaceAll('"', '""')}"`;
}

export function sameTrinoCatalog(catalog?: string, currentCatalog?: string) {
  return Boolean(
    catalog &&
    currentCatalog &&
    catalog.toLowerCase() === currentCatalog.toLowerCase(),
  );
}
