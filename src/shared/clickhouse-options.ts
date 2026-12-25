/** Settings whose value range is validated directly by Miracle. */
export const CLICKHOUSE_SETTING_FIELDS = [
  {
    name: "max_threads",
    label: "Потоки запроса",
    kind: "integer",
    min: 1,
    max: 256,
  },
  {
    name: "max_memory_usage",
    label: "Память запроса, байт",
    kind: "integer",
    min: 1,
    max: Number.MAX_SAFE_INTEGER,
  },
  {
    name: "max_bytes_before_external_group_by",
    label: "Сброс GROUP BY на диск, байт",
    kind: "integer",
    min: 0,
    max: Number.MAX_SAFE_INTEGER,
  },
  {
    name: "max_bytes_before_external_sort",
    label: "Сброс сортировки на диск, байт",
    kind: "integer",
    min: 0,
    max: Number.MAX_SAFE_INTEGER,
  },
  { name: "join_use_nulls", label: "NULL в JOIN", kind: "boolean" },
  { name: "session_timezone", label: "Часовой пояс", kind: "timezone" },
] as const;

/** Common suggestions available before a connection has been saved. */
export const CLICKHOUSE_SETTING_CATALOG: readonly { name: string; label: string }[] = [
  ...CLICKHOUSE_SETTING_FIELDS,
  { name: "join_algorithm", label: "Алгоритм JOIN" },
  { name: "max_block_size", label: "Размер блока в строках" },
  { name: "max_rows_to_read", label: "Лимит прочитанных строк" },
  { name: "max_bytes_to_read", label: "Лимит прочитанных байтов" },
  { name: "max_rows_to_group_by", label: "Лимит групп при агрегации" },
  { name: "max_rows_in_join", label: "Лимит строк для JOIN" },
  { name: "max_bytes_in_join", label: "Лимит памяти для JOIN" },
  { name: "max_parallel_replicas", label: "Число параллельных реплик" },
  { name: "load_balancing", label: "Выбор реплики" },
  { name: "distributed_product_mode", label: "Распределённые подзапросы IN и JOIN" },
  { name: "group_by_use_nulls", label: "NULL в итогах GROUP BY" },
  { name: "count_distinct_implementation", label: "Функция для COUNT(DISTINCT)" },
  { name: "optimize_read_in_order", label: "Чтение в порядке ключа сортировки" },
  { name: "optimize_move_to_prewhere", label: "Перенос фильтров в PREWHERE" },
  { name: "optimize_aggregation_in_order", label: "Агрегация в порядке ключа" },
  { name: "use_query_cache", label: "Кеш результатов запроса" },
];
export const CLICKHOUSE_CERT_MAX_BYTES = 128 * 1024;
export const CLICKHOUSE_REQUEST_TIMEOUT_DEFAULT = 120_000;
export const CLICKHOUSE_REQUEST_TIMEOUT_MIN = 1_000;
export const CLICKHOUSE_REQUEST_TIMEOUT_MAX = 600_000;
