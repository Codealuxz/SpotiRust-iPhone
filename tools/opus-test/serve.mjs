import { createServer } from 'node:http';
import { readFile, appendFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';

const ROOT = new URL('.', import.meta.url).pathname;
const PORT = 8766;
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.webm': 'audio/webm', '.ogg': 'audio/ogg' };

createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  if (req.method === 'POST' && url.pathname === '/result') {
    let body = '';
    for await (const chunk of req) body += chunk;
    await appendFile(join(ROOT, 'results.log'), body + '\n');
    console.log(body);
    return res.writeHead(204).end();
  }
  const path = normalize(join(ROOT, url.pathname === '/' ? 'index.html' : url.pathname));
  if (!path.startsWith(ROOT)) return res.writeHead(403).end();
  try {
    const data = await readFile(path);
    res.writeHead(200, { 'Content-Type': TYPES[extname(path)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' }).end(data);
  } catch {
    res.writeHead(404).end();
  }
}).listen(PORT, '0.0.0.0', () => console.log(`http://127.0.0.1:${PORT}`));
