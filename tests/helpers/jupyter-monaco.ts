/** Preserve a text model's DOM identity while testing editor interactions in jsdom. */
function createModel(value: string) {
  const field = document.createElement("textarea");
  field.value = value;
  let disposed = false;
  return {
    field,
    getValue: () => field.value,
    setValue: (text: string) => {
      field.value = text;
    },
    onDidChangeContent: (callback: () => void) => {
      field.addEventListener("input", callback);
      return { dispose: () => field.removeEventListener("input", callback) };
    },
    isDisposed: () => disposed,
    dispose: () => {
      disposed = true;
    },
  };
}

export const jupyterMonaco = {
  Uri: { parse: (uri: string) => uri },
  KeyMod: { CtrlCmd: 1 },
  KeyCode: { KeyS: 2 },
  editor: {
    createModel,
    setModelLanguage() {},
    create(
      host: HTMLElement,
      {
        model,
        ariaLabel,
        readOnly,
      }: {
        model: ReturnType<typeof createModel>;
        ariaLabel: string;
        readOnly: boolean;
      },
    ) {
      const field = model.field;
      field.setAttribute("aria-label", ariaLabel);
      field.readOnly = readOnly;
      host.append(field);
      return {
        getModel: () => model,
        updateOptions: ({ readOnly }: { readOnly: boolean }) => {
          field.readOnly = readOnly;
        },
        addAction: () => ({ dispose() {} }),
        layout() {},
        render() {},
        focus: () => field.focus(),
        dispose: () => field.remove(),
      };
    },
  },
};
