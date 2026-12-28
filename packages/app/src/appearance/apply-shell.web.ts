import { applyBootLogo } from "./apply-logo.web";
import type { Theme } from "@/styles/theme";

const STYLE_ID = "vorteo-appearance-shell";
const CSS = `
[data-appearance-canvas] {
  background: var(--vorteo-shell-background) !important;
  isolation: isolate;
}
[data-appearance-canvas]::before {
  content: "";
  position: absolute;
  inset: 0;
  pointer-events: none;
  background-image: var(--vorteo-shell-texture);
  background-size: var(--vorteo-shell-texture-size);
  background-repeat: var(--vorteo-shell-texture-repeat);
  z-index: -1;
}
@media (prefers-reduced-motion: reduce) {
  [data-appearance-canvas] { scroll-behavior: auto; }
}
`;

let shellTheme: Theme | null = null;
let compactTopChrome = false;
let topChromeCovers: { surface: ShellCoverSurface }[] = [];
let bottomEdgeCovers: { surface: ShellBottomEdgeSurface }[] = [];

/** The surface a view that covers the whole phone screen shows at its top edge. */
export type ShellCoverSurface = "surface0" | "surface2";

/** The surface a full-bleed bottom bar paints beneath the root viewport (Android gesture chin). */
export type ShellBottomEdgeSurface = "accent";

/**
 * Compact layouts put the toolbar surface at the top edge, so the status bar region above it
 * (the iOS status strip's sampled color and the theme-color hint) uses the same surface.
 */
export function applyShellTopChrome(compact: boolean): void {
  compactTopChrome = compact;
  if (shellTheme) applyTopChrome(shellTheme);
}

/**
 * A view that covers the whole phone screen puts its own surface at the top edge instead of the
 * toolbar's. Returns the function that uncovers the toolbar again.
 */
export function coverShellTopChrome(surface: ShellCoverSurface): () => void {
  const cover = { surface };
  topChromeCovers = [...topChromeCovers, cover];
  if (shellTheme) applyTopChrome(shellTheme);
  return () => {
    topChromeCovers = topChromeCovers.filter((other) => other !== cover);
    if (shellTheme) applyTopChrome(shellTheme);
  };
}

function applyBottomEdge(theme: Theme): void {
  if (typeof document === "undefined") return;
  const cover = bottomEdgeCovers.at(-1);
  const color = cover ? theme.colors[cover.surface] : theme.colors.surface0;
  document.documentElement.style.backgroundColor = color;
  document.body.style.backgroundColor = color;
}

/**
 * Matches the browser document backdrop below `#root` (such as Android's edge-to-edge bottom
 * gesture inset) to a full-bleed bottom bar while leaving the top `theme-color` intact.
 */
export function coverShellBottomEdge(surface: ShellBottomEdgeSurface): () => void {
  const cover = { surface };
  bottomEdgeCovers = [...bottomEdgeCovers, cover];
  if (shellTheme) applyBottomEdge(shellTheme);
  return () => {
    bottomEdgeCovers = bottomEdgeCovers.filter((other) => other !== cover);
    if (shellTheme) applyBottomEdge(shellTheme);
  };
}

const THEME_COLOR_MEDIAS = [
  "(prefers-color-scheme: light)",
  "(prefers-color-scheme: dark)",
  "",
] as const;

