import { Fragment, type ReactNode } from 'react';
import Link from 'next/link';
import { ArrowUpRight } from 'lucide-react';
import { NavLink } from '@/shared/ui/NavLink';
import { SubNavBar, SubNavPill } from '@/shared/ui/SubNav';
import { useProjectId } from '@/shared/hooks/useRouteParam';
import type { NavPanelConfig } from '@/shared/lib/nav';

// Generic contextual panel (Supabase-style secondary nav). Config-driven.
// Replaces the former per-section AuthLayout. Rendered by ProductLayout beside
// the icon rail for products that declare a static panel.
//
// `top` sits between the title and the entries (the settings search). While
// `replaceEntries` is set the entries are hidden, so search results take their
// place instead of stacking above a list they filter.
export default function NavPanel({
  base,
  config,
  top,
  replaceEntries = false,
}: {
  base: string;
  config: NavPanelConfig;
  top?: ReactNode;
  replaceEntries?: boolean;
}) {
  const id = useProjectId();
  const projectBase = id ? `/p/${id}${base}` : base;
  const inProject = (path: string) => (id ? `/p/${id}${path}` : path);

  const entries = config.items.map(({ to, label, icon: Icon }) => (
    <NavLink key={to || 'index'} href={to ? `${projectBase}/${to}` : projectBase} end={to === ''} className="shrink-0">
      {({ isActive }) => <SubNavPill label={label} icon={Icon} active={isActive} />}
    </NavLink>
  ));

  const outbound = (config.links ?? []).map(link => (
    <Link key={link.href} href={inProject(link.href)} className="nav-item flex shrink-0 items-center rounded-md">
      <SubNavPill label={link.label} icon={link.icon} active={false} />
      <ArrowUpRight size={12} aria-hidden className="ml-auto mr-2.5 hidden md:block" style={{ color: 'var(--text-mute)' }} />
    </Link>
  ));

  return (
    <>
      <SubNavBar label={`${config.title} sections`} className="md:hidden">
        {entries}
        {outbound}
      </SubNavBar>
      <aside
      // `self-start` stops the flex row from stretching the panel to full content
      // height; without it `sticky top-0` has no travel room and the panel scrolls
      // away with the page. `overflow-y-auto` handles panels taller than the viewport.
      className="sticky top-0 hidden h-[calc(100vh-56px)] w-[224px] shrink-0 flex-col self-start overflow-y-auto border-r px-3 py-5 md:flex"
      style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}
    >
      <div className="label mb-3 px-2.5">{config.title}</div>
      {top && <div className="mb-2">{top}</div>}
      {!replaceEntries && (
        <nav aria-label={`${config.title} sections`} className="space-y-0.5">
          {config.items.map((item, i) => (
            <Fragment key={item.to || 'index'}>
              {item.group && item.group !== config.items[i - 1]?.group && (
                <GroupLabel first={i === 0}>{item.group}</GroupLabel>
              )}
              {entries[i]}
            </Fragment>
          ))}
          {outbound.length > 0 && (
            <>
              {config.linksTitle && <GroupLabel first={false}>{config.linksTitle}</GroupLabel>}
              {outbound}
            </>
          )}
        </nav>
      )}
      </aside>
    </>
  );
}

/** Heading over a run of panel entries. */
function GroupLabel({ first, children }: { first: boolean; children: ReactNode }) {
  return <div className={`label px-2.5 pb-1 ${first ? 'pt-1' : 'pt-4'}`}>{children}</div>;
}
