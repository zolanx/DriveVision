import { createContext, useContext, type RefObject } from "react";

interface PageLifecycle {
  active: boolean;
  scrollRef: RefObject<HTMLDivElement | null>;
}

export const PageLifecycleContext = createContext<PageLifecycle>({
  active: true,
  scrollRef: { current: null }
});

export function usePageActive() {
  return useContext(PageLifecycleContext).active;
}

export function usePageScrollRef() {
  return useContext(PageLifecycleContext).scrollRef;
}
