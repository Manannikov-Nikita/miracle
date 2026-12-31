import { useEffect, useState } from "react";
import { Check, Copy, WarningCircle } from "@phosphor-icons/react";
import { writeClipboardText } from "../clipboard-text";

// This query also works on the built-in DuckDB in an empty project.
const salesQuery = `SELECT * FROM (VALUES
  ('01 Январь', 'Север', 45), ('01 Январь', 'Юг', 35),
  ('02 Февраль', 'Север', 70), ('02 Февраль', 'Юг', 50),
  ('03 Март', 'Север', 120), ('03 Март', 'Юг', 60)
) AS sales ("Месяц", "Регион", "Продажи");`;

export function SampleQuery({ active }: { active: boolean }) {
  const [status, setStatus] = useState<"copied" | "failed">();
  useEffect(() => {
    if (!status) return;
    const timer = setTimeout(() => setStatus(undefined), 2500);
    return () => clearTimeout(timer);
  }, [status]);
  const Icon = status === "copied" ? Check : status === "failed" ? WarningCircle : Copy;
  return (
    <button type="button" className="board-guide-sample" tabIndex={active ? 0 : -1}
      onClick={async () => {
        try {
          await writeClipboardText(salesQuery);
          setStatus("copied");
        } catch {
          setStatus("failed");
        }
      }}>
      <Icon aria-hidden="true" size={16} />
      <span role="status">{status === "copied" ? "Запрос скопирован" :
        status === "failed" ? "Не удалось скопировать" : "Скопировать пример SQL для DuckDB"}</span>
    </button>
  );
}

// The same little database and sales chart follow the reader from SQL to slides.
export function Database() {
  return (
    <g className="board-guide-data">
      <path fill="currentColor" fillOpacity=".08" d="M20 22C20 3 90 4 90 21L89 85C88 102 21 102 20 85Z" />
      <path fill="currentColor" fillOpacity=".16" d="M20 22C22 39 89 39 90 21C89 4 21 5 20 22Z" />
      <path d="M20 43Q24 50 36 50M79 50Q89 47 90 41M20 64C24 79 87 80 89 65M39 97L37 108L29 109M70 97L74 108L82 107" />
      <path d="M20 53Q8 56 7 42M3 40L8 43L12 39M90 55Q104 56 108 41M104 39L108 42L113 40" />
      <path strokeWidth="4" d="M45 47v3M68 46v3" />
      <path d="M51 56Q57 64 63 55M30 82L35 84" />
      <path opacity=".6" d="M34 20Q42 15 56 16" />
    </g>
  );
}

export function Plot() {
  return (
    <g className="board-guide-chart">
      <path fill="currentColor" fillOpacity=".22" d="M12 77L13 51 31 50 31 77M41 76L41 40 59 41 60 77M70 77L70 19 89 18 88 77" />
      <path d="M3 78Q41 76 99 78" />
      <path className="board-guide-gold" d="M10 40Q41 31 62 8M51 10L63 7 62 19" />
    </g>
  );
}

export function Slide() {
  return (
    <g>
      <path d="M39 111L52 88M95 88L112 111M73 87V99M70 9V3M10 15L11 87Q72 89 134 87L135 15M5 8Q79 6 140 9L140 16Q80 13 5 16Z" />
      <g transform="translate(15 25) scale(.66)" strokeWidth="3"><Plot /></g>
      <path className="board-guide-data" d="M89 37L123 36M89 46L115 46M88 56L119 55M89 65L103 65" />
    </g>
  );
}

export function Grid() {
  return (
    <g className="board-guide-data">
      <path d="M2 3Q44 1 124 3L123 85Q50 84 3 86ZM4 23L123 22M4 44L123 42M4 65L124 64M51 3L52 85M89 3L88 85" />
      <path fill="currentColor" fillOpacity=".18" d="M2 3L124 3V22L3 23Z" />
      <path opacity=".7" d="M13 34L38 33M13 56L30 55M13 76L36 76M63 34H79M62 54L73 53M62 75L79 74M99 32H113M99 54H111M99 75H114" />
    </g>
  );
}

