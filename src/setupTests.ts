// jest-dom adds custom jest matchers for asserting on DOM nodes.
// allows you to do things like:
// expect(element).toHaveTextContent(/react/i)
// learn more: https://github.com/testing-library/jest-dom
import "@testing-library/jest-dom";
import { webcrypto } from "crypto";
import { deserialize, serialize } from "v8";

// jsdom has no Web Crypto; uuid needs crypto.randomUUID / getRandomValues.
if (!(globalThis as any).crypto) {
  Object.defineProperty(globalThis, "crypto", { value: webcrypto });
}

// jsdom hides Node's structuredClone, which fake-indexeddb needs. Like the real one, this throws on functions.
if (!(globalThis as any).structuredClone) {
  Object.defineProperty(globalThis, "structuredClone", { value: (value: unknown) => deserialize(serialize(value)) });
}
