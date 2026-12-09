import { CLICKHOUSE_SETTING_FIELDS } from "./clickhouse-options.js";

// These URL parameters are consumed by the HTTP handler or select credentials,
// a session, a query, or an output protocol. They are not per-query tuning knobs.
const reserved = new Set([
  "user", "password", "readonly", "allow_ddl", "quota_key", "role", "profile", "database", "query", "query_id",
  "session_id", "session_timeout", "session_check", "close_session", "client_protocol_version",
  "compress", "decompress", "enable_http_compression", "buffer_size", "wait_end_of_query",
  "stacktrace", "filter", "http_wait_end_of_query", "http_response_buffer_size",
  "http_response_headers", "http_write_exception_in_output_format", "send_progress_in_http_headers",
  "http_allow_filters_as_unrecognized_url_parameters",
  "default_format", "output_format", "format", "run_query_in_background",
  "replace_running_query", "replace_running_query_max_wait_ms",
  "max_execution_time", "max_result_rows", "max_result_bytes", "result_overflow_mode", "timeout_overflow_mode",
]);

export function clickHouseSettingNameError(name: string): string | undefined {
  if (name.length > 128 || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name))
    return "Имя настройки должно быть идентификатором длиной до 128 символов.";
  const key = name.toLowerCase();
  if (name !== key && CLICKHOUSE_SETTING_FIELDS.some(field => field.name === key))
    return "Введите имя настройки строчными буквами.";
  if (Object.hasOwn(Object.prototype, name) || reserved.has(key) ||
      key.startsWith("param_") || key.startsWith("output_format_json_"))
    return "Этот параметр управляет подключением, форматом результата или лимитами Miracle.";
}

export function clickHouseSettingError(name: string, value: string): string | undefined {
  const nameError = clickHouseSettingNameError(name);
  if (nameError) return nameError;
  if (typeof value !== "string" || value.length > 200 || /[\u0000-\u001f\u007f\uD800-\uDFFF]/u.test(value))
    return "Введите строку длиной до 200 символов без управляющих символов.";
  const field = CLICKHOUSE_SETTING_FIELDS.find(item => item.name === name);
  if (field?.kind === "integer") {
    const number = Number(value);
    if (!/^\d+$/.test(value) || !Number.isSafeInteger(number) || number < field.min || number > field.max)
      return `Введите целое число от ${field.min} до ${field.max}.`;
  }
  if (field?.kind === "boolean" && value !== "0" && value !== "1") return "Введите 0 или 1.";
  if (field?.kind === "timezone") {
    if (!value) return "Введите часовой пояс.";
    try {
      new Intl.DateTimeFormat("en", { timeZone: value });
    } catch {
      return "Введите существующий часовой пояс.";
    }
  }
}
