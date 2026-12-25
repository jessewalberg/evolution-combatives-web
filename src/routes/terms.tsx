import { createFileRoute } from '@tanstack/react-router'
import { LegalPage } from '@/src/components/legal/LegalPage'
import { TERMS } from '@/src/lib/legal-text'

export const Route = createFileRoute('/terms')({
    head: () => ({ meta: [{ title: 'Terms of Service · Evolution Combatives' }] }),
    component: () => <LegalPage document={TERMS} />,
})
