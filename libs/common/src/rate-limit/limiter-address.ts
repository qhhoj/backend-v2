import { parseIp } from '../net/ip';

const ipv6Prefix = (groups: number[], length: number) =>
  `${groups
    .slice(0, length / 16)
    .map((group) => group.toString(16))
    .join(':')}::/${length}`;

/**
 * The key of a per-client rate limit. An IPv6 address counts as its /64,
 * because one host or home line gets a whole /64.
 */
export function limiterAddress(ip: string | undefined): string {
  const text = ip ?? '';
  const parsed = parseIp(text);
  if (!parsed) return text;
  return 'ipv4' in parsed ? parsed.ipv4.join('.') : ipv6Prefix(parsed.ipv6, 64);
}

/**
 * The /24 or IPv6 /48 of an address, for fairness between networks. Use
 * `ipv4: 'address'` for budgets that a whole carrier pool must not share.
 */
export function limiterNetwork(
  ip: string | undefined,
  { ipv4 = 'subnet' }: { ipv4?: 'subnet' | 'address' } = {},
): string {
  const text = ip ?? '';
  const parsed = parseIp(text);
  if (!parsed) return text;
  if ('ipv6' in parsed) return ipv6Prefix(parsed.ipv6, 48);
  return ipv4 === 'address'
    ? parsed.ipv4.join('.')
    : `${parsed.ipv4.slice(0, 3).join('.')}.0/24`;
}
