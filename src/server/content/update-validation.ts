import type { CategoryUpdate, DisciplineUpdate } from '@/src/lib/shared/types/database'

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const VALID_TIERS = new Set<DisciplineUpdate['subscription_tier_required']>(['none', 'tier1', 'tier2', 'tier3'])

export function isUuid(value: unknown): value is string {
    return typeof value === 'string' && UUID_PATTERN.test(value)
}

export async function parseJsonObject(request: Request): Promise<Record<string, unknown> | null> {
    try {
        const parsed: unknown = await request.json()
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null
    } catch {
        return null
    }
}

export function isValidTier(value: unknown): value is NonNullable<DisciplineUpdate['subscription_tier_required']> {
    return typeof value === 'string' && VALID_TIERS.has(value as DisciplineUpdate['subscription_tier_required'])
}

function assignTextFields(body: Record<string, unknown>, out: DisciplineUpdate): string | null {
    for (const field of ['name', 'slug'] as const) {
        const value = body[field]
        if (value === undefined) continue
        if (typeof value !== 'string' || !value.trim()) return `Invalid ${field}`
        out[field] = value.trim()
    }
    for (const field of ['description', 'color', 'icon'] as const) {
        const value = body[field]
        if (value === undefined) continue
        if (typeof value !== 'string' && value !== null) return `Invalid ${field}`
        if (field === 'color') out.color = value as DisciplineUpdate['color']
        else out[field] = value
    }
    return null
}

function assignScalarFields(body: Record<string, unknown>, out: DisciplineUpdate): string | null {
    if (body.subscription_tier_required !== undefined) {
        if (!isValidTier(body.subscription_tier_required)) return 'Invalid subscription tier'
        out.subscription_tier_required = body.subscription_tier_required
    }
    if (body.sort_order !== undefined) {
        if (typeof body.sort_order !== 'number' || !Number.isFinite(body.sort_order)) return 'Invalid sort order'
        out.sort_order = body.sort_order
    }
    if (body.is_active !== undefined) {
        if (typeof body.is_active !== 'boolean') return 'Invalid is_active value'
        out.is_active = body.is_active
    }
    return null
}

function finalizeUpdate<T extends DisciplineUpdate>(body: Record<string, unknown>, out: T): { data: T } | { error: string } {
    const error = assignTextFields(body, out) ?? assignScalarFields(body, out)
    if (error) return { error }
    return Object.keys(out).length === 0 ? { error: 'No valid fields provided for update' } : { data: out }
}

export function validateDisciplineUpdate(body: Record<string, unknown>): { data: DisciplineUpdate } | { error: string } {
    return finalizeUpdate(body, {})
}

export function validateCategoryUpdate(body: Record<string, unknown>): { data: CategoryUpdate } | { error: string } {
    const out: CategoryUpdate = {}
    if (body.discipline_id !== undefined) {
        if (!isUuid(body.discipline_id)) return { error: 'Invalid discipline ID' }
        out.discipline_id = body.discipline_id
    }
    return finalizeUpdate(body, out)
}
