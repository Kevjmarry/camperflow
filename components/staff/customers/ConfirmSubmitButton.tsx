"use client";

import type { CSSProperties, ReactNode } from "react";
import { useConfirm } from "@/components/ui/useConfirm";

// A submit button for a server-action form that asks first (the app's own dialog, not window.confirm):
// the click is held back, and the form is sent with this button once the user says OK.
export default function ConfirmSubmitButton({
  confirmText, children, style, testId,
}: { confirmText: string; children: ReactNode; style?: CSSProperties; testId?: string }) {
  const [confirmDialog, askConfirm] = useConfirm();
  return (
    <>
      {confirmDialog}
      <button
        type="submit"
        data-testid={testId}
        style={style}
        onClick={async (e) => {
          e.preventDefault();
          const button = e.currentTarget;
          const form = button.form;
          if (form && (await askConfirm(confirmText, { danger: true }))) form.requestSubmit(button);
        }}
      >
        {children}
      </button>
    </>
  );
}
