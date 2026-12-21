// Forward Supabase paths to real GoTrue and PostgREST in the isolated network namespace.
import { createServer, request } from 'node:http'

createServer((req, res) => {
  const match = req.url.match(/^\/(auth|rest)\/v1(\/.*)$/)
  const upstream = request({
    hostname: '127.0.0.1',
    port: !match ? 3000 : match[1] === 'auth' ? 9999 : 3001,
    path: match ? match[2] : req.url,
    method: req.method,
    headers: req.headers,
  }, response => {
    res.writeHead(response.statusCode, response.headers)
    response.pipe(res)
  })
  upstream.on('error', () => res.writeHead(502).end())
  req.pipe(upstream)
}).listen(54321, '127.0.0.1')
