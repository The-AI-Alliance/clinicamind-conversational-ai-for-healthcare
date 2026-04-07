import React from 'react';
import * as stylex from '../../stylex';
import { colors, radius, typography } from '../../tokens.stylex';

type BadgeVariant =
  | 'default'
  | 'success'
  | 'warning'
  | 'error'
  | 'info'
  | 'purple'
  | 'grey'
  | 'orange';

interface BadgeProps {
  children: React.ReactNode;
  variant?: BadgeVariant;
  style?: Record<string, string>;
  dot?: boolean;
}

const Badge: React.FC<BadgeProps> = ({
  children,
  variant = 'default',
  style,
  dot,
}) => {
  return (
    <span {...stylex.props(styles.base, variantStyles[variant], style)}>
      {dot && <span {...stylex.props(styles.dot, dotStyles[variant])} />}
      {children}
    </span>
  );
};

const styles = stylex.create({
  base: {
    padding: '4px 10px',
    borderRadius: radius.sm,
    fontSize: typography.fontSizeXs,
    fontWeight: typography.fontWeightSemibold,
    textTransform: 'uppercase',
    letterSpacing: '0.04em',
    display: 'inline-flex',
    alignItems: 'center',
    gap: '6px',
    whiteSpace: 'nowrap',
  },
  dot: {
    width: '6px',
    height: '6px',
    borderRadius: radius.full,
  },
});

const variantStyles = stylex.create({
  default: {
    backgroundColor: colors.bgElevated,
    color: colors.neutral300,
  },
  success: {
    backgroundColor: colors.successLight,
    color: colors.success,
  },
  warning: {
    backgroundColor: colors.warningLight,
    color: colors.warning,
  },
  error: {
    backgroundColor: colors.errorLight,
    color: colors.error,
  },
  info: {
    backgroundColor: colors.infoLight,
    color: colors.info,
  },
  purple: {
    backgroundColor: colors.nodeLocalLight,
    color: colors.nodeLocal,
  },
  grey: {
    backgroundColor: colors.bgElevated,
    color: colors.neutral400,
  },
  orange: {
    backgroundColor: colors.nodeAwsLight,
    color: colors.nodeAws,
  },
});

const dotStyles = stylex.create({
  default: { backgroundColor: colors.neutral400 },
  success: { backgroundColor: colors.success },
  warning: { backgroundColor: colors.warning },
  error: { backgroundColor: colors.error },
  info: { backgroundColor: colors.info },
  purple: { backgroundColor: colors.nodeLocal },
  grey: { backgroundColor: colors.neutral500 },
  orange: { backgroundColor: colors.nodeAws },
});

export default Badge;
