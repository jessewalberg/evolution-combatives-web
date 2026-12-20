/**
 * Evolution Combatives Admin Dashboard Layout
 * Professional layout for tactical training admin interface
 * Designed for law enforcement, military, and martial arts administration
 * 
 * @description Complete admin layout with sidebar, header, and responsive behavior
 * @author Evolution Combatives
 */

'use client'

import * as React from 'react'
import Link from '@/src/components/compat/link'
import { CloseButton, Disclosure, DisclosureButton, DisclosurePanel } from '@headlessui/react'
import { useLocation } from '@tanstack/react-router'
import { cva } from 'class-variance-authority'
import { cn } from '../../lib/utils'
import ROUTES from '../../lib/routes'
import { Button, buttonVariants } from '../ui/button'
import { Input } from '../ui/input'
import { Badge } from '../ui/badge'
import { CopyrightYear } from '../ui/copyright-year'
import { ThemeToggle } from '../../providers/ThemeProvider'
import {
    UserActionsDropdown,
    DropdownMenu,
    DropdownMenuTrigger,
    DropdownMenuContent,
    DropdownMenuItem
} from '../ui/dropdown'
import {
    Bars3Icon,
    XMarkIcon,
    HomeIcon,
    PlayIcon,
    UsersIcon,
    ChartBarIcon,
    ChatBubbleLeftRightIcon,
    MagnifyingGlassIcon,
    BellIcon,
    ChevronRightIcon,
    DocumentTextIcon,
    VideoCameraIcon,
    UserGroupIcon,
    ShieldCheckIcon,
    ServerIcon,
    WifiIcon,
} from '@heroicons/react/24/outline'
import { PlusIcon } from 'lucide-react'

/**
 * Admin user roles for navigation visibility
 */
type AdminRole = 'super_admin' | 'content_admin' | 'support_admin'

/**
 * Navigation item interface
 */
interface NavItem {
    name: string
    href: string
    icon: React.ComponentType<{ className?: string }>
    badge?: number
    roles: AdminRole[]
    children?: NavItem[]
    disabled?: boolean
    comingSoon?: boolean
}

/**
 * Navigation configuration
 */
const contentRoles: AdminRole[] = ['super_admin', 'content_admin']
const userRoles: AdminRole[] = ['super_admin', 'support_admin']
const navigation: NavItem[] = [
    {
        name: 'Dashboard',
        href: ROUTES.DASHBOARD.HOME,
        icon: HomeIcon,
        roles: ['super_admin', 'content_admin', 'support_admin'],
    },
    {
        name: 'Content',
        href: ROUTES.DASHBOARD.CONTENT.VIDEOS,
        icon: PlayIcon,
        roles: contentRoles,
        children: [
            {
                name: 'Videos',
                href: ROUTES.DASHBOARD.CONTENT.VIDEOS,
                icon: VideoCameraIcon,
                roles: ['super_admin', 'content_admin'],
            },
            {
                name: 'Categories',
                href: ROUTES.DASHBOARD.CONTENT.CATEGORIES,
                icon: DocumentTextIcon,
                roles: ['super_admin', 'content_admin'],
            },
            {
                name: 'Disciplines',
                href: ROUTES.DASHBOARD.CONTENT.DISCIPLINES,
                icon: DocumentTextIcon,
                roles: ['super_admin', 'content_admin'],
            },
        ],
    },
    {
        name: 'Users',
        href: ROUTES.USERS.LIST,
        icon: UsersIcon,
        roles: userRoles,
    },
    {
        name: 'Analytics',
        href: ROUTES.ANALYTICS.HOME,
        icon: ChartBarIcon,
        roles: ['super_admin', 'content_admin'],
        disabled: true,
        comingSoon: true,
    },
    {
        name: 'Q&A',
        href: ROUTES.QA.LIST,
        icon: ChatBubbleLeftRightIcon,
        badge: 5, // Example notification count
        roles: ['super_admin', 'support_admin'],
        disabled: true,
        comingSoon: true,
    },
]

