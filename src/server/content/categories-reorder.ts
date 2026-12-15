import { json } from '@/src/lib/http'
import { shownText } from '@/src/lib/shown-error'
import { contentMutations } from '@/src/services/content'
import { validateApiAuthWithSession } from '@/src/lib/api-auth'

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function isUuid(value: unknown): value is string {
    return typeof value === 'string' && UUID_PATTERN.test(value)
}

export async function parseJsonObject(request: Request): Promise<Record<string, unknown> | null> {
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
    if (!Array.isArray(body.reorderData)) {
        return json(
            { success: false, error: 'reorderData must be an array' },
            { status: 400 }
        )
    }

    // Validate each item in reorderData
    const reorderData: Array<{ id: string; sort_order: number }> = []
    for (const item of body.reorderData) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
            return json(
                { success: false, error: 'Each item must have id and sort_order' },
                { status: 400 }
            )
        }
        const entry = item as Record<string, unknown>
        if (!entry.id || typeof entry.sort_order !== 'number' || !Number.isFinite(entry.sort_order)) {
            return json(
                { success: false, error: 'Each item must have id and sort_order' },
                { status: 400 }
            )
        }
        if (!isUuid(entry.id)) {
            return json(
                { success: false, error: 'Invalid category ID' },
                { status: 400 }
            )
        }
        reorderData.push({ id: entry.id, sort_order: entry.sort_order })
    }

    try {
        await contentMutations.reorderContent('categories', reorderData)
        return json({
            success: true,
            message: 'Categories reordered successfully'
        })
    } catch (error) {
        console.error('Reorder categories error:', error)
        return json(
            {
                success: false,
                error: shownText(error, 'Failed to reorder categories')
            },
            { status: 500 }
        )
    }
}
