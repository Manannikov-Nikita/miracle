import {
  SQL_IN_LIST_COUNTS,
  type FormatKey,
  type SqlFormatPreferences as Settings,
} from "../sql-format-preferences";

const place = [
  ["default", "По общему правилу"],
  ["fit", "В той же строке, если помещается"],
  ["newLine", "Всегда с новой строки"],
] as const;
const normal = ["default", "Как в диалекте"] as const;
const placement = [normal, place[1], place[2]] as const;
const wrap = [
  normal,
  ["chop", "Каждый элемент с новой строки"],
  ["ifLong", "По одному, если список длинный"],
  ["wrap", "По ширине строки"],
] as const;
const comma = [
  ["default", "По общему правилу"],
  ["after", "В конце строки"],
  ["before", "В начале строки"],
] as const;
const preserve = ["preserve", "Как в запросе"] as const;
const opening = [normal, ["sameLine", "В той же строке"], place[2]] as const;
const closing = [
  ...opening,
  ["underOpening", "Под открывающей скобкой"],
] as const;
const lines = [
  [0, "Без пустых строк"],
  [1, "1 пустая строка"],
  [2, "2 пустые строки"],
  [3, "3 пустые строки"],
] as const;
const count = (values: number[]) => values.map((n) => [n, String(n)] as const);

