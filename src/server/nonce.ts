import { AsyncLocalStorage } from 'node:async_hooks'

// One value per request, including when several renders share a Worker isolate.
const nonces = new AsyncLocalStorage<string>()

export const currentNonce = () => nonces.getStore()
export const withNonce = <T>(nonce: string, render: () => T) => nonces.run(nonce, render)
