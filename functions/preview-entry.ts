// The Vercel function at /api/preview (bundled into api/preview.js by scripts/build-function.mjs).
//
// The owner id comes from the same two places as the website build: the environment variable
// HIPPO_OWNER (Vercel passes a project's variables to its functions too), else hippo.config.json at
// the repository root, which Vercel includes with the function when it exists. A missing or invalid
// value means no owner, and the function answers 404 to everything.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { decodeOwnerId } from '../src/core/owner/owner-id.ts'
import { parseSiteConfig, resolveOwner } from '../src/core/owner/site-config.ts'
import { createPreviewHandler } from '../src/server/preview.ts'
import { nodeNetwork } from './node-network.ts'

function configuredOwner(): string | undefined {
  let config
  try {
    // process.cwd() is the deployment's root on Vercel, which is how Vercel's file tracing finds the file.
    config = parseSiteConfig(readFileSync(join(process.cwd(), 'hippo.config.json'), 'utf8'))
  } catch {
    config = undefined
  }
  try {
    return decodeOwnerId(resolveOwner(process.env, config))
  } catch {
    return undefined
  }
}

const handler = createPreviewHandler({ owner: configuredOwner(), network: nodeNetwork })

export function GET(request: Request): Promise<Response> {
  return handler(request)
}

export function POST(request: Request): Promise<Response> {
  return handler(request)
}

/** For the end-to-end tests, which run this bundle with a stand-in network (e2e/owner.test.mjs). */
export { createPreviewHandler }
