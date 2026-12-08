"use client";

import type { CSSProperties, ReactNode } from "react";

// A submit button for a server-action form that asks first (window.confirm).
export default function ConfirmSubmitButton({
  confirmText, children, style, testId,
}: { confirmText: string; children: ReactNode; style?: CSSProperties; testId?: string }) {
  return (
    <button
      type="submit"
      data-testid={testId}
      style={style}
      onClick={(e) => { if (!window.confirm(confirmText)) e.preventDefault(); }}
    >
      {children}
    </button>
  );
}
