import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it } from 'vitest'
import useRepoDetailStore from './RepoDetailStore'

describe('repository management permissions', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  it.each([
    ['allows repository administrators', { can_admin: true }, true],
    ['denies non-administrators', { can_admin: false }, false],
    ['honors an explicit denial over the legacy field', { can_admin: false, can_manage: true }, false],
    ['honors an explicit grant over the legacy field', { can_admin: true, can_manage: false }, true],
    ['supports legacy grants', { can_manage: true }, true],
    ['supports legacy denials', { can_manage: false }, false],
    ['denies access when neither field is provided', {}, false]
  ])('%s', async (_description, permissions, expected) => {
    const store = useRepoDetailStore()

    await store.initialize(permissions, 'model')

    expect(store.canManage).toBe(expected)
  })

  it('clears management access when switching to a repository with only write access', async () => {
    const store = useRepoDetailStore()
    await store.initialize({ can_admin: true, can_write: true }, 'model')
    expect(store.canManage).toBe(true)

    await store.initialize({ can_write: true }, 'dataset')

    expect(store.canManage).toBe(false)
    expect(store.canWrite).toBe(true)
  })
})
