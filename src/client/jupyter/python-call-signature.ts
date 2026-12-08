import { syntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";
import type { SyntaxNode } from "@lezer/common";

const name = "[\\p{ID_Start}_][\\p{ID_Continue}]*";
const signatureStart = new RegExp(`^(${name}(?:\\.${name})*)\\s*\\(`, "u");
const parameterStart = new RegExp(`^\\[?\\*{0,2}(${name})`, "u");
const qualifiedName = new RegExp(`^${name}(?:\\.${name})*$`, "u");

export interface PythonCall {
  callee: string;
  open: number;
  argument: number;
  keyword?: string;
}

export function pythonCallAt(state: EditorState): PythonCall | null {
  const { empty, head } = state.selection.main;
  if (!empty || state.readOnly) return null;
  let node: SyntaxNode | null = syntaxTree(state).resolveInner(head, -1);
  if (node.name === "Comment") return null;
  for (; node; node = node.parent) {
    if (node.name !== "ArgList" || node.parent?.name !== "CallExpression") continue;
    const callee = node.prevSibling;
    if (!callee || head <= node.from || (node.lastChild?.name === ")" && head > node.lastChild.from)) continue;
    // Inspect only names and attribute paths. A receiver such as factory() would require execution.
    const text = state.sliceDoc(callee.from, callee.to).replace(/\s*\.\s*/g, ".");
    if (!qualifiedName.test(text)) return null;
    let argument = 0, keyword: string | undefined;
    for (let child = node.firstChild; child && child.from < head; child = child.nextSibling) {
      if (child.name === "for") break; // Commas in a comprehension target are part of one argument.
      if (child.name === ",") { argument++; keyword = undefined; }
      if (child.name === "VariableName" && child.nextSibling?.name === "AssignOp")
        keyword = state.sliceDoc(child.from, child.to);
    }
    return { callee: text, open: node.from, argument, keyword };
  }
  return null;
}

export interface PythonSignature { callee: string; parameters: string[] }

function readSignature(text: string): PythonSignature | null {
  const start = signatureStart.exec(text.trimStart());
  if (!start) return null;
  const body = text.trimStart().slice(start[0].length);
  let depth = 0, quote = "", from = 0;
  const parameters: string[] = [];
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (quote) {
      if (c === "\\") i++;
      else if (body.startsWith(quote, i)) { i += quote.length - 1; quote = ""; }
    } else if (c === "'" || c === '"') {
      quote = body.startsWith(c.repeat(3), i) ? c.repeat(3) : c;
      i += quote.length - 1;
    } else if (depth === 0 && (c === "," || c === ")")) {
      const parameter = body.slice(from, i).trim().replace(/\s*\n\s*/g, " ");
      if (parameter) parameters.push(parameter);
      if (c === ")") return { callee: start[1], parameters };
      from = i + 1;
    } else if ("([{".includes(c)) depth++;
    else if (")]}".includes(c)) depth--;
  }
  return null;
}

export function inspectedSignatures(info: string, callee: string): PythonSignature[] {
  const header = /^(?:(?:Init|Call) )?Signature:\s*/im.exec(info);
  const primary = header && readSignature(info.slice(header.index + header[0].length));
  if (primary && !primary.parameters.every(p => /^(?:self|cls|\/|\*{1,2}\w+)$/.test(p))) return [{ ...primary, callee }];
  // Many builtins have a generic constructor or no Signature section. IPython
  // puts public overloads in the opening lines of their docstring.
  const doc = /^(?:Class |Init )?Docstring:\s*/im.exec(info);
  const lines = (doc ? info.slice(doc.index + doc[0].length) : info).trimStart().split("\n", 8);
  const alternatives: PythonSignature[] = [];
  let canonicalName: string | undefined;
  for (const line of lines) {
    const sig = readSignature(line.replace(/\[\s*,\s*/g, ", ["));
    if (!sig || (canonicalName && sig.callee !== canonicalName)) break;
    canonicalName = sig.callee;
    alternatives.push({ ...sig, callee });
  }
  return alternatives.length ? alternatives : primary ? [{ ...primary, callee }] : [];
}

function parameterName(part: string) {
  return parameterStart.exec(part)?.[1];
}

export function activeParameter(signature: PythonSignature, call: PythonCall): number {
  const params = signature.parameters;
  if (call.keyword) {
    const slash = params.indexOf("/");
    const exact = params.findIndex((p, i) => i > slash && !p.startsWith("*") && parameterName(p) === call.keyword);
    return exact < 0 ? params.findIndex(p => p.startsWith("**")) : exact;
  }
  let positional = 0;
  for (const [i, p] of params.entries()) {
    if (p === "/") continue;
    if (p === "*" || p.startsWith("**")) break;
    if (p.startsWith("*") || p === "..." || positional === call.argument) return i;
    positional++;
  }
  return -1;
}

// A definition above the call in the same cell includes edits that haven't run yet.
// Consider preceding statements in the enclosing scopes, never a sibling function's locals.
export function localCallSignature(state: EditorState, call: PythonCall): PythonSignature | null {
  if (call.callee.includes(".")) return null;
  let node: SyntaxNode | null = syntaxTree(state).resolveInner(call.open, 1);
  for (; node; node = node.parent) {
    if (node.parent?.name !== "Script" && node.parent?.name !== "Body") continue;
    for (let prev = node.prevSibling; prev; prev = prev.prevSibling) {
      const id = prev.getChild("VariableName");
      if (!id || state.sliceDoc(id.from, id.to) !== call.callee) continue;
      const isClass = prev.name === "ClassDefinition";
      let def: SyntaxNode | undefined = prev;
      if (isClass) {
        def = prev.getChild("Body")?.getChildren("FunctionDefinition").find(method => {
          const methodName = method.getChild("VariableName");
          return methodName && state.sliceDoc(methodName.from, methodName.to) === "__init__";
        });
      }
      const list = def?.name === "FunctionDefinition" && def.getChild("ParamList");
      if (!list) return null;
      const signature = readSignature(call.callee + state.sliceDoc(list.from, list.to));
      if (signature && isClass) {
        if (!signature.parameters[0]?.startsWith("*")) signature.parameters.shift();
        if (signature.parameters[0] === "/") signature.parameters.shift();
      }
      return signature;
    }
  }
  return null;
}