type Choice = readonly [string | number, string];
type Field = readonly [label: string, options?: readonly Choice[]];
type Fields = {
  [K in FormatKey]: Settings[K] extends boolean ? readonly [string] : Field;
};
export const formatFields: Fields = {
  indent: [
    "Отступ",
    [
      [1, "1 пробел"],
      [2, "2 пробела"],
      [3, "3 пробела"],
      [4, "4 пробела"],
      [5, "5 пробелов"],
      [6, "6 пробелов"],
      [7, "7 пробелов"],
      [8, "8 пробелов"],
      ["tab", "Табуляция"],
    ],
  ],
  tabSize: [
    "Ширина табуляции",
    [
      [2, "2 пробела"],
      [4, "4 пробела"],
      [8, "8 пробелов"],
    ],
  ],
  continuationIndent: [
    "Отступ продолжения строки",
    [
      [0, "Как основной отступ"],
      [2, "2 пробела"],
      [4, "4 пробела"],
      [8, "8 пробелов"],
    ],
  ],
  disabled: ["Отключить форматирование SQL"],
  keywordCase: [
    "Ключевые слова",
    [["upper", "SELECT, FROM"], ["lower", "select, from"], preserve],
  ],
  functionCase: [
    "Регистр функций",
    [["upper", "SUM(), COUNT()"], ["lower", "sum(), count()"], preserve],
  ],
  dataTypeCase: [
    "Типы данных",
    [preserve, ["upper", "INTEGER, VARCHAR"], ["lower", "integer, varchar"]],
  ],
  identifierCase: [
    "Имена без кавычек",
    [preserve, ["upper", "SALES, REGION"], ["lower", "sales, region"]],
  ],
  identifierQuotes: [
    "Кавычки у идентификаторов",
    [preserve, ["quote", "Добавлять"], ["unquote", "Снимать у простых имён"]],
  ],
  maxLineLength: ["Длина строки"],
  clauseBody: ["После SELECT, FROM, WHERE и GROUP BY", [place[1], place[2]]],
  keywordAlignment: [
    "Выравнивание ключевых слов",
    [
      ["left", "По левому краю"],
      ["indented", "Слева с отступом"],
      ["right", "По правому краю первого слова"],
    ],
  ],
  alignClauseItems: ["Выравнивать продолжение под первым элементом раздела"],
  commaPosition: [
    "Запятые в списках",
    [comma[1], comma[2], ["auto", "По преобладающему стилю"]],
  ],
  logicalOperatorNewline: ["Положение AND и OR", [comma[2], comma[1]]],
  linesBetweenQueries: ["Между запросами", lines],
  alignAliases: ["Выравнивать псевдонимы в SELECT"],
  collapseShort: [
    "Короткие запросы в одну строку",
    [
      ["never", "Не сворачивать"],
      ["subqueries", "Только подзапросы"],
      ["all", "Все, если помещаются"],
    ],
  ],
  keepLineBreaks: ["Сохранять переносы строк"],
  keepEmptyLineIndent: ["Сохранять отступ на пустых строках"],
  commentAtFirstColumn: ["Комментарии с первой позиции"],
  alignComments: ["Выравнивать комментарии справа"],
  newlineBeforeSemicolon: ["Точка с запятой на отдельной строке"],
  selectBody: ["После SELECT", place],
  selectWrap: ["Перенос столбцов SELECT", wrap],
  selectComma: ["Запятые в SELECT", comma],
  selectMaxInline: [
    "Оставлять в строке до N столбцов",
    [[0, "По правилу переноса"], ...count([1, 2, 3, 4, 5, 6, 8, 10])],
  ],
  breakAfterDistinct: ["Перенос после ALL и DISTINCT"],
  alignSelect: ["Выравнивать под первым столбцом"],
  useAs: ["Добавлять AS перед псевдонимом"],
  fromBody: ["После FROM", place],
  fromWrap: ["Перенос источников FROM", wrap],
  fromComma: ["Запятые в FROM", comma],
  whereBody: ["После WHERE", place],
  havingBody: ["После HAVING", placement],
  whereWrap: ["Перенос условий", wrap],
  inListWrap: [
    "Значения в IN",
    [
      ["preserve", "Как в запросе или по ширине"],
      wrap[3],
      ["chop", "По одному в строке"],
      ...SQL_IN_LIST_COUNTS.map((n) => [n, `До ${n} в строке`] as const),
    ],
  ],
  groupBody: ["После GROUP BY", place],
  groupWrap: ["Перенос полей GROUP BY", wrap],
  groupComma: ["Запятые в GROUP BY", comma],
  orderBody: ["После ORDER BY", placement],
  orderWrap: ["Перенос полей ORDER BY", wrap],
  orderComma: ["Запятые в ORDER BY", comma],
  alignOrder: ["Выравнивать ASC и DESC"],
  limitBody: ["После LIMIT и OFFSET", placement],
  withBody: ["После WITH", placement],
  withComma: ["Запятые в WITH", comma],
  alignCteAs: ["Выравнивать AS в WITH"],
  cteParentheses: [
    "Открывающая скобка CTE",
    [["sameLine", "После AS"], place[2]],
  ],
  cteBody: ["Текст после скобки CTE", [place[1], place[2]]],
  cteClosing: [
    "Закрывающая скобка CTE",
    [
      ["default", "Под именем CTE"],
      place[1],
      ["opening", "Под открывающей скобкой"],
      ["body", "Под началом запроса"],
      ["with", "Под WITH"],
    ],
  ],
  firstJoin: ["Первый JOIN", placement],
  nextJoin: ["Последующие JOIN", placement],
  joinIndent: [
    "Положение JOIN",
    [
      normal,
      ["from", "Под FROM"],
      ["indented", "С отступом от FROM"],
      ["table", "Под именем таблицы"],
    ],
  ],
  alignJoinTables: ["Выравнивать имена таблиц"],
  alignJoinAliases: ["Выравнивать псевдонимы таблиц"],
  joinCondition: [
    "Положение ON и USING",
    [
      ...placement,
      ["table", "Под именем таблицы"],
      ["tableIndented", "С отступом от таблицы"],
    ],
  ],
  subqueryOpening: [
    "Открывающая скобка подзапроса",
    [normal, place[2], ["indented", "С новой строки с отступом"]],
  ],
  subqueryBody: [
    "Текст подзапроса",
    [
      normal,
      place[1],
      ["unindented", "С новой строки без отступа"],
      ["aligned", "Под открывающей скобкой"],
      ["indented", "С новой строки с отступом"],
    ],
  ],
  subqueryClosing: [
    "Закрывающая скобка подзапроса",
    [
      normal,
      place[1],
      ["unindented", "С новой строки без отступа"],
      ["opening", "Под открывающей скобкой"],
      ["body", "Под текстом подзапроса"],
    ],
  ],
  spaceAroundOperators: ["Пробелы вокруг операторов"],
  spaceBeforeCall: ["Пробел перед скобкой функции"],
  spaceInsideCall: ["Пробелы внутри скобок функции"],
  spaceInsideParens: ["Пробелы внутри скобок выражений"],
  spaceBeforeComma: ["Пробел перед запятой в аргументах"],
  spaceAfterComma: ["Пробел после запятой в аргументах"],
  argumentWrap: ["Перенос аргументов", [normal, wrap[1], wrap[2]]],
  argumentComma: ["Запятые в аргументах", comma],
  caseWrapWhen: ["WHEN с новой строки"],
  caseIndentWhen: ["Отступ перед WHEN"],
  caseWrapThen: ["THEN с новой строки"],
  caseAlignThen: ["Выравнивать THEN"],
  caseAlignElse: ["Размещать ELSE под THEN"],
  caseEnd: [
    "Положение END",
    [
      ["case", "Под CASE"],
      ["when", "Под WHEN"],
      ["inline", "В конце строки"],
    ],
  ],
  caseWrapResults: ["Перенос после THEN и ELSE"],
  caseCollapse: ["Короткий CASE в одну строку"],
  insertWrap: ["Перенос столбцов и значений", wrap],
  insertOpening: ["Скобка перед списком столбцов", opening],
  insertClosing: ["Закрывающая скобка списка", closing],
  insertSpaces: ["Пробелы внутри скобок в INSERT"],
  insertComma: ["Запятые в INSERT и VALUES", comma],
  insertBody: ["После INSERT INTO", placement],
  valuesBody: ["После VALUES", placement],
  wrapInto: ["INTO с новой строки"],
  collapseValues: ["Короткие строки VALUES в одну строку"],
  alignValues: ["Выравнивать столбцы VALUES"],
  updateBody: ["После SET", placement],
  updateWrap: ["Перенос присваиваний", wrap],
  updateComma: ["Запятые в SET", comma],
  alignSet: ["Выравнивать знаки равенства"],
  ddlWrap: ["Перенос определений столбцов", wrap],
  ddlOpening: ["Открывающая скобка таблицы", opening],
  ddlClosing: ["Закрывающая скобка таблицы", closing],
  ddlAlignTypes: ["Выравнивать типы данных"],
  ddlAlignDefaults: ["Выравнивать DEFAULT"],
  ddlAlignNulls: ["Выравнивать NULL и NOT NULL"],
  wrapAlter: ["Действия ALTER с новой строки"],
  wrapConstraints: ["Ограничения с новой строки"],
  wrapViewAs: ["AS с новой строки в CREATE VIEW"],
  viewBody: ["После AS в CREATE VIEW", placement],
  indentViewQuery: ["Отступ запроса в CREATE VIEW"],
};

