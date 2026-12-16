import { json } from '@/src/lib/http'
import { shownText } from '@/src/lib/shown-error'
import { contentQueries, contentMutations } from '@/src/services/content'
import { validateApiAuthWithSession } from '@/src/lib/api-auth'
import { isUuid, parseJsonObject, validateCategoryUpdate } from './update-validation'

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

    const validated = validateCategoryUpdate(body)
    if ('error' in validated) {
        return json(
            { success: false, error: validated.error },
            { status: 400 }
        )
    }

    try {
        const category = await contentMutations.updateCategory(params.id, validated.data)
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
