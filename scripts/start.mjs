// Serves the one file for the Microsoft sign-in, which does not work from file:. Microsoft accepts "localhost" only by name.
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';

const page = new URL('../index.html', import.meta.url);
createServer((request, response) => {
  if (!['GET', 'HEAD'].includes(request.method) || request.url.split('?')[0] !== '/') return response.writeHead(404).end();
  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }).end(readFileSync(page));
})
  .on('error', (e) => {
    console.error(e.code === 'EADDRINUSE' ? 'Port 8317 ist belegt. Läuft Briefhafen schon?' : e.message);
    process.exit(1);
  })
  .listen(8317, '127.0.0.1', () => console.log('Briefhafen läuft unter http://localhost:8317/'));