export interface FormatSection {
  label: string;
  example: string;
  groups: [string, FormatKey[]][];
}

const common =
  "with sales_data as (\n  select region, price * qty + tax as amount FROM sales\n  where day = {{date}} and qty > 0\n)\nselect region as area, sum(amount) as total from sales_data GROUP BY region;\nSELECT ROUND(12.345, 2);";
export const formatSections: FormatSection[] = [
  {
    label: "Основные",
    example: common,
    groups: [
      [
        "",
        [
          "indent",
          "maxLineLength",
          "keywordCase",
          "functionCase",
          "clauseBody",
          "logicalOperatorNewline",
          "alignAliases",
          "linesBetweenQueries",
          "cteParentheses",
          "cteBody",
          "cteClosing",
          "disabled",
        ],
      ],
    ],
  },
  {
    label: "Запросы",
    example:
      "select distinct region, city, sum(price) total, count(*) as n from sales, markets where price > 0 and qty in (1, 2, 3,\n4, 5, 6,\n7, 8, 9) or city = 'Kazan' group by region, city having sum(price) > 10 order by region asc, total desc limit 10;",
    groups: [
      [
        "Общие правила",
        [
          "keywordAlignment",
          "commaPosition",
          "alignClauseItems",
          "collapseShort",
        ],
      ],
      [
        "SELECT",
        [
          "selectBody",
          "selectWrap",
          "selectMaxInline",
          "selectComma",
          "breakAfterDistinct",
          "alignSelect",
          "useAs",
          "alignAliases",
        ],
      ],
      ["FROM", ["fromBody", "fromWrap", "fromComma"]],
      [
        "WHERE и HAVING",
        [
          "whereBody",
          "havingBody",
          "whereWrap",
          "inListWrap",
          "logicalOperatorNewline",
        ],
      ],
      ["GROUP BY", ["groupBody", "groupWrap", "groupComma"]],
      [
        "ORDER BY и LIMIT",
        ["orderBody", "orderWrap", "orderComma", "alignOrder", "limitBody"],
      ],
    ],
  },
  {
    label: "JOIN и CTE",
    example:
      "with a as (select id from orders), clients as (select id, city from customers) select a.id, c.city from a left join clients c on c.id = a.id join regions r using (city) join (select id from sales) s on s.id = a.id;",
    groups: [
      [
        "JOIN",
        [
          "firstJoin",
          "nextJoin",
          "joinIndent",
          "joinCondition",
          "alignJoinTables",
          "alignJoinAliases",
        ],
      ],
      [
        "WITH",
        [
          "withBody",
          "withComma",
          "alignCteAs",
          "cteParentheses",
          "cteBody",
          "cteClosing",
        ],
      ],
      ["Подзапросы", ["subqueryOpening", "subqueryBody", "subqueryClosing"]],
    ],
  },
  {
    label: "Выражения",
    example:
      "select coalesce(amount, tax, 0), (price + tax) * qty, case when qty >= 100 then 'bulk' when qty = 1 then 'one' else 'retail' end as tier from sales;",
    groups: [
      [
        "Функции и операторы",
        [
          "argumentWrap",
          "argumentComma",
          "spaceAroundOperators",
          "spaceBeforeCall",
          "spaceInsideCall",
          "spaceInsideParens",
          "spaceBeforeComma",
          "spaceAfterComma",
        ],
      ],
      [
        "CASE",
        [
          "caseWrapWhen",
          "caseIndentWhen",
          "caseWrapThen",
          "caseAlignThen",
          "caseAlignElse",
          "caseEnd",
          "caseWrapResults",
          "caseCollapse",
        ],
      ],
    ],
  },
  {
    label: "INSERT и UPDATE",
    example:
      "insert into sales (id, region_name, qty) values (1, 'EU', 4), (32, 'North', 12);\nupdate sales set region_name = 'US', qty = qty + 1 where id = 1;",
    groups: [
      [
        "INSERT и VALUES",
        [
          "wrapInto",
          "insertBody",
          "valuesBody",
          "insertWrap",
          "insertComma",
          "insertOpening",
          "insertClosing",
          "insertSpaces",
          "collapseValues",
          "alignValues",
        ],
      ],
      ["UPDATE", ["updateBody", "updateWrap", "updateComma", "alignSet"]],
    ],
  },
  {
    label: "DDL",
    example:
      "create table sales (id integer not null default 0, region_name varchar null default 'EU', unique (id));\nalter table sales add column qty integer, add column price decimal(12,2);\ncreate view totals as select region_name, sum(qty) as sold from sales group by region_name;",
    groups: [
      [
        "CREATE TABLE",
        [
          "ddlWrap",
          "ddlOpening",
          "ddlClosing",
          "ddlAlignTypes",
          "ddlAlignDefaults",
          "ddlAlignNulls",
          "wrapConstraints",
        ],
      ],
      [
        "ALTER TABLE и CREATE VIEW",
        ["wrapAlter", "wrapViewAs", "viewBody", "indentViewQuery"],
      ],
    ],
  },
  {
    label: "Регистр",
    example:
      "select Sales.Region as \"Area\", Sum(Amount) as Revenue, cast(Price as Decimal(10,2)) as Price from Sales where Region = 'North' group by Sales.Region, Price;",
    groups: [
      [
        "Слова и имена",
        [
          "keywordCase",
          "functionCase",
          "identifierCase",
          "identifierQuotes",
          "dataTypeCase",
        ],
      ],
    ],
  },
  {
    label: "Отступы и переносы",
    example:
      "-- Quarterly sales\nselect region, -- district\n       sum(qty) as sales -- pieces\nfrom orders where\n  day = {{date}} and price * qty + tax - discount > 0;\n\nselect id\nfrom clients;",
    groups: [
      [
        "Отступы",
        ["indent", "tabSize", "continuationIndent", "keepEmptyLineIndent"],
      ],
      [
        "Переносы строк",
        [
          "maxLineLength",
          "linesBetweenQueries",
          "newlineBeforeSemicolon",
          "keepLineBreaks",
        ],
      ],
      ["Комментарии", ["commentAtFirstColumn", "alignComments"]],
    ],
  },
];