export function Note() {
  return (
    <g className="board-guide-gold">
      <path fill="currentColor" fillOpacity=".16" d="M3 4L85 2 84 67 67 83 4 84Z" />
      <path d="M68 82L67 67 84 67" />
      <text x="15" y="33">Март</text>
      <text x="16" y="58">+50%</text>
    </g>
  );
}

export function Pointer() {
  return <path className="board-guide-pointer" d="M0 0L6 25 12 18 20 30 25 26 17 15 27 13Z" />;
}

export function Spark() {
  return <path className="board-guide-gold" d="M0 -12Q1 -2 9 0Q1 1 0 12Q-1 2 -9 0Q-1 -1 0 -12Z" />;
}

export function GuideCover() {
  return (
    <svg className="board-guide-sketch" viewBox="0 0 530 155" aria-hidden="true">
      <g transform="translate(11 22) rotate(-8 56 56)"><Database /></g>
      <path d="M126 72Q155 40 187 53M181 43L189 54 175 59M331 64C354 43 357 79 344 74C333 70 355 45 379 63M375 51L381 64 367 65" />
      <g transform="translate(204 33) scale(1.13) rotate(3 54 43)"><Plot /></g>
      <g transform="translate(386 28) rotate(5 72 56) scale(.94)"><Slide /></g>
      <g transform="translate(301 23)"><Spark /></g>
      <g transform="translate(144 106) scale(.65)"><Spark /></g>
      <path className="board-guide-gold" d="M24 28L15 21M34 20L30 9M503 26L507 14M512 30L522 23" />
      <path opacity=".4" d="M30 140Q81 136 107 139M212 135Q268 131 320 136M411 140Q444 136 495 141" />
    </svg>
  );
}

