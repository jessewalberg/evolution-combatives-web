import text from './legal-text.json'

// Copy shared with the mobile app: sections and last-updated line match
// evolution-combatives-mobile src/screens/auth/legalDocuments.ts (PROD-3841).
// Title and subtitle are web page headings only.

export interface LegalDocument {
    title: string
    subtitle: string
    sections: ReadonlyArray<{
        title: string
        blocks: ReadonlyArray<{ p: string }>
    }>
    updated: string
}

export const TERMS: LegalDocument = text.terms
export const PRIVACY: LegalDocument = text.privacy
