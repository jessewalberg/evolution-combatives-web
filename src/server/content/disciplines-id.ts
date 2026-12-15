import { contentQueries, contentMutations } from '@/src/services/content'
import { validateApiAuthWithSession } from '@/src/lib/api-auth'
import { json } from '@/src/lib/http'
import { shownText } from '@/src/lib/shown-error'
import type { DisciplineUpdate } from '@/src/lib/shared/types/database'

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

export async function GET({ params }: { request: Request; params: { id: string } }) {
    const authResult = await validateApiAuthWithSession('content.read')
    if ('error' in authResult) {
        return authResult.error
    }

    const { id } = params
    if (!isUuid(id)) {
        return json(
            { success: false, error: 'Invalid discipline ID' },
            { status: 400 }
        )
    }

    try {
        // Fetch single discipline with relations
        const disciplines = await contentQueries.fetchDisciplines(true)
        const discipline = disciplines.find(d => d.id === id)

        if (!discipline) {
            return json(
                { success: false, error: 'Discipline not found' },
                { status: 404 }
            )
        }

        return json({ success: true, data: discipline })
    } catch (error) {
        console.error('Get discipline error:', error)
        return json(
            {
                success: false,
                error: shownText(error, 'Failed to fetch discipline')
            },
            { status: 500 }
        )
    }
}

export async function PUT({ request, params }: { request: Request; params: { id: string } }) {
    const authResult = await validateApiAuthWithSession('content.write')
    if ('error' in authResult) {
        return authResult.error
    }

    const { id } = params
    if (!isUuid(id)) {
        return json(
            { success: false, error: 'Invalid discipline ID' },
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

    try {
        // Prepare update data (only include provided fields)
        const updateData: DisciplineUpdate = {}

        if (body.name !== undefined) updateData.name = body.name as DisciplineUpdate['name']
        if (body.slug !== undefined) updateData.slug = body.slug as DisciplineUpdate['slug']
        if (body.description !== undefined) updateData.description = body.description as DisciplineUpdate['description']
        if (body.color !== undefined) updateData.color = body.color as DisciplineUpdate['color']
        if (body.icon !== undefined) updateData.icon = body.icon as DisciplineUpdate['icon']
        if (body.subscription_tier_required !== undefined) {
            updateData.subscription_tier_required = body.subscription_tier_required as DisciplineUpdate['subscription_tier_required']
        }
        if (body.sort_order !== undefined) updateData.sort_order = body.sort_order as DisciplineUpdate['sort_order']
        if (body.is_active !== undefined) updateData.is_active = body.is_active as DisciplineUpdate['is_active']

        const discipline = await contentMutations.updateDiscipline(id, updateData)
        return json({ success: true, data: discipline })
    } catch (error) {
        console.error('Update discipline error:', error)
        return json(
            {
                success: false,
                error: shownText(error, 'Failed to update discipline')
            },
            { status: 500 }
        )
    }
}

export async function DELETE({ params }: { request: Request; params: { id: string } }) {
    const authResult = await validateApiAuthWithSession('content.write')
    if ('error' in authResult) {
        return authResult.error
    }

    const { id } = params
    if (!isUuid(id)) {
        return json(
            { success: false, error: 'Invalid discipline ID' },
            { status: 400 }
        )
    }

    try {
        await contentMutations.deleteDiscipline(id)
        return json({ success: true })
    } catch (error) {
        console.error('Delete discipline error:', error)
        return json(
            {
                success: false,
                error: shownText(error, 'Failed to delete discipline')
            },
            { status: 500 }
        )
    }
}
