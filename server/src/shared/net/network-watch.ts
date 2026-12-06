import net from 'node:net';
import { errorMessage } from '../error-message.js';

/**
 * Tell a real Internet outage from an ordinary failure, and wait it out.
 *
 * A few minutes without Internet used to burn every try of the clips running at that moment (each one failing
 * with `net::ERR_*` / a timeout) and drop the Chrome profiles that "failed twice in a row". Now a failure that
 * looks like a network error is checked against the real connection: when the machine is offline the job goes
 * back to the queue without using a try, the profile is not blamed, and workers wait here until the Internet is
 * back. A network error while the machine is online (e.g. one profile's proxy is broken) stays an ordinary
 * failure.
 */

/** Error text that may come from a lost connection (Chrome, Node, Playwright). */
const NETWORK_ERROR_PATTERN =
  /net::ERR_(INTERNET_DISCONNECTED|NAME_NOT_RESOLVED|NAME_RESOLUTION_FAILED|TIMED_OUT|CONNECTION_\w+|NETWORK_\w+|ADDRESS_UNREACHABLE|PROXY_CONNECTION_FAILED|TUNNEL_CONNECTION_FAILED|SOCKS_CONNECTION_FAILED|EMPTY_RESPONSE|SSL_PROTOCOL_ERROR|QUIC_PROTOCOL_ERROR|HTTP2_PROTOCOL_ERROR|NETWORK_IO_SUSPENDED)|ENOTFOUND|EAI_AGAIN|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH|getaddrinfo|socket hang up|Timeout \d+ms exceeded|navigation timeout/i;

/** Hosts to open a TCP connection to; one answering is enough to call the machine online. */
const PROBE_HOSTS: { host: string; port: number }[] = [
  { host: '1.1.1.1', port: 443 },
  { host: '8.8.8.8', port: 443 },
  { host: 'www.google.com', port: 443 },
  { host: 'www.microsoft.com', port: 443 },
];
const PROBE_TIMEOUT_MS = 4_000;
/** While offline, check again this often. */
const RECHECK_MS = 5_000;

export function looksLikeNetworkError(err: unknown): boolean {
  return NETWORK_ERROR_PATTERN.test(errorMessage(err));
}

function probe(host: string, port: number): Promise<boolean> {
  return new Promise(resolve => {
    const socket = net.connect({ host, port });
    const done = (ok: boolean): void => {
      socket.removeAllListeners();
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(PROBE_TIMEOUT_MS, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

/** True when any probe host answers. */
export async function isOnline(): Promise<boolean> {
  const results = await Promise.all(PROBE_HOSTS.map(({ host, port }) => probe(host, port)));
  return results.some(Boolean);
}

/** One shared wait, so every worker hitting the outage waits on the same check loop. */
let outageWait: Promise<number> | undefined;

/**
 * Resolve once the machine is online again, with how long it was offline (ms). Resolves right away (0) when it
 * is already online. Every caller during one outage shares the same wait and logs once.
 */
export function waitForOnline(log: (msg: string) => void = msg => console.log(msg)): Promise<number> {
  outageWait ??= (async () => {
    const since = Date.now();
    try {
      if (await isOnline()) return 0;
      log('[net] Internet connection lost - jobs wait here and continue when it is back');
      for (;;) {
        await new Promise(resolve => setTimeout(resolve, RECHECK_MS));
        if (await isOnline()) break;
      }
      const offlineMs = Date.now() - since;
      log(`[net] Internet is back after ${Math.round(offlineMs / 1000)}s - continuing`);
      return offlineMs;
    } finally {
      outageWait = undefined;
    }
  })();
  return outageWait;
}

/**
 * For a failed job: when the error looks like a network error and the machine is actually offline, wait until it
 * is back and return true (the failure was the outage, not the job or the profile). Otherwise return false at
 * once and the caller handles the failure as usual.
 */
export async function waitIfOffline(err: unknown, log?: (msg: string) => void): Promise<boolean> {
  if (!looksLikeNetworkError(err)) return false;
  return (await waitForOnline(log)) > 0;
}
