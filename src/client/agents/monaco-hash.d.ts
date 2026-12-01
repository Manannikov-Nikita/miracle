declare module "monaco-editor/base/common/hash.js" {
  export class StringSHA1 {
    update(value: string): void;
    digest(): string;
  }
}
