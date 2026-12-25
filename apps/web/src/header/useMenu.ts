import { useCallback, useEffect, useLayoutEffect, useState } from "react";

export type AppMenu = "open" | "address" | "compare" | "settings" | "project";

const popover: Record<AppMenu, string> = {
  open: "#xv-source-list",
  address: "#xv-address-form",
  compare: ".xv-compare-entry",
  settings: ".xv-look",
  project: "#xv-project-details",
};

export function useHeaderMenu() {
  const [page, setPage] = useState<AppMenu>();
  const show = useCallback((next?:AppMenu) => {
    if (next) window.dispatchEvent(new CustomEvent("xv-menu-change", {detail:"header"}));
    setPage(next);
  }, []);
  useEffect(() => {
    const compare = () => show("compare");
    window.addEventListener("xv-open-compare", compare);
    return () => window.removeEventListener("xv-open-compare", compare);
  }, [show]);
  useLayoutEffect(() => {
    if (!page) return;
    const surface = document.querySelector<HTMLElement>(popover[page]);
    const trigger = document.querySelector<HTMLButtonElement>(page === "settings" ? ".xv-look-toggle" :
      page === "project" ? "#xv-project-button" : "#xv-open-menu");
    // Both the app menus and the open button change width with language and viewport.
    const align = () => {
      if (!trigger || !surface || page === "settings") return;
      const parent = surface.offsetParent;
      if (!parent) return;
      const anchor = trigger.getBoundingClientRect().left - parent.getBoundingClientRect().left;
      surface.style.left = Math.max(8, Math.min(anchor, parent.clientWidth - surface.offsetWidth - 8)) + "px";
    };
    align();
    const observer = new ResizeObserver(align);
    if (surface?.offsetParent) observer.observe(surface.offsetParent);
    if (trigger) observer.observe(trigger);
    const focus = page === "project" ? surface :
      surface?.querySelector<HTMLElement>(page === "compare" || page === "address" ? "input" : "button:not(:disabled)");
    focus?.focus();
    if (focus instanceof HTMLInputElement) focus.select();
    const outside = (e: Event) => {
      if (e.target instanceof Node && !surface?.contains(e.target) && !trigger?.contains(e.target)) setPage(undefined);
    };
    const changed = (e: Event) => {
      if ((e as CustomEvent).detail === "workspace") setPage(undefined);
    };
    const navigate = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setPage(undefined);
        trigger?.focus();
      } else if (page === "open" && surface && ["ArrowUp","ArrowDown","Home","End"].includes(e.key)) {
        e.preventDefault();
        const rows = Array.from(surface.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"));
        const index = rows.indexOf(document.activeElement as HTMLButtonElement);
        const next = e.key === "Home" ? 0 : e.key === "End" ? rows.length - 1 :
          (index + (e.key === "ArrowUp" ? -1 : 1) + rows.length) % rows.length;
        rows[next]?.focus();
      }
    };
    window.addEventListener("xv-menu-change", changed);
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    document.addEventListener("keydown", navigate);
    return () => {
      observer.disconnect();
      window.removeEventListener("xv-menu-change", changed);
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("keydown", navigate);
    };
  }, [page]);
  return {page, show};
}
