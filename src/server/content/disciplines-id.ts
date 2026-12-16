import { contentQueries, contentMutations } from '@/src/services/content'
import { validateApiAuthWithSession } from '@/src/lib/api-auth'
import { json } from '@/src/lib/http'
import { shownText } from '@/src/lib/shown-error'
import { isUuid, parseJsonObject, validateDisciplineUpdate } from './update-validation'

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

    const validated = validateDisciplineUpdate(body)
    if ('error' in validated) {
        return json(
            { success: false, error: validated.error },
            { status: 400 }
        )
    }

    try {
        const discipline = await contentMutations.updateDiscipline(id, validated.data)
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
