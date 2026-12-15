import { isVideoUuid } from '@/src/server/content/videos'
import { json } from '@/src/lib/http'
import { shownText } from '@/src/lib/shown-error'
import { contentQueries } from '@/src/services/content'
import { validateApiAuthWithSession } from '@/src/lib/api-auth'

export async function GET({ params }: { request: Request; params: { id: string } }) {
    const authResult = await validateApiAuthWithSession('content.read')
    if ('error' in authResult) {
        return authResult.error
    }

    try {
        const videoId = params.id

        if (!isVideoUuid(videoId)) {
            return json(
                { success: false, error: 'Invalid video ID' },
                { status: 400 }
            )
        }

        // The id from the path is a request value; the row's own id is logged once it is found.
        console.log('Fetching video by ID')
        const video = await contentQueries.fetchVideoById(videoId)

        if (!video) {
            return json(
                { success: false, error: 'Video not found' },
                { status: 404 }
            )
        }

        console.log('Video fetch result:', video.id)
        return json({ success: true, data: video })
    } catch (error) {
        console.error('Video by ID GET API error:', error)
        return json(
            {
                success: false,
                error: shownText(error, 'Unknown error')
            },
            { status: 500 }
        )
    }
}
