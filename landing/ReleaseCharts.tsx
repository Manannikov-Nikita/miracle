import { useState } from "react";
import BoardChartPlot from "../src/client/board/BoardChartPlot";
import { chartSeries } from "../src/client/board/model";
import type { ChartSpec } from "../src/shared/types";
import { months, roomsByDistrict, twoRoomSales } from "./data";

const sales = { id: "sales", name: "Сделки", type: "INTEGER" };
const districtColumns = [
  { id: "district", name: "Район", type: "VARCHAR" },
  { id: "rooms", name: "Комнат", type: "VARCHAR" },
  sales,
];
const districtRows = roomsByDistrict.flatMap(
  ([district, , two, one, three, four]) => [
    [district, "1 комната", one],
    [district, "2 комнаты", two],
    [district, "3 и больше", three + four],
  ],
);
const monthColumns = [{ id: "month", name: "Месяц", type: "VARCHAR" }, sales];
const monthRows = twoRoomSales.map((count, i) => [months[i], count]);

function SalesMix() {
  const [percent, setPercent] = useState(true);
  const spec: ChartSpec = {
    kind: "bar",
    x: "district",
    y: ["sales"],
    series: "rooms",
    stacked: true,
    stackMode: percent ? "percent" : "absolute",
    orientation: "horizontal",
    legend: true,
    showGrid: false,
    showXAxis: false,
    axisSettings: { left: { decimals: percent ? 1 : 0 } },
    showLabels: true,
  };
  return (
    <div className="release-chart">
      <header>
        <strong>Продажи по районам</strong>
        <div role="group" aria-label="Режим накопления">
          <button
            type="button"
            aria-pressed={!percent}
            onClick={() => setPercent(false)}
          >
            Сделки
          </button>
          <button
            type="button"
            aria-pressed={percent}
            onClick={() => setPercent(true)}
          >
            Доли
          </button>
        </div>
      </header>
      <BoardChartPlot
        columns={districtColumns}
        series={chartSeries(districtColumns, districtRows, spec)}
        spec={spec}
        label="Продажи квартир по районам и числу комнат"
        presentationBackground="#202225"
      />
    </div>
  );
}

function SalesKpi() {
  const [first, setFirst] = useState(false);
  const spec: ChartSpec = {
    kind: "sparkline",
    x: "month",
    y: ["sales"],
    legend: false,
    kpi: {
      enabled: true,
      comparison: first ? "first" : "previous",
      delta: "both",
    },
  };
  return (
    <div className="release-chart">
      <header>
        <strong>Продажи двушек</strong>
        <div role="group" aria-label="Сравнить продажи в июне">
          <button
            type="button"
            aria-pressed={!first}
            onClick={() => setFirst(false)}
          >
            К маю
          </button>
          <button
            type="button"
            aria-pressed={first}
            onClick={() => setFirst(true)}
          >
            К январю
          </button>
        </div>
      </header>
      <BoardChartPlot
        columns={monthColumns}
        series={chartSeries(monthColumns, monthRows, spec)}
        spec={spec}
        label="Продажи двухкомнатных квартир с января по июнь 2025 года"
        presentationBackground="#202225"
      />
    </div>
  );
}

export default function ReleaseCharts() {
  return (
    <figure className="release-charts">
      <SalesMix />
      <SalesKpi />
      <figcaption>Примеры на синтетических данных о продаже квартир</figcaption>
    </figure>
  );
}
