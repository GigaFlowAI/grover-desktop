import { linksFor } from './links'

describe('an act answers with links to where it was and where it is', () => {
  it('the after URL, and the before URL if it changed', () => {
    expect(
      linksFor(
        { url: 'https://shop.example/cart', title: 'Cart' },
        { url: 'https://shop.example/checkout', title: 'Checkout' },
      ),
    ).toEqual([
      { label: 'Checkout', href: 'https://shop.example/checkout' },
      { label: 'Cart', href: 'https://shop.example/cart' },
    ])
  })

  it('an unchanged URL is one link', () => {
    const p = { url: 'https://shop.example/cart', title: 'Cart' }
    expect(linksFor(p, p)).toHaveLength(1)
  })

  it('a page without a title is labelled by its host', () => {
    expect(linksFor(undefined, { url: 'https://shop.example/x', title: ' ' })[0]?.label).toBe(
      'shop.example',
    )
  })

  it('a link the shared shape refuses (http) is dropped, never sent', () => {
    expect(linksFor(undefined, { url: 'http://127.0.0.1:3000/cart', title: 'Cart' })).toEqual([])
  })
})
