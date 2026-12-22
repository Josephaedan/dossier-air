"use client";

import { useState, type ComponentProps } from "react";

import { cn } from "@/lib/cn";

import { controlClassName, useField } from "./field";

export type PasswordInputProps = Omit<ComponentProps<"input">, "type"> & {
  /** Visible label, also part of the Show button's name. */
  label: string;
  hint?: string;
  error?: string | null;
};

/** A password field with a label, and Show and Hide for what's typed. */
export function PasswordInput({ label, hint, error, id, className, ...props }: PasswordInputProps) {
  const [visible, setVisible] = useState(false);
  const { controlId, hintId, errorId, controlProps } = useField({ id, hint, error });
  return (
    <div className={cn("flex flex-col gap-[7px]", className)}>
      <div className="flex justify-between gap-3 text-label">
        <label htmlFor={controlId} className="font-medium text-ink">
          {label}
        </label>
        <button
          type="button"
          aria-label={`${visible ? "Hide" : "Show"} ${label}`}
          aria-controls={controlId}
          onClick={() => setVisible((shown) => !shown)}
          className="text-muted underline underline-offset-3 hover:text-ink"
        >
          {visible ? "Hide" : "Show"}
        </button>
      </div>
      <input {...controlProps} spellCheck={false} autoCapitalize="none" className={cn(controlClassName, "h-10 px-3")} {...props} type={visible ? "text" : "password"} />
      {hint && (
        <p id={hintId} className="text-label text-muted">
          {hint}
        </p>
      )}
      {error && (
        <p id={errorId} role="alert" className="text-label text-error">
          {error}
        </p>
      )}
    </div>
  );
}
