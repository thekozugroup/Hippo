// Which network addresses the link preview function may connect to (PROTOCOL.md section 13.4). The
// same rules as the Android app's page fetcher (PageFetcher.java) and the relay rule (section 3):
// public unicast only. IPv4: not this-network, private, loopback, carrier-grade NAT, link-local
// (with the cloud metadata address 169.254.169.254), the IETF protocol block, the documentation
// blocks, benchmarking, multicast, reserved or broadcast. IPv6: global unicast (2000::/3) only,
// without 6to4, Teredo, documentation and the ORCHID and benchmarking blocks; an IPv4-mapped or
// NAT64 address is judged by the IPv4 address inside it. Pure.

function ipv4Parts(ip: string): number[] | undefined {
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) return undefined
  const parts = ip.split('.').map(Number)
  return parts.every((p) => p >= 0 && p <= 255) ? parts : undefined
}

export function isPublicIpv4(ip: string): boolean {
  const p = ipv4Parts(ip)
  if (!p) return false
  const [a = 0, b = 0, c = 0] = p
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false // this-network, private, loopback, multicast, reserved, broadcast
  if (a === 100 && b >= 64 && b <= 127) return false // carrier-grade NAT
  if (a === 169 && b === 254) return false // link-local, including the cloud metadata service
  if (a === 172 && b >= 16 && b <= 31) return false // private
  if (a === 192 && b === 168) return false // private
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return false // IETF protocol assignments, TEST-NET-1
  if (a === 192 && b === 88 && c === 99) return false // 6to4 relay anycast
  if (a === 198 && (b === 18 || b === 19)) return false // benchmarking
  if (a === 198 && b === 51 && c === 100) return false // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return false // TEST-NET-3
  return true
}

/** The 8 groups of an IPv6 address as numbers, or undefined when it is not one. Accepts `::` and a trailing dotted IPv4. */
export function ipv6Groups(ip: string): number[] | undefined {
  let s = ip.toLowerCase()
  if (s.startsWith('[') && s.endsWith(']')) s = s.slice(1, -1)
  if (s.includes('%')) return undefined // a zone id means link-local
  if (s.includes('.')) {
    // A trailing dotted IPv4 (::ffff:1.2.3.4) becomes its two groups.
    const lastColon = s.lastIndexOf(':')
    const v4 = ipv4Parts(s.slice(lastColon + 1))
    if (!v4) return undefined
    const hi = (((v4[0] ?? 0) << 8) | (v4[1] ?? 0)).toString(16)
    const lo = (((v4[2] ?? 0) << 8) | (v4[3] ?? 0)).toString(16)
    s = `${s.slice(0, lastColon + 1)}${hi}:${lo}`
  }
  const halves = s.split('::')
  if (halves.length > 2) return undefined
  const read = (h: string): number[] | undefined => {
    if (h === '') return []
    const out: number[] = []
    for (const g of h.split(':')) {
      if (!/^[0-9a-f]{1,4}$/.test(g)) return undefined
      out.push(parseInt(g, 16))
    }
    return out
  }
  const head = read(halves[0] ?? '')
  const rest = halves.length === 2 ? read(halves[1] ?? '') : []
  if (!head || !rest) return undefined
  const fixed = [...head, ...rest]
  if (halves.length === 1) return fixed.length === 8 ? fixed : undefined
  if (fixed.length > 7) return undefined
  return [...head, ...new Array<number>(8 - fixed.length).fill(0), ...rest]
}

export function isPublicIpv6(ip: string): boolean {
  const g = ipv6Groups(ip)
  if (!g) return false
  const [g0 = 0, g1 = 0, g2 = 0, g3 = 0, g4 = 0, g5 = 0, g6 = 0, g7 = 0] = g
  const embeddedV4 = `${g6 >> 8}.${g6 & 255}.${g7 >> 8}.${g7 & 255}`
  // ::ffff:a.b.c.d (IPv4-mapped) and 64:ff9b::a.b.c.d (NAT64): the IPv4 address decides.
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff) return isPublicIpv4(embeddedV4)
  if (g0 === 0x64 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) return isPublicIpv4(embeddedV4)
  if ((g0 & 0xe000) !== 0x2000) return false // only global unicast 2000::/3
  if (g0 === 0x2002) return false // 6to4
  if (g0 === 0x2001 && g1 === 0) return false // Teredo
  if (g0 === 0x2001 && g1 === 0xdb8) return false // documentation
  if (g0 === 0x2001 && (g1 & 0xfff0) === 0x10) return false // ORCHID
  if (g0 === 0x2001 && g1 === 2 && g2 === 0) return false // benchmarking
  return true
}

/** True for an address (as DNS returns it) the function may connect to. */
export function isPublicAddress(address: string, family: number): boolean {
  if (family === 4) return isPublicIpv4(address)
  if (family === 6) return isPublicIpv6(address)
  return false
}

/** True for an IP literal (v4 or v6, with or without brackets). */
export function isIpLiteral(host: string): boolean {
  return ipv4Parts(host) !== undefined || ipv6Groups(host) !== undefined
}
