import { json } from '@/src/lib/http'
import { shownText } from '@/src/lib/shown-error'
import { contentQueries, contentMutations } from '@/src/services/content'
import { validateApiAuthWithSession } from '@/src/lib/api-auth'
import type { CategoryUpdate } from '@/src/lib/shared/types/database'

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

export async function GET(
    { params }: { request: Request; params: { id: string } }
) {
    const authResult = await validateApiAuthWithSession('content.read')
    if ('error' in authResult) {
        return authResult.error
    }

    if (!isUuid(params.id)) {
        return json(
            { success: false, error: 'Invalid category ID' },
            { status: 400 }
        )
    }

    try {
        // Fetch single category with relations
        const categories = await contentQueries.fetchCategories(undefined, true)
        const category = categories.find(c => c.id === params.id)

        if (!category) {
            return json(
                { success: false, error: 'Category not found' },
                { status: 404 }
            )
        }

        return json({ success: true, data: category })
    } catch (error) {
        console.error('Get category error:', error)
        return json(
            {
                success: false,
                error: shownText(error, 'Failed to fetch category')
            },
            { status: 500 }
        )
    }
}

export async function PUT(
    { request, params }: { request: Request; params: { id: string } }
) {
    const authResult = await validateApiAuthWithSession('content.write')
    if ('error' in authResult) {
        return authResult.error
    }

    if (!isUuid(params.id)) {
        return json(
            { success: false, error: 'Invalid category ID' },
            { status: 400 }
        )
    }

    const body = await parseJsonObject(request)
    if (!body) {
        return json(
            { success: false, error: 'Invalid JSON body' },
            { status: 400 }
        )
    }

    if (body.discipline_id !== undefined && !isUuid(body.discipline_id)) {
        return json(
            { success: false, error: 'Invalid discipline ID' },
            { status: 400 }
        )
    }

    try {
        // Prepare update data (only include provided fields)
        const updateData: CategoryUpdate = {}

        if (body.name !== undefined) updateData.name = body.name as CategoryUpdate['name']
        if (body.slug !== undefined) updateData.slug = body.slug as CategoryUpdate['slug']
        if (body.description !== undefined) updateData.description = body.description as CategoryUpdate['description']
        if (body.discipline_id !== undefined) updateData.discipline_id = body.discipline_id
        if (body.color !== undefined) updateData.color = body.color as CategoryUpdate['color']
        if (body.icon !== undefined) updateData.icon = body.icon as CategoryUpdate['icon']
        if (body.subscription_tier_required !== undefined) {
            updateData.subscription_tier_required = body.subscription_tier_required as CategoryUpdate['subscription_tier_required']
        }
        if (body.sort_order !== undefined) updateData.sort_order = body.sort_order as CategoryUpdate['sort_order']
        if (body.is_active !== undefined) updateData.is_active = body.is_active as CategoryUpdate['is_active']

        const category = await contentMutations.updateCategory(params.id, updateData)
        return json({ success: true, data: category })
    } catch (error) {
        console.error('Update category error:', error)
        return json(
            {
                success: false,
                error: shownText(error, 'Failed to update category')
            },
            { status: 500 }
        )
    }
}

export async function DELETE(
    { params }: { request: Request; params: { id: string } }
) {
    const authResult = await validateApiAuthWithSession('content.write')
    if ('error' in authResult) {
        return authResult.error
    }

    if (!isUuid(params.id)) {
        return json(
            { success: false, error: 'Invalid category ID' },
            { status: 400 }
        )
    }

    try {
        await contentMutations.deleteCategory(params.id)
        return json({ success: true, message: 'Category deleted successfully' })
    } catch (error) {
        console.error('Delete category error:', error)
        return json(
            {
                success: false,
                error: shownText(error, 'Failed to delete category')
            },
            { status: 500 }
        )
    }
}
