/**
 * Shared helpers for the API suites that run a real PocketBase child process.
 *
 * Those suites spawn backend/pocketbase and then poll /api/health. The child's
 * stdout and stderr must be read continuously, or the child blocks once the
 * pipe buffer fills and the server never starts. The last part of that output
 * is also the only useful diagnostic when startup fails, so it is kept in a
 * bounded tail and reported with the health-check error.
 */

const TAIL_LIMIT_BYTES = 2048;

/**
 * Drain a child process's stdout and stderr, keeping a bounded byte tail.
 * Returns a function that decodes the retained bytes once, dropping any
 * leading UTF-8 continuation bytes so the tail cannot begin mid-character.
 */
export function attachLogTail(child, maxBytes = TAIL_LIMIT_BYTES) {
  const chunks = [];
  let totalBytes = 0;

  const capture = (chunk) => {
    chunks.push(chunk);
    totalBytes += chunk.length;
    while (totalBytes > maxBytes && chunks.length > 1) {
      totalBytes -= chunks.shift().length;
    }
    if (totalBytes > maxBytes && chunks.length === 1) {
      chunks[0] = chunks[0].subarray(-maxBytes);
      totalBytes = maxBytes;
    }
  };

  child.stdout.on("data", capture);
  child.stderr.on("data", capture);

  return function readLog() {
    const buffer = Buffer.concat(chunks);
    let start = 0;
    while (start < buffer.length && (buffer[start] & 0xc0) === 0x80) {
      start += 1;
    }
    return buffer.subarray(start).toString("utf8");
  };
}

/**
 * Poll `<baseUrl>/api/health` until the server answers, then throw with the
 * captured PocketBase output so a failed start says why it failed.
 */
export async function waitForHealth(baseUrl, timeoutMs = 10000, readLog = () => "") {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.ok) return;
    } catch (_) {
      // retry
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  const tail = String(readLog() || "").trim().slice(-TAIL_LIMIT_BYTES);
  throw new Error(
    "PocketBase test server did not become healthy in time." +
      (tail ? `\n--- pocketbase output (tail) ---\n${tail}` : "")
  );
}
