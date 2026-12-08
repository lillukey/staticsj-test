// Scramjet 2.x service worker, matching the official MercuryWorkshop demo.
// The Controller worker owns proxy routing; keep this handler intentionally small.
importScripts(
  "https://cdn.jsdelivr.net/npm/@mercuryworkshop/scramjet-controller@0.1.0/dist/controller.sw.js"
);

// Activate the migration worker immediately so an older Scramjet 1.x worker
// cannot continue controlling this page after the branch is deployed.
self.addEventListener("install", (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

const RETRYABLE_CURL_ERROR_CODES = new Set([28, 35, 52, 56]);
const RETRYABLE_SCRAMJET_ERROR_PATTERN =
  /error\s+code\s*[:=]?\s*(?:28|35|52|56)\b|timed\s+out|empty\s+reply|connection\s+reset|SSL connect error/i;

function isRetryableScramjetError(error, seen = new Set()) {
  if (!error || (typeof error !== "object" && typeof error !== "string")) {
    return RETRYABLE_SCRAMJET_ERROR_PATTERN.test(String(error));
  }

  if (typeof error === "string") {
    return RETRYABLE_SCRAMJET_ERROR_PATTERN.test(error);
  }

  if (seen.has(error)) return false;
  seen.add(error);

  if (RETRYABLE_CURL_ERROR_CODES.has(Number(error.code))) return true;
  if (RETRYABLE_SCRAMJET_ERROR_PATTERN.test(
    String(error.message || error)
  )) {
    return true;
  }

  return isRetryableScramjetError(error.cause, seen);
}

async function routeWithScramjetRetry(event) {
  const request = event.request;
  const method = request.method.toUpperCase();
  const canRetry =
    (method === "GET" || method === "HEAD") && !request.body;
  let retries = 0;

  while (true) {
    try {
      const response = await self.$scramjetController.route(event);
      let hasTransientResponseError = false;

      if (canRetry && response.status === 500) {
        try {
          const responseText = await response.clone().text();
          hasTransientResponseError = isRetryableScramjetError(responseText);
        } catch {
          // If the diagnostic body cannot be read, preserve the original response.
        }
      }

      if (!hasTransientResponseError || retries >= 2) {
        return response;
      }
    } catch (error) {
      if (!canRetry || !isRetryableScramjetError(error) || retries >= 2) {
        throw error;
      }
    }

    retries += 1;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

self.addEventListener("fetch", (event) => {
  if (self.$scramjetController?.shouldRoute(event)) {
    const request = event.request;
    const method = request.method.toUpperCase();
    const canRetry =
      (method === "GET" || method === "HEAD") && !request.body;

    event.respondWith(
      canRetry
        ? routeWithScramjetRetry(event)
        : self.$scramjetController.route(event)
    );
  }
});
