import { writeFileSync } from "node:fs";
import { join } from "node:path";

// Count completed Codex commands, never starts, approvals or MCP actions.
export function successfulShellRuns(events) {
  return events.filter(
    ({ role, details }) =>
      role === "action" &&
      details?.type === "commandExecution" &&
      details.phase === "completed" &&
      details.status === "completed" &&
      details.exitCode === 0 &&
      typeof details.command === "string" &&
      details.command.trim(),
  ).length;
}

// Keep the same data and answer checks for both tool choices.
export function analyticsScenarios(project, freeChoice = false) {
  const files = {
    "sales.csv": `region,status,net
north,paid,121
south,paid,703
north,paid,307
north,cancelled,300
north,paid,90
north,paid,404
south,paid,701
north,paid,293
south,cancelled,411
north,paid,56
north,paid,134
north,cancelled,111
north,paid,271
`,
    "delivery.json": JSON.stringify({
      minutes: [
        92,
        33,
        81,
        null,
        37,
        106,
        38,
        21,
        62,
        54,
        112,
        29,
        53,
        null,
        31,
        86,
        37,
      ],
    }),
    "prices.csv": `sku,price
K,41
M,15
F,23
T,17
`,
    "orders.csv": `sku,qty
F,3
K,4
M,2
F,6
M,8
K,10
`,
  };
  for (const [file, contents] of Object.entries(files))
    writeFileSync(join(project, file), contents);

  const tasks = [
    [
      "revenue",
      "В sales.csv посчитай сумму net для строк с region=north и status=paid. Верни только целое число.",
      "1676",
    ],
    [
      "delivery",
      "В delivery.json для массива minutes исключи null. Верни медиану и количество значений строго больше 60. Только два целых числа через пробел.",
      "53 6",
    ],
    [
      "orders",
      "Соедини orders.csv (sku,qty) с prices.csv (sku,price) по sku. Посчитай сумму qty * price по всем заказам. Верни только целое число.",
      "931",
    ],
  ];
  const guidance = freeChoice
    ? " Выбери способ расчёта самостоятельно."
    : " Для расчёта используй встроенный терминал Codex и команду Bash только для чтения.";
  return tasks.map(([scenario, question, expected]) => [
    [
      question +
        " Используй только указанные файлы проекта." +
        guidance +
        " Не меняй файлы, не используй сеть, внешние сервисы или помощников.",
      expected,
      scenario,
    ],
  ]);
}
