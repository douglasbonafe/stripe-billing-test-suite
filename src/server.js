import http from 'node:http';

// Minimal HTTP wrapper so tests exercise the real delivery path:
// raw body bytes plus the Stripe-Signature header.
export function createServer({ handler }) {
  return http.createServer(async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/webhooks/stripe') {
      res.writeHead(404).end();
      return;
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks).toString('utf8');
    const result = handler(raw, req.headers['stripe-signature']);
    res.writeHead(result.status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(result.body));
  });
}
