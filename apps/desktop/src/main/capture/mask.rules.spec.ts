import { MASK, createMasker, isSensitiveLine } from './mask'

describe('masking happens on the desktop, before anything leaves it', () => {
  it('a password or card field is sensitive, a heading or a plain field is not', () => {
    expect(isSensitiveLine('- textbox "Password" [ref=e4]')).toBe(true)
    expect(isSensitiveLine('- textbox "Card number" [ref=e5]: 4111')).toBe(true)
    expect(isSensitiveLine('- textbox "CVV" [ref=e6]')).toBe(true)
    expect(isSensitiveLine('- textbox "Email" [type=password] [ref=e7]')).toBe(true)
    expect(isSensitiveLine('- heading "Reset your password"')).toBe(false)
    expect(isSensitiveLine('- textbox "Name" [ref=e1]: Ann')).toBe(false)
    expect(isSensitiveLine('- button "Sign in" [ref=e2]')).toBe(false)
  })

  it('a value that contains a closing bracket is masked whole', () => {
    const out = createMasker().lines(['- textbox "Password" [ref=e3]: ab]cd [ref=e9]'])
    expect(out).toEqual([`- textbox "Password" [ref=e3]: ${MASK}`])
  })

  it('a secret field loses its value and keeps its ref', () => {
    const m = createMasker()
    const out = m.lines([
      '- textbox "Name" [ref=e1]: Ann',
      '- textbox "Password" [ref=e2]: hunter2',
      '- textbox "Card number" [ref=e3]',
    ])
    expect(out).toEqual([
      '- textbox "Name" [ref=e1]: Ann',
      `- textbox "Password" [ref=e2]: ${MASK}`,
      '- textbox "Card number" [ref=e3]',
    ])
    expect(m.isSecretRef('e2')).toBe(true)
    expect(m.isSecretRef('e1')).toBe(false)
  })

  it('text typed into a secret field is ••• wherever it shows up', () => {
    const m = createMasker()
    m.lines(['- textbox "Password" [ref=e2]'])
    m.remember('hunter2')
    expect(m.text('Signed in with hunter2')).toBe(`Signed in with ${MASK}`)
    expect(m.mask(['- generic "hunter2 is shown"'])).toEqual([`- generic "${MASK} is shown"`])
  })

  it('a new snapshot replaces which refs are secret; mask() alone does not', () => {
    const m = createMasker()
    m.lines(['- textbox "Password" [ref=e2]'])
    m.mask(['- textbox "Name" [ref=e1]'])
    expect(m.isSecretRef('e2')).toBe(true)
    m.lines(['- textbox "Name" [ref=e2]'])
    expect(m.isSecretRef('e2')).toBe(false)
  })
})
