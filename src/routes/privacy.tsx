import { createFileRoute } from '@tanstack/react-router'
import { LegalPage } from '@/src/components/legal/LegalPage'
import { PRIVACY } from '@/src/lib/legal-text'

export const Route = createFileRoute('/privacy')({
    head: () => ({ meta: [{ title: 'Privacy Policy · Evolution Combatives' }] }),
    component: () => <LegalPage document={PRIVACY} />,
})
