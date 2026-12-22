export const combinatorDescriptions: Record<string, string> = {
  If: "Учитывает только строки, для которых последнее условие истинно.",
  Array: "Агрегирует элементы массивов, переданных аргументами.",
  ForEach: "Агрегирует каждую позицию массивов отдельно.",
  Tuple: "Агрегирует каждую позицию кортежей отдельно.",
  Map: "Агрегирует значения отображения отдельно для каждого ключа.",
  Distinct: "Агрегирует уникальные сочетания аргументов.",
  State: "Возвращает промежуточное состояние AggregateFunction.",
  Merge: "Объединяет состояния агрегатной функции и возвращает итог.",
  SimpleState:
    "Возвращает SimpleAggregateFunction; доступно только для поддерживаемых функций.",
  OrDefault:
    "Возвращает значение типа по умолчанию, если нет значений для агрегации.",
  OrNull: "Возвращает NULL, если нет значений для агрегации.",
  Resample:
    "Агрегирует по интервалам: nameResample(start, end, step)(value, key).",
  ArgMin: "Учитывает только строки с минимальным дополнительным аргументом.",
  ArgMax: "Учитывает только строки с максимальным дополнительным аргументом.",
};

// ClickHouse composes aggregate names at parse time. Matching the final
// suffix also covers chains such as ArrayIfState and MergeState without
// enumerating the server's aggregate catalog or all possible permutations.
const suffixes = Object.keys(combinatorDescriptions).map((suffix) =>
  suffix.toUpperCase(),
);

export function hasClickhouseCombinator(upperName: string) {
  return suffixes.some(
    (part) => upperName.length > part.length && upperName.endsWith(part),
  );
}
