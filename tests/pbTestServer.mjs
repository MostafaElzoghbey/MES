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

/**
 * Every data collection requires an authenticated request now, so the API
 * suites sign in the same way the app does instead of calling the REST API
 * anonymously. The credentials match the superuser each suite upserts before
 * it starts the server.
 */
export const TEST_SUPERUSER_EMAIL = "test@local.test";
export const TEST_SUPERUSER_PASSWORD = "1234567890";

/**
 * Authenticate against a running PocketBase and return the headers a client
 * must send. Throws with the server's status when the login itself fails, so a
 * broken seed surfaces as a login error instead of a wall of 403s.
 */
export async function loginSuperuser(
  baseUrl,
  { email = TEST_SUPERUSER_EMAIL, password = TEST_SUPERUSER_PASSWORD } = {}
) {
  const res = await fetch(`${baseUrl}/api/collections/_superusers/auth-with-password`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ identity: email, password }),
  });

  if (!res.ok) {
    throw new Error(`Superuser login failed with status ${res.status}`);
  }

  const payload = await res.json();
  const token = String(payload?.token || "");
  if (!token) {
    throw new Error("Superuser login returned no token.");
  }

  return { Authorization: token };
}

/**
 * Wrap fetch so every request carries the auth headers. Call-site headers
 * (such as Content-Type) win over the defaults, so per-request overrides keep
 * working.
 */
export function authedFetch(authHeaders) {
  return (url, init = {}) =>
    fetch(url, {
      ...init,
      headers: { ...authHeaders, ...(init.headers || {}) },
    });
}

export const TEST_APP_USER_EMAIL = "suite-app-user@local.test";
export const TEST_APP_USER_PASSWORD = "Passw0rd!234";

/**
 * Sign in as an ordinary `users` record, which is the path the app uses.
 * Superuser tokens skip API rules, so a suite that wants to prove a collection
 * still works for the app must use this instead. The record is created with a
 * superuser token because sign-up is closed by the lock migration.
 */
export async function loginAppUser(
  baseUrl,
  { email = TEST_APP_USER_EMAIL, password = TEST_APP_USER_PASSWORD } = {}
) {
  const admin = await loginSuperuser(baseUrl);

  await fetch(`${baseUrl}/api/collections/users/records`, {
    method: "POST",
    headers: { ...admin, "Content-Type": "application/json" },
    body: JSON.stringify({ email, password, passwordConfirm: password, verified: true }),
  });

  const login = await fetch(`${baseUrl}/api/collections/users/auth-with-password`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ identity: email, password }),
  });

  if (!login.ok) {
    throw new Error(`App user login failed with status ${login.status}`);
  }

  const payload = await login.json();
  const token = String(payload?.token || "");
  if (!token) {
    throw new Error("App user login returned no token.");
  }

  return { Authorization: token };
}
