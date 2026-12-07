/**
 * Whether a request arrived over an encrypted transport. Loopback HTTP is
 * treated as safe because it never leaves the machine; forwarded requests are
 * only considered secure when the proxy reported HTTPS.
 */
export function isSecureTransport(
  protocol: string,
  ip: string,
  hasForwardedHeaders: boolean,
): boolean {
  if (protocol === 'https') return true;
  const normalized = ip.replace(/^::ffff:/, '');
  const loopback = normalized === '127.0.0.1' || normalized === '::1';
  return loopback && !hasForwardedHeaders;
}
