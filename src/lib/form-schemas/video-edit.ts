/** The admin video edit form's validation schema; why it is not in the route file: ./login.ts. */

import { z } from './zod'

export const videoEditSchema = z.object({
    title: z.string().min(3, 'Title must be at least 3 characters long.').max(100, 'Title must be 100 characters or less.'),
    description: z.string().min(10, 'Description must be at least 10 characters long.').max(1000, 'Description must be 1000 characters or less.'),
    categoryId: z.string().uuid('Please select a valid category.'),
    subscriptionTierRequired: z.enum(['none', 'tier1', 'tier2', 'tier3']),
    isPublished: z.boolean(),
    tags: z.string().optional(),
    customThumbnail: z.instanceof(File).optional(),
})

export type VideoEditFormValues = z.infer<typeof videoEditSchema>
