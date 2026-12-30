// Button hints (Kevin 2026-12-29): spread onto an action button: {...hint(t('…'))}.
// HintLayer shows the text on hover (computer) or press-and-hold (phone); screen readers read it
// as the button's description.
export const hint = (text: string) => ({ 'data-hint': text, 'aria-description': text })
