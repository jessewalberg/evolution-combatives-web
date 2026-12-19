import { parseJsonObject } from '@/src/server/content/categories-reorder'
import { isValidTier } from '@/src/server/content/update-validation'
import { isVideoUuid } from '@/src/server/content/videos'
import { isPlainObject } from '@/src/services/content'
import { json } from '@/src/lib/http';
import { shownText } from '@/src/lib/shown-error';
import { createAdminClient } from '@/src/lib/supabase';
import { handleSupabaseError } from '@/src/lib/shared/utils/supabase-errors';
import { hasPermission, validateApiAuthWithSession } from '@/src/lib/api-auth';
import {
    VIDEO_ALLOWED_CREATE_FIELDS,
    VIDEO_ALLOWED_UPDATE_FIELDS,
    VIDEO_ALLOWED_BULK_STATUS_FIELDS,
    filterAllowedFields,
} from '@/src/lib/video-field-allowlists';

type BatchStats = { success: boolean; processed: number; failed: number; failedIds: string[]; errors: string[] }
const failBatchRow = (r: BatchStats, id: string, msg: string) => { r.failed++; r.failedIds.push(id); r.errors.push(`Video ${id}: ${msg}`) }
const finishBatch = (r: BatchStats, fb: string) => { r.success = r.failed === 0 && r.processed > 0; return json(r.success ? { success: true, data: r } : { success: false, error: r.errors[0] || fb, data: r }, { status: r.processed === 0 && r.failed > 0 ? 422 : r.failed > 0 ? 207 : 200 }) }

