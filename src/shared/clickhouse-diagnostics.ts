// ClickHouse may use HTTP 404 for SQL errors. The same text can arrive in a
// fresh API response or inside the single error field of an older query run.
export function clickhouseExceptionCode(text: string) {
  // JSONCompactEachRowWithNamesAndTypes can emit empty header arrays
  // before the exception, then put the diagnostic in a one-field JSON row.
  return /(?:^|\n)[ \t]*(?:ClickHouse HTTP \d+:\s*)?(?:\[[ \t]*")?Code:\s*(\d+)\.\s*DB::Exception:/i.exec(
    text,
  )?.[1];
}

export const sqlSyntaxDiagnostic = {
  title: "Ошибка в синтаксисе SQL.",
  hint: "Проверьте указанную в подробностях строку и исправьте SQL с учётом диалекта базы данных.",
};

export function clickhouseQueryDiagnostic(code: string | undefined) {
  switch (code) {
    case "16": // NO_SUCH_COLUMN_IN_TABLE
    case "47": // UNKNOWN_IDENTIFIER
      return {
        title: "ClickHouse не нашёл столбец или идентификатор.",
        hint: "Проверьте название столбца, регистр букв и алиасы таблиц в запросе.",
      };
    case "60":
      return {
        title: "Таблица ClickHouse не найдена.",
        hint: "Проверьте имя таблицы и выбранную базу данных.",
      };
    case "62":
      return sqlSyntaxDiagnostic;
    case "46":
      return {
        title: "Функция ClickHouse не найдена.",
        hint: "Проверьте имя функции и её доступность в версии ClickHouse на сервере.",
      };
  }
}
