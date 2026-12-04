import { useCallback, useEffect, useState } from "react";

export type Theme = "dark" | "light";
const KEY = "cb-theme";

const current = (): Theme =>
  typeof document !== "undefined" && document.documentElement.classList.contains("dark") ? "dark" : "light";

/** Console theme (presentation only). Dark is the default; the choice persists in localStorage. */
export function useTheme() {
  const [theme, setTheme] = useState<Theme>(current);

  useEffect(() => {
    const root = document.documentElement;
    if ((theme === "dark") === root.classList.contains("dark")) return;
    // Cross-fade surfaces for one frame window, then drop the transition so nothing else animates.
    root.classList.add("theme-switching");
    root.classList.toggle("dark", theme === "dark");
    const t = window.setTimeout(() => root.classList.remove("theme-switching"), 320);
    try {
      localStorage.setItem(KEY, theme);
    } catch {
      /* private mode: the choice just does not persist */
    }
    return () => window.clearTimeout(t);
  }, [theme]);

  const toggle = useCallback(() => setTheme((t) => (t === "dark" ? "light" : "dark")), []);
  return { theme, toggle };
}

/** Sidebar collapsed state, remembered across reloads. */
export function usePersistentFlag(key: string, initial: boolean) {
  const [value, setValue] = useState<boolean>(() => {
    try {
      const v = localStorage.getItem(key);
      return v === null ? initial : v === "1";
    } catch {
      return initial;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem(key, value ? "1" : "0");
    } catch {
      /* ignore */
    }
  }, [key, value]);
  return [value, setValue] as const;
}
