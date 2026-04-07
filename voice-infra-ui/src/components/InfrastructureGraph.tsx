import React, { useMemo } from 'react';
import ReactFlow, {
  Node,
  Edge,
  Controls,
  Background,
  BackgroundVariant,
  useNodesState,
  useEdgesState,
  NodeTypes,
  EdgeTypes,
} from 'reactflow';
import 'reactflow/dist/style.css';
import * as stylex from '../stylex';
import { colors } from '../tokens.stylex';
import InfrastructureNode from './nodes/InfrastructureNode';
import CustomEdge from './nodes/customEdge';
import type { InfraNode, InfraEdge } from '../types';

interface InfrastructureGraphProps {
  infraNodes: InfraNode[];
  infraEdges: InfraEdge[];
  onRestart: (id: string) => void;
  onStop: (id: string) => void;
}

const nodeTypes: NodeTypes = {
  infrastructure: InfrastructureNode,
};

const edgeTypes: EdgeTypes = {
  custom: CustomEdge,
};

// Layout positions for infrastructure components
const nodePositions: Record<string, { x: number; y: number }> = {
  // Row 1: External AI services
  twilio: { x: 0, y: 0 },
  deepgram: { x: 250, y: 0 },
  cartesia: { x: 500, y: 0 },
  groq: { x: 750, y: 0 },
  anthropic: { x: 1000, y: 0 },
  langfuse: { x: 1250, y: 0 },

  // Row 2: Core voice infrastructure
  'livekit-sip': { x: 0, y: 220 },
  livekit: { x: 250, y: 220 },
  'agent-worker': { x: 500, y: 220 },
  'llm-router': { x: 750, y: 220 },
  alerting: { x: 1000, y: 220 },

  // Row 3: Data layer
  mongodb: { x: 0, y: 440 },
  redis: { x: 250, y: 440 },
  'call-queue': { x: 500, y: 440 },
  'batch-processor': { x: 750, y: 440 },
  supervisor: { x: 1000, y: 440 },

  // Row 4: Supporting services
  graphql: { x: 0, y: 660 },
  minio: { x: 250, y: 660 },
  'retry-engine': { x: 500, y: 660 },
};

const InfrastructureGraph: React.FC<InfrastructureGraphProps> = ({
  infraNodes,
  infraEdges,
  onRestart,
  onStop,
}) => {
  // Convert infra nodes to React Flow nodes
  const initialNodes: Node[] = useMemo(
    () =>
      infraNodes.map((node) => ({
        id: node.id,
        type: 'infrastructure',
        position: nodePositions[node.id] || { x: 0, y: 0 },
        data: {
          ...node,
          onRestart,
          onStop,
        },
      })),
    [infraNodes, onRestart, onStop]
  );

  // Convert infra edges to React Flow edges
  const initialEdges: Edge[] = useMemo(
    () =>
      infraEdges.map((edge) => ({
        id: edge.id,
        source: edge.source,
        target: edge.target,
        type: 'custom',
        animated: edge.status === 'connected',
        data: {
          status: edge.status,
          label: edge.label,
        },
      })),
    [infraEdges]
  );

  const [nodes, setNodes, onNodesChange] = useNodesState(initialNodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState(initialEdges);

  // Update nodes when infraNodes change
  React.useEffect(() => {
    setNodes(
      infraNodes.map((node) => ({
        id: node.id,
        type: 'infrastructure',
        position: nodePositions[node.id] || { x: 0, y: 0 },
        data: {
          ...node,
          onRestart,
          onStop,
        },
      }))
    );
  }, [infraNodes, onRestart, onStop, setNodes]);

  // Update edges when infraEdges change
  React.useEffect(() => {
    setEdges(
      infraEdges.map((edge) => ({
        id: edge.id,
        source: edge.source,
        target: edge.target,
        type: 'custom',
        animated: edge.status === 'connected',
        data: {
          status: edge.status,
          label: edge.label,
        },
      }))
    );
  }, [infraEdges, setEdges]);

  return (
    <div {...stylex.props(styles.container)}>
      <ReactFlow
        nodes={nodes}
        edges={edges}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        fitView
        fitViewOptions={{ padding: 0.2 }}
        proOptions={{ hideAttribution: true }}
        defaultEdgeOptions={{
          type: 'custom',
        }}
      >
        <Controls
          style={{
            backgroundColor: colors.bgCard,
            borderColor: colors.border,
            borderRadius: '8px',
          }}
        />
        <Background
          variant={BackgroundVariant.Dots}
          gap={20}
          size={1}
          color={colors.neutral800}
        />
      </ReactFlow>
    </div>
  );
};

const styles = stylex.create({
  container: {
    width: '100%',
    height: 'calc(100vh - 65px)',
    backgroundColor: colors.bgMain,
  },
});

export default InfrastructureGraph;