/**
 * Breadcrumb item interface
 */
interface BreadcrumbItem {
    name: string
    href?: string
}

/**
 * System status interface
 */
interface SystemStatus {
    database: 'online' | 'offline' | 'warning'
    api: 'online' | 'offline' | 'warning'
    cdn: 'online' | 'offline' | 'warning'
}

/**
 * Admin layout props
 */
interface AdminLayoutProps {
    children: React.ReactNode
    userRole: AdminRole
    user: {
        name: string
        email: string
        role: string
        avatar?: string
    }
    breadcrumbs?: BreadcrumbItem[]
    systemStatus?: SystemStatus
    notificationCount?: number
    onSearch?: (query: string) => void
    onUserAction?: (action: string) => void
}

const FOCUSABLE_SELECTOR = [
    'a[href]',
    'button:not([disabled])',
    'input:not([disabled])',
    'select:not([disabled])',
    'textarea:not([disabled])',
    '[tabindex]:not([tabindex="-1"])',
].join(', ')

function getVisibleFocusableElements(container: HTMLElement): HTMLElement[] {
    return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter((el) => {
        const style = window.getComputedStyle(el)
        return style.display !== 'none' && style.visibility !== 'hidden' && el.getClientRects().length > 0
    })
}

function useMobileDrawerFocus(
    isMobileDrawerOpen: boolean,
    isDesktop: boolean,
    drawerRef: React.RefObject<HTMLDivElement | null>,
    triggerRef: React.RefObject<HTMLButtonElement | null>,
    onClose: () => void,
) {
    const wasOpenRef = React.useRef(false)

    React.useEffect(() => {
        if (isMobileDrawerOpen) {
            wasOpenRef.current = true
            const drawer = drawerRef.current
            if (!drawer) return

            const focusables = getVisibleFocusableElements(drawer)
            ;(focusables[0] ?? drawer).focus()

            const handleKeyDown = (event: KeyboardEvent) => {
                if (event.key === 'Escape') {
                    event.preventDefault()
                    onClose()
                    return
                }
                if (event.key !== 'Tab') return
                const items = getVisibleFocusableElements(drawer)
                if (items.length === 0) {
                    event.preventDefault()
                    return
                }
                const first = items[0]
                const last = items[items.length - 1]
                const active = document.activeElement
                if (event.shiftKey) {
                    if (!drawer.contains(active) || active === first) {
                        event.preventDefault()
                        last.focus()
                    }
                    return
                }
                if (!drawer.contains(active) || active === last) {
                    event.preventDefault()
                    first.focus()
                }
            }

            document.addEventListener('keydown', handleKeyDown)
            return () => document.removeEventListener('keydown', handleKeyDown)
        }

        if (wasOpenRef.current) {
            wasOpenRef.current = false
            if (!isDesktop) {
                triggerRef.current?.focus()
            }
        }
    }, [isMobileDrawerOpen, isDesktop, drawerRef, triggerRef, onClose])
}

/**
 * Sidebar variants
 */
const sidebarVariants = cva(
    [
        'fixed inset-y-0 left-0 z-50',
        'flex flex-col bg-slate-900 dark:bg-slate-950 border-r border-slate-700 dark:border-slate-800',
        'transition-[transform,width] duration-300 ease-in-out',
    ],
    {
        variants: {
            state: {
                expanded: 'w-64 translate-x-0 visible pointer-events-auto',
                collapsed: 'w-16 translate-x-0 visible pointer-events-auto',
                hidden: '-translate-x-full invisible pointer-events-none lg:translate-x-0 lg:visible lg:pointer-events-auto w-64',
            },
        },
        defaultVariants: {
            state: 'expanded',
        },
    }
)

/**
 * Main content variants
 */
