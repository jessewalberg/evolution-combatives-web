/**
 * The sign-in form's validation schema.
 *
 * Each page's form schema has its own module in this folder, imported only by that page's component, so it loads in
 * the page's own chunk. Declared in the route file, TanStack's code splitter keeps it in the route's always-loaded
 * part and the bundler cannot drop the unused `z.object(...)` call, which put zod in every page's entry chunk; one
 * module shared by several pages becomes a chunk of its own, one more request before the form works.
 */

import { z } from './zod'

export const loginSchema = z.object({
    email: z
        .string()
        .min(1, 'Email is required')
        .email('Please enter a valid email address')
        .transform(val => val.toLowerCase().trim()),
    password: z
        .string()
        .min(1, 'Password is required')
        .min(8, 'Password must be at least 8 characters'),
    rememberMe: z.boolean().optional().default(false)
})

export type LoginFormData = z.infer<typeof loginSchema>
