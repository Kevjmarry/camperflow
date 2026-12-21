'use client'

import { Fragment } from 'react'
import { TABLE_KEYS, parseTemplate, type Block, type Token, applyConditions } from '@/lib/contracts/template'
import { NOT_APPLICABLE, type ContractValues } from '@/lib/contracts/fields'

// Digital contracts, tablet signing (PR C2): the contract as readable text on the tablet. Same
// template and values as the PDF (lib/contracts/renderPdf.ts), so it reads the same; the PDF stays
// the signed document and can be opened from the reading step.

const BLANK = '……………………'

function Tokens({ tokens, values }: { tokens: Token[]; values: ContractValues }) {
  return (
    <>
      {tokens.map((t, i) => {
        if (t.kind === 'text') return <Fragment key={i}>{t.text}</Fragment>
        if (t.kind === 'box') {
          const on = t.negate ? values[t.key] === false : values[t.key] === true
          return <span key={i} aria-label={on ? 'yes' : 'no'} style={{ fontSize: '1.1em' }}>{on ? '☒' : '☐'}</span>
        }
        if (t.kind === 'signature') {
          return (
            <span key={i} style={{ display: 'block', width: 180, height: 48, borderBottom: '1px solid rgb(var(--muted))', margin: '4px 0' }} />
          )
        }
        const v = values[t.key]
        const text = typeof v === 'string' ? v.trim() : v === undefined ? (t.def ?? '') : ''
        return text ? <strong key={i}>{text}</strong> : <Fragment key={i}>{BLANK}</Fragment>
      })}
    </>
  )
}

export default function ContractText({ body, values }: { body: string; values: ContractValues }) {
  const blocks: Block[] = parseTemplate(applyConditions(body, values)).map((b) => {
    if (b.kind !== 'paragraph' || b.tokens.length !== 1 || b.tokens[0].kind !== 'field' || !TABLE_KEYS.includes(b.tokens[0].key)) return b
    const raw = values[b.tokens[0].key]
    const lines = typeof raw === 'string' && raw.trim() ? raw.split('\n') : [NOT_APPLICABLE]
    return { kind: 'table', rows: lines.map((l) => l.split('\t').map((c) => [{ kind: 'text', text: c } as Token])) }
  })

  return (
    <div data-testid="contract-text" style={{ fontSize: 15, lineHeight: 1.55, overflowWrap: 'anywhere' }}>
      {blocks.map((b, i) => {
        if (b.kind === 'gap') return <div key={i} style={{ height: 8 }} />
        if (b.kind === 'title') return <h2 key={i} style={{ textAlign: 'center', fontSize: 20, margin: '8px 0' }}><Tokens tokens={b.tokens} values={values} /></h2>
        if (b.kind === 'heading') return <h3 key={i} style={{ fontSize: 16, margin: '14px 0 4px' }}><Tokens tokens={b.tokens} values={values} /></h3>
        if (b.kind === 'paragraph') return <p key={i} style={{ margin: '2px 0' }}><Tokens tokens={b.tokens} values={values} /></p>
        return (
          <div key={i} style={{ overflowX: 'auto', margin: '6px 0' }}>
            <table style={{ borderCollapse: 'collapse', width: '100%', fontSize: 14 }}>
              <tbody>
                {b.rows.map((row, r) => (
                  <tr key={r}>
                    {row.map((cell, c) => (
                      <td key={c} style={{ border: '1px solid rgb(var(--border))', padding: '4px 6px', verticalAlign: 'top' }}>
                        <Tokens tokens={cell} values={values} />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      })}
    </div>
  )
}
