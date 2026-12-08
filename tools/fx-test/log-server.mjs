import { createServer } from 'node:http';
import { appendFileSync } from 'node:fs';

const [, , port = '5322', file = 'fx-test.log'] = process.argv;
createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'content-type');
  if (req.method !== 'POST') return res.end();
  let body = '';
  req.on('data', (chunk) => { body += chunk; });
  req.on('end', () => {
    appendFileSync(file, `${body}\n`);
    res.end('ok');
  });
}).listen(Number(port), '0.0.0.0');
