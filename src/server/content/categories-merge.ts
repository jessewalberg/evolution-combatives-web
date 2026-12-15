import { json } from '@/src/lib/http'
import { shownText } from '@/src/lib/shown-error'
import { contentMutations } from '@/src/services/content'
import { validateApiAuthWithSession } from '@/src/lib/api-auth'

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function isUuid(value: unknown): value is string {
    return typeof value === 'string' && UUID_PATTERN.test(value)
}

async function parseJsonObject(request: Request): Promise<Record<string, unknown> | null> {
    try {
        const parsed: unknown = await request.json()
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
            ? (parsed as Record<string, unknown>)
            : null
    } catch {
        return null
    }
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

    if (body.sourceIds.length === 0) {
        return json(
            { success: false, error: 'At least one source category is required' },
            { status: 400 }
        )
    }

    if (!isUuid(body.targetId) || !body.sourceIds.every(isUuid)) {
        return json(
            { success: false, error: 'Invalid category ID' },
            { status: 400 }
        )
    }

    // Check if target is not in source list
    if (body.sourceIds.includes(body.targetId)) {
        return json(
            { success: false, error: 'Target category cannot be in source list' },
            { status: 400 }
        )
    }

    try {
        await contentMutations.mergeCategories(body.targetId, body.sourceIds)
        return json({
            success: true,
            message: 'Categories merged successfully'
        })
    } catch (error) {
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
