/** The forgot-password form's validation schema; why it is not in the route file: ./login.ts. */

import { z } from './zod'

export const forgotPasswordSchema = z.object({
    email: z
        .string()
        .min(1, 'Email is required')
        .email('Please enter a valid email address')
        .transform(val => val.toLowerCase().trim())
})

export type ForgotPasswordFormData = z.infer<typeof forgotPasswordSchema>
