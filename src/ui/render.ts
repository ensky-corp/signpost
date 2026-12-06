/**
 * A synchronous wrapper around hono/html's `html` tagged template.
 *
 * hono/html returns a `Promise` when any interpolated value could be async; the UI templates only
 * interpolate synchronous strings, numbers, arrays and already-rendered fragments, so the result is
 * always available immediately. The wrapper keeps the escaped-string object (so nested fragments are
 * not double-escaped) and fails fast on accidental promise interpolation.
 */
import { html as honoHtml } from "hono/html";

export function html(strings: TemplateStringsArray, ...values: unknown[]): string {
  const result: unknown = honoHtml(strings, ...values);
  if (result instanceof Promise) throw new Error("UI templates must not interpolate promises");
  return result as string;
}

export { raw } from "hono/html";
