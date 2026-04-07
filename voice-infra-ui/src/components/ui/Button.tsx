import React from 'react';
import {
  Button as RACButton,
  ButtonProps as RACButtonProps,
} from 'react-aria-components';
import * as stylex from '../../stylex';
import { colors, radius, typography } from '../../tokens.stylex';

interface ButtonProps extends Omit<RACButtonProps, 'style' | 'className' | 'children'> {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger';
  size?: 'sm' | 'md' | 'lg';
  icon?: React.ReactNode;
  style?: Record<string, string>;
  children?: React.ReactNode;
}

const Button: React.FC<ButtonProps> = ({
  children,
  variant = 'primary',
  size = 'md',
  icon,
  style,
  ...props
}) => {
  return (
    <RACButton {...props} {...stylex.props(styles.buttonReset)}>
      {({ isPressed, isFocused, isDisabled, isHovered }) => (
        <span
          {...stylex.props(
            styles.base,
            variantStyles[variant].base,
            isHovered && variantStyles[variant].hovered,
            isPressed && variantStyles[variant].pressed,
            isFocused && styles.focused,
            isDisabled && styles.disabled,
            sizeStyles[size],
            style
          )}
        >
          {icon && <span {...stylex.props(styles.icon)}>{icon}</span>}
          {children}
        </span>
      )}
    </RACButton>
  );
};

const styles = stylex.create({
  buttonReset: {
    background: 'none',
    border: 'none',
    padding: '0',
    margin: '0',
    font: 'inherit',
    cursor: 'inherit',
    outline: 'none',
    appearance: 'none',
  },
  base: {
    borderRadius: radius.md,
    fontWeight: typography.fontWeightSemibold,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: '6px',
    transition: 'all 0.15s ease',
    cursor: 'pointer',
    border: 'none',
    fontFamily: 'inherit',
  },
  focused: {
    outline: `2px solid ${colors.primary}`,
    outlineOffset: '2px',
  },
  disabled: {
    opacity: '0.5',
    cursor: 'not-allowed',
  },
  icon: {
    display: 'flex',
    alignItems: 'center',
  },
});

const variantStyles = {
  primary: stylex.create({
    base: {
      backgroundColor: colors.primary,
      color: colors.white,
    },
    hovered: {
      backgroundColor: colors.primaryHover,
    },
    pressed: {
      transform: 'scale(0.98)',
    },
  }),
  secondary: stylex.create({
    base: {
      backgroundColor: colors.bgElevated,
      color: colors.neutral200,
      borderWidth: '1px',
      borderStyle: 'solid',
      borderColor: colors.border,
    },
    hovered: {
      backgroundColor: colors.bgHover,
      borderColor: colors.neutral600,
    },
    pressed: {
      backgroundColor: colors.neutral700,
    },
  }),
  ghost: stylex.create({
    base: {
      backgroundColor: 'transparent',
      color: colors.neutral400,
    },
    hovered: {
      color: colors.neutral200,
      backgroundColor: colors.bgElevated,
    },
    pressed: {
      backgroundColor: colors.bgHover,
    },
  }),
  danger: stylex.create({
    base: {
      backgroundColor: colors.error,
      color: colors.white,
    },
    hovered: {
      backgroundColor: colors.errorDark,
    },
    pressed: {
      transform: 'scale(0.98)',
    },
  }),
};

const sizeStyles = stylex.create({
  sm: { padding: '6px 12px', fontSize: typography.fontSizeXs },
  md: { padding: '8px 16px', fontSize: typography.fontSizeSm },
  lg: { padding: '10px 20px', fontSize: typography.fontSizeBase },
});

export default Button;
