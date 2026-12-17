/** The admin video edit form's validation schema; why it is not in the route file: ./login.ts. */

import { z } from './zod'

export const videoEditSchema = z.object({
    title: z.string().min(3, 'Title must be at least 3 characters long.').max(100, 'Title must be 100 characters or less.'),
    description: z.string().min(10, 'Description must be at least 10 characters long.').max(1000, 'Description must be 1000 characters or less.'),
    categoryId: z.string().uuid('Please select a valid category.'),
    // Absent means the admin has not chosen one: the save then leaves the stored tier alone.
    subscriptionTierRequired: z.enum(['none', 'tier1', 'tier2', 'tier3']).optional(),
    isPublished: z.boolean(),
    tags: z.string().optional(),
})

export type VideoEditFormValues = z.infer<typeof videoEditSchema>

/**
 * Maps a stored tier to the form's choice. Only an explicit `none` is Free; a missing or
 * unrecognised value stays unset (undefined) so it is never turned into Free by a save.
 */
export function normalizeVideoTier(raw: unknown): VideoEditFormValues['subscriptionTierRequired'] {
    if (raw === 'none') return 'none'
    if (raw === 'tier1' || raw === 'basic' || raw === 'beginner') return 'tier1'
    if (raw === 'tier2' || raw === 'intermediate') return 'tier2'
    if (raw === 'tier3' || raw === 'advanced') return 'tier3'
    return undefined
}
