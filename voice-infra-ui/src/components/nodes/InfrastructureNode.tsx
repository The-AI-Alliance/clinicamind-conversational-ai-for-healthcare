import React, { memo } from 'react';
import { Handle, Position, NodeProps } from 'reactflow';
import {
  Phone,
  Radio,
  Server,
  Database,
  HardDrive,
  Cpu,
  Eye,
  Cloud,
  Mic,
  Volume2,
  Brain,
  Power,
  RefreshCw,
  ListOrdered,
  Cog,
  GitBranch,
  Activity,
} from 'lucide-react';
import * as stylex from '../../stylex';
import { colors, radius, typography, spacing } from '../../tokens.stylex';
import type { InfraNode, NodeType } from '../../types';
import Badge from '../ui/Badge';
import Button from '../ui/Button';

const nodeIcons: Record<NodeType, React.ReactNode> = {
  pstn: <Phone size={20} />,
  sip: <Radio size={20} />,
  livekit: <Server size={20} />,
  redis: <Database size={20} />,
  mongodb: <HardDrive size={20} />,
  graphql: <Cpu size={20} />,
  worker: <Cpu size={20} />,
  supervisor: <Eye size={20} />,
  s3: <Cloud size={20} />,
  stt: <Mic size={20} />,
  tts: <Volume2 size={20} />,
  llm: <Brain size={20} />,
  queue: <ListOrdered size={20} />,
  service: <Cog size={20} />,
  router: <GitBranch size={20} />,
  observability: <Activity size={20} />,
};

interface InfraNodeData extends InfraNode {
  onRestart?: (id: string) => void;
  onStop?: (id: string) => void;
}

const InfrastructureNode: React.FC<NodeProps<InfraNodeData>> = ({ data, selected }) => {
  const statusVariant = {
    online: 'success',
    offline: 'error',
    degraded: 'warning',
    unknown: 'grey',
  } as const;

  const envVariant = {
    local: 'purple',
    aws: 'orange',
    external: 'info',
  } as const;

  return (
    <div
      {...stylex.props(
        styles.node,
        selected && styles.selected,
        data.status === 'online' && styles.online,
        data.status === 'offline' && styles.offline,
        data.status === 'degraded' && styles.degraded
      )}
    >
      <Handle type="target" position={Position.Top} style={{ background: colors.neutral600 }} />

      <div {...stylex.props(styles.header)}>
        <div {...stylex.props(styles.iconWrapper, iconStyles[data.status])}>
          {nodeIcons[data.type]}
        </div>
        <div {...stylex.props(styles.titleGroup)}>
          <span {...stylex.props(styles.name)}>{data.name}</span>
          <span {...stylex.props(styles.type)}>{data.type.toUpperCase()}</span>
        </div>
      </div>

      <div {...stylex.props(styles.badges)}>
        <Badge variant={statusVariant[data.status]} dot>
          {data.status}
        </Badge>
        <Badge variant={envVariant[data.environment]}>
          {data.environment}
        </Badge>
      </div>

      {data.latency !== undefined && (
        <div {...stylex.props(styles.metric)}>
          <span {...stylex.props(styles.metricLabel)}>Latency</span>
          <span {...stylex.props(styles.metricValue)}>{data.latency}ms</span>
        </div>
      )}

      {data.metrics && Object.keys(data.metrics).length > 0 && (
        <div {...stylex.props(styles.metrics)}>
          {Object.entries(data.metrics).map(([key, value]) => (
            <div key={key} {...stylex.props(styles.metric)}>
              <span {...stylex.props(styles.metricLabel)}>{key}</span>
              <span {...stylex.props(styles.metricValue)}>{value}</span>
            </div>
          ))}
        </div>
      )}

      {(data.canRestart || data.canStop) && (
        <div {...stylex.props(styles.actions)}>
          {data.canRestart && (
            <Button
              size="sm"
              variant="secondary"
              icon={<RefreshCw size={12} />}
              onPress={() => data.onRestart?.(data.id)}
            >
              Restart
            </Button>
          )}
          {data.canStop && data.status === 'online' && (
            <Button
              size="sm"
              variant="danger"
              icon={<Power size={12} />}
              onPress={() => data.onStop?.(data.id)}
            >
              Stop
            </Button>
          )}
        </div>
      )}

      <Handle type="source" position={Position.Bottom} style={{ background: colors.neutral600 }} />
    </div>
  );
};

const styles = stylex.create({
  node: {
    backgroundColor: colors.bgCard,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: colors.border,
    borderRadius: radius.xl,
    padding: spacing.md,
    minWidth: '200px',
    transition: 'all 0.2s ease',
  },
  selected: {
    borderColor: colors.primary,
    boxShadow: `0 0 0 2px ${colors.primaryLight}`,
  },
  online: {
    borderColor: 'rgba(16, 185, 129, 0.3)',
  },
  offline: {
    borderColor: 'rgba(239, 68, 68, 0.3)',
    opacity: '0.7',
  },
  degraded: {
    borderColor: 'rgba(245, 158, 11, 0.3)',
  },
  header: {
    display: 'flex',
    alignItems: 'center',
    gap: spacing.sm,
    marginBottom: spacing.sm,
  },
  iconWrapper: {
    width: '36px',
    height: '36px',
    borderRadius: radius.md,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
  },
  titleGroup: {
    display: 'flex',
    flexDirection: 'column',
    gap: '2px',
  },
  name: {
    fontSize: typography.fontSizeSm,
    fontWeight: typography.fontWeightSemibold,
    color: colors.neutral100,
  },
  type: {
    fontSize: typography.fontSizeXxs,
    color: colors.neutral500,
    letterSpacing: typography.letterSpacingWide,
  },
  badges: {
    display: 'flex',
    gap: spacing.xs,
    marginBottom: spacing.sm,
  },
  metrics: {
    display: 'flex',
    flexDirection: 'column',
    gap: spacing.xs,
    marginTop: spacing.sm,
    paddingTop: spacing.sm,
    borderTopWidth: '1px',
    borderTopStyle: 'solid',
    borderTopColor: colors.border,
  },
  metric: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  metricLabel: {
    fontSize: typography.fontSizeXs,
    color: colors.neutral500,
  },
  metricValue: {
    fontSize: typography.fontSizeXs,
    fontWeight: typography.fontWeightMedium,
    color: colors.neutral200,
    fontFamily: "'JetBrains Mono', monospace",
  },
  actions: {
    display: 'flex',
    gap: spacing.xs,
    marginTop: spacing.sm,
    paddingTop: spacing.sm,
    borderTopWidth: '1px',
    borderTopStyle: 'solid',
    borderTopColor: colors.border,
  },
});

const iconStyles = stylex.create({
  online: {
    backgroundColor: colors.successLight,
    color: colors.success,
  },
  offline: {
    backgroundColor: colors.errorLight,
    color: colors.error,
  },
  degraded: {
    backgroundColor: colors.warningLight,
    color: colors.warning,
  },
  unknown: {
    backgroundColor: colors.bgElevated,
    color: colors.neutral400,
  },
});

export default memo(InfrastructureNode);
