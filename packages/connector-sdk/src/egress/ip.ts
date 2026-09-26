import { BlockList, isIP } from 'node:net';

/** Addresses that upstream traffic may never reach (RFC 1918, loopback, link-local/metadata, CGNAT, …). */
const blocked = new BlockList();
for (const [net, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  blocked.addSubnet(net, prefix, 'ipv4');
}
for (const [net, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['fc00::', 7],
  ['fe80::', 10],
  ['fec0::', 10],
  ['ff00::', 8],
  ['2001:db8::', 32],
  ['100::', 64],
  ['2001::', 32], // Teredo
  ['2002::', 16], // 6to4 (may embed private v4)
] as const) {
  blocked.addSubnet(net, prefix, 'ipv6');
}

function embeddedV4(ip: string): string | null {
  const lower = ip.toLowerCase();
  // IPv4-mapped (::ffff:a.b.c.d or ::ffff:xxxx:xxxx), IPv4-compatible and NAT64 (64:ff9b::/96)
  const m = /^(?:::ffff:|::|64:ff9b::)(?:0:)?(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
  if (m) return m[1]!;
  const hex = /^(?:::ffff:|64:ff9b::)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(lower);
  if (hex) {
    const hi = parseInt(hex[1]!, 16);
    const lo = parseInt(hex[2]!, 16);
    return `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
  }
  return null;
}

export function isBlockedAddress(ip: string): boolean {
  const clean = ip.replace(/^\[|\]$/g, '').split('%')[0]!;
  const v = isIP(clean);
  if (v === 4) return blocked.check(clean, 'ipv4');
  if (v === 6) {
    const v4 = embeddedV4(clean);
    if (v4) return blocked.check(v4, 'ipv4');
    return blocked.check(clean, 'ipv6');
  }
  return true; // not an IP → refuse
}
