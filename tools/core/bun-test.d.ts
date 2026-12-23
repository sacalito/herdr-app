// Minimal types for `bun:test` (the repo has no Bun types installed; tests run under `bun test`).
declare module "bun:test" {
  type Fn = () => void | Promise<void>;
  export function test(name: string, fn: Fn, timeout?: number): void;
  export namespace test {
    /** runs side by side with the other concurrent tests of its file */
    export function concurrent(name: string, fn: Fn, timeout?: number): void;
  }
  export function describe(name: string, fn: () => void): void;
  export function expect(value: unknown): any;
}
