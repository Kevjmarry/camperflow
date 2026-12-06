'use client'

// Guest portal PR 6a: "Save as PDF / print" on the trip pack (the browser's own print dialog).
export default function PrintButton({ label }: { label: string }) {
  return (
    <button type="button" className="btn btn-primary gp-noprint" onClick={() => window.print()} data-testid="pack-print">
      {label}
    </button>
  )
}
