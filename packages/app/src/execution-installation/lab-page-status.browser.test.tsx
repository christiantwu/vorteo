import { afterEach, describe, expect, it } from "vitest";
import { attachDraggableMarker } from "./lab-page-status.web";

const STORAGE_KEY = "vorteo.live-dev-marker.position";

let cleanup: (() => void) | null = null;
let marker: HTMLDetailsElement | null = null;

function createMarker(): HTMLDetailsElement {
  const details = document.createElement("details");
  details.id = "vorteo-live-dev-marker";
  details.style.position = "fixed";
  details.style.right = "12px";
  details.style.bottom = "12px";
  const summary = document.createElement("summary");
  summary.style.width = "36px";
  summary.style.height = "36px";
  summary.textContent = "Live";
  const panel = document.createElement("div");
  panel.className = "vldm-panel";
  panel.textContent = "Live dev details";
  details.append(summary, panel);
  document.body.appendChild(details);
  return details;
}

afterEach(() => {
  cleanup?.();
  cleanup = null;
  marker?.remove();
  marker = null;
  window.localStorage.removeItem(STORAGE_KEY);
});

describe("attachDraggableMarker", () => {
  it("preserves tap-to-open and drags without opening, persisting and restoring the clamped position", () => {
    marker = createMarker();
    cleanup = attachDraggableMarker(marker);
    const summary = marker.querySelector("summary")!;

    // Normal click opens the details panel.
    summary.click();
    expect(marker.open).toBe(true);
    summary.click();
    expect(marker.open).toBe(false);

    // Dragging past threshold moves the marker, persists it, and suppresses click toggle.
    const startRect = marker.getBoundingClientRect();
    summary.dispatchEvent(
      new PointerEvent("pointerdown", {
        bubbles: true,
        pointerId: 1,
        pointerType: "mouse",
        button: 0,
        clientX: startRect.left + 10,
        clientY: startRect.top + 10,
      }),
    );
    window.dispatchEvent(
      new PointerEvent("pointermove", {
        bubbles: true,
        pointerId: 1,
        pointerType: "mouse",
        clientX: startRect.left - 110,
        clientY: startRect.top - 90,
      }),
    );
    window.dispatchEvent(
      new PointerEvent("pointerup", {
        bubbles: true,
        pointerId: 1,
        pointerType: "mouse",
        clientX: startRect.left - 110,
        clientY: startRect.top - 90,
      }),
    );
    summary.click();
    expect(marker.open).toBe(false);

    const movedRect = marker.getBoundingClientRect();
    expect(movedRect.left).toBeLessThan(startRect.left - 50);
    expect(movedRect.top).toBeLessThan(startRect.top - 50);

    const saved = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? "null") as {
      x: number;
      y: number;
    } | null;
    expect(saved).not.toBeNull();

    // Remounting restores the saved position.
    cleanup();
    marker.remove();
    marker = createMarker();
    cleanup = attachDraggableMarker(marker);
    const restoredRect = marker.getBoundingClientRect();
    expect(Math.round(restoredRect.left)).toBe(Math.round(saved!.x));
    expect(Math.round(restoredRect.top)).toBe(Math.round(saved!.y));
  });
});
