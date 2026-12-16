import { inspect } from 'node:util'

/** A borrowed token is fetched again this long before it expires. */
export const REFRESH_MARGIN_MS = 5 * 60_000

/** A bearer token that never prints: JSON, String() and console all show `<label>(<redacted>)`. */
export class BearerToken {
  readonly #value: string

  constructor(
    value: string,
    private readonly label: string,
  ) {
    this.#value = value
  }

  /** The Authorization header's value. */
  authorization(): string {
    return `Bearer ${this.#value}`
  }

  toString(): string {
    return `${this.label}(<redacted>)`
  }

  toJSON(): string {
    return this.toString()
  }

  [inspect.custom](): string {
    return this.toString()
  }
}
