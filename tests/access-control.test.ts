import { describe, expect, it } from 'vitest'
import { AccessControl } from '../src/gateway/access-control.js'

describe('AccessControl', () => {
  it('denies everyone when the whitelist is empty', () => {
    const access = new AccessControl([])
    expect(access.isAllowed('ou_anyone')).toBe(false)
  })

  it('allows only listed open_id values', () => {
    const access = new AccessControl(['ou_owner'])
    expect(access.isAllowed('ou_owner')).toBe(true)
    expect(access.isAllowed('ou_other')).toBe(false)
  })

  it('does not match by prefix or whitespace', () => {
    const access = new AccessControl(['ou_owner'])
    expect(access.isAllowed('ou_owner_2')).toBe(false)
    expect(access.isAllowed(' ou_owner')).toBe(false)
  })
})
