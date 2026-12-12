import { expect, it } from "vitest";
import { terminalWord } from "../src/client/terminal/completion-word";

it.each(["gi", "  gi", "pwd && gi", "true || gi", "cat log|gi"])(
  "appends only the rest of the command in %s",
  (line) => {
    const word = terminalWord(line);
    expect(word).toMatchObject({ kind: "command", prefix: "gi" });
    expect(word?.suffix("git")).toBe("t ");
    expect(word?.suffix("git status;exit")).toBe("t\\ status\\;exit ");
    expect(word?.suffix("echo")).toBeUndefined();
    expect(word?.suffix("git/")).toBeUndefined();
  },
);

it.each([
  ["cd ", "", "My Documents/", "My\\ Documents/"],
  ["cd ~", "~", "~/", "/"],
  ["pushd ../до", "../до", "../документы/", "кументы/"],
  ["ls -la ~/My\\ D", "~/My D", "~/My Documents/", "ocuments/"],
  ["./fo", "./fo", "./folder/", "lder/"],
  ["cd /var/", "/var/", "/var/log/", "log/"],
  ["cd 'Bob", "Bob", "Bob's work/", "'\\''s work/"],
  ['cd "a', "a", 'a "$test"/', ' \\"\\$test\\"/'],
  ["cd d", "d", "d & $(pwd);x/", "\\ \\&\\ \\$\\(pwd\\)\\;x/"],
])("completes directories in %s", (line, prefix, candidate, rest) => {
  const word = terminalWord(line);
  expect(word).toMatchObject({ kind: "directory", prefix });
  expect(word?.suffix(candidate)).toBe(rest);
});

it.each(["cd ", "cd '", 'cd "'])(
  "can keep completing after a directory with shell punctuation in %s",
  (line) => {
    const path = 'Bob\'s "photos"! $x (2026)/';
    const suffix = terminalWord(line)!.suffix(path);
    expect(terminalWord(line + suffix)?.prefix).toEqual(path);
  },
);

it("leaves ambiguous input to native shell completion", () => {
  for (const line of [
    "",
    "   ",
    "pwd && ",
    "ls --help",
    "ls # comment",
    "cat > fi",
    "cd $HOME",
    "cd $(pwd)",
    "cd `pwd`",
    "cd ~someone/",
    "cd foo\\",
    "ls *.txt",
    "foo\ncd bar",
    "cd \x1b[A",
  ]) {
    expect(terminalWord(line)).toBeUndefined();
  }
});

it("ignores stale paths, options, terminal controls and extra path segments", () => {
  const word = terminalWord("cd ")!;
  for (const unsafe of [
    "-P/",
    "a\nb/",
    "a\rb/",
    "a\tb/",
    "a\x1bbc/",
    "x\u009bA/",
    "x\u202eabc/",
    "a/b/",
    "not-a-directory",
  ]) {
    expect(word.suffix(unsafe)).toBeUndefined();
  }
  expect(terminalWord("cd new")?.suffix("old/")).toBeUndefined();
});
