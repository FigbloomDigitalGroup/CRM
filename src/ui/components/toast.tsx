"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { cx } from "../internal";

/**
 * Toasts with Undo (design: "every destructive or stage-changing action gives an Undo toast for 5 seconds"). A toast stays while it is
 * hovered or has keyboard focus, so nobody loses an Undo they are reaching for. Danger toasts are announced at once (`role="alert"`),
 * the rest politely.
 */

export interface ToastInput {
  message: string;
  /** `welcome` is the greeting after signing in: a navy pill with a green tick (WelcomeBack). */
  tone?: "success" | "info" | "danger" | "welcome";
  /** Where it appears. Everything stays at the bottom right except a toast that asks for the top right (the welcome greeting). */
  position?: "top" | "bottom";
  /** Makes it an undo toast: the button runs this, then the toast goes. */
  undo?: () => void | Promise<void>;
  undoLabel?: string;
  durationMs?: number;
}

interface ToastItem extends ToastInput {
  id: number;
}

interface ToastApi {
  show: (toast: ToastInput) => number;
  dismiss: (id: number) => void;
}

const Ctx = createContext<ToastApi | null>(null);

export const UNDO_WINDOW_MS = 5000;

export function useToast(): ToastApi {
  const api = useContext(Ctx);
  if (!api) throw new Error("useToast must be used inside <ToastProvider>.");
  return api;
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const next = useRef(1);
  const dismiss = useCallback((id: number) => setItems((list) => list.filter((t) => t.id !== id)), []);
  const show = useCallback((toast: ToastInput) => {
    const id = next.current++;
    setItems((list) => [...list.slice(-3), { ...toast, id }]);
    return id;
  }, []);
  const api = useMemo(() => ({ show, dismiss }), [show, dismiss]);
  const top = items.filter((t) => t.position === "top");
  const bottom = items.filter((t) => t.position !== "top");
  return (
    <Ctx.Provider value={api}>
      {children}
      <div className="fb-toasts" role="region" aria-label="Notifications">
        {bottom.map((t) => (
          <ToastView key={t.id} toast={t} onDone={() => dismiss(t.id)} />
        ))}
      </div>
      {top.length ? (
        <div className="fb-toasts fb-toasts--top" role="region" aria-label="Welcome">
          {top.map((t) => (
            <ToastView key={t.id} toast={t} onDone={() => dismiss(t.id)} />
          ))}
        </div>
      ) : null}
    </Ctx.Provider>
  );
}

/** How long each letter of the welcome greeting takes to appear. */
export const TYPING_MS = 45;
/** How long the greeting takes to slide back up and fade, after its time is up (the same 0.4 s as the exit animation in ui.css). */
export const WELCOME_EXIT_MS = 400;

/**
 * Types `text` out one letter at a time. The whole sentence is always in the layout (the part not typed yet is transparent), so the pill never
 * resizes while it types. Screen readers get the full sentence once, from a hidden copy, not letter by letter. With reduced motion it is simply there.
 */
function TypedText({ text }: { text: string }) {
  const [count, setCount] = useState(() => (prefersReducedMotion() ? text.length : 0));
  useEffect(() => {
    if (count >= text.length) return;
    const timer = setTimeout(() => setCount((n) => n + 1), TYPING_MS);
    return () => clearTimeout(timer);
  }, [count, text]);
  return (
    <span className="fb-toast__text">
      <span className="fb-sr-only">{text}</span>
      <span aria-hidden="true">
        {text.slice(0, count)}
        <span className="fb-toast__untyped">{text.slice(count)}</span>
      </span>
    </span>
  );
}

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function ToastView({ toast, onDone }: { toast: ToastItem; onDone: () => void }) {
  const [held, setHeld] = useState(false);
  const ms = toast.durationMs ?? (toast.undo ? UNDO_WINDOW_MS : 4000);
  const welcome = toast.tone === "welcome";
  // The parent hands in a new onDone on every render. Keeping it in a ref means a re-render of the app never restarts the countdown.
  const done = useRef(onDone);
  done.current = onDone;
  // The welcome greeting is not something to read at leisure: pointing at it or tabbing past it does not keep it on screen.
  const paused = held && !welcome;
  // The greeting leaves the way it came: it slides back up (WELCOME_EXIT_MS) before it is removed. Other toasts just go.
  const [leaving, setLeaving] = useState(false);
  useEffect(() => {
    if (paused) return;
    const timer = setTimeout(() => (welcome ? setLeaving(true) : done.current()), ms);
    return () => clearTimeout(timer);
  }, [paused, ms, welcome]);
  useEffect(() => {
    if (!leaving) return;
    const timer = setTimeout(() => done.current(), WELCOME_EXIT_MS);
    return () => clearTimeout(timer);
  }, [leaving]);
  const danger = toast.tone === "danger";
  return (
    <div
      className={cx("fb-toast", danger && "fb-toast--danger", welcome && "fb-toast--welcome", leaving && "fb-toast--leaving")}
      role={danger ? "alert" : "status"}
      aria-live={danger ? "assertive" : "polite"}
      onMouseEnter={() => setHeld(true)}
      onMouseLeave={() => setHeld(false)}
      onFocus={() => setHeld(true)}
      onBlur={() => setHeld(false)}
    >
      {toast.tone === "welcome" ? (
        <span className="fb-toast__icon" aria-hidden="true">
          <svg viewBox="0 0 20 20" width="20" height="20" focusable="false">
            <circle cx="10" cy="10" r="10" fill="currentColor" />
            <path d="M5.6 10.3l3 3 5.8-6" fill="none" stroke="#fff" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </span>
      ) : null}
      {welcome ? <TypedText text={toast.message} /> : <span>{toast.message}</span>}
      {toast.undo ? (
        <button
          type="button"
          className="fb-toast__action"
          onClick={async () => {
            await toast.undo?.();
            onDone();
          }}
        >
          {toast.undoLabel ?? "Undo"}
        </button>
      ) : null}
      <button type="button" className="fb-toast__close" aria-label="Dismiss" onClick={onDone}>
        ×
      </button>
    </div>
  );
}