const contentVariants = cva('flex-1 flex flex-col min-h-screen bg-background transition-all duration-300', {
    variants: {
        sidebarState: {
            expanded: 'pl-0 lg:pl-64',
            collapsed: 'pl-0 lg:pl-16',
            hidden: 'pl-0',
        },
    },
    defaultVariants: {
        sidebarState: 'expanded',
    },
})

/**
 * Navigation item component
 */
interface NavItemComponentProps {
    item: NavItem
    isActive: boolean
    isCollapsed: boolean
    userRole: AdminRole
    onLinkClick?: () => void
}

const NavItemComponent: React.FC<NavItemComponentProps> = ({
    item,
    isActive,
    isCollapsed,
    userRole,
    onLinkClick
}) => {
    const [isExpanded, setIsExpanded] = React.useState(false)
    const hasChildren = item.children && item.children.length > 0
    const pathname = useLocation({ select: (l) => l.pathname })

    // Check if user has access to this item
    if (!item.roles.includes(userRole)) {
        return null
    }

    // Check if any child is active
    const isChildActive = hasChildren && item.children?.some(child =>
        pathname.startsWith(child.href)
    )

    return (
        <div>
            {hasChildren ? (
                // Parent item with children - just toggle expansion, no navigation
                <button
                    className={cn(
                        'group flex items-center gap-3 px-3 py-2 mx-2 text-sm font-medium rounded-lg transition-all duration-200 w-full',
                        'hover:bg-accent hover:text-accent-foreground',
                        isChildActive
                            ? 'bg-primary text-primary-foreground shadow-lg !text-white'
                            : 'text-card-foreground hover:text-foreground !text-slate-200 dark:!text-slate-300 hover:!text-white dark:hover:!text-white',
                        isCollapsed && 'justify-center px-2'
                    )}
                    onClick={() => setIsExpanded(!isExpanded)}
                >
                    <item.icon className={cn(
                        "h-5 w-5 flex-shrink-0 transition-colors",
                        isChildActive
                            ? "text-primary-foreground !text-white"
                            : "text-card-foreground group-hover:text-foreground !text-slate-200 dark:!text-slate-300 group-hover:!text-white dark:group-hover:!text-white"
                    )} />
                    {!isCollapsed && (
                        <>
                            <span className="flex-1 text-left">{item.name}</span>
                            {item.badge && (
                                <Badge variant="error" size="sm">
                                    {item.badge}
                                </Badge>
                            )}
                            <ChevronRightIcon
                                className={cn(
                                    'h-4 w-4 transition-transform duration-200',
                                    isExpanded && 'rotate-90'
                                )}
                            />
                        </>
                    )}
                </button>
            ) : item.disabled ? (
                // Disabled navigation item - show as coming soon
                <div
                    className={cn(
                        'flex items-center gap-3 px-3 py-2 mx-2 text-sm font-medium rounded-lg transition-all duration-200',
                        'cursor-not-allowed',
                        '!text-slate-400',
                        isCollapsed && 'justify-center px-2'
                    )}
                    title={item.comingSoon ? `${item.name} - Coming Soon` : `${item.name} - Disabled`}
                >
                    <item.icon className="h-5 w-5 flex-shrink-0 text-slate-400 dark:text-slate-500" />
                    {!isCollapsed && (
                        <>
                            <span className="flex-1">{item.name}</span>
                            {item.comingSoon && (
                                <Badge variant="warning" size="sm" className="text-xs bg-yellow-900 dark:bg-yellow-900 !text-yellow-100">
                                    Soon
                                </Badge>
                            )}
                            {item.badge && !item.comingSoon && (
                                <Badge variant="error" size="sm">
                                    {item.badge}
                                </Badge>
                            )}
                        </>
                    )}
                </div>
            ) : (
                // Regular navigation item - navigate to href
                <Link
                    href={item.href}
                    className={cn(
                        'group flex items-center gap-3 px-3 py-2 mx-2 text-sm font-medium rounded-lg transition-all duration-200',
                        'hover:bg-accent hover:text-accent-foreground',
                        isActive
                            ? 'bg-primary text-primary-foreground shadow-lg !text-white'
                            : 'text-card-foreground hover:text-foreground !text-slate-200 dark:!text-slate-300 hover:!text-white dark:hover:!text-white',
                        isCollapsed && 'justify-center px-2'
                    )}
                    aria-current={isActive ? 'page' : undefined}
                    onClick={onLinkClick}
                >
                    <item.icon className={cn(
                        "h-5 w-5 flex-shrink-0 transition-colors",
                        isActive
                            ? "text-primary-foreground !text-white"
                            : "text-card-foreground group-hover:text-foreground !text-slate-200 dark:!text-slate-300 group-hover:!text-white dark:group-hover:!text-white"
                    )} />
                    {!isCollapsed && (
                        <>
                            <span className="flex-1">{item.name}</span>
                            {item.badge && (
                                <Badge variant="error" size="sm">
                                    {item.badge}
                                </Badge>
                            )}
                        </>
                    )}
                </Link>
            )}

            {/* Children */}
            {hasChildren && !isCollapsed && isExpanded && (
                <div className="ml-6 mt-1 space-y-1">
                    {item.children?.map((child) => (
                        <NavItemComponent
                            key={child.href}
                            item={child}
                            isActive={pathname === child.href}
                            isCollapsed={false}
                            userRole={userRole}
                            onLinkClick={onLinkClick}
                        />
                    ))}
                </div>
            )}
        </div>
    )
}

