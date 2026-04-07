import * as stylex from './stylex';

export const colors = stylex.defineVars({
  // Primary colors - using a teal/green accent like the references
  primary: '#10B981',
  primaryHover: '#059669',
  primaryLight: 'rgba(16, 185, 129, 0.15)',
  primaryMuted: 'rgba(16, 185, 129, 0.5)',

  // Dark mode neutrals
  black: '#000000',
  neutral950: '#0A0A0B',
  neutral900: '#111113',
  neutral850: '#16161A',
  neutral800: '#1C1C21',
  neutral700: '#26262C',
  neutral600: '#3A3A42',
  neutral500: '#52525B',
  neutral400: '#71717A',
  neutral300: '#A1A1AA',
  neutral200: '#D4D4D8',
  neutral100: '#E4E4E7',
  neutral50: '#FAFAFA',
  white: '#FFFFFF',

  // Semantic colors
  success: '#10B981',
  successLight: 'rgba(16, 185, 129, 0.15)',
  warning: '#F59E0B',
  warningLight: 'rgba(245, 158, 11, 0.15)',
  error: '#EF4444',
  errorLight: 'rgba(239, 68, 68, 0.15)',
  info: '#3B82F6',
  infoLight: 'rgba(59, 130, 246, 0.15)',

  // Background
  bgMain: '#0A0A0B',
  bgCard: '#111113',
  bgElevated: '#16161A',
  bgHover: '#1C1C21',

  // Node-specific colors
  nodeLocal: '#8B5CF6',
  nodeLocalLight: 'rgba(139, 92, 246, 0.15)',
  nodeAws: '#F97316',
  nodeAwsLight: 'rgba(249, 115, 22, 0.15)',
  nodeExternal: '#06B6D4',
  nodeExternalLight: 'rgba(6, 182, 212, 0.15)',

  // Semantic dark variants
  errorDark: '#DC2626',
  successDark: '#059669',
  warningDark: '#D97706',

  // Borders
  border: 'rgba(255, 255, 255, 0.08)',
  borderLight: 'rgba(255, 255, 255, 0.05)',
  borderSubtle: 'rgba(255, 255, 255, 0.06)',
  borderFocus: 'rgba(16, 185, 129, 0.5)',

  // Shadows (subtle for dark mode)
  shadowSoft: '0 1px 2px rgba(0, 0, 0, 0.3)',
  shadowMedium: '0 2px 8px rgba(0, 0, 0, 0.4)',
  shadowFloat: '0 4px 16px rgba(0, 0, 0, 0.5)',

  // Overlays
  overlay: 'rgba(0, 0, 0, 0.8)',
  overlayLight: 'rgba(255, 255, 255, 0.02)',

  // Transparent
  transparent: 'transparent',
});

export const spacing = stylex.defineVars({
  xxs: '2px',
  xs: '4px',
  sm: '8px',
  md: '16px',
  lg: '24px',
  xl: '32px',
  xxl: '48px',
  xxxl: '64px',
});

export const radius = stylex.defineVars({
  xs: '2px',
  sm: '4px',
  md: '6px',
  lg: '8px',
  xl: '12px',
  full: '9999px',
});

export const fonts = stylex.defineVars({
  sans: "'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
  mono: "'JetBrains Mono', 'SF Mono', 'Fira Code', monospace",
});

export const typography = stylex.defineVars({
  // Font sizes
  fontSizeXxs: '10px',
  fontSizeXs: '11px',
  fontSizeSm: '12px',
  fontSizeMd: '13px',
  fontSizeBase: '14px',
  fontSizeBody: '15px',
  fontSizeLg: '16px',
  fontSizeXl: '18px',
  fontSize2xl: '20px',
  fontSize3xl: '24px',
  fontSize4xl: '28px',
  fontSize5xl: '32px',
  fontSize6xl: '36px',

  // Font weights
  fontWeightNormal: '400',
  fontWeightMedium: '500',
  fontWeightSemibold: '600',
  fontWeightBold: '700',
  fontWeightExtrabold: '800',

  // Line heights
  lineHeightNone: '1',
  lineHeightTight: '1.2',
  lineHeightSnug: '1.35',
  lineHeightNormal: '1.5',
  lineHeightRelaxed: '1.625',

  // Letter spacing
  letterSpacingTight: '-0.02em',
  letterSpacingNormal: '0',
  letterSpacingWide: '0.05em',
  letterSpacingWidest: '0.1em',
});
