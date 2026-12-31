// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const post = vi.hoisted(() => vi.fn());
vi.mock("./api", () => ({ post }));
vi.mock("./session", () => ({ onVaultClosed: () => () => undefined }));

import { useSiteIcon } from "./site-icons";

beforeEach(() => {
  vi.useFakeTimers();
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
});
afterEach(() => vi.useRealTimers());

it("still shows an icon that takes minutes to arrive", async () => {
  const start = Date.now();
  post.mockImplementation(async () =>
    Date.now() - start > 120_000
      ? { icons: { "slow.test": "data:image/png;base64,AA==" }, pending: [] }
      : { icons: {}, pending: ["slow.test"] },
  );
  const Icon = () => createElement("i", null, useSiteIcon("slow.test") ?? "S");
  const el = document.createElement("div");
  const root = createRoot(el);
  await act(async () => root.render(createElement(Icon)));
  await act(() => vi.advanceTimersByTimeAsync(60_000));
  expect(el.textContent).toBe("S");
  await act(() => vi.advanceTimersByTimeAsync(90_000));
  expect(el.textContent).toContain("data:image/png");
  // Done: nothing more is asked.
  const calls = post.mock.calls.length;
  await act(() => vi.advanceTimersByTimeAsync(60_000));
  expect(post).toHaveBeenCalledTimes(calls);
  await act(async () => root.unmount());
});
