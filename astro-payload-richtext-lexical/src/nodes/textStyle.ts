/** Leaves out quotes, backslashes and `*`, so that strings, escapes and comments cannot hide a declaration. */
const SAFE_VALUE = /^[\w\s#%.,()/-]+$/

/** Allows only keywords and hex colors, because a line of any thickness could cover the page. */
const SAFE_DECORATION = /^(?:[a-z-]+|#[\da-f]{3,8})(?:\s+(?:[a-z-]+|#[\da-f]{3,8}))*$/i

/** `font-size` is left out because oversized text could cover the page, `background` because it can load images. */
const ALLOWED_PROPERTIES = new Map([
  ['color', SAFE_VALUE],
  ['background-color', SAFE_VALUE],
  ['font-weight', SAFE_VALUE],
  ['font-style', SAFE_VALUE],
  ['text-decoration', SAFE_DECORATION],
  ['text-transform', SAFE_VALUE],
])

/**
 * Reduces a stored `style` to harmless text styling. The value is not validated by Payload, so it can
 * otherwise position the text over the page or load external resources.
 */
export function sanitizeTextStyle(style: unknown): string | undefined {
  if (typeof style !== 'string') return undefined

  const declarations = style.split(';').flatMap((declaration) => {
    const [property, value, ...rest] = declaration.split(':').map((part) => part.trim())
    const allowedValue = ALLOWED_PROPERTIES.get(property.toLowerCase())
    const isSafe = rest.length === 0 && allowedValue?.test(value ?? '')

    return isSafe ? [`${property}:${value}`] : []
  })

  return declarations.join(';') || undefined
}
