// Minimal types for `bun:test` and Bun (no Bun types are installed; tests run under `bun test`).
declare module "bun:test" {
  type Fn = () => void | Promise<void>;
  export function test(name: string, fn: Fn, timeout?: number): void;
  export function describe(name: string, fn: () => void): void;
  export function beforeAll(fn: Fn): void;
  export function afterAll(fn: Fn): void;
  export function afterEach(fn: Fn): void;
  export function expect(value: unknown): any;
  export const mock: { module(name: string, factory: () => Record<string, unknown>): void };
}
declare const Bun: any;
