import { z } from 'zod'

// Set before constructing any form schema. Even Zod's caught Function() probe violates script-src.
z.config({ jitless: true })

export { z }