function asFields(value: unknown): Record<string, unknown> {
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function videoUpdateFields(updates: unknown) {
    if (!isPlainObject(updates)) return json({ success: false, error: 'Invalid updates payload' }, { status: 400 })
    const fields = filterAllowedFields(asFields(updates), VIDEO_ALLOWED_UPDATE_FIELDS)
    if (Object.hasOwn(fields, 'tier_required') && !isValidTier(fields.tier_required)) {
        return json({ success: false, error: 'Invalid subscription tier' }, { status: 400 })
    }
    return fields
}

export async function POST({ request }: { request: Request }) {
    try {
        const authResult = await validateApiAuthWithSession('content.read')

        if ('error' in authResult) {
            return authResult.error
        }

        const data = await parseJsonObject(request)
        if (!data) return json({ success: false, error: 'Invalid JSON body' }, { status: 400 })
        const action = typeof data.action === 'string' ? data.action : ''
        const perm = action === 'deleteVideo' || action === 'bulkDeleteVideos' ? 'content.delete' : action === 'fetchContentStats' || action === 'getVideoAnalytics' ? 'content.read' : 'content.write'
        if (!hasPermission(authResult.user.role, perm)) return json({ success: false, error: 'Insufficient permissions' }, { status: 403 })

        if (['updateVideo', 'deleteVideo', 'getVideoAnalytics'].includes(action) && !isVideoUuid(data.videoId)) {
            return json({ success: false, error: 'Invalid video ID' }, { status: 400 })
        }
        const videoIds = Array.isArray(data.videoIds) && data.videoIds.every(isVideoUuid) ? data.videoIds : []
        if (['bulkUpdateVideoStatus', 'bulkDeleteVideos'].includes(action) && !videoIds.length) {
            return json({ success: false, error: 'Expected a non-empty list of video UUIDs' }, { status: 400 })
        }

        const supabase = createAdminClient()

        const actions = {
            async fetchContentStats() {
                const [
                    disciplinesResult,
                    categoriesResult,
                    videosResult,
                    publishedResult,
                    processingResult
                ] = await Promise.all([
                    supabase.from('disciplines').select('id', { count: 'exact', head: true }),
                    supabase.from('categories').select('id', { count: 'exact', head: true }),
                    supabase.from('videos').select('id', { count: 'exact', head: true }),
                    supabase.from('videos').select('id', { count: 'exact', head: true }).eq('is_published', true),
                    supabase.from('videos').select('id', { count: 'exact', head: true }).eq('processing_status', 'processing')
                ])

                // A failed count is an error, not a library of zero videos.
                const firstErr = [disciplinesResult, categoriesResult, videosResult, publishedResult, processingResult].find((r) => r.error)?.error
                if (firstErr) throw handleSupabaseError(firstErr)

                const stats = {
                    totalDisciplines: disciplinesResult.count || 0,
                    totalCategories: categoriesResult.count || 0,
                    totalVideos: videosResult.count || 0,
                    publishedVideos: publishedResult.count || 0,
                    processingVideos: processingResult.count || 0,
                    totalViewTime: 0,
                    averageRating: 0
                }

                return json({ success: true, data: stats })
            },
            async createVideo() {
                if (!isPlainObject(data.videoData)) return json({ success: false, error: 'Invalid videoData payload' }, { status: 400 })
                const filteredCreateData = filterAllowedFields(asFields(data.videoData), VIDEO_ALLOWED_CREATE_FIELDS)
                if (filteredCreateData.is_published === true && filteredCreateData.processing_status !== 'ready') {
                    return json({ success: false, error: 'Cannot publish a video until processing is ready' }, { status: 400 })
                }
                const { data: newVideo, error: createError } = await supabase
                    .from('videos')
                    .insert({
                        ...filteredCreateData,
                        created_at: new Date().toISOString(),
                        updated_at: new Date().toISOString()
                    })
                    .select()
                    .single()

                if (createError) {
                    throw handleSupabaseError(createError)
                }

                return json({ success: true, data: newVideo })
            },
            async updateVideo() {
                const filteredUpdateData = videoUpdateFields(data.updates)
                if (filteredUpdateData instanceof Response) return filteredUpdateData
                if (filteredUpdateData.is_published === true) {
                    const { data: cur, error: curErr } = await supabase.from('videos').select('processing_status').eq('id', data.videoId).single()
                    if (curErr) throw handleSupabaseError(curErr)
                    if (cur.processing_status !== 'ready') return json({ success: false, error: 'Cannot publish a video until processing is ready' }, { status: 400 })
                }
                const { data: updatedVideo, error: updateError } = await supabase
                    .from('videos')
                    .update({
                        ...filteredUpdateData,
                        updated_at: new Date().toISOString()
                    })
                    .eq('id', data.videoId)
                    .select()
                    .single()

                if (updateError) {
                    throw handleSupabaseError(updateError)
                }

                return json({ success: true, data: updatedVideo })
            },
            async deleteVideo() {
                const { error: videoError } = await supabase
                    .from('videos')
                    .delete()
                    .eq('id', data.videoId)

                if (videoError) {
                    throw handleSupabaseError(videoError)
                }

                return json({ success: true })
            },
            async bulkUpdateVideoStatus() {
                const results = {
                    success: false,
                    processed: 0,
                    failed: 0,
                    failedIds: [] as string[],
                    errors: [] as string[]
                }

                const filteredBulkUpdateData = filterAllowedFields(
                    asFields(data.updates),
                    VIDEO_ALLOWED_BULK_STATUS_FIELDS
                )
                if (!Object.keys(filteredBulkUpdateData).length) return json({ success: false, error: 'No valid update fields provided' }, { status: 400 })

                const publish = filteredBulkUpdateData.is_published === true
                const status = filteredBulkUpdateData.processing_status
                // Bound the PostgREST URL and check readiness in the write itself.
                const batchSize = publish || status === 'ready' ? 50 : 1
                for (let start = 0; start < videoIds.length; start += batchSize) {
                    const ids: string[] = videoIds.slice(start, start + batchSize)
                    if (publish && status !== undefined && status !== 'ready') {
                        ids.forEach(id => failBatchRow(results, id, 'Cannot publish video until processing is ready'))
                        continue
                    }
                    try {
                        let query = supabase.from('videos').update({ ...filteredBulkUpdateData, updated_at: new Date().toISOString() }).in('id', ids)
                        if (publish && status === undefined) query = query.eq('processing_status', 'ready')
                        const { data: rows, error } = await query.select('id')
                        if (error) throw handleSupabaseError(error)
                        const updated = new Set(rows.map(row => row.id.toLowerCase()))
                        for (const id of ids) {
                            if (updated.has(id.toLowerCase())) results.processed++
                            else failBatchRow(results, id, publish ? 'Video missing or not ready' : 'Video not found')
                        }
                    } catch (error) {
                        ids.forEach(id => failBatchRow(results, id, shownText(error, 'Unknown error')))
                    }
                }
                return finishBatch(results, 'Bulk update failed')
            },
            async bulkDeleteVideos() {
                const deleteResults = {
                    success: false,
                    processed: 0,
                    failed: 0,
                    failedIds: [] as string[],
                    errors: [] as string[]
                }

                for (const videoId of videoIds) {
                    try {
                        // Delete video
                        const { error } = await supabase
                            .from('videos')
                            .delete()
                            .eq('id', videoId)

                        if (error) {
                            deleteResults.failed++
                            deleteResults.failedIds.push(videoId)
                            deleteResults.errors.push(`Video ${videoId}: ${handleSupabaseError(error).message}`)
                        } else {
                            deleteResults.processed++
                        }
                    } catch (error) {
                        deleteResults.failed++
                        deleteResults.failedIds.push(videoId)
                        deleteResults.errors.push(`Video ${videoId}: ${shownText(error, 'Unknown error')}`)
                    }
                }
                return finishBatch(deleteResults, 'Bulk delete failed')
            },
            async getVideoAnalytics() {
                const { data: video, error: fetchVideoError } = await supabase
                    .from('videos')
                    .select(`
                        id,
                        title,
                        view_count,
                        user_progress(
                            progress_percentage,
                            completed,
                            user_id
                        )
                    `)
                    .eq('id', data.videoId)
                    .single()

                if (fetchVideoError) {
                    throw handleSupabaseError(fetchVideoError)
                }

                const progress = video.user_progress || []
                const completedViews = progress.filter(p => p.completed).length
                const totalViews = progress.length
                const completionRate = totalViews > 0 ? (completedViews / totalViews) * 100 : 0

                const averageProgress = progress.length > 0
                    ? progress.reduce((sum, p) => sum + p.progress_percentage, 0) / progress.length
                    : 0

                const subscriberTierBreakdown = {
                    none: Math.floor(totalViews * 0.1),
                    tier1: Math.floor(totalViews * 0.3),
                    tier2: Math.floor(totalViews * 0.4),
                    tier3: Math.floor(totalViews * 0.2)
                }

                const monthlyViews = [
                    { month: '2024-01', views: Math.floor(totalViews * 0.1) },
                    { month: '2024-02', views: Math.floor(totalViews * 0.15) },
                    { month: '2024-03', views: Math.floor(totalViews * 0.25) },
                    { month: '2024-04', views: Math.floor(totalViews * 0.5) }
                ]

                const analytics = {
                    videoId: video.id,
                    title: video.title,
                    viewCount: video.view_count,
                    completionRate,
                    averageWatchTime: averageProgress,
                    subscriberTierBreakdown,
                    monthlyViews
                }

                return json({ success: true, data: analytics })
            }
        }
        if (!Object.hasOwn(actions, action)) return json({ success: false, error: 'Invalid action' }, { status: 400 })
        return await actions[action as keyof typeof actions]()
    } catch (error) {
        console.error('Admin Content API error:', error)
        return json(
            {
                success: false,
                error: shownText(error, 'Unknown error')
            },
            { status: 500 }
        )
    }
}
