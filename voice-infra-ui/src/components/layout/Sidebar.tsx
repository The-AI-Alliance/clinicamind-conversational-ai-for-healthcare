import React from 'react';
import {
  LayoutDashboard,
  Server,
  History,
  Settings,
  Terminal,
} from 'lucide-react';
import * as stylex from '../../stylex';
import { colors, spacing, typography, radius } from '../../tokens.stylex';
import type { DashboardStats } from '../../types';

interface SidebarProps {
  stats?: DashboardStats;
  activeView: string;
  onViewChange: (view: string) => void;
}

const Sidebar: React.FC<SidebarProps> = ({ stats, activeView, onViewChange }) => {
  const navItems = [
    { id: 'topology', icon: <LayoutDashboard size={18} />, label: 'Topology' },
    { id: 'services', icon: <Server size={18} />, label: 'Services' },
    { id: 'logs', icon: <Terminal size={18} />, label: 'Logs' },
    { id: 'history', icon: <History size={18} />, label: 'History' },
    { id: 'settings', icon: <Settings size={18} />, label: 'Settings' },
  ];

  return (
    <aside {...stylex.props(styles.sidebar)}>
      <nav {...stylex.props(styles.nav)}>
        {navItems.map((item) => (
          <button
            key={item.id}
            {...stylex.props(
              styles.navItem,
              activeView === item.id && styles.navItemActive
            )}
            onClick={() => onViewChange(item.id)}
          >
            <span {...stylex.props(styles.navIcon)}>{item.icon}</span>
            <span {...stylex.props(styles.navLabel)}>{item.label}</span>
          </button>
        ))}
      </nav>

      {stats && (
        <div {...stylex.props(styles.stats)}>
          <div {...stylex.props(styles.statItem)}>
            <span {...stylex.props(styles.statValue)}>{stats.activeWorkers}</span>
            <span {...stylex.props(styles.statLabel)}>Workers</span>
          </div>
          <div {...stylex.props(styles.statItem)}>
            <span {...stylex.props(styles.statValue)}>{stats.activeCalls}</span>
            <span {...stylex.props(styles.statLabel)}>Active Calls</span>
          </div>
          <div {...stylex.props(styles.statItem)}>
            <span {...stylex.props(styles.statValue)}>{stats.totalCallsToday}</span>
            <span {...stylex.props(styles.statLabel)}>Today</span>
          </div>
          <div {...stylex.props(styles.statItem)}>
            <span {...stylex.props(styles.statValue)}>{(stats.uptime / 3600).toFixed(1)}h</span>
            <span {...stylex.props(styles.statLabel)}>Uptime</span>
          </div>
        </div>
      )}
    </aside>
  );
};

const styles = stylex.create({
  sidebar: {
    width: '200px',
    backgroundColor: colors.bgCard,
    borderRightWidth: '1px',
    borderRightStyle: 'solid',
    borderRightColor: colors.border,
    display: 'flex',
    flexDirection: 'column',
    justifyContent: 'space-between',
  },
  nav: {
    padding: spacing.md,
    display: 'flex',
    flexDirection: 'column',
    gap: spacing.xs,
  },
  navItem: {
    display: 'flex',
    alignItems: 'center',
    gap: spacing.sm,
    padding: `${spacing.sm} ${spacing.md}`,
    borderRadius: radius.md,
    color: colors.neutral400,
    fontSize: typography.fontSizeSm,
    fontWeight: typography.fontWeightMedium,
    transition: 'all 0.15s ease',
    cursor: 'pointer',
    border: 'none',
    backgroundColor: 'transparent',
    width: '100%',
    textAlign: 'left',
  },
  navItemActive: {
    backgroundColor: colors.primaryLight,
    color: colors.primary,
  },
  navIcon: {
    display: 'flex',
    alignItems: 'center',
  },
  navLabel: {
    flex: '1',
  },
  stats: {
    padding: spacing.md,
    borderTopWidth: '1px',
    borderTopStyle: 'solid',
    borderTopColor: colors.border,
    display: 'grid',
    gridTemplateColumns: '1fr 1fr',
    gap: spacing.sm,
  },
  statItem: {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    padding: spacing.sm,
    backgroundColor: colors.bgElevated,
    borderRadius: radius.md,
  },
  statValue: {
    fontSize: typography.fontSizeLg,
    fontWeight: typography.fontWeightBold,
    color: colors.neutral100,
  },
  statLabel: {
    fontSize: typography.fontSizeXxs,
    color: colors.neutral500,
    textTransform: 'uppercase',
    letterSpacing: typography.letterSpacingWide,
  },
});

export default Sidebar;
