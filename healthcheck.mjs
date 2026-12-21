// Run by the HEALTHCHECK of the image, with no curl: posts `{ __typename }` to the server and exits 0 when the response
// is 200 and holds `data.__typename`.
const port = process.env.PORT || 4000;
const headers = { 'content-type': 'application/json' };
if (process.env.API_KEY) headers.authorization = `Bearer ${process.env.API_KEY}`;

try {
  const response = await fetch(`http://127.0.0.1:${port}/graphql`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ query: '{ __typename }' }),
    signal: AbortSignal.timeout(5000),
  });
  const body = await response.json();
  process.exit(response.status === 200 && typeof body?.data?.__typename === 'string' ? 0 : 1);
} catch {
  process.exit(1);
}