function toHexColor(value: string): string | null {
  const trimmed = value.trim();
  if (/^#[0-9a-f]{6}$/i.test(trimmed)) return trimmed.toLowerCase();
  const match =
    /^rgba?\(\s*(\d+(?:\.\d+)?)\s*[,\s]\s*(\d+(?:\.\d+)?)\s*[,\s]\s*(\d+(?:\.\d+)?)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/i.exec(
      trimmed,
    );
  if (!match) return null;
  if (match[4] !== undefined) {
    const rawAlpha = match[4];
    const alpha = rawAlpha.endsWith("%") ? Number(rawAlpha.slice(0, -1)) / 100 : Number(rawAlpha);
    if (!Number.isFinite(alpha) || alpha < 1) return null;
  }
  const channel = (raw: string) =>
    Math.min(255, Math.max(0, Math.round(Number(raw))))
      .toString(16)
      .padStart(2, "0");
  return `#${channel(match[1]!)}${channel(match[2]!)}${channel(match[3]!)}`;
}

function syncThemeColorMetas(content: string): void {
  const head = document.head;
  if (!head) return;
  const existing = Array.from(head.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]'));
  const unscoped = existing.find((meta) => !meta.media) ?? null;
  for (const media of THEME_COLOR_MEDIAS) {
    let meta = existing.find((candidate) => (candidate.media || "") === media);
    if (!meta) {
      meta = document.createElement("meta");
      meta.name = "theme-color";
      if (media) {
        meta.media = media;
        // Media-scoped tags must precede any unscoped fallback so Chrome matches them first.
        head.insertBefore(meta, unscoped);
      } else {
        head.appendChild(meta);
      }
      existing.push(meta);
    }
    meta.content = content;
  }
  for (const meta of existing) {
    if (meta.content !== content) meta.content = content;
  }
}

function applyTopChrome(theme: Theme): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  const cover = topChromeCovers.at(-1);
  const compactSurface = theme.colors[cover?.surface ?? "surfaceWorkspace"];
  if (compactTopChrome) {
    root.style.setProperty("--vorteo-top-inset-background", compactSurface);
  } else {
    root.style.removeProperty("--vorteo-top-inset-background");
  }
  // Chrome reads a concrete color from metadata. Resolve CSS variables supplied by
  // themes against the root and emit opaque hex across light, dark, and fallback tags.
  const surface = compactTopChrome ? compactSurface : theme.colors.surface0;
  const probe = document.createElement("span");
  probe.style.color = surface;
  root.appendChild(probe);
  const color = getComputedStyle(probe).color;
  probe.remove();
  const resolved = toHexColor(color) ?? toHexColor(surface) ?? (color || surface);
  syncThemeColorMetas(resolved);
}

/** Keep browser chrome hints and the entire canvas on the central content color. */
export function applyShellAppearance(theme: Theme, persist = true): void {
  if (typeof document === "undefined") return;
  shellTheme = theme;
  if (persist) applyBootLogo(theme);
  const root = document.documentElement;
  root.dataset.vorteoAppearance = theme.appearance?.id ?? "plugin";
  root.style.colorScheme = theme.colorScheme;
  root.style.setProperty("--vorteo-shell-background", theme.colors.surface0);
  root.style.setProperty("--vorteo-welcome-ink", theme.colors.accent);
  root.style.setProperty("--vorteo-shell-texture", "none");
  // Read by markup outside the bundle, such as the Live dev marker, to match floating panels.
  root.style.setProperty("--vorteo-floating-background", theme.colors.surfaceSidebar);
  root.style.setProperty("--vorteo-floating-border", theme.colors.border);
  root.style.setProperty("--vorteo-floating-foreground", theme.colors.foreground);
  root.style.setProperty("--vorteo-floating-accent", theme.colors.accent);
  root.style.setProperty("--vorteo-floating-muted", theme.colors.foregroundMuted);
  root.style.setProperty("--vorteo-status-success", theme.colors.statusSuccess);
  root.style.setProperty("--vorteo-status-warning", theme.colors.statusWarning);
  root.style.setProperty("--vorteo-status-danger", theme.colors.statusDanger);
  root.style.setProperty(
    "--vorteo-shell-texture-size",
    theme.appearance?.background?.textures.map((texture) => texture.size).join(", ") || "auto",
  );
  root.style.setProperty(
    "--vorteo-shell-texture-repeat",
    theme.appearance?.background?.textures.map((texture) => texture.repeat).join(", ") ||
      "no-repeat",
  );
  applyBottomEdge(theme);
  const appRoot = document.getElementById("root");
  if (appRoot) appRoot.style.backgroundColor = theme.colors.surface0;
  applyTopChrome(theme);
  // Rewrite the rules every time so a reloaded module replaces stale ones.
  let style = document.getElementById(STYLE_ID);
  if (!style) {
    style = document.createElement("style");
    style.id = STYLE_ID;
    document.head.appendChild(style);
  }
  style.textContent = CSS;
}
