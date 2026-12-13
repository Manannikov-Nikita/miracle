// The aggregate query is the one run on the 4,800 synthetic apartment sales
// from the test stand. The monthly series are an illustrative market scenario.
export const districts = [
  ["Центр", 757, 324186, "#44debe"],
  ["Набережная", 837, 286123, "#68aeff"],
  ["Запад", 788, 242366, "#a08bff"],
  ["Север", 792, 220708, "#f29cca"],
  ["Юг", 777, 202170, "#f4b868"],
  ["Восток", 849, 186494, "#73c7e6"],
] as const;
export const months = [
  "Янв",
  "Фев",
  "Мар",
  "Апр",
  "Май",
  "Июн",
  "Июл",
  "Авг",
  "Сен",
  "Окт",
  "Ноя",
  "Дек",
];
// Monthly counts in the standard stand, January–June 2025, rooms = 2.
export const twoRoomSales = [113, 114, 99, 114, 125, 119] as const;
export const series = [
  [
    268, 274, 282, 296, 285, 302, 308, 296, 304, 327, 320, 333, 345, 336, 342,
    333, 349, 354, 378, 350, 364, 348, 356, 362,
  ],
  [
    252, 257, 253, 248, 260, 259, 278, 275, 286, 274, 269, 282, 296, 291, 294,
    310, 304, 327, 312, 301, 318, 319, 308, 325,
  ],
  [
    223, 212, 214, 228, 222, 238, 228, 243, 235, 229, 242, 241, 248, 257, 245,
    258, 263, 259, 276, 267, 254, 273, 268, 277,
  ],
  [
    197, 202, 198, 200, 215, 212, 201, 220, 217, 232, 224, 219, 228, 226, 223,
    236, 231, 247, 252, 239, 237, 259, 242, 248,
  ],
  [
    161, 170, 184, 179, 187, 172, 184, 180, 185, 196, 213, 208, 210, 212, 198,
    204, 217, 212, 225, 222, 213, 230, 226, 238,
  ],
  [
    166, 158, 163, 169, 152, 164, 159, 165, 182, 176, 179, 193, 188, 183, 177,
    189, 193, 182, 203, 196, 188, 197, 208, 211,
  ],
];

export const query = `SELECT
    district AS "Район",
    count(*) AS "Сделок",
    round(median(sale_rub / area_m2)) AS "₽/м²"
FROM apartments
GROUP BY district
ORDER BY "₽/м²" DESC;`;
export const format = (n: number) => n.toLocaleString("ru-RU");
export const unit = (value: number) => Math.min(1, Math.max(0, value));
export function ease(t: number, start: number, end: number) {
  const p = unit((t - start) / (end - start));
  return p * p * (3 - 2 * p);
}

// One row per district. Total deals, two-, one-, three- and four-room flats.
export const roomsByDistrict = [
  ["Центр", 757, 303, 252, 162, 40],
  ["Набережная", 837, 351, 258, 191, 37],
  ["Запад", 788, 354, 228, 171, 35],
  ["Север", 792, 358, 231, 163, 40],
  ["Юг", 777, 334, 240, 174, 29],
  ["Восток", 849, 353, 239, 214, 43],
] as const;

export const roomQuery = `SELECT
    district AS "Район",
    count(*) AS "Сделок",
    count(*) FILTER (WHERE rooms = 2) AS "Двушки"
FROM apartments
GROUP BY district
ORDER BY "Двушки" DESC;`;

export const roomRows = [...roomsByDistrict].sort((a, b) => b[2] - a[2]);
