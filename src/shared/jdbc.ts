export const JDBC_DEFAULT_SCHEMA = "(default)";
export const JDBC_MAX_JARS = 8;
export const JDBC_MAX_JAR_BYTES = 128 * 1024 * 1024;

/** A JDBC URL need not be hierarchical (e.g. H2, Oracle thin, SQLite). */
export function jdbcUrlError(value: string): string | undefined {
  if (
    !/^jdbc:[a-zA-Z0-9][a-zA-Z0-9.+_-]*:.+$/u.test(value) ||
    /[\u0000-\u001f\u007f]/u.test(value) ||
    value.length > 2000
  )
    return "Укажите JDBC URL в формате jdbc:драйвер:адрес.";
  // Credentials belong in the dedicated fields, never in the public URL.
  const decoded = value.replace(/%([a-f0-9]{2})/gi, (_, hex) =>
    String.fromCharCode(parseInt(hex, 16)),
  );
  if (
    /\/\/[^/?#;]*@|^jdbc:oracle:[^:]+:[^@]*[^:]@/i.test(decoded) ||
    /[?;&(,:\s](?:user(?:name)?|uid|pwd|[\w.-]*(?:password|passwd|secret|token|api[_-]?key))\s*=/i.test(
      decoded,
    )
  )
    return "Уберите логин, пароль и ключи из JDBC URL. Используйте отдельные поля для логина и пароля.";
}

export function jdbcDriverClassError(value: string): string | undefined {
  if (
    value &&
    (value.length > 512 ||
      !/^[\p{L}_$][\p{L}\p{N}_$]*(?:\.[\p{L}_$][\p{L}\p{N}_$]*)*$/u.test(value))
  )
    return "Укажите полное имя Java-класса драйвера или оставьте поле пустым.";
}
