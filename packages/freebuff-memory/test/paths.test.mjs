import test from 'node:test'
import assert from 'node:assert/strict'

import { resolvePaths } from '../src/paths.mjs'

test('default config dir matches Freebuff for prod, dev, test and custom env', () => {
  assert.equal(resolvePaths({}, '/home/u').configDir, '/home/u/.config/manicode')
  assert.equal(
    resolvePaths({ NEXT_PUBLIC_CB_ENVIRONMENT: 'prod' }, '/home/u').configDir,
    '/home/u/.config/manicode',
  )
  assert.equal(
    resolvePaths({ NEXT_PUBLIC_CB_ENVIRONMENT: 'dev' }, '/home/u').configDir,
    '/home/u/.config/manicode-dev',
  )
  assert.equal(
    resolvePaths({ NEXT_PUBLIC_CB_ENVIRONMENT: 'test' }, '/home/u').configDir,
    '/home/u/.config/manicode-test',
  )
  assert.equal(
    resolvePaths(
      {
        FREEBUFF_CONFIG_DIR: '/custom/config',
        NEXT_PUBLIC_CB_ENVIRONMENT: 'dev',
      },
      '/home/u',
    ).configDir,
    '/custom/config',
  )
})

test('relative FREEBUFF_CONFIG_DIR is rejected', () => {
  assert.throws(() => resolvePaths({ FREEBUFF_CONFIG_DIR: 'rel' }, '/home/u'), /absolute/)
})
