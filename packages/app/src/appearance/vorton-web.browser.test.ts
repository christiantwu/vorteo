import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";
import { REGISTERED_THEMES } from "@/styles/theme";
import { applyShellAppearance, applyShellTopChrome } from "./apply-shell.web";
import { applyVortonWeb } from "./vorton-web.web";

let stop = () => {};
let fixture: HTMLDivElement;
let styles: HTMLStyleElement[];

beforeEach(async () => {
  const response = await fetch("/index.html");
  const html = await response.text();
  const parsed = new DOMParser().parseFromString(html, "text/html");
  styles = Array.from(parsed.querySelectorAll("style"));
  for (const style of styles) document.head.appendChild(style);
  fixture = document.createElement("div");
  fixture.innerHTML =
    '<div id="vorton-ios-status-strip" aria-hidden="true"></div><div id="root"><button>Toolbar action</button></div>';
  document.body.appendChild(fixture);
});
afterEach(() => {
  stop();
  vi.restoreAllMocks();
  fixture.remove();
  for (const style of styles) style.remove();
});

describe("Home Screen chrome layout", () => {
  it("does not accumulate styles across repeated mounts", () => {
    const initial = document.head.querySelectorAll("style[data-vorton-styles]").length;
    for (let i = 0; i < 3; i++) {
      stop = applyVortonWeb(true);
      document.documentElement.dataset.vortonIosStandalone = "true";
      stop();
      stop = applyVortonWeb(false);
      expect(document.head.querySelectorAll("style[data-vorton-styles]").length).toBe(initial + 1);
      stop();
    }
    expect(document.head.querySelectorAll("style[data-vorton-styles]").length).toBe(initial);
  });
});

it("keeps the shell inside the keyboard viewport and releases it for zoom and blur", () => {
  const viewport = window.visualViewport!;
  let height = window.innerHeight;
  let top = 0;
  let scale = 1;
  vi.spyOn(viewport, "height", "get").mockImplementation(() => height);
  vi.spyOn(viewport, "offsetTop", "get").mockImplementation(() => top);
  vi.spyOn(viewport, "scale", "get").mockImplementation(() => scale);
  const input = document.createElement("textarea");
  const root = document.getElementById("root")!;
  root.appendChild(input);
  stop = applyVortonWeb(true);
  input.focus();
  height = window.innerHeight - 300;
  top = 120;
  viewport.dispatchEvent(new Event("resize"));
  expect(root.getBoundingClientRect().top).toBe(top);
  expect(root.getBoundingClientRect().height).toBe(height);
  top = 160;
  viewport.dispatchEvent(new Event("scroll"));
  expect(root.getBoundingClientRect().top).toBe(top);
  scale = 1.5;
  viewport.dispatchEvent(new Event("resize"));
  expect(document.documentElement.dataset.vortonKeyboard).toBeUndefined();
  scale = 1;
  viewport.dispatchEvent(new Event("resize"));
  input.blur();
  expect(document.documentElement.dataset.vortonKeyboard).toBeUndefined();
  input.focus();
  stop();
  expect(document.documentElement.dataset.vortonKeyboard).toBeUndefined();
  viewport.dispatchEvent(new Event("resize"));
  expect(document.documentElement.dataset.vortonKeyboard).toBeUndefined();
});

it("keeps the shell still until a press that closes the keyboard has reached its control", async () => {
  const viewport = window.visualViewport!;
  vi.spyOn(viewport, "height", "get").mockReturnValue(window.innerHeight - 300);
  vi.spyOn(viewport, "offsetTop", "get").mockReturnValue(120);
  const root = document.getElementById("root")!;
  const input = document.createElement("textarea");
  root.appendChild(input);
  const button = root.querySelector("button")!;
  const onClick = vi.fn();
  button.addEventListener("click", onClick);
  stop = applyVortonWeb(true);
  input.focus();
  expect(root.getBoundingClientRect().top).toBe(120);
  await userEvent.click(button);
  expect(onClick).toHaveBeenCalledOnce();
  await vi.waitFor(() => expect(document.documentElement.dataset.vortonKeyboard).toBeUndefined());
});

it("resolves theme-color surfaces to opaque hex across light, dark, and fallback tags in scheme-first order", () => {
  const existingMetas = Array.from(document.head.querySelectorAll('meta[name="theme-color"]'));
  for (const meta of existingMetas) meta.remove();
  const unscoped = document.createElement("meta");
  unscoped.name = "theme-color";
  unscoped.content = "#222222";
  document.head.appendChild(unscoped);
  document.documentElement.style.setProperty("--test-theme-surface", "rgb(24, 15, 13)");
  try {
    applyShellAppearance(
      {
        ...REGISTERED_THEMES.dark,
        colors: { ...REGISTERED_THEMES.dark.colors, surface0: "var(--test-theme-surface)" },
      },
      false,
    );
    const metas = Array.from(
      document.head.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]'),
    );
    expect(metas.map((meta) => meta.media || "")).toEqual([
      "(prefers-color-scheme: light)",
      "(prefers-color-scheme: dark)",
      "",
    ]);
    expect(metas.map((meta) => meta.content)).toEqual(["#180f0d", "#180f0d", "#180f0d"]);
  } finally {
    applyShellTopChrome(false);
    document.documentElement.style.removeProperty("--test-theme-surface");
    for (const meta of document.head.querySelectorAll('meta[name="theme-color"]')) meta.remove();
    for (const meta of existingMetas) document.head.appendChild(meta);
  }
});
