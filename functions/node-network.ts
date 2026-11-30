// The real network for the link preview function (src/server/preview.ts), on Node: DNS through the
// system resolver, and HTTPS with the connection pinned to the address that was checked. Node's
// `lookup` option replaces the name lookup the socket would make, so a host that answers DNS
// differently the second time (DNS rebinding) cannot move the connection to another address; the
// TLS certificate is still checked against the host name (servername). No agent: no connection
// reuse, no cookies, no proxy.

import { lookup } from 'node:dns/promises'
import { request as httpsRequest } from 'node:https'
import type { LookupAddress } from 'node:dns'
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib'
import type { Readable } from 'node:stream'
import type { FetchResponse, PreviewNetwork, ResolvedAddress } from '../src/server/preview.ts'

async function resolve(hostname: string): Promise<ResolvedAddress[]> {
  const all = await lookup(hostname, { all: true, verbatim: true })
  return all.map((a) => ({ address: a.address, family: a.family }))
}

function request(r: { url: URL; address: ResolvedAddress; headers: Record<string, string>; signal: AbortSignal; maxBytes: number }): Promise<FetchResponse> {
  return new Promise((resolvePromise, reject) => {
    const pinned = (_host: string, opts: { all?: boolean }, cb: (err: Error | null, address: string | LookupAddress[], family?: number) => void) => {
      if (opts.all) cb(null, [{ address: r.address.address, family: r.address.family }])
      else cb(null, r.address.address, r.address.family)
    }
    const req = httpsRequest(
      {
        protocol: 'https:',
        host: r.url.hostname,
        servername: r.url.hostname,
        port: 443,
        method: 'GET',
        path: `${r.url.pathname}${r.url.search}`,
        headers: { ...r.headers, Host: r.url.host },
        lookup: pinned as never,
        agent: false,
        signal: r.signal,
      },
      (res) => {
        const headers: Record<string, string> = {}
        for (const [k, v] of Object.entries(res.headers)) {
          if (typeof v === 'string') headers[k.toLowerCase()] = v
          else if (Array.isArray(v) && v[0] !== undefined) headers[k.toLowerCase()] = v[0]
        }
        const status = res.statusCode ?? 0
        // Redirects and pages that are not HTML: the body is not read.
        if ((status >= 300 && status < 400) || !/^(text\/html|application\/xhtml\+xml)\b/i.test((headers['content-type'] ?? '').trim())) {
          res.destroy()
          resolvePromise({ status, headers, body: new Uint8Array(0), truncated: false })
          return
        }
        const enc = (headers['content-encoding'] ?? '').trim().toLowerCase()
        let stream: Readable = res
        if (enc === 'gzip' || enc === 'x-gzip') stream = res.pipe(createGunzip())
        else if (enc === 'deflate') stream = res.pipe(createInflate())
        else if (enc === 'br') stream = res.pipe(createBrotliDecompress())
        const chunks: Buffer[] = []
        let total = 0
        let done = false
        const finish = (truncated: boolean) => {
          if (done) return
          done = true
          res.destroy()
          resolvePromise({ status, headers, body: new Uint8Array(Buffer.concat(chunks)), truncated })
        }
        stream.on('data', (chunk: Buffer) => {
          if (done) return
          const room = r.maxBytes - total
          if (chunk.length >= room) {
            chunks.push(chunk.subarray(0, room))
            total += room
            finish(true)
            return
          }
          chunks.push(chunk)
          total += chunk.length
        })
        stream.on('end', () => finish(false))
        stream.on('error', (e) => {
          if (!done) {
            done = true
            reject(e)
          }
        })
      },
    )
    req.on('error', reject)
    req.end()
  })
}

export const nodeNetwork: PreviewNetwork = { resolve, request }
