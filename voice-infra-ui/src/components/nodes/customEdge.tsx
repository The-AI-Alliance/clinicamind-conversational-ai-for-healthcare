import React from 'react';
import { EdgeProps, getBezierPath, EdgeLabelRenderer } from 'reactflow';
import { colors } from '../../tokens.stylex';

interface CustomEdgeData {
  status: 'connected' | 'disconnected' | 'degraded';
  label?: string;
}

const CustomEdge: React.FC<EdgeProps<CustomEdgeData>> = ({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  data,
  style = {},
  markerEnd,
}) => {
  const [edgePath, labelX, labelY] = getBezierPath({
    sourceX,
    sourceY,
    sourcePosition,
    targetX,
    targetY,
    targetPosition,
  });

  const statusColors = {
    connected: colors.success,
    disconnected: colors.error,
    degraded: colors.warning,
  };

  const strokeColor = data?.status ? statusColors[data.status] : colors.neutral600;
  const isAnimated = data?.status === 'connected';

  return (
    <>
      <path
        id={id}
        style={{
          ...style,
          stroke: strokeColor,
          strokeWidth: 2,
          fill: 'none',
          strokeDasharray: data?.status === 'disconnected' ? '5 5' : 'none',
        }}
        className="react-flow__edge-path"
        d={edgePath}
        markerEnd={markerEnd}
      />
      {isAnimated && (
        <path
          style={{
            stroke: strokeColor,
            strokeWidth: 2,
            fill: 'none',
            strokeDasharray: '10 10',
            animation: 'flowDash 1s linear infinite',
          }}
          d={edgePath}
        />
      )}
      {data?.label && (
        <EdgeLabelRenderer>
          <div
            style={{
              position: 'absolute',
              transform: `translate(-50%, -50%) translate(${labelX}px,${labelY}px)`,
              background: colors.bgElevated,
              padding: '4px 8px',
              borderRadius: '4px',
              fontSize: '10px',
              fontWeight: 500,
              color: colors.neutral300,
              border: `1px solid ${colors.border}`,
              pointerEvents: 'all',
            }}
            className="nodrag nopan"
          >
            {data.label}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
};

export default CustomEdge;
