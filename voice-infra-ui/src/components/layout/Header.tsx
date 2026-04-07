import React from 'react';
import { RefreshCw, Activity, AlertTriangle, CheckCircle } from 'lucide-react';
import * as stylex from '../../stylex';
import { colors, spacing, typography } from '../../tokens.stylex';
import Button from '../ui/Button';
import Badge from '../ui/Badge';

interface HeaderProps {
  overallStatus: 'healthy' | 'degraded' | 'unhealthy';
  lastChecked?: string;
  onRefresh: () => void;
  isRefreshing: boolean;
}

const Header: React.FC<HeaderProps> = ({
  overallStatus,
  lastChecked,
  onRefresh,
  isRefreshing,
}) => {
  const statusConfig = {
    healthy: { icon: <CheckCircle size={16} />, variant: 'success' as const, label: 'All Systems Operational' },
    degraded: { icon: <AlertTriangle size={16} />, variant: 'warning' as const, label: 'Degraded Performance' },
    unhealthy: { icon: <AlertTriangle size={16} />, variant: 'error' as const, label: 'System Issues Detected' },
  };

  const config = statusConfig[overallStatus];

  return (
    <header {...stylex.props(styles.header)}>
      <div {...stylex.props(styles.left)}>
        <div {...stylex.props(styles.logo)}>
          <Activity size={24} color={colors.primary} />
          <span {...stylex.props(styles.title)}>Infrastructure Monitor</span>
        </div>
        <Badge variant={config.variant} dot>
          {config.label}
        </Badge>
      </div>

      <div {...stylex.props(styles.right)}>
        {lastChecked && (
          <span {...stylex.props(styles.lastChecked)}>
            Last checked: {new Date(lastChecked).toLocaleTimeString()}
          </span>
        )}
        <Button
          variant="secondary"
          size="sm"
          icon={<RefreshCw size={14} className={isRefreshing ? 'spinning' : ''} />}
          onPress={onRefresh}
          isDisabled={isRefreshing}
        >
          {isRefreshing ? 'Checking...' : 'Refresh'}
        </Button>
      </div>
    </header>
  );
};

const styles = stylex.create({
  header: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: `${spacing.md} ${spacing.lg}`,
    backgroundColor: colors.bgCard,
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: colors.border,
  },
  left: {
    display: 'flex',
    alignItems: 'center',
    gap: spacing.lg,
  },
  logo: {
    display: 'flex',
    alignItems: 'center',
    gap: spacing.sm,
  },
  title: {
    fontSize: typography.fontSizeLg,
    fontWeight: typography.fontWeightBold,
    color: colors.neutral100,
  },
  right: {
    display: 'flex',
    alignItems: 'center',
    gap: spacing.md,
  },
  lastChecked: {
    fontSize: typography.fontSizeXs,
    color: colors.neutral500,
  },
});

export default Header;
