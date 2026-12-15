import { json } from '@/src/lib/http'
import { shownText } from '@/src/lib/shown-error'
import { contentQueries, contentMutations } from '@/src/services/content'
import { validateApiAuthWithSession } from '@/src/lib/api-auth'
import type { CategoryInsert } from '@/src/lib/shared/types/database'

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const VALID_TIERS = new Set<CategoryInsert['subscription_tier_required']>(['none', 'tier1', 'tier2', 'tier3'])

function isUuid(value: unknown): value is string {
    return typeof value === 'string' && UUID_PATTERN.test(value)
}

function isValidTier(value: unknown): value is CategoryInsert['subscription_tier_required'] {
    return typeof value === 'string' && VALID_TIERS.has(value as CategoryInsert['subscription_tier_required'])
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
        const categories = await contentQueries.fetchCategories(undefined, true) // Include videos for stats
        return json({ success: true, data: categories })
    } catch (error) {
        console.error('Categories API error:', error)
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
    const requiredFields = ['name', 'slug', 'discipline_id'] as const
    for (const field of requiredFields) {
        const value = body[field]
        if (typeof value !== 'string' || !value.trim()) {
            return json(
                { success: false, error: `Missing required field: ${field}` },
                { status: 400 }
            )
        }
    }

    if (!isUuid(body.discipline_id)) {
        return json(
            { success: false, error: 'Invalid discipline ID' },
            { status: 400 }
        )
    }

    const tier = body.subscription_tier_required === undefined ? 'none' : body.subscription_tier_required
    if (!isValidTier(tier)) {
        return json(
            { success: false, error: 'Invalid subscription tier' },
            { status: 400 }
        )
    }

    try {
        // Prepare category data
        const categoryData: CategoryInsert = {
            name: body.name as string,
            slug: body.slug as string,
            description: typeof body.description === 'string' && body.description ? body.description : null,
            discipline_id: body.discipline_id,
            color: typeof body.color === 'string' && body.color ? body.color : '#6B7280',
            icon: typeof body.icon === 'string' && body.icon ? body.icon : null,
            subscription_tier_required: tier,
            sort_order: typeof body.sort_order === 'number' && Number.isFinite(body.sort_order) ? body.sort_order : 1,
            is_active: typeof body.is_active === 'boolean' ? body.is_active : true
        }

        const category = await contentMutations.createCategory(categoryData)
        return json({ success: true, data: category }, { status: 201 })
    } catch (error) {
        console.error('Create category error:', error)
        return json(
            {
                success: false,
                error: shownText(error, 'Failed to create category')
            },
            { status: 500 }
        )
    }
}
