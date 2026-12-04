interface ForwardContext {
  request: Request;
  env: { ORIGIN?: { fetch(request: Request): Promise<Response> } };
}

export function forwardToWorker({ request, env }: ForwardContext): Response | Promise<Response> {
  if (typeof env.ORIGIN?.fetch !== 'function') {
    return Response.json({ error: { message: 'Origin service is not configured.' } }, {
      status: 503,
      headers: { 'cache-control': 'no-store' },
    });
  }
  // Keep the original URL, credentials and body. Returning the Response directly
  // preserves redirects, cookies and streaming without buffering or retrying.
  return env.ORIGIN.fetch(request);
}