const quickActionContent = (Icon: NavItem['icon'], label: React.ReactNode) => (
    <><Icon className="h-4 w-4 text-current mr-3" />{label}</>
)

/**
 * Quick actions. The drawer's Quick Add shows the content pair to `contentRoles`; the header menu
 * shows each action to the roles that may use it, matching what the sidebar offers for that area.
 */
const addVideo = {
    href: ROUTES.DASHBOARD.CONTENT.VIDEO_UPLOAD,
    content: quickActionContent(VideoCameraIcon, <>Add Video</>),
}
const createCategory = {
    href: ROUTES.DASHBOARD.CONTENT.CATEGORIES,
    content: quickActionContent(DocumentTextIcon, <>Create Category</>),
}

interface HeaderQuickAction {
    key: string
    label: React.ReactNode
    icon: NavItem['icon']
    roles: AdminRole[]
    /** Muted, not-yet-built action. */
    soon?: boolean
    href?: string
    onSelect?: () => void
}

const headerQuickActions: HeaderQuickAction[] = [
    { key: 'add-video', label: <>Add Video</>, icon: VideoCameraIcon, roles: contentRoles, href: addVideo.href },
    {
        key: 'add-user',
        label: <>Add User (Soon)</>,
        icon: UserGroupIcon,
        roles: userRoles,
        soon: true,
        // User creation functionality coming soon
        onSelect: () => alert('User creation feature coming soon!'),
    },
    { key: 'create-category', label: <>Create Category</>, icon: DocumentTextIcon, roles: contentRoles, href: createCategory.href },
]

/**
 * Sidebar component
 */
interface SidebarProps {
    isCollapsed: boolean
    isHidden: boolean
    isMobileDrawerOpen: boolean
    isInert: boolean
    drawerRef: React.RefObject<HTMLDivElement | null>
    userRole: AdminRole
    onToggle: () => void
    onClose: () => void
}

