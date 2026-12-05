// Guest portal PR 1: where the guest is on their trip. Server component.
// Steps: booked → checked in → contract signed → picked up → returned (check-in and contract only
// when the company uses digital contracts). "Balance invoice sent" shows only once staff have
// marked it sent; it is information, not a step to do.

export interface TripStatus {
  status: string
  digital_contracts: boolean
  checked_in: boolean
  contract_signed: boolean
  invoice_sent: boolean
}

type Step = { key: 'booked' | 'checkedIn' | 'contractSigned' | 'pickedUp' | 'returned'; done: boolean }

export function tripSteps(s: TripStatus): Step[] {
  const pickedUp = s.status === 'on_rent' || s.status === 'completed'
  const returned = s.status === 'completed'
  const steps: Step[] = [{ key: 'booked', done: true }]
  if (s.digital_contracts) {
    steps.push({ key: 'checkedIn', done: s.checked_in || pickedUp })
    steps.push({ key: 'contractSigned', done: s.contract_signed })
  }
  steps.push({ key: 'pickedUp', done: pickedUp }, { key: 'returned', done: returned })
  return steps
}

export default function TripTimeline({ status, labels }: {
  status: TripStatus
  labels: { title: string; next: string; invoiceSent: string; steps: Record<Step['key'], string> }
}) {
  const steps = tripSteps(status)
  const next = steps.findIndex((s) => !s.done)
  return (
    <section className="surface" data-testid="trip-timeline" style={{ padding: 'var(--space-4)', marginBottom: 'var(--space-5)' }}>
      <h2 style={{ fontSize: 16, marginBottom: 'var(--space-3)' }}>{labels.title}</h2>
      <ol style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
        {steps.map((s, i) => {
          const isNext = i === next
          return (
            <li key={s.key} data-testid={`trip-step-${s.key}`} data-state={s.done ? 'done' : isNext ? 'next' : 'todo'}
              style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)', fontWeight: isNext ? 600 : 400,
                color: s.done || isNext ? 'rgb(var(--text))' : 'rgb(var(--muted))' }}>
              <span aria-hidden="true" style={{
                width: 22, height: 22, borderRadius: '50%', flex: '0 0 auto', display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                fontSize: 13, color: '#fff',
                background: s.done ? 'rgb(var(--brand))' : isNext ? 'rgb(var(--accent, var(--brand)))' : 'rgb(var(--border))',
              }}>{s.done ? '✓' : i + 1}</span>
              <span>{labels.steps[s.key]}</span>
              {isNext && <span style={{ fontSize: 12, color: 'rgb(var(--brand))' }}>· {labels.next}</span>}
            </li>
          )
        })}
      </ol>
      {status.invoice_sent && (
        <p data-testid="trip-invoice-sent" style={{ marginTop: 'var(--space-3)', fontSize: 14, color: 'rgb(var(--text-secondary))' }}>
          ✉ {labels.invoiceSent}
        </p>
      )}
    </section>
  )
}
