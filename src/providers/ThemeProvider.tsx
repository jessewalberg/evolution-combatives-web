/**
 * Evolution Combatives Theme Provider
 * Handles light/dark mode switching with system preference detection
 * 
 * @description Professional theme system for tactical training admin interface
 * @author Evolution Combatives
 */

'use client'

import React, { createContext, useContext, useEffect, useState } from 'react'

type Theme = 'light' | 'dark' | 'system'

interface ThemeContextType {
    theme: Theme
    resolvedTheme: 'light' | 'dark'
    setTheme: (theme: Theme) => void
    toggleTheme: () => void
}

const ThemeContext = createContext<ThemeContextType | undefined>(undefined)

// Rendered before the stylesheet and body. Only a fixed script is inserted, never a stored value.
export const initialThemeScript = `try {
    const saved = localStorage.getItem('evolution-combatives-theme')
    if (saved === 'light' || (saved === 'system' && !matchMedia('(prefers-color-scheme: dark)').matches)) {
        document.documentElement.classList.replace('dark', 'light')
        document.documentElement.dataset.theme = 'light'
    }
} catch {}`

interface ThemeProviderProps {
    children: React.ReactNode
    defaultTheme?: Theme
}

/** The saved theme, in the browser; the server has none. */
function savedTheme(): Theme | null {
    if (typeof window === 'undefined') return null
    try {
        const saved = localStorage.getItem('evolution-combatives-theme') as Theme
        return saved && ['light', 'dark', 'system'].includes(saved) ? saved : null
    } catch {
        return null
    }
}

function resolveTheme(theme: Theme): 'light' | 'dark' {
    if (theme !== 'system') return theme
    if (typeof window === 'undefined') return 'dark'
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

export function ThemeProvider({ children, defaultTheme = 'system' }: ThemeProviderProps) {
    const [theme, setTheme] = useState<Theme>(() => savedTheme() ?? defaultTheme)
    const [resolvedTheme, setResolvedTheme] = useState<'light' | 'dark'>(() => resolveTheme(theme))

    // Resolve theme based on system preference
    useEffect(() => {
        const updateResolvedTheme = () => {
            const resolved = resolveTheme(theme)

            setResolvedTheme(resolved)

            const root = document.documentElement
            root.classList.toggle('dark', resolved === 'dark')
            root.classList.toggle('light', resolved === 'light')
            root.dataset.theme = resolved
        }

        updateResolvedTheme()

        // Listen for system theme changes
        const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)')
        const handleChange = () => {
            if (theme === 'system') {
                updateResolvedTheme()
            }
        }

        mediaQuery.addEventListener('change', handleChange)
        return () => mediaQuery.removeEventListener('change', handleChange)
    }, [theme])

    const handleSetTheme = (newTheme: Theme) => {
        setTheme(newTheme)
        localStorage.setItem('evolution-combatives-theme', newTheme)
    }

    const toggleTheme = () => {
        const newTheme = resolvedTheme === 'dark' ? 'light' : 'dark'
        handleSetTheme(newTheme)
    }

    const value = {
        theme,
        resolvedTheme,
        setTheme: handleSetTheme,
        toggleTheme,
    }

    return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>
}

export function useTheme() {
    const context = useContext(ThemeContext)
    if (!context) {
        throw new Error('useTheme must be used within a ThemeProvider')
    }
    return context
}

// Safe theme toggle component that handles context gracefully
export function ThemeToggle({ className = '' }: { className?: string }) {
    const [mounted, setMounted] = useState(false)
    const context = useContext(ThemeContext)

    // Only access theme context after component is mounted
    useEffect(() => {
        setMounted(true)
    }, [])

    // Don't render anything until mounted to prevent hydration mismatch
    if (!mounted) {
        return (
            <div className="h-10 w-10 rounded-md border border-border bg-background animate-pulse" />
        )
    }

    // If context is not available, render fallback
    if (!context) {
        console.warn('ThemeToggle: Theme context not available, rendering fallback')
        return (
            <div className="h-10 w-10 rounded-md border border-border bg-background flex items-center justify-center">
                <svg
                    className="h-5 w-5 text-muted-foreground"
                    fill="none"
                    viewBox="0 0 24 24"
                    stroke="currentColor"
                    strokeWidth={2}
                >
                    <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        d="M20.354 15.354A9 9 0 018.646 3.646 9.003 9.003 0 0012 21a9.003 9.003 0 008.354-5.646z"
                    />
                </svg>
            </div>
        )
    }

    const { resolvedTheme, toggleTheme } = context

    return (
        <button
            onClick={toggleTheme}
            className={`
                relative inline-flex h-10 w-10 items-center justify-center rounded-md ${className}
                border border-border bg-background text-foreground 
                hover:bg-accent hover:text-accent-foreground
                focus:outline-none focus:ring-2 focus:ring-primary focus:ring-offset-2
                transition-colors duration-200
            `}
            aria-label={`Switch to ${resolvedTheme === 'dark' ? 'light' : 'dark'} mode`}
        >
            {resolvedTheme === 'dark' ? (
                // Sun icon for light mode
                <svg
                    className="h-5 w-5"
                    fill="none"
                    viewBox="0 0 24 24"
                    stroke="currentColor"
                    strokeWidth={2}
                >
                    <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        d="M12 3v1m0 16v1m9-9h-1M4 12H3m15.364 6.364l-.707-.707M6.343 6.343l-.707-.707m12.728 0l-.707.707M6.343 17.657l-.707.707M16 12a4 4 0 11-8 0 4 4 0 018 0z"
                    />
                </svg>
            ) : (
                // Moon icon for dark mode
                <svg
                    className="h-5 w-5"
                    fill="none"
                    viewBox="0 0 24 24"
                    stroke="currentColor"
                    strokeWidth={2}
                >
                    <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        d="M20.354 15.354A9 9 0 018.646 3.646 9.003 9.003 0 0012 21a9.003 9.003 0 008.354-5.646z"
                    />
                </svg>
            )}
        </button>
    )
}