const Sidebar: React.FC<SidebarProps> = ({
    isCollapsed,
    isHidden,
    isMobileDrawerOpen,
    isInert,
    drawerRef,
    userRole,
    onToggle,
    onClose
}) => {
    const pathname = useLocation({ select: (l) => l.pathname })

    return (
        <>
            {/* Overlay for mobile */}
            {isMobileDrawerOpen && (
                <div
                    className="fixed inset-0 bg-black/50 z-40 lg:hidden"
                    aria-hidden="true"
                    onClick={onClose}
                />
            )}

            {/* Sidebar */}
            <div
                id="admin-sidebar"
                ref={drawerRef}
                role={isMobileDrawerOpen ? 'dialog' : undefined}
                aria-modal={isMobileDrawerOpen ? true : undefined}
                aria-label={isMobileDrawerOpen ? 'Admin navigation' : undefined}
                tabIndex={isMobileDrawerOpen ? -1 : undefined}
                inert={isInert}
                className={cn(
                    sidebarVariants({
                        state: isHidden ? 'hidden' : isCollapsed ? 'collapsed' : 'expanded'
                    }),
                    !isMobileDrawerOpen && 'max-lg:-translate-x-full max-lg:invisible max-lg:pointer-events-none'
                )}
            >
                {/* Header */}
                <div
                    className={cn(
                        'flex items-center border-b border-slate-700 dark:border-slate-800',
                        isCollapsed ? 'justify-center px-3 py-4' : 'justify-between p-4'
                    )}
                >
                    {!isCollapsed && (
                        <div className="flex items-center gap-2">
                            <div className="w-8 h-8 bg-primary rounded-lg flex items-center justify-center">
                                <ShieldCheckIcon className="h-5 w-5 text-primary-foreground" />
                            </div>
                            <span className="font-bold text-lg !text-white">
                                Evolution
                            </span>
                        </div>
                    )}
                    <Button
                        variant="ghost"
                        size="icon"
                        onClick={onToggle}
                        className="hidden lg:flex"
                        aria-label={isCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
                        title={isCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
                    >
                        {isCollapsed ? <Bars3Icon className="h-5 w-5 !text-white" /> : <XMarkIcon className="h-5 w-5 !text-white" />}
                    </Button>
                    <Button
                        variant="ghost"
                        size="icon"
                        onClick={onClose}
                        className="lg:hidden"
                        aria-label="Close menu"
                        title="Close menu"
                    >
                        <XMarkIcon className="h-5 w-5 !text-white" />
                    </Button>
                </div>

                {/* Navigation */}
                <nav aria-label="Primary navigation" className="flex-1 overflow-y-auto p-2 space-y-1">
                    {navigation.map((item) => (
                        <NavItemComponent
                            key={item.href}
                            item={item}
                            isActive={pathname === item.href}
                            isCollapsed={isCollapsed}
                            userRole={userRole}
                            onLinkClick={onClose}
                        />
                    ))}
                </nav>

                {/* Quick Actions */}
                {!isCollapsed && !isHidden && contentRoles.includes(userRole) && (
                    <Disclosure as="div" className="flex flex-col-reverse gap-2 p-4 border-t border-slate-700 dark:border-slate-800">
                        <DisclosureButton as={React.Fragment}>
                            <Button
                                className="w-full text-slate-50 hover:bg-slate-800 hover:text-slate-50 active:bg-slate-700"
                                size="sm"
                                variant="outline"
                            >
                                <PlusIcon className="h-4 w-4 mr-2 text-current" />
                                Quick Add
                            </Button>
                        </DisclosureButton>
                        <DisclosurePanel as="nav" aria-label="Quick Add" className="rounded-md bg-card p-1">
                            {[addVideo, createCategory].map(action => (
                                <CloseButton
                                    as={Link}
                                    key={action.href}
                                    href={action.href}
                                    onClick={onClose}
                                    className={cn(buttonVariants({ variant: 'ghost' }), 'w-full justify-start gap-0')}
                                >
                                    {action.content}
                                </CloseButton>
                            ))}
                        </DisclosurePanel>
                    </Disclosure>
                )}
            </div>
        </>
    )
}

/**
 * Breadcrumb component
 */
interface BreadcrumbProps {
    items: BreadcrumbItem[]
}

const Breadcrumb: React.FC<BreadcrumbProps> = ({ items }) => {
    return (
        <nav aria-label="Current section" className="flex items-center space-x-2 text-sm min-w-0 overflow-hidden whitespace-nowrap py-0.5 -my-0.5">
            {items.map((item, index) => (
                <React.Fragment key={index}>
                    {index > 0 && (
                        <ChevronRightIcon className="h-4 w-4 text-muted-foreground" />
                    )}
                    {item.href ? (
                        <Link
                            href={item.href}
                            className="inline-flex min-h-6 min-w-6 max-md:min-h-11 max-md:min-w-11 shrink-0 items-center py-0.5 -my-0.5 text-muted-foreground hover:text-foreground transition-colors"
                        >
                            {item.name}
                        </Link>
                    ) : (
                        <span className="text-foreground font-medium">{item.name}</span>
                    )}
                </React.Fragment>
            ))}
        </nav>
    )
}

/**
 * Header component
 */
interface HeaderProps {
    user: AdminLayoutProps['user']
    userRole: AdminRole
    breadcrumbs?: BreadcrumbItem[]
    notificationCount?: number
    onSearch?: (query: string) => void
    onUserAction?: (action: string) => void
    onMenuToggle: () => void
    menuButtonRef: React.RefObject<HTMLButtonElement | null>
    isMobileDrawerOpen: boolean
}

const Header: React.FC<HeaderProps> = ({
    user,
    userRole,
    breadcrumbs = [],
    notificationCount = 0,
    onSearch,
    onUserAction,
    onMenuToggle,
    menuButtonRef,
    isMobileDrawerOpen
}) => {
    const [searchQuery, setSearchQuery] = React.useState('')
    const quickActions = headerQuickActions.filter((action) => action.roles.includes(userRole))

    const handleSearch = (e: React.FormEvent) => {
        e.preventDefault()
        onSearch?.(searchQuery)
    }

    return (
        <header className="relative bg-card border-b border-border px-4 py-3">
            {/* Wrap the controls when the breadcrumb and buttons cannot fit together. */}
            <div className="flex items-center justify-between max-md:flex-wrap max-md:gap-2">
                {/* Left side */}
                <div className="flex items-center gap-4 min-w-0">
                    <button
                        ref={menuButtonRef}
                        type="button"
                        onClick={onMenuToggle}
                        className="lg:hidden relative inline-flex h-10 w-10 max-md:size-11 max-md:shrink-0 items-center justify-center rounded-md border border-border bg-background text-foreground hover:bg-accent hover:text-accent-foreground focus:outline-none focus:ring-2 focus:ring-primary focus:ring-offset-2 transition-colors duration-200"
                        aria-label="Toggle menu"
                        aria-expanded={isMobileDrawerOpen}
                        aria-controls="admin-sidebar"
                    >
                        <Bars3Icon className="h-5 w-5" />
                    </button>

                    {breadcrumbs.length > 0 && (
                        <Breadcrumb items={breadcrumbs} />
                    )}
                </div>

                {/* Center - Search */}
                <div className="hidden md:block flex-1 max-w-md mx-8">
                    <form onSubmit={handleSearch} className="relative">
                        <MagnifyingGlassIcon className="absolute left-3 top-1/2 transform -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                        <Input
                            type="text"
                            placeholder="Search content, users, analytics..."
                            value={searchQuery}
                            onChange={(e) => setSearchQuery(e.target.value)}
                            className="pl-10"
                        />
                    </form>
                </div>

                {/* Right side */}
                <div className="flex items-center gap-3 shrink-0 max-md:ml-auto">
                    {/* Theme Toggle */}
                    <ThemeToggle className="max-md:size-11" />

                    {/* Quick Actions: only what this role may use; no empty menu */}
                    {quickActions.length > 0 && (
                        // Below sm the menu anchors to the header's edge (the header is its containing block)
                        // so it stays inside the viewport instead of hanging off the trigger's left.
                        <DropdownMenu className="max-sm:static">
                            <DropdownMenuTrigger asChild>
                                <button
                                    className="relative inline-flex h-10 w-10 max-md:size-11 items-center justify-center rounded-md border border-border bg-background text-foreground hover:bg-accent hover:text-accent-foreground focus:outline-none focus:ring-2 focus:ring-primary focus:ring-offset-2 transition-colors duration-200"
                                    aria-label="Quick actions"
                                >
                                    <PlusIcon className="h-5 w-5" />
                                </button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="right" className="max-sm:right-4 max-sm:max-w-[calc(100vw-2rem)]">
                                {quickActions.map(({ key, label, icon: Icon, soon, href, onSelect }) => (
                                    <DropdownMenuItem
                                        key={key}
                                        icon={<Icon className={cn('h-4 w-4 text-current', soon && 'opacity-60')} />}
                                        onClick={() => {
                                            if (href) window.location.href = href
                                            else onSelect?.()
                                        }}
                                        className="cursor-pointer"
                                    >
                                        <span className={cn(soon && 'opacity-60')}>{label}</span>
                                    </DropdownMenuItem>
                                ))}
                            </DropdownMenuContent>
                        </DropdownMenu>
                    )}

                    {/* Notifications */}
                    <button
                        className="relative inline-flex h-10 w-10 max-md:size-11 items-center justify-center rounded-md border border-border bg-background text-foreground hover:bg-accent hover:text-accent-foreground focus:outline-none focus:ring-2 focus:ring-primary focus:ring-offset-2 transition-colors duration-200"
                        aria-label="Notifications"
                    >
                        <BellIcon className="h-5 w-5" />
                        {notificationCount > 0 && (
                            <Badge
                                variant="error"
                                size="sm"
                                className="absolute -top-1 -right-1 h-5 w-5 flex items-center justify-center p-0 text-xs"
                            >
                                {notificationCount > 9 ? '9+' : notificationCount}
                            </Badge>
                        )}
                    </button>

                    {/* User Menu */}
                    <UserActionsDropdown
                        user={user}
                        onViewProfile={() => onUserAction?.('profile')}
                        onEditProfile={() => onUserAction?.('edit')}
                        onChangePassword={() => onUserAction?.('password')}
                        onLogout={() => onUserAction?.('logout')}
                    />
                </div>
            </div>
        </header>
    )
}

/**
 * Footer component
 */
interface FooterProps {
    systemStatus?: SystemStatus
}

const Footer: React.FC<FooterProps> = ({ systemStatus }) => {
    const getStatusColor = (status: 'online' | 'offline' | 'warning') => {
        switch (status) {
            case 'online':
                return 'text-success-400'
            case 'offline':
                return 'text-error-400'
            case 'warning':
                return 'text-warning-400'
            default:
                return 'text-neutral-400'
        }
    }

    const getStatusIcon = (status: 'online' | 'offline' | 'warning') => {
        if (status === 'online') return '●'
        if (status === 'offline') return '●'
        return '●'
    }

    return (
        <footer className="bg-card border-t border-border px-6 py-3">
            <div className="flex items-center justify-between text-sm max-[376px]:flex-col max-[376px]:items-start max-[376px]:gap-2">
                <div className="text-muted-foreground">
                    © <CopyrightYear /> Evolution Combatives. Professional tactical training platform.
                </div>

                {systemStatus && (
                    <div className="flex items-center gap-4 max-[376px]:flex-wrap max-[376px]:gap-x-4 max-[376px]:gap-y-1">
                        <div className="flex items-center gap-1">
                            <ServerIcon className="h-4 w-4 text-muted-foreground" />
                            <span className={getStatusColor(systemStatus.database)}>
                                {getStatusIcon(systemStatus.database)} Database
                            </span>
                        </div>
                        <div className="flex items-center gap-1">
                            <WifiIcon className="h-4 w-4 text-muted-foreground" />
                            <span className={getStatusColor(systemStatus.api)}>
                                {getStatusIcon(systemStatus.api)} API
                            </span>
                        </div>
                        <div className="flex items-center gap-1">
                            <span className={getStatusColor(systemStatus.cdn)}>
                                {getStatusIcon(systemStatus.cdn)} CDN
                            </span>
                        </div>
                    </div>
                )}
            </div>
        </footer>
    )
}

/**
 * Main Admin Layout component
 */
const AdminLayout: React.FC<AdminLayoutProps> = ({
    children,
    userRole,
    user,
    breadcrumbs = [],
    systemStatus = { database: 'online', api: 'online', cdn: 'online' },
    notificationCount = 0,
    onSearch,
    onUserAction,
}) => {
    const [sidebarCollapsed, setSidebarCollapsed] = React.useState(false)
    const [isDesktop, setIsDesktop] = React.useState(true)
    const [mobileMenuOpen, setMobileMenuOpen] = React.useState(false)
    const drawerRef = React.useRef<HTMLDivElement>(null)
    const menuButtonRef = React.useRef<HTMLButtonElement>(null)

    React.useEffect(() => {
        const mediaQuery = window.matchMedia('(min-width: 64rem)')
        const syncViewport = () => {
            setIsDesktop(mediaQuery.matches)
            if (mediaQuery.matches) {
                setMobileMenuOpen(false)
            }
        }

        syncViewport()
        mediaQuery.addEventListener('change', syncViewport)
        return () => mediaQuery.removeEventListener('change', syncViewport)
    }, [])

    const handleSidebarToggle = () => {
        setSidebarCollapsed((prev) => !prev)
    }

    const handleMobileMenuToggle = () => {
        setMobileMenuOpen((prev) => !prev)
    }

    const handleSidebarClose = React.useCallback(() => {
        setMobileMenuOpen(false)
    }, [])

    const isMobileDrawerOpen = !isDesktop && mobileMenuOpen
    const isSidebarHidden = !isDesktop && !mobileMenuOpen

    useMobileDrawerFocus(isMobileDrawerOpen, isDesktop, drawerRef, menuButtonRef, handleSidebarClose)

    return (
        <div className="min-h-screen bg-background">
            <a
                href="#main-content"
                inert={isMobileDrawerOpen}
                className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:bg-background focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:text-foreground focus:ring-2 focus:ring-ring"
            >
                Skip to main content
            </a>
            {/* Sidebar */}
            <Sidebar
                isCollapsed={isDesktop && sidebarCollapsed}
                isHidden={isSidebarHidden}
                isMobileDrawerOpen={isMobileDrawerOpen}
                isInert={isSidebarHidden}
                drawerRef={drawerRef}
                userRole={userRole}
                onToggle={handleSidebarToggle}
                onClose={handleSidebarClose}
            />

            {/* Main Content */}
            <div
                inert={isMobileDrawerOpen}
                className={cn(
                    contentVariants({
                        sidebarState: sidebarCollapsed ? 'collapsed' : 'expanded'
                    })
                )}
            >
                {/* Header */}
                <Header
                    user={user}
                    userRole={userRole}
                    breadcrumbs={breadcrumbs}
                    notificationCount={notificationCount}
                    onSearch={onSearch}
                    onUserAction={onUserAction}
                    onMenuToggle={handleMobileMenuToggle}
                    menuButtonRef={menuButtonRef}
                    isMobileDrawerOpen={isMobileDrawerOpen}
                />

                {/* Main Content Area */}
                <main id="main-content" tabIndex={-1} className="flex-1 p-6">
                    {children}
                </main>

                {/* Footer */}
                <Footer systemStatus={systemStatus} />
            </div>
        </div>
    )
}

export default AdminLayout
export type { AdminLayoutProps, AdminRole, BreadcrumbItem, SystemStatus }