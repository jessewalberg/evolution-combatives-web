-- Restrict content-table management RLS policies to super_admin and content_admin
-- (blocking support_admin from mutating content via PostgREST) and allow authenticated
-- members to read answers to their own Q&A questions (PROD-3182).

DROP POLICY IF EXISTS "Admins can manage categories" ON public.categories;
CREATE POLICY "Admins can manage categories"
ON public.categories
FOR ALL
TO authenticated
USING (
    public.current_user_has_admin_role(ARRAY['super_admin', 'content_admin'])
)
WITH CHECK (
    public.current_user_has_admin_role(ARRAY['super_admin', 'content_admin'])
);

DROP POLICY IF EXISTS "Admins can manage disciplines" ON public.disciplines;
CREATE POLICY "Admins can manage disciplines"
ON public.disciplines
FOR ALL
TO authenticated
USING (
    public.current_user_has_admin_role(ARRAY['super_admin', 'content_admin'])
)
WITH CHECK (
    public.current_user_has_admin_role(ARRAY['super_admin', 'content_admin'])
);

DROP POLICY IF EXISTS "Admins can manage instructors" ON public.instructors;
CREATE POLICY "Admins can manage instructors"
ON public.instructors
FOR ALL
TO authenticated
USING (
    public.current_user_has_admin_role(ARRAY['super_admin', 'content_admin'])
)
WITH CHECK (
    public.current_user_has_admin_role(ARRAY['super_admin', 'content_admin'])
);

DROP POLICY IF EXISTS "Admins can manage videos" ON public.videos;
CREATE POLICY "Admins can manage videos"
ON public.videos
FOR ALL
TO authenticated
USING (
    public.current_user_has_admin_role(ARRAY['super_admin', 'content_admin'])
)
WITH CHECK (
    public.current_user_has_admin_role(ARRAY['super_admin', 'content_admin'])
);

DROP POLICY IF EXISTS "Users can view answers to own questions" ON public.answers;
CREATE POLICY "Users can view answers to own questions"
ON public.answers
FOR SELECT
TO authenticated
USING (
    EXISTS (
        SELECT 1
        FROM public.questions q
        WHERE q.id = answers.question_id
          AND q.user_id = auth.uid()
    )
);
