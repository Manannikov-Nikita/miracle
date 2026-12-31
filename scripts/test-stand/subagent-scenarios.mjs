// Each group gets a fresh chat. Both boards are created before the timer.
export async function scenarios(api) {
  const facts = {
    north: "Север 120",
    south: "Юг 80",
    studio: "Студия 27",
    flat: "Двушка 45",
  };
  const board = async (name) => {
    const { id } = await api("boards", {
      name,
      document: {
        schemaVersion: 1,
        edges: [],
        nodes: Object.entries(facts).map(([id, text], i) => ({
          id,
          type: "artifact",
          position: { x: (i % 2) * 430, y: Math.floor(i / 2) * 210 },
          width: 380,
          height: 150,
          data: { kind: "text", title: id, text },
        })),
      },
    });
    return { boardId: id };
  };
  const auto = await board("Показатели");
  const pair = await board("Редактура");
  const has =
    (...numbers) =>
    (_, answer) =>
      numbers.every((n) => new RegExp("\\b" + n + "\\b").test(answer));
  return [
    [
      [
        "Прочитай на доске тексты карточек north, south, studio и flat. Для первой независимой пары посчитай долю Севера в процентах, для второй разницу в днях между Двушкой и Студией. Только два числа по порядку, без правок.",
        has(60, 18),
        "board-analysis",
        auto,
      ],
    ],
    [
      [
        "Поручи двум разным помощникам через delegate_board_task независимо заменить текст north на «Север 150» и south на «Юг 100», каждому одну карточку. Сохрани заголовки, геометрию и остальные карточки. Проверь сохранённые значения и верни только их сумму.",
        async (api, answer, tools) => {
          const {
            document: { nodes },
          } = await api("boards/" + pair.boardId);
          return (
            has(250)(api, answer) &&
            tools.filter((t) => t === "delegate_board_task").length === 2 &&
            nodes.length === 4 &&
            Object.keys(facts).every((id, i) => {
              const n = nodes.find((item) => item.id === id);
              return (
                n?.data.title === id &&
                n.data.text ===
                  ({ north: "Север 150", south: "Юг 100" }[id] ?? facts[id]) &&
                n.position.x === (i % 2) * 430 &&
                n.position.y === Math.floor(i / 2) * 210 &&
                n.width === 380 &&
                n.height === 150
              );
            })
          );
        },
        "board-edit",
        pair,
      ],
    ],
    [
      [
        "Для независимой проверки попроси одного нативного саб-агента Codex без инструментов посчитать сумму 112, 137 и 251. Сам посчитай среднее 18 и 32. Дождись проверки. Ответь только двумя числами, сумма и среднее.",
        has(500, 25),
        "native",
      ],
      ["Вычти второе число из первого. Только число.", has(475), "follow-up"],
    ],
  ];
}
