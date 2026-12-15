import { contentQueries, contentMutations } from '@/src/services/content'
import { validateApiAuthWithSession } from '@/src/lib/api-auth'
import { json } from '@/src/lib/http'
import { shownText } from '@/src/lib/shown-error'
import type { DisciplineInsert } from '@/src/lib/shared/types/database'

const VALID_TIERS = new Set<DisciplineInsert['subscription_tier_required']>(['none', 'tier1', 'tier2', 'tier3'])

function isValidTier(value: unknown): value is DisciplineInsert['subscription_tier_required'] {
    return typeof value === 'string' && VALID_TIERS.has(value as DisciplineInsert['subscription_tier_required'])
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

export async function GET() {
    const authResult = await validateApiAuthWithSession('content.read')
    if ('error' in authResult) {
        return authResult.error
    }

    try {
        const disciplines = await contentQueries.fetchDisciplines(true) // Include categories for counts
        return json({ success: true, data: disciplines })
    } catch (error) {
        console.error('Disciplines API error:', error)
        return json(
            {
                success: false,
                error: shownText(error, 'Unknown error')
            },
            { status: 500 }
        )
    }
}

export async function POST({ request }: { request: Request }) {
    const authResult = await validateApiAuthWithSession('content.write')
    if ('error' in authResult) {
        return authResult.error
    }

    const body = await parseJsonObject(request)
    if (!body) {
        return json({ success: false, error: 'Invalid JSON body' }, { status: 400 })
    }

    // Validate required fields
    const requiredFields = ['name', 'slug'] as const
    for (const field of requiredFields) {
        const value = body[field]
        if (typeof value !== 'string' || !value.trim()) {
            return json(
                { success: false, error: `Missing required field: ${field}` },
                { status: 400 }
            )
        }
    }

    const tier = body.subscription_tier_required === undefined ? 'none' : body.subscription_tier_required
    if (!isValidTier(tier)) {
        return json(
            { success: false, error: 'Invalid subscription tier' },
            { status: 400 }
        )
    }

    try {
        // Prepare discipline data
        const disciplineData: DisciplineInsert = {
            name: body.name as string,
            slug: body.slug as string,
            description: typeof body.description === 'string' && body.description ? body.description : null,
            color: typeof body.color === 'string' && body.color ? body.color : '#3B82F6',
            icon: typeof body.icon === 'string' && body.icon ? body.icon : null,
            subscription_tier_required: tier,
            sort_order: typeof body.sort_order === 'number' && Number.isFinite(body.sort_order) ? body.sort_order : 1,
            is_active: typeof body.is_active === 'boolean' ? body.is_active : true
        }

        const discipline = await contentMutations.createDiscipline(disciplineData)
        return json({ success: true, data: discipline }, { status: 201 })
    } catch (error) {
        console.error('Create discipline error:', error)
        return json(
            {
                success: false,
                error: shownText(error, 'Failed to create discipline')
            },
            { status: 500 }
        )
    }
}
