import { parseJsonObject } from './categories-reorder'
import { json } from '@/src/lib/http'
import { shownText } from '@/src/lib/shown-error'
import { contentMutations, ContentValidationError, normalizeCategoryMerge } from '@/src/services/content'
import { validateApiAuthWithSession } from '@/src/lib/api-auth'

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function isUuid(value: unknown): value is string {
    return typeof value === 'string' && UUID_PATTERN.test(value.trim())
}

export async function POST({ request }: { request: Request }) {
    const authResult = await validateApiAuthWithSession('content.write')
    if ('error' in authResult) {
        return authResult.error
    }

    const body = await parseJsonObject(request)
    if (!body) {
        return json(
            { success: false, error: 'Invalid JSON body' },
            { status: 400 }
        )
    }

    // Validate request body
    if (!body.targetId || !Array.isArray(body.sourceIds)) {
        return json(
            { success: false, error: 'targetId and sourceIds are required' },
            { status: 400 }
        )
    }

    if (!isUuid(body.targetId) || !body.sourceIds.every(isUuid)) {
        return json(
            { success: false, error: 'Invalid category ID' },
            { status: 400 }
        )
    }

    try {
        const { targetId, sourceIds } = normalizeCategoryMerge(body.targetId, body.sourceIds)
        await contentMutations.mergeCategories(targetId, sourceIds)
        return json({
            success: true,
            message: 'Categories merged successfully'
        })
    } catch (error) {
        if (error instanceof ContentValidationError) {
            return json({ success: false, error: shownText(error, 'Invalid category merge') }, { status: 400 })
        }
        console.error('Merge categories error:', error)
        return json(
            {
                success: false,
                error: shownText(error, 'Failed to merge categories')
            },
            { status: 500 }
        )
    }
}
