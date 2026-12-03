'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

/** Sidebar link that marks itself current, so the active section is obvious at a glance. */
export function NavLink({ href, children }: { href: string; children: React.ReactNode }) {
  const pathname = usePathname();
  const active = href === '/' ? pathname === '/' : pathname.startsWith(href);
  return (
    <Link href={href} aria-current={active ? 'page' : undefined}>
      <NavIcon href={href} />
      <span>{children}</span>
    </Link>
  );
}

function NavIcon({ href }: { href: string }) {
  const paths: Record<string, React.ReactNode> = {
    '/': (
      <>
        <rect x="3" y="3" width="7" height="7" rx="2" />
        <rect x="14" y="3" width="7" height="7" rx="2" />
        <rect x="3" y="14" width="7" height="7" rx="2" />
        <rect x="14" y="14" width="7" height="7" rx="2" />
      </>
    ),
    '/sessions': (
      <>
        <path d="M21 12a8.5 8.5 0 0 1-9 8 10.7 10.7 0 0 1-4-.8L3 21l1.6-4.1A8 8 0 1 1 21 12Z" />
        <path d="M8 12h.01M12 12h.01M16 12h.01" />
      </>
    ),
  };

  return (
    <svg
      className="nav-icon"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {paths[href]}
    </svg>
  );
}
