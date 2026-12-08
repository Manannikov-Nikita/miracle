import { useEffect, useRef, useState } from "react";
import type { PlotlyFigure } from "../../shared/notebook-output";

// Only this fixed bootstrap and the locally bundled library enter script nodes.
// Figure data travels as structured data after the opaque frame has loaded.
function frameDocument(nonce: string, notebook: boolean) {
  return `<!doctype html><meta charset="utf-8"><meta name="referrer" content="no-referrer">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; script-src-attr 'none'; style-src 'unsafe-inline'; img-src data: blob:; base-uri 'none'; form-action 'none'">
<style>html,body,#plot{margin:0;height:100%;width:100%;overflow:hidden}body{font:14px sans-serif}</style>
<div id="plot" role="img" aria-label="График Plotly"></div>
<script nonce="${nonce}">
const nonce = document.currentScript.nonce;
const channel = new MessageChannel();
${notebook ? `window.addEventListener("keydown", (event) => {
  const saveKey = event.code ? event.code === "KeyS" : event.key.toLowerCase() === "s";
  if (!saveKey || !event.cancelable || event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
      event.metaKey === event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  event.stopPropagation();
  if (!event.repeat) channel.port1.postMessage("save-notebook");
}, true);` : ""}
channel.port1.onmessage = async (event) => {
  channel.port1.onmessage = null;
  ${notebook ? "" : "channel.port1.close();"}
  const plot = document.getElementById("plot");
  try {
    const script = document.createElement("script");
    script.nonce = nonce;
    script.textContent = event.data.library;
    document.head.append(script);
    const figure = event.data.figure;
    const layout = { ...figure.layout, autosize: true };
    delete layout.width;
    delete layout.height;
    await Plotly.newPlot(plot, figure.data, layout, {
      responsive: true, displaylogo: false, showLink: false, showSendToCloud: false,
      modeBarButtonsToRemove: ["toImage"]
    });
    if (figure.frames?.length) await Plotly.addFrames(plot, figure.frames);
    new ResizeObserver(() => Plotly.Plots.resize(plot)).observe(document.body);
  } catch {
    plot.textContent = "Не удалось построить график Plotly.";
    plot.setAttribute("role", "alert");
  }
};
parent.postMessage({ type: "miracle-plotly-ready", nonce }, "*", [channel.port2]);
</script>`;
}

export function PlotlyOutput({ figure, onSave }: { figure: PlotlyFigure; onSave?: () => void }) {
  const iframe = useRef<HTMLIFrameElement>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    const frame = iframe.current;
    if (!frame) return;
    let active = true;
    let port: MessagePort | undefined;
    const nonce = crypto.randomUUID();
    // The port belongs to this document even if the iframe later navigates.
    function ready(event: MessageEvent) {
      if (
        event.source !== frame?.contentWindow ||
        event.data?.type !== "miracle-plotly-ready" ||
        event.data.nonce !== nonce
      )
        return;
      port = event.ports[0];
      if (!port) return;
      window.removeEventListener("message", ready);
      if (onSave) {
        port.onmessage = ({ data }) => {
          if (data === "save-notebook" && frame === document.activeElement && !frame?.closest("[hidden], [inert]"))
            onSave();
        };
      }
      void import("plotly.js-strict-dist-min/plotly-strict.min.js?raw")
        .then(({ default: library }) => {
          if (active) port?.postMessage({ library, figure });
        })
        .catch(() => {
          if (active) setError(true);
        })
        .finally(() => { if (!onSave) port?.close(); });
    }
    setError(false);
    window.addEventListener("message", ready);
    frame.srcdoc = frameDocument(nonce, !!onSave);
    return () => {
      active = false;
      port?.close();
      window.removeEventListener("message", ready);
    };
  }, [figure, onSave]);
  return (
    <>
      {error && <p role="alert">Не удалось загрузить Plotly.</p>}
      <iframe
        ref={iframe}
        className="notebook-plotly"
        title="График Plotly"
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        loading="lazy"
        hidden={error}
      />
    </>
  );
}
