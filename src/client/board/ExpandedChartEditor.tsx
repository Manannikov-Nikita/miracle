import { useState } from "react";
import type { ChartSpec, ResultSet, TableSpec } from "../../shared/types";
import type { VisualTableSpec } from "../../shared/visual-table";
import { presentationBackground as slideFill } from "../../shared/presentation";
import { chartSpecSchema } from "../../shared/board-schema";
import { useColorDraft } from "../colors/color-edit";
import { Modal } from "../components/UI";
import { Chart, ChartSettings } from "./ResultView";
import "./markdown-result.css";

export default function ExpandedChartEditor({
  spec,
  table,
  apply,
  close,
  title,
  inferBindings,
  linked,
  gradientAngle,
  ...source
}: {
  spec: ChartSpec;
  inferBindings?: boolean;
  linked?: boolean;
  table?: TableSpec;
  title?: string;
  presentation?: boolean;
  presentationBackground?: string;
  gradientEnd?: string;
  gradientAngle?: number;
  result?: ResultSet;
  visibleColumns?: string[];
  visualTable?: VisualTableSpec;
  apply: (chart: ChartSpec | undefined, layout?: TableSpec) => void;
  close: () => void;
}) {
  const [draft, setDraft] = useState<ChartSpec | undefined>(
    inferBindings ? undefined : spec,
  );
  const [layout, setLayout] = useState<TableSpec>();
  const colors = useColorDraft(draft, setDraft);
  const valid = !draft || chartSpecSchema.safeParse(draft).success;
  const { presentationBackground, gradientEnd } = source;
  const settings = { ...source, table: layout ?? table, spec: draft };
  return (
    <Modal
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
      title="Настройка графика"
      className="md-result-editor chart-workbench"
    >
      <div className="md-result-workbench">
        <div className="md-result-preview">
          <div className="md-result-toolbar">
            <strong>{title || "Предпросмотр"}</strong>
          </div>
          <div
            className="md-result-body"
            style={{
              background:
                gradientEnd && presentationBackground
                  ? slideFill({
                      background: presentationBackground,
                      backgroundGradient: {
                        endColor: gradientEnd,
                        angle: gradientAngle,
                      },
                    })
                  : presentationBackground,
            }}
          >
            <Chart
              {...settings}
              result={source.result ?? null}
              waitingForMetadata={false}
            />
          </div>
        </div>
        <aside
          className="md-result-settings"
          aria-label="Параметры графика"
          onKeyDownCapture={colors.onKeyDownCapture}
        >
          <ChartSettings
            {...settings}
            spec={draft ?? spec}
            inferBindings={!draft}
            onChange={colors.onChange}
            linked={linked}
            onTableChange={setLayout}
          />
        </aside>
      </div>
      <div className="modal-actions">
        {!valid && (
          <span className="md-result-invalid" role="alert">
            Проверьте параметры графика.
          </span>
        )}
        <button type="button" className="button" onClick={close}>
          Отмена
        </button>
        <button
          type="button"
          className="button primary"
          disabled={!valid}
          onClick={() => apply(draft, layout)}
        >
          Применить
        </button>
      </div>
    </Modal>
  );
}