export const guideLessons = [
  {
    title: "Перенесите данные из SQL",
    steps: [
      {
        art: <>
          <g transform="translate(26 11) rotate(-5 55 60)"><Database /></g>
          <g className="board-guide-chart">
            <path d="M142 22Q178 14 178 38C179 63 137 64 132 42Q129 27 142 22Z" />
            <path d="M155 30V49M146 39H165" />
          </g>
        </>,
        caption: <>В <b>«Подключениях»</b> добавьте свой источник или выберите встроенный <b>DuckDB</b> для примера ниже.</>,
      },
      {
        art: <>
          <path d="M18 22Q110 18 179 22L180 114Q102 112 19 115Z M19 40L179 39" />
          <path className="board-guide-data" strokeWidth="4" d="M29 31h1M39 31h1M49 31h1" />
          <text x="32" y="69" className="board-guide-chart">SELECT *</text>
          <text x="32" y="96">FROM sales</text>
          <path className="board-guide-data" fill="currentColor" fillOpacity=".3" d="M147 58L146 84 167 72Z" />
          <g transform="translate(156 78)"><Pointer /></g>
        </>,
        caption: <>Нажмите <b>«+»</b> у вкладок и выберите <b>«SQL-файл»</b>. Вставьте запрос и нажмите <b>«Выполнить»</b>.</>,
      },
      {
        art: <>
          <g transform="translate(22 35) rotate(-3 60 45)"><Grid /></g>
          <path className="board-guide-chart" d="M154 28H142L143 55H169V43M154 44L177 20M160 20H177V36" />
          <g transform="translate(159 51)"><Pointer /></g>
        </>,
        caption: <>Над результатом нажмите <b>«Перенести результат»</b> и выберите открытую доску по имени.</>,
      },
    ],
  },
  {
    title: "Добавьте расчёты из Jupyter",
    steps: [
      {
        art: <g transform="rotate(-6 100 70)">
          <path d="M48 13L150 12Q158 13 157 19L156 121L46 122Z M61 14L60 121" />
          <path className="board-guide-gold" d="M38 31H54M37 50H54M38 69H54M37 88H54M38 107H54" />
          <text x="72" y="62" className="board-guide-gold">Jupyter</text>
          <path className="board-guide-chart" d="M78 77L96 89 78 101M103 101H126" />
        </g>,
        caption: <>В <b>«Подключениях»</b> выберите сервер Jupyter. Нажмите <b>«Подключить»</b> и откройте ноутбук.</>,
      },
      {
        art: <>
          <path className="board-guide-gold" d="M27 21H18V49H26M36 21H44V49H37" />
          <path d="M56 16H178V54H57Z" />
          <text x="72" y="42" className="board-guide-data">df.plot()</text>
          <path d="M62 66V121H176" />
          <path className="board-guide-chart" d="M69 106L95 94 118 100 165 70" />
          <circle className="board-guide-gold" cx="165" cy="70" r="5" />
        </>,
        caption: <>Нажмите <b>Shift + Enter</b>, чтобы выполнить ячейку. Под ней появится результат.</>,
      },
      {
        art: <>
          <path strokeDasharray="4 5" d="M80 48L180 47 181 121 79 122Z" />
          <g transform="rotate(-6 82 62)">
            <path className="board-guide-data" d="M43 13L136 12 135 89 44 90Z" />
            <g transform="translate(52 20) scale(.72)" strokeWidth="3"><Plot /></g>
            <path strokeWidth="5" d="M23 39h.1M33 39h.1M23 49h.1M33 49h.1M23 59h.1M33 59h.1" />
            <g transform="translate(30 55)"><Pointer /></g>
          </g>
          <path className="board-guide-gold" d="M150 31Q177 43 158 85M156 73L157 86 170 81" />
        </>,
        caption: <>Возьмите вывод ячейки за <b>шесть точек</b> и перетащите на доску рядом с таблицей.</>,
      },
    ],
  },
  {
    title: "Сравните продажи по месяцам",
    steps: [
      {
        art: <>
          <g transform="translate(17 28)"><Grid /></g>
          <path className="board-guide-chart" d="M151 53H179M154 52V42H161V52M161 48V35H168V52M168 43V26H176V52" />
          <path className="board-guide-gold" d="M152 71H178L168 84V94L162 97V84Z" />
          <g transform="translate(166 52)"><Pointer /></g>
        </>,
        caption: <>Наведите курсор на таблицу. Потяните <b>значок диаграммы</b> справа на свободное место.</>,
      },
      {
        art: <>
          <g transform="translate(47 8) scale(1.14)"><Plot /></g>
          <text x="52" y="119">Янв</text>
          <text x="91" y="119">Фев</text>
          <text x="133" y="119">Мар</text>
          <text transform="translate(36 93) rotate(-90)" className="board-guide-data">Продажи</text>
        </>,
        caption: <>В свойствах графика выберите <b>месяц</b> для оси X и <b>сумму продаж</b> для оси Y.</>,
      },
      {
        art: <>
          <g transform="translate(12 18) scale(.73)" strokeWidth="3"><Grid /></g>
          <path className="board-guide-gold" fill="currentColor" fillOpacity=".12" d="M121 16L161 15 145 34V49L136 53V34Z" />
          <path strokeDasharray="4 5" d="M57 89Q60 117 97 108" />
          <path d="M87 102L99 108 91 117" />
          <g transform="translate(111 66) scale(.59)" strokeWidth="3.2"><Grid /></g>
        </>,
        caption: <>Чтобы изучить один регион, перетащите <b>воронку</b> и задайте фильтр. Исходная таблица сохранит все строки.</>,
      },
    ],
  },
  {
    title: "Отметьте главное на доске",
    steps: [
      {
        art: <>
          <g transform="translate(53 23) rotate(-7 44 44)"><Note /></g>
          <path className="board-guide-gold" d="M147 25L154 16M153 35L167 30M44 101L34 111" />
          <g transform="translate(103 88)"><Pointer /></g>
        </>,
        caption: <>Выберите <b>стикер</b> на нижней панели, щёлкните рядом с графиком и запишите вывод.</>,
      },
      {
        art: <>
          <g transform="translate(13 64) scale(.76)" strokeWidth="2.6"><Plot /></g>
          <g transform="translate(118 17) rotate(6 44 44) scale(.77)" strokeWidth="2.6"><Note /></g>
          <circle cx="110" cy="48" r="4" className="board-guide-gold" />
          <path d="M104 48Q74 37 71 68M64 59L71 69 80 60" />
          <g transform="translate(116 54) scale(.82)"><Pointer /></g>
        </>,
        caption: <>Выделите стикер. Потяните <b>точку на краю</b> к графику, чтобы соединить их стрелкой.</>,
      },
      {
        art: <>
          <path className="board-guide-data" strokeDasharray="6 5" d="M25 25L175 23 174 114 24 115Z" />
          <g transform="translate(31 41) scale(.8)" strokeWidth="2.5"><Plot /></g>
          <g transform="translate(114 36) scale(.59)" strokeWidth="3"><Note /></g>
          <g transform="translate(165 105)"><Pointer /></g>
        </>,
        caption: <>Обведите блоки рамкой и нажмите <b>«Сгруппировать»</b>. Теперь их можно двигать вместе.</>,
      },
    ],
  },
  {
    title: "Обсудите график с агентом",
    steps: [
      {
        art: <>
          <path className="board-guide-chart" d="M50 75C18 27 93-3 141 26C181 52 157 102 106 99L77 116 79 96Q57 89 50 75Z" />
          <g transform="translate(99 57) scale(1.8)"><Spark /></g>
          <g transform="translate(122 40) scale(.67)"><Spark /></g>
          <g transform="translate(137 87)"><Pointer /></g>
        </>,
        caption: <>Откройте чат справа внизу. Если профиля ещё нет, нажмите <b>«Подключить агента»</b>.</>,
      },
      {
        art: <>
          <path className="board-guide-data" d="M29 19L170 18 169 111 30 112Z" />
          <g transform="translate(45 22) scale(1.05)"><Plot /></g>
          <g transform="translate(135 78)"><Pointer /></g>
          <path className="board-guide-gold" d="M155 29L161 35 175 16" />
        </>,
        caption: <><b>Выделите график</b> на доске. Проверьте, что его название появилось над полем сообщения.</>,
      },
      {
        art: <>
          <path className="board-guide-chart" d="M29 15Q98 10 169 16Q182 17 181 31L180 62Q181 74 168 73L154 74 153 89 135 74 30 75Q18 76 19 63L18 28Q18 16 29 15Z" />
          <text x="41" y="40">Почему выросли</text>
          <text x="38" y="63">продажи в марте?</text>
          <g transform="translate(39 106)"><Spark /></g>
          <path className="board-guide-data" d="M60 98H143M60 107L168 106M60 116H103" />
        </>,
        caption: <>Спросите агента, <b>какой регион</b> дал наибольший прирост в марте. Попросите показать расчёт.</>,
      },
    ],
  },
  {
    title: "Соберите презентацию",
    steps: [
      {
        art: <>
          <g transform="translate(20 49) scale(.83)" strokeWidth="2.5"><Plot /></g>
          <g transform="translate(117 55) scale(.7)" strokeWidth="2.8"><Note /></g>
          <path className="board-guide-data" strokeDasharray="5 5" d="M14 43H186V121H14Z" />
          <path d="M67 10H107V31H67ZM87 31V39M80 39H94M115 20H131M123 12V28" />
          <g transform="translate(131 27) scale(.7)"><Pointer /></g>
        </>,
        caption: <>Выделите график и стикер. На панели выделения нажмите <b>«Добавить в презентацию»</b>.</>,
      },
      {
        art: <>
          <path className="board-guide-chart" d="M15 17H56V42H15ZM15 57L56 56V81H15ZM16 96H56V121H16Z" />
          <path className="board-guide-chart" fill="currentColor" fillOpacity=".2" d="M15 57L56 56V81H15Z" />
          <path d="M71 37L186 36 185 103 71 104Z" />
          <g transform="translate(77 48) scale(.56)" strokeWidth="3.5"><Plot /></g>
          <g transform="translate(141 49) scale(.43)" strokeWidth="4"><Note /></g>
          <g transform="translate(40 73) scale(.75)"><Pointer /></g>
        </>,
        caption: <>Создайте презентацию или выберите готовую. Укажите <b>слайд</b> для копии. Оригиналы останутся на доске.</>,
      },
      {
        art: <>
          <g transform="translate(26 12)"><Slide /></g>
          <g transform="translate(178 28) scale(.8)"><Spark /></g>
          <g transform="translate(19 97) scale(.6)"><Spark /></g>
        </>,
        caption: <>Справа вверху нажмите <b>«Начать показ»</b> или откройте <b>«Экспорт презентации»</b>, чтобы сохранить PDF.</>,
      },
    ],
  },
];
