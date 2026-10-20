/**
 * Whether a URL's hostname is a loopback, link-local or private-network address, where an anvil
 * fork of X Layer usually runs. WHATWG URL parsing has already normalised it: "127.1" and
 * "2130706433" become "127.0.0.1", and IPv6 hosts arrive bracketed and compressed, so
 * "[::ffff:127.0.0.1]" becomes "[::ffff:7f00:1]". A name is not resolved, so a hostname that DNS
 * points at a private address is not detected.
 */
export function isLocalHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[(.*)\]$/, "$1");
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  const ipv4 = ipv4Octets(host) ?? mappedIpv4Octets(host);
  if (ipv4 !== undefined) return isLocalIpv4(ipv4);
  return host.includes(":") && isLocalIpv6(host);
}

function ipv4Octets(host: string): number[] | undefined {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  return match?.slice(1).map(Number);
}

/** ::ffff:7f00:1, the form URL gives an IPv4-mapped IPv6 address. */
function mappedIpv4Octets(host: string): number[] | undefined {
  const match = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(host);
  if (match === null) return undefined;
  const [high, low] = match.slice(1).map((group) => Number.parseInt(group, 16));
  if (high === undefined || low === undefined) return undefined;
  return [high >> 8, high & 0xff, low >> 8, low & 0xff];
}

function isLocalIpv4([a = -1, b = -1]: readonly number[]): boolean {
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168)
  );
}

/** ::, ::1, unique local fc00::/7 and link-local fe80::/10; only a four-digit first group can start with those bits. */
function isLocalIpv6(host: string): boolean {
  return (
    host === "::" ||
    host === "::1" ||
    /^(?:f[cd][0-9a-f]{2}|fe[89ab][0-9a-f]):/.test(host)
  );
}
