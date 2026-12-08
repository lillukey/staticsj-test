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

function isRetryableScramjetError(error, seen = new Set()) {
  if (!error || (typeof error !== "object" && typeof error !== "string")) {
    return /error\\s+code\\s*[:=]?\\s*35|SSL connect error/i.test(String(error));
  }

  if (seen.has(error)) return false;
  seen.add(error);

  if (error.code === 35) return true;
  if (/error\\s+code\\s*[:=]?\\s*35|SSL connect error/i.test(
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
          hasTransientResponseError = /error\\s+code\\s*[:=]?\\s*35/i.test(responseText);
        } catch {
          // If the diagnostic body cannot be read, preserve the original response.
        }
      }

      if (!hasTransientResponseError || retries >= 3) {
        return response;
      }
    } catch (error) {
      if (!canRetry || !isRetryableScramjetError(error) || retries >= 3) {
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
