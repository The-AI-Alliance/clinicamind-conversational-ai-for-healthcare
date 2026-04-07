import React from 'react';
import * as stylex from '../../stylex';
import { colors } from '../../tokens.stylex';

interface SpinnerProps {
  size?: 'sm' | 'md' | 'lg';
}

const Spinner: React.FC<SpinnerProps> = ({ size = 'md' }) => {
  return <span {...stylex.props(styles.base, sizeStyles[size])} />;
};

const styles = stylex.create({
  base: {
    display: 'inline-block',
    borderRadius: '50%',
    borderWidth: '2px',
    borderStyle: 'solid',
    borderColor: colors.neutral700,
    borderTopColor: colors.primary,
    animation: 'spin 0.8s linear infinite',
  },
});

const sizeStyles = stylex.create({
  sm: { width: '14px', height: '14px' },
  md: { width: '20px', height: '20px' },
  lg: { width: '28px', height: '28px' },
});

export default Spinner;
