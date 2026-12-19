for (const [user, name] of [['admin', 'Local Admin'], ['member', 'Sample Member']]) {
  const response = await globalThis.fetch('http://127.0.0.1:9999/signup', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: user + '@example.invalid',
      password: globalThis.process.env.LOCAL_PASSWORD,
      data: { full_name: name },
    }),
  })
  if (!response.ok) throw new Error('Local signup failed with HTTP ' + response.status)
}
