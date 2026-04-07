import React from 'react';
import * as stylex from '../../stylex';
import { colors, radius, spacing } from '../../tokens.stylex';

interface CardProps {
  children: React.ReactNode;
  padding?: 'none' | 'sm' | 'md' | 'lg' | 'xl';
  variant?: 'default' | 'elevated' | 'flat' | 'ghost';
  style?: Record<string, string>;
  onClick?: () => void;
  interactive?: boolean;
}

const Card: React.FC<CardProps> = ({
  children,
  padding = 'lg',
  variant = 'default',
  style,
  onClick,
  interactive,
}) => {
  const isInteractive = interactive ?? !!onClick;

  return (
    <div
      {...stylex.props(
        styles.base,
        variantStyles[variant],
        paddingStyles[padding],
        isInteractive && styles.interactive,
        style
      )}
      onClick={onClick}
      role={onClick ? 'button' : undefined}
      tabIndex={onClick ? 0 : undefined}
      onKeyDown={onClick ? (e) => e.key === 'Enter' && onClick() : undefined}
    >
      {children}
    </div>
  );
};

const styles = stylex.create({
  base: {
    borderRadius: radius.lg,
    overflow: 'hidden',
    transition: 'all 0.15s ease',
  },
  interactive: {
    cursor: 'pointer',
  },
});

const variantStyles = stylex.create({
  default: {
    backgroundColor: colors.bgCard,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: colors.border,
  },
  elevated: {
    backgroundColor: colors.bgElevated,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: colors.border,
  },
  flat: {
    backgroundColor: colors.bgElevated,
    borderWidth: '0',
  },
  ghost: {
    backgroundColor: 'transparent',
    borderWidth: '0',
  },
});

const paddingStyles = stylex.create({
  none: { padding: '0' },
  sm: { padding: spacing.sm },
  md: { padding: spacing.md },
  lg: { padding: spacing.lg },
  xl: { padding: spacing.xl },
});

export default Card;
